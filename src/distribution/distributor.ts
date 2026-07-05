import {
  AccountInfo,
  Commitment,
  Keypair,
  PublicKey,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  ACCOUNT_SIZE,
  getAccount,
  getMint,
  TOKEN_PROGRAM_ID,
  TokenAccountNotFoundError,
} from '@solana/spl-token';

import { Logger, rootLogger } from '../logger';
import { ConnectionManager } from '../rpc/connectionManager';
import { getTransactionSignature } from '../tx/transactionBuilder';
import { backoffDelay, sleep, toError } from '../util';
import { sumRecipientAmounts } from './recipients';
import {
  buildSignedTransferTransaction,
  buildSolTransferInstruction,
  buildSplTransferInstructions,
  ComputeBudgetOptions,
  deriveAssociatedTokenAccount,
} from './transferBuilder';
import {
  AssetKind,
  DistributionSummary,
  Recipient,
  TransferRecord,
  TransferStatus,
} from './types';

/** Base per-signature transaction fee in lamports (one signer per transfer). */
const BASE_SIGNATURE_FEE_LAMPORTS = 5_000n;
/** Conservative compute-unit assumption when estimating priority fees. */
const DEFAULT_CU_FOR_FEE_ESTIMATE = 200_000;
/** Max destination accounts to look up per getMultipleAccountsInfo call. */
const ACCOUNT_LOOKUP_CHUNK = 100;

/** Raised before any funds move when the treasury cannot cover the run. */
export class InsufficientFundsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InsufficientFundsError';
  }
}

/** Raised when distribution inputs are structurally invalid. */
export class DistributionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DistributionInputError';
  }
}

export interface DistributorOptions {
  connectionManager: ConnectionManager;
  logger?: Logger;
  /** Extra send attempts after the first; each uses a fresh blockhash. Default 3. */
  maxRetries?: number;
  /** Confirmation poll cadence in ms. Default 2000. */
  pollIntervalMs?: number;
  /** How often to rebroadcast the same signed tx while confirming. Default 4000. */
  rebroadcastIntervalMs?: number;
  /**
   * Hard cap (ms) for awaiting one transaction. Set comfortably above a
   * blockhash's lifetime (~60-90s) so expiry — the safe retry point — is
   * observed first. If this cap is hit the transfer is reported as failed and
   * is NOT retried, to avoid the risk of a double-send. Default 90000.
   */
  maxConfirmWaitMs?: number;
  /** Simulate each transaction before sending. Default true. */
  preflightSimulate?: boolean;
  /** Verify the treasury can cover the whole run before sending. Default true. */
  preflightBalanceCheck?: boolean;
  /** Abort the run after the first failed recipient. Default false. */
  stopOnError?: boolean;
  /** Build (and optionally simulate) but never broadcast. Default false. */
  dryRun?: boolean;
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
  /** Pause between recipients in ms (eases RPC rate limits). Default 0. */
  delayBetweenTransfersMs?: number;
  /** Permit sending to the treasury's own address (normally a mistake). Default false. */
  allowSelfTransfer?: boolean;
  /** Permit SPL recipient owners that are off-curve (PDAs). Default false. */
  allowOwnerOffCurve?: boolean;
}

interface SplDistributionOptions {
  /** Token program owning the mint (e.g. Token-2022). Default TOKEN_PROGRAM_ID. */
  tokenProgramId?: PublicKey;
}

/** Internal: the resolved fate of one broadcast transaction. */
type ConfirmOutcome =
  | { kind: 'confirmed'; slot?: number }
  | { kind: 'tx_error'; detail: string }
  | { kind: 'expired'; detail: string }
  | { kind: 'indeterminate'; detail: string };

/** Internal: the result of the full send-and-confirm-with-retries routine. */
interface SendResult {
  status: TransferStatus;
  signature?: string;
  attempts: number;
  error?: string;
}

/**
 * Orchestrates a bulk distribution: one transfer per transaction, confirmed
 * before the next, with RPC retry/failover (via {@link ConnectionManager}) and
 * transaction-level retries on a fresh blockhash.
 *
 * Safety properties:
 *  - Nothing is broadcast until a balance preflight confirms the treasury can
 *    cover the entire run (amount + estimated fees, plus rent for SPL ATAs).
 *  - A transfer is only retried once its prior transaction's blockhash has
 *    provably expired, so an in-flight transaction can never be duplicated.
 *  - `transferChecked` (with mint decimals) is used for SPL transfers, and ATA
 *    creation is idempotent, making re-runs of failed recipients safe.
 */
export class Distributor {
  private readonly cm: ConnectionManager;
  private readonly logger: Logger;
  private readonly maxRetries: number;
  private readonly pollIntervalMs: number;
  private readonly rebroadcastIntervalMs: number;
  private readonly maxConfirmWaitMs: number;
  private readonly preflightSimulate: boolean;
  private readonly preflightBalanceCheck: boolean;
  private readonly stopOnError: boolean;
  private readonly dryRun: boolean;
  private readonly compute: ComputeBudgetOptions;
  private readonly delayBetweenTransfersMs: number;
  private readonly allowSelfTransfer: boolean;
  private readonly allowOwnerOffCurve: boolean;
  private readonly commitment: Commitment;

  constructor(options: DistributorOptions) {
    this.cm = options.connectionManager;
    this.logger = options.logger ?? rootLogger.child('distributor');
    this.maxRetries = options.maxRetries ?? 3;
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
    this.rebroadcastIntervalMs = options.rebroadcastIntervalMs ?? 4_000;
    this.maxConfirmWaitMs = options.maxConfirmWaitMs ?? 90_000;
    this.preflightSimulate = options.preflightSimulate ?? true;
    this.preflightBalanceCheck = options.preflightBalanceCheck ?? true;
    this.stopOnError = options.stopOnError ?? false;
    this.dryRun = options.dryRun ?? false;
    this.compute = {
      computeUnitLimit: options.computeUnitLimit,
      computeUnitPriceMicroLamports: options.computeUnitPriceMicroLamports,
    };
    this.delayBetweenTransfersMs = options.delayBetweenTransfersMs ?? 0;
    this.allowSelfTransfer = options.allowSelfTransfer ?? false;
    this.allowOwnerOffCurve = options.allowOwnerOffCurve ?? false;
    this.commitment = this.cm.defaultCommitment;
  }

  // --- Public API ------------------------------------------------------------

  /**
   * Distributes native SOL from `treasury` to each recipient. Amounts are in
   * lamports.
   */
  async distributeSol(
    treasury: Keypair,
    recipients: Recipient[],
  ): Promise<DistributionSummary> {
    this.assertNonEmpty(recipients);
    const startedAt = new Date().toISOString();
    const treasuryKey = treasury.publicKey;

    const totalRequested = sumRecipientAmounts(recipients);
    this.logger.info('Starting SOL distribution', {
      treasury: treasuryKey.toBase58(),
      recipients: recipients.length,
      totalLamports: totalRequested.toString(),
      dryRun: this.dryRun,
    });

    if (this.preflightBalanceCheck) {
      const feeReserve = this.estimateFeePerTx() * BigInt(recipients.length);
      await this.assertNativeBalance(
        treasuryKey,
        totalRequested + feeReserve,
        'SOL transfers + estimated fees',
      );
    }

    const records = await this.runLoop(treasury, recipients, (recipient) => {
      if (this.isSelfTransfer(treasuryKey, recipient.address)) {
        return { skip: 'self-transfer (treasury == recipient)' };
      }
      return {
        build: () => [
          buildSolTransferInstruction(treasuryKey, recipient.address, recipient.amount),
        ],
      };
    });

    return this.summarize(
      AssetKind.Sol,
      undefined,
      treasuryKey,
      recipients,
      records,
      startedAt,
    );
  }

  /**
   * Distributes an SPL token from `treasury` to each recipient. Amounts are in
   * the mint's base units. Destination associated-token accounts are created
   * (idempotently, funded by the treasury) when missing.
   */
  async distributeSplToken(
    treasury: Keypair,
    mint: PublicKey,
    recipients: Recipient[],
    options: SplDistributionOptions = {},
  ): Promise<DistributionSummary> {
    this.assertNonEmpty(recipients);
    const startedAt = new Date().toISOString();
    const treasuryKey = treasury.publicKey;
    const tokenProgramId = options.tokenProgramId ?? TOKEN_PROGRAM_ID;

    // 1. Mint decimals (required for transferChecked).
    const decimals = await this.fetchMintDecimals(mint, tokenProgramId);

    // 2. Resolve treasury's source token account + balance.
    const sourceTokenAccount = deriveAssociatedTokenAccount(
      mint,
      treasuryKey,
      tokenProgramId,
    );
    const sourceAmount = await this.fetchTokenBalance(sourceTokenAccount, tokenProgramId);

    // 3. Derive destination ATAs and check which already exist.
    const destinationTokenAccounts = recipients.map((r) =>
      deriveAssociatedTokenAccount(
        mint,
        r.address,
        tokenProgramId,
        this.allowOwnerOffCurve,
      ),
    );
    const destinationExists = await this.accountsExist(destinationTokenAccounts);
    const missingAtaCount = destinationExists.filter((exists) => !exists).length;

    const totalRequested = sumRecipientAmounts(recipients);
    this.logger.info('Starting SPL token distribution', {
      treasury: treasuryKey.toBase58(),
      mint: mint.toBase58(),
      decimals,
      recipients: recipients.length,
      totalBaseUnits: totalRequested.toString(),
      ataToCreate: missingAtaCount,
      dryRun: this.dryRun,
    });

    // 4. Preflight: token balance covers the transfers, and the treasury holds
    //    enough SOL for fees + rent on the ATAs we must create.
    if (this.preflightBalanceCheck) {
      if (sourceAmount < totalRequested) {
        this.failPreflight(
          `treasury token balance ${sourceAmount.toString()} < required ${totalRequested.toString()} base units`,
        );
      }
      const rentPerAta = BigInt(
        await this.cm.execute('getMinimumBalanceForRentExemption', (c) =>
          c.getMinimumBalanceForRentExemption(ACCOUNT_SIZE),
        ),
      );
      const solNeeded =
        this.estimateFeePerTx() * BigInt(recipients.length) +
        rentPerAta * BigInt(missingAtaCount);
      await this.assertNativeBalance(
        treasuryKey,
        solNeeded,
        'transaction fees + associated-token-account rent',
      );
    }

    const records = await this.runLoop(treasury, recipients, (recipient, index) => {
      if (this.isSelfTransfer(treasuryKey, recipient.address)) {
        return { skip: 'self-transfer (treasury == recipient)' };
      }
      const destinationTokenAccount = destinationTokenAccounts[index];
      if (!destinationTokenAccount) {
        return { skip: 'internal: missing derived destination account' };
      }
      const createDestination = destinationExists[index] === false;
      return {
        createdDestinationAccount: createDestination,
        build: () =>
          buildSplTransferInstructions({
            treasury: treasuryKey,
            mint,
            decimals,
            sourceTokenAccount,
            destinationOwner: recipient.address,
            destinationTokenAccount,
            amount: recipient.amount,
            createDestination,
            tokenProgramId,
          }),
      };
    });

    return this.summarize(
      AssetKind.SplToken,
      mint,
      treasuryKey,
      recipients,
      records,
      startedAt,
    );
  }

  // --- Core loop -------------------------------------------------------------

  /**
   * Iterates recipients sequentially, delegating per-recipient instruction
   * construction to `plan`. Honors skip directives, `stopOnError`, and the
   * inter-transfer delay. Returns one {@link TransferRecord} per recipient.
   */
  private async runLoop(
    treasury: Keypair,
    recipients: Recipient[],
    plan: (
      recipient: Recipient,
      index: number,
    ) =>
      | { skip: string }
      | { build: () => TransactionInstruction[]; createdDestinationAccount?: boolean },
  ): Promise<TransferRecord[]> {
    const records: TransferRecord[] = [];
    let aborted = false;

    for (let index = 0; index < recipients.length; index++) {
      const recipient = recipients[index];
      if (!recipient) {
        continue;
      }
      const base: TransferRecord = {
        index,
        address: recipient.address.toBase58(),
        amount: recipient.amount,
        ...(recipient.label !== undefined ? { label: recipient.label } : {}),
        status: TransferStatus.Failed,
        attempts: 0,
      };

      if (aborted) {
        records.push({
          ...base,
          status: TransferStatus.Skipped,
          error: 'aborted: a previous transfer failed and stopOnError is set',
        });
        continue;
      }

      const directive = plan(recipient, index);
      if ('skip' in directive) {
        this.logger.warn('Skipping recipient', {
          index,
          address: base.address,
          reason: directive.skip,
        });
        records.push({ ...base, status: TransferStatus.Skipped, error: directive.skip });
        continue;
      }

      const result = await this.sendAndConfirm(
        treasury,
        directive.build,
        base.address,
        index,
      );
      const record: TransferRecord = {
        ...base,
        status: result.status,
        attempts: result.attempts,
        ...(result.signature !== undefined ? { signature: result.signature } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
        ...(directive.createdDestinationAccount !== undefined
          ? { createdDestinationAccount: directive.createdDestinationAccount }
          : {}),
      };
      records.push(record);

      if (
        this.stopOnError &&
        (result.status === TransferStatus.Failed)
      ) {
        this.logger.error('Stopping distribution after a failed transfer', {
          index,
          address: base.address,
          error: result.error,
        });
        aborted = true;
      }

      if (this.delayBetweenTransfersMs > 0 && index < recipients.length - 1) {
        await sleep(this.delayBetweenTransfersMs);
      }
    }

    return records;
  }

  /**
   * Builds, signs, (optionally) simulates, broadcasts, and confirms a single
   * transfer, retrying on a fresh blockhash only after the previous attempt's
   * blockhash has expired. `buildInstructions` must be deterministic for the
   * recipient; only the blockhash changes between attempts.
   */
  private async sendAndConfirm(
    treasury: Keypair,
    buildInstructions: () => TransactionInstruction[],
    address: string,
    index: number,
  ): Promise<SendResult> {
    let lastError: string | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const attempts = attempt + 1;

      // 1. Fresh blockhash per attempt.
      let blockhash: string;
      let lastValidBlockHeight: number;
      try {
        const latest = await this.cm.getLatestBlockhash();
        blockhash = latest.blockhash;
        lastValidBlockHeight = latest.lastValidBlockHeight;
      } catch (err) {
        lastError = `blockhash fetch failed: ${toError(err).message}`;
        this.logger.warn(lastError, { index, attempt });
        await sleep(backoffDelay(attempt + 1, 250, 2_000));
        continue;
      }

      // 2. Build + sign. Build errors are deterministic — do not retry.
      let transaction: VersionedTransaction;
      let signature: string;
      try {
        transaction = buildSignedTransferTransaction(
          treasury,
          buildInstructions(),
          blockhash,
          this.compute,
        );
        signature = getTransactionSignature(transaction);
      } catch (err) {
        // Build/sign errors (e.g. transaction too large) are deterministic;
        // retrying with a new blockhash would fail identically.
        return {
          status: TransferStatus.Failed,
          attempts,
          error: toError(err).message,
        };
      }

      // 3. Optional preflight simulation (avoids broadcasting a doomed tx).
      if (this.preflightSimulate) {
        try {
          const sim = await this.cm.simulateTransaction(transaction);
          if (sim.value.err) {
            const detail = `preflight simulation failed: ${JSON.stringify(sim.value.err)}`;
            this.logger.warn(detail, {
              index,
              address,
              logsTail: sim.value.logs?.slice(-5),
            });
            return { status: TransferStatus.Failed, signature, attempts, error: detail };
          }
        } catch (err) {
          this.logger.warn('Preflight simulation unavailable; proceeding', {
            index,
            error: toError(err).message,
          });
        }
      }

      // 4. Dry run stops before broadcasting.
      if (this.dryRun) {
        this.logger.info('Dry run: transfer built (not broadcast)', {
          index,
          address,
          signature,
        });
        return { status: TransferStatus.DryRun, signature, attempts };
      }

      // 5. Broadcast + confirm.
      const raw = transaction.serialize();
      const outcome = await this.broadcastAndAwait(signature, raw, lastValidBlockHeight);

      if (outcome.kind === 'confirmed') {
        this.logger.info('Transfer confirmed', {
          index,
          address,
          signature,
          slot: outcome.slot,
        });
        return { status: TransferStatus.Confirmed, signature, attempts };
      }
      if (outcome.kind === 'tx_error') {
        // Deterministic on-chain failure; rebuilding would fail identically.
        return { status: TransferStatus.Failed, signature, attempts, error: outcome.detail };
      }
      if (outcome.kind === 'indeterminate') {
        // The tx may still be live; retrying could double-send. Stop here.
        return { status: TransferStatus.Failed, signature, attempts, error: outcome.detail };
      }

      // outcome.kind === 'expired' — safe to retry with a new blockhash.
      lastError = outcome.detail;
      this.logger.warn('Transfer not confirmed before blockhash expiry; retrying', {
        index,
        address,
        attempt,
        detail: outcome.detail,
      });
    }

    return {
      status: TransferStatus.Failed,
      attempts: this.maxRetries + 1,
      error: lastError ?? 'exhausted retries without confirmation',
    };
  }

  /**
   * Rebroadcasts the (already-signed) transaction on a timer while polling its
   * on-chain status. Rebroadcasting is idempotent — the same signature lands at
   * most once — so it is safe to resend to fight propagation drops.
   *
   * Resolves to:
   *  - `confirmed`     once the signature reaches the target commitment,
   *  - `tx_error`      if the transaction is recorded with an error,
   *  - `expired`       once the blockhash can no longer produce a landing,
   *  - `indeterminate` if the safety cap elapses without a determination.
   */
  private async broadcastAndAwait(
    signature: string,
    raw: Uint8Array,
    lastValidBlockHeight: number,
  ): Promise<ConfirmOutcome> {
    const start = Date.now();
    let nextRebroadcastAt = 0;

    for (;;) {
      if (Date.now() >= nextRebroadcastAt) {
        try {
          await this.cm.execute('sendRawTransaction', (c) =>
            c.sendRawTransaction(raw, { skipPreflight: true, maxRetries: 0 }),
          );
        } catch (err) {
          // Send failures are non-authoritative (status polling decides fate).
          this.logger.debug('Rebroadcast failed; continuing to poll', {
            signature,
            error: toError(err).message,
          });
        }
        nextRebroadcastAt = Date.now() + this.rebroadcastIntervalMs;
      }

      // (a) Authoritative on-chain status.
      try {
        const statuses = await this.cm.getSignatureStatuses([signature]);
        const status = statuses.value[0];
        if (status) {
          if (status.err) {
            return {
              kind: 'tx_error',
              detail: `transaction failed on-chain: ${JSON.stringify(status.err)}`,
            };
          }
          const confirmation = status.confirmationStatus;
          if (confirmation === 'confirmed' || confirmation === 'finalized') {
            return { kind: 'confirmed', slot: status.slot };
          }
        }
      } catch (err) {
        this.logger.debug('Signature status check failed', {
          error: toError(err).message,
        });
      }

      // (b) Blockhash expiry — the tx can never land now, so retry is safe.
      try {
        const blockHeight = await this.cm.getBlockHeight();
        if (blockHeight > lastValidBlockHeight) {
          return {
            kind: 'expired',
            detail: `blockhash expired (height ${blockHeight} > lastValidBlockHeight ${lastValidBlockHeight})`,
          };
        }
      } catch (err) {
        this.logger.debug('Block height check failed', {
          error: toError(err).message,
        });
      }

      // (c) Safety cap: never hang; never auto-retry an undetermined tx.
      if (Date.now() - start > this.maxConfirmWaitMs) {
        return {
          kind: 'indeterminate',
          detail:
            `confirmation undetermined after ${this.maxConfirmWaitMs}ms; ` +
            'not retrying to avoid a double-send (verify the signature manually)',
        };
      }

      await sleep(this.pollIntervalMs);
    }
  }

  // --- Helpers ---------------------------------------------------------------

  private assertNonEmpty(recipients: Recipient[]): void {
    if (!recipients || recipients.length === 0) {
      throw new DistributionInputError('recipients list is empty');
    }
  }

  private isSelfTransfer(treasury: PublicKey, recipient: PublicKey): boolean {
    return !this.allowSelfTransfer && treasury.equals(recipient);
  }

  /** Estimated worst-case fee for one transfer transaction, in lamports. */
  private estimateFeePerTx(): bigint {
    const price = this.compute.computeUnitPriceMicroLamports ?? 0;
    if (price <= 0) {
      return BASE_SIGNATURE_FEE_LAMPORTS;
    }
    const units = this.compute.computeUnitLimit ?? DEFAULT_CU_FOR_FEE_ESTIMATE;
    const priority = BigInt(Math.ceil((price * units) / 1_000_000));
    return BASE_SIGNATURE_FEE_LAMPORTS + priority;
  }

  private async assertNativeBalance(
    treasury: PublicKey,
    requiredLamports: bigint,
    purpose: string,
  ): Promise<void> {
    const balance = BigInt(
      await this.cm.execute('getBalance', (c) =>
        c.getBalance(treasury, this.commitment),
      ),
    );
    if (balance < requiredLamports) {
      this.failPreflight(
        `treasury SOL balance ${balance.toString()} lamports < required ` +
          `${requiredLamports.toString()} lamports for ${purpose}`,
      );
    }
  }

  /** Throws in execute mode; warns and continues in dry-run mode. */
  private failPreflight(message: string): void {
    if (this.dryRun) {
      this.logger.warn(`Preflight (dry run, continuing): ${message}`);
      return;
    }
    throw new InsufficientFundsError(message);
  }

  private async fetchMintDecimals(
    mint: PublicKey,
    tokenProgramId: PublicKey,
  ): Promise<number> {
    try {
      const info = await this.cm.execute('getMint', (c) =>
        getMint(c, mint, this.commitment, tokenProgramId),
      );
      return info.decimals;
    } catch (err) {
      throw new DistributionInputError(
        `failed to load mint ${mint.toBase58()}: ${toError(err).message}`,
      );
    }
  }

  /** Reads the treasury's token balance; 0 (with a warning) on a dry run if missing. */
  private async fetchTokenBalance(
    tokenAccount: PublicKey,
    tokenProgramId: PublicKey,
  ): Promise<bigint> {
    try {
      const account = await this.cm.execute('getTokenAccount', (c) =>
        getAccount(c, tokenAccount, this.commitment, tokenProgramId),
      );
      return account.amount;
    } catch (err) {
      if (err instanceof TokenAccountNotFoundError) {
        this.failPreflight(
          `treasury has no token account (${tokenAccount.toBase58()}) for this mint`,
        );
        return 0n;
      }
      throw err;
    }
  }

  /** Batched existence check, returning a boolean per input address (in order). */
  private async accountsExist(addresses: PublicKey[]): Promise<boolean[]> {
    const exists: boolean[] = [];
    for (let i = 0; i < addresses.length; i += ACCOUNT_LOOKUP_CHUNK) {
      const chunk = addresses.slice(i, i + ACCOUNT_LOOKUP_CHUNK);
      const infos = await this.cm.execute('getMultipleAccountsInfo', (c) =>
        c.getMultipleAccountsInfo(chunk, this.commitment),
      );
      for (let j = 0; j < chunk.length; j++) {
        const info = infos[j] as AccountInfo<Buffer> | null | undefined;
        exists.push(info !== null && info !== undefined);
      }
    }
    return exists;
  }

  private summarize(
    asset: AssetKind,
    mint: PublicKey | undefined,
    treasury: PublicKey,
    recipients: Recipient[],
    records: TransferRecord[],
    startedAt: string,
  ): DistributionSummary {
    let confirmed = 0;
    let failed = 0;
    let skipped = 0;
    let dryRunCount = 0;
    let totalConfirmedAmount = 0n;

    for (const record of records) {
      switch (record.status) {
        case TransferStatus.Confirmed:
          confirmed++;
          totalConfirmedAmount += record.amount;
          break;
        case TransferStatus.Failed:
          failed++;
          break;
        case TransferStatus.Skipped:
          skipped++;
          break;
        case TransferStatus.DryRun:
          dryRunCount++;
          break;
      }
    }

    const summary: DistributionSummary = {
      asset,
      ...(mint ? { mint: mint.toBase58() } : {}),
      treasury: treasury.toBase58(),
      dryRun: this.dryRun,
      totalRecipients: recipients.length,
      confirmed,
      failed,
      skipped,
      dryRunCount,
      totalConfirmedAmount,
      totalRequestedAmount: sumRecipientAmounts(recipients),
      records,
      startedAt,
      finishedAt: new Date().toISOString(),
    };

    this.logger.info('Distribution finished', {
      asset,
      confirmed,
      failed,
      skipped,
      dryRun: dryRunCount,
      totalConfirmed: totalConfirmedAmount.toString(),
    });
    return summary;
  }
}
