import { Commitment, Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import {
  getAccount,
  getAssociatedTokenAddressSync,
  NATIVE_MINT,
  TOKEN_PROGRAM_ID,
  TokenAccountNotFoundError,
} from '@solana/spl-token';

import { Logger, rootLogger } from '../logger';
import { ConnectionManager } from '../rpc/connectionManager';
import { getTransactionSignature } from '../tx/transactionBuilder';
import { backoffDelay, sleep, toError } from '../util';
import { JupiterApiError, JupiterClient, NoRouteError } from './jupiterClient';
import {
  JupiterQuote,
  SliceQuoteSnapshot,
  SliceRecord,
  SliceStatus,
  SwapMode,
  TwapOrder,
  TwapSlicePlan,
  TwapStopReason,
  TwapSummary,
} from './types';

/** Base per-signature transaction fee in lamports (the swap has one signer). */
const BASE_SIGNATURE_FEE_LAMPORTS = 5_000n;
/**
 * Fallback per-slice priority-fee reserve (lamports) used by the balance
 * preflight when Jupiter sets the priority fee dynamically ("auto") and we
 * therefore cannot know it ahead of time. ~0.0002 SOL per slice is a generous
 * upper bound for typical swaps.
 */
const DEFAULT_PRIORITY_FEE_RESERVE_LAMPORTS = 200_000n;
/**
 * Extra native-SOL headroom (lamports) reserved when the INPUT token is native
 * SOL, to cover the temporary wrapped-SOL account rent (~0.00204 SOL, refunded
 * on unwrap) plus a safety margin. ~0.01 SOL.
 */
const NATIVE_INPUT_RENT_BUFFER_LAMPORTS = 10_000_000n;

/** Raised before any swap is sent when the wallet cannot cover the run. */
export class InsufficientFundsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InsufficientFundsError';
  }
}

/** Raised when TWAP execution inputs are structurally invalid. */
export class TwapInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TwapInputError';
  }
}

export interface TwapExecutorOptions {
  connectionManager: ConnectionManager;
  jupiterClient: JupiterClient;
  /** The wallet that signs and funds every slice. Bears a secret key; never logged. */
  wallet: Keypair;
  logger?: Logger;

  // --- Pricing / routing -----------------------------------------------------
  /** Allowed slippage per slice, in basis points (1 bps = 0.01%). Default 50. */
  slippageBps?: number;
  /**
   * Per-slice price-impact ceiling, as a fraction (0.01 == 1%). A slice whose
   * quoted price impact exceeds this is treated as a guard breach (it is not
   * sent). Set to a non-finite value (e.g. Infinity) to disable. Default 0.01.
   */
  maxPriceImpactPct?: number;
  /**
   * Optional hard limit price as a raw base-unit ratio (output base units per
   * ONE input base unit). A slice that would execute below this is a guard
   * breach. Decimal-dependent; leave undefined to rely on slippage + impact.
   */
  minOutPerInBaseUnits?: number;
  /**
   * When a guard (price impact / limit price) trips, abort the whole run
   * (true) or skip just that slice and continue (false). Default true — a
   * tripped guard usually means liquidity has moved against the order.
   */
  haltOnGuardBreach?: boolean;
  /** Prefer liquid intermediate tokens in routing. Default true. */
  restrictIntermediateTokens?: boolean;
  /** Force single-hop routes. Default false. */
  onlyDirectRoutes?: boolean;
  /** Cap accounts referenced by a route (keeps the tx under the size limit). */
  maxAccounts?: number;
  /** Restrict routing to these DEX labels. */
  dexes?: string[];
  /** Exclude these DEX labels from routing. */
  excludeDexes?: string[];
  /** Optional integrator platform fee, in basis points. */
  platformFeeBps?: number;

  // --- Transaction landing ---------------------------------------------------
  /** Wrap/unwrap SOL automatically around the swap. Default true. */
  wrapAndUnwrapSol?: boolean;
  /** Let Jupiter size the compute-unit limit via simulation. Default true. */
  dynamicComputeUnitLimit?: boolean;
  /** Priority-fee policy passed to Jupiter: a lamport integer or "auto". Default "auto". */
  priorityFeeLamports?: number | 'auto';

  // --- Reliability -----------------------------------------------------------
  /** Send attempts per slice after the first; each re-quotes. Default 3. */
  maxRetriesPerSlice?: number;
  /** Abort the run after this many consecutive failed slices. Default 3. */
  maxConsecutiveFailures?: number;
  /** Confirmation poll cadence (ms). Default 2000. */
  pollIntervalMs?: number;
  /** Rebroadcast cadence while confirming (ms). Default 4000. */
  rebroadcastIntervalMs?: number;
  /**
   * Hard cap (ms) for awaiting one slice. Keep above a blockhash lifetime
   * (~60-90s) so expiry — the safe retry point — is observed first. Default 90000.
   */
  maxConfirmWaitMs?: number;

  // --- Safety ----------------------------------------------------------------
  /** Simulate each slice before broadcasting. Default true. */
  preflightSimulate?: boolean;
  /** Verify the wallet can cover the whole order before sending. Default true. */
  preflightBalanceCheck?: boolean;
  /** Build (and optionally simulate) but never broadcast. Default false. */
  dryRun?: boolean;
}

/** Internal: the resolved fate of one broadcast slice transaction. */
type ConfirmOutcome =
  | { kind: 'confirmed'; slot?: number }
  | { kind: 'tx_error'; detail: string }
  | { kind: 'expired'; detail: string }
  | { kind: 'indeterminate'; detail: string };

/** Internal: outcome of executing one slice (drives the run loop's decisions). */
interface SliceOutcome {
  record: SliceRecord;
  /** True when a price-impact / limit-price guard tripped on this slice. */
  guardBreached: boolean;
}

/**
 * Executes a TWAP (Time-Weighted Average Price) order: a pre-computed plan of
 * slices is run across a time horizon, each slice swapped through Jupiter, with
 * the parent order spread over time to limit market impact.
 *
 * Design mirrors the project's {@link Distributor}: one transaction per slice,
 * confirmed before the schedule advances, with RPC retry/failover via
 * {@link ConnectionManager} and transaction-level retries on a fresh quote +
 * blockhash. Safety properties:
 *
 *  - Slice timing is anchored to wall-clock offsets from run start, so a slow
 *    confirmation cannot compound delay across the whole schedule.
 *  - Every slice is re-quoted immediately before sending, so routing and price
 *    always reflect current liquidity (and slippage is re-derived per attempt).
 *  - A slice is only retried once its prior transaction's blockhash has
 *    provably expired, so an in-flight swap can never be duplicated.
 *  - Price-impact and optional limit-price guards stop the order from executing
 *    into adverse conditions.
 *  - Nothing is broadcast until a balance preflight confirms the wallet can
 *    cover the order (plus estimated fees).
 */
export class TwapExecutor {
  private readonly cm: ConnectionManager;
  private readonly jupiter: JupiterClient;
  private readonly wallet: Keypair;
  private readonly logger: Logger;
  private readonly slippageBps: number;
  private readonly maxPriceImpactPct: number;
  private readonly minOutPerInBaseUnits?: number;
  private readonly haltOnGuardBreach: boolean;
  private readonly restrictIntermediateTokens: boolean;
  private readonly onlyDirectRoutes: boolean;
  private readonly maxAccounts?: number;
  private readonly dexes?: string[];
  private readonly excludeDexes?: string[];
  private readonly platformFeeBps?: number;
  private readonly wrapAndUnwrapSol: boolean;
  private readonly dynamicComputeUnitLimit: boolean;
  private readonly priorityFeeLamports: number | 'auto';
  private readonly maxRetriesPerSlice: number;
  private readonly maxConsecutiveFailures: number;
  private readonly pollIntervalMs: number;
  private readonly rebroadcastIntervalMs: number;
  private readonly maxConfirmWaitMs: number;
  private readonly preflightSimulate: boolean;
  private readonly preflightBalanceCheck: boolean;
  private readonly dryRun: boolean;
  private readonly commitment: Commitment;

  constructor(options: TwapExecutorOptions) {
    this.cm = options.connectionManager;
    this.jupiter = options.jupiterClient;
    this.wallet = options.wallet;
    this.logger = options.logger ?? rootLogger.child('twap');
    this.slippageBps = options.slippageBps ?? 50;
    this.maxPriceImpactPct = options.maxPriceImpactPct ?? 0.01;
    if (
      options.minOutPerInBaseUnits !== undefined &&
      Number.isFinite(options.minOutPerInBaseUnits)
    ) {
      this.minOutPerInBaseUnits = options.minOutPerInBaseUnits;
    }
    this.haltOnGuardBreach = options.haltOnGuardBreach ?? true;
    this.restrictIntermediateTokens = options.restrictIntermediateTokens ?? true;
    this.onlyDirectRoutes = options.onlyDirectRoutes ?? false;
    if (options.maxAccounts && options.maxAccounts > 0) {
      this.maxAccounts = options.maxAccounts;
    }
    if (options.dexes && options.dexes.length > 0) {
      this.dexes = options.dexes;
    }
    if (options.excludeDexes && options.excludeDexes.length > 0) {
      this.excludeDexes = options.excludeDexes;
    }
    if (options.platformFeeBps && options.platformFeeBps > 0) {
      this.platformFeeBps = options.platformFeeBps;
    }
    this.wrapAndUnwrapSol = options.wrapAndUnwrapSol ?? true;
    this.dynamicComputeUnitLimit = options.dynamicComputeUnitLimit ?? true;
    this.priorityFeeLamports = options.priorityFeeLamports ?? 'auto';
    this.maxRetriesPerSlice = options.maxRetriesPerSlice ?? 3;
    this.maxConsecutiveFailures = options.maxConsecutiveFailures ?? 3;
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
    this.rebroadcastIntervalMs = options.rebroadcastIntervalMs ?? 4_000;
    this.maxConfirmWaitMs = options.maxConfirmWaitMs ?? 90_000;
    this.preflightSimulate = options.preflightSimulate ?? true;
    this.preflightBalanceCheck = options.preflightBalanceCheck ?? true;
    this.dryRun = options.dryRun ?? false;
    this.commitment = this.cm.defaultCommitment;
  }

  // --- Public API ------------------------------------------------------------

  /**
   * Executes `order` according to `plan` (typically produced by `planSlices`).
   * Resolves with a {@link TwapSummary} describing every slice's outcome. Never
   * rejects for per-slice failures; only structural/preflight problems throw.
   */
  async execute(order: TwapOrder, plan: TwapSlicePlan[]): Promise<TwapSummary> {
    if (!plan || plan.length === 0) {
      throw new TwapInputError('TWAP plan is empty; nothing to execute');
    }

    const planTotal = plan.reduce((sum, slice) => sum + slice.amount, 0n);
    if (planTotal !== order.totalAmount) {
      // Not fatal, but a strong signal the plan and order are out of sync.
      this.logger.warn('Plan total does not match order total', {
        planTotal: planTotal.toString(),
        orderTotal: order.totalAmount.toString(),
      });
    }

    const startedAt = new Date().toISOString();
    const walletKey = this.wallet.publicKey;
    const horizonMs = plan[plan.length - 1]?.scheduledOffsetMs ?? 0;

    this.logger.info('Starting TWAP execution', {
      wallet: walletKey.toBase58(),
      inputMint: order.inputMint.toBase58(),
      outputMint: order.outputMint.toBase58(),
      swapMode: order.swapMode,
      totalAmount: order.totalAmount.toString(),
      slices: plan.length,
      horizonMs,
      slippageBps: this.slippageBps,
      maxPriceImpactPct: this.maxPriceImpactPct,
      dryRun: this.dryRun,
    });

    if (this.preflightBalanceCheck) {
      await this.preflightBalance(order, plan.length);
    }

    const records: SliceRecord[] = [];
    let stopReason = TwapStopReason.Completed;
    let stopDetail: string | undefined;
    let consecutiveFailures = 0;
    let aborted = false;

    const runStart = Date.now();

    for (let i = 0; i < plan.length; i++) {
      const slice = plan[i];
      if (!slice) {
        continue;
      }

      if (aborted) {
        records.push({
          index: slice.index,
          amount: slice.amount,
          status: SliceStatus.Skipped,
          attempts: 0,
          error: stopDetail ?? 'aborted: run stopped before this slice',
        });
        continue;
      }

      // Anchor each slice to its wall-clock offset from run start. If a prior
      // slice ran long, the wait may be zero (we never schedule into the past).
      const targetTime = runStart + slice.scheduledOffsetMs;
      const waitMs = targetTime - Date.now();
      if (waitMs > 0) {
        this.logger.debug('Waiting for next slice window', {
          index: slice.index,
          waitMs,
          scheduledOffsetMs: slice.scheduledOffsetMs,
        });
        await sleep(waitMs);
      }

      const outcome = await this.executeSlice(order, slice);
      records.push(outcome.record);

      // Decide whether to keep going.
      if (outcome.guardBreached && this.haltOnGuardBreach) {
        stopReason = TwapStopReason.Aborted;
        stopDetail = outcome.record.error ?? 'guard breach';
        aborted = true;
        this.logger.warn('Aborting TWAP run after guard breach', {
          index: slice.index,
          detail: stopDetail,
        });
        continue;
      }

      if (outcome.record.status === SliceStatus.Failed) {
        consecutiveFailures++;
        if (consecutiveFailures >= this.maxConsecutiveFailures) {
          stopReason = TwapStopReason.Aborted;
          stopDetail =
            `aborted after ${consecutiveFailures} consecutive slice failures ` +
            `(last: ${outcome.record.error ?? 'unknown'})`;
          aborted = true;
          this.logger.error('Aborting TWAP run after consecutive failures', {
            consecutiveFailures,
            detail: stopDetail,
          });
        }
      } else {
        // Confirmed, dry-run, or a tolerated skip resets the failure streak.
        consecutiveFailures = 0;
      }
    }

    return this.summarize(
      order,
      walletKey,
      records,
      stopReason,
      stopDetail,
      startedAt,
    );
  }

  // --- Slice execution -------------------------------------------------------

  /**
   * Quotes, builds, signs, (optionally) simulates, broadcasts, and confirms a
   * single slice. Re-quotes on every attempt so price/route/slippage stay
   * current, and only retries after the prior attempt's blockhash has expired.
   */
  private async executeSlice(
    order: TwapOrder,
    slice: TwapSlicePlan,
  ): Promise<SliceOutcome> {
    const startedAt = new Date().toISOString();
    const base: SliceRecord = {
      index: slice.index,
      amount: slice.amount,
      status: SliceStatus.Failed,
      attempts: 0,
      startedAt,
    };
    let lastError: string | undefined;

    for (let attempt = 0; attempt <= this.maxRetriesPerSlice; attempt++) {
      const attempts = attempt + 1;

      // 1. Fresh quote every attempt (price and routing move constantly).
      let quote: JupiterQuote;
      try {
        quote = await this.jupiter.getQuote({
          inputMint: order.inputMint,
          outputMint: order.outputMint,
          amount: slice.amount,
          slippageBps: this.slippageBps,
          swapMode: order.swapMode,
          restrictIntermediateTokens: this.restrictIntermediateTokens,
          onlyDirectRoutes: this.onlyDirectRoutes,
          ...(this.maxAccounts !== undefined ? { maxAccounts: this.maxAccounts } : {}),
          ...(this.dexes !== undefined ? { dexes: this.dexes } : {}),
          ...(this.excludeDexes !== undefined ? { excludeDexes: this.excludeDexes } : {}),
          ...(this.platformFeeBps !== undefined
            ? { platformFeeBps: this.platformFeeBps }
            : {}),
        });
      } catch (err) {
        if (err instanceof NoRouteError) {
          // Deterministic for this size right now; don't burn retries.
          return {
            record: { ...base, attempts, error: `no route: ${err.message}` },
            guardBreached: false,
          };
        }
        lastError = `quote failed: ${toError(err).message}`;
        if (attempt < this.maxRetriesPerSlice) {
          this.logger.warn('Quote failed; retrying slice', {
            index: slice.index,
            attempt,
            error: lastError,
          });
          await sleep(backoffDelay(attempt + 1, 300, 3_000));
          continue;
        }
        return { record: { ...base, attempts, error: lastError }, guardBreached: false };
      }

      const inAmount = safeBigInt(quote.inAmount);
      const outAmount = safeBigInt(quote.outAmount);
      const minOutAmount = safeBigInt(quote.otherAmountThreshold);
      const priceImpactPct = Number.parseFloat(quote.priceImpactPct);
      const snapshot: SliceQuoteSnapshot = {
        inAmount: quote.inAmount,
        outAmount: quote.outAmount,
        otherAmountThreshold: quote.otherAmountThreshold,
        priceImpactPct: quote.priceImpactPct,
        slippageBps: quote.slippageBps,
      };
      const quoted: SliceRecord = {
        ...base,
        attempts,
        inAmount,
        outAmount,
        minOutAmount,
        ...(Number.isFinite(priceImpactPct) ? { priceImpactPct } : {}),
        quote: snapshot,
      };

      // 2. Guards — never send into adverse conditions.
      const guard = this.checkGuards(priceImpactPct, inAmount, outAmount, order.swapMode);
      if (guard) {
        this.logger.warn('Slice guard tripped', { index: slice.index, reason: guard });
        return {
          record: { ...quoted, status: SliceStatus.Skipped, error: guard },
          guardBreached: true,
        };
      }

      // 3. Build the swap transaction (Jupiter embeds a recent blockhash).
      let built;
      try {
        built = await this.jupiter.buildSwapTransaction({
          quote,
          userPublicKey: this.wallet.publicKey,
          wrapAndUnwrapSol: this.wrapAndUnwrapSol,
          dynamicComputeUnitLimit: this.dynamicComputeUnitLimit,
          dynamicSlippage: true,
          prioritizationFeeLamports: this.priorityFeeLamports,
        });
      } catch (err) {
        // Build failures are often stale-route/slippage related — re-quoting
        // on the next attempt frequently resolves them.
        lastError = `swap build failed: ${toError(err).message}`;
        if (attempt < this.maxRetriesPerSlice) {
          this.logger.warn('Swap build failed; retrying slice', {
            index: slice.index,
            attempt,
            error: lastError,
          });
          await sleep(backoffDelay(attempt + 1, 300, 3_000));
          continue;
        }
        return { record: { ...quoted, error: lastError }, guardBreached: false };
      }

      // 4. Sign with the wallet (the only required signer for a Jupiter swap).
      let signature: string;
      try {
        built.transaction.sign([this.wallet]);
        signature = getTransactionSignature(built.transaction);
      } catch (err) {
        // Deterministic — signing won't succeed on retry.
        return {
          record: { ...quoted, error: `signing failed: ${toError(err).message}` },
          guardBreached: false,
        };
      }
      const quotedWithSig: SliceRecord = { ...quoted, signature };

      // 5. Optional preflight simulation.
      if (this.preflightSimulate) {
        try {
          const sim = await this.cm.simulateTransaction(built.transaction);
          if (sim.value.err) {
            const detail = `preflight simulation failed: ${JSON.stringify(sim.value.err)}`;
            this.logger.warn(detail, {
              index: slice.index,
              logsTail: sim.value.logs?.slice(-5),
            });
            // Likely slippage/stale route — retry with a fresh quote.
            lastError = detail;
            if (attempt < this.maxRetriesPerSlice) {
              await sleep(backoffDelay(attempt + 1, 300, 3_000));
              continue;
            }
            return { record: { ...quotedWithSig, error: detail }, guardBreached: false };
          }
        } catch (err) {
          this.logger.warn('Preflight simulation unavailable; proceeding', {
            index: slice.index,
            error: toError(err).message,
          });
        }
      }

      // 6. Dry run stops before broadcasting.
      if (this.dryRun) {
        this.logger.info('Dry run: slice quoted and built (not broadcast)', {
          index: slice.index,
          signature,
          inAmount: inAmount.toString(),
          outAmount: outAmount.toString(),
          priceImpactPct,
        });
        return {
          record: { ...quotedWithSig, status: SliceStatus.DryRun },
          guardBreached: false,
        };
      }

      // 7. Broadcast + confirm.
      const raw = built.transaction.serialize();
      const outcome = await this.broadcastAndAwait(
        signature,
        raw,
        built.lastValidBlockHeight,
      );

      if (outcome.kind === 'confirmed') {
        this.logger.info('Slice confirmed', {
          index: slice.index,
          signature,
          slot: outcome.slot,
          inAmount: inAmount.toString(),
          outAmount: outAmount.toString(),
          priceImpactPct,
        });
        return {
          record: { ...quotedWithSig, status: SliceStatus.Confirmed },
          guardBreached: false,
        };
      }
      if (outcome.kind === 'tx_error') {
        return {
          record: { ...quotedWithSig, error: outcome.detail },
          guardBreached: false,
        };
      }
      if (outcome.kind === 'indeterminate') {
        // The tx may still be live; retrying could double-send. Stop here.
        return {
          record: { ...quotedWithSig, error: outcome.detail },
          guardBreached: false,
        };
      }

      // outcome.kind === 'expired' — safe to retry with a fresh quote+blockhash.
      lastError = outcome.detail;
      this.logger.warn('Slice not confirmed before blockhash expiry; retrying', {
        index: slice.index,
        attempt,
        detail: outcome.detail,
      });
    }

    return {
      record: {
        ...base,
        attempts: this.maxRetriesPerSlice + 1,
        error: lastError ?? 'exhausted retries without confirmation',
      },
      guardBreached: false,
    };
  }

  /**
   * Returns a guard-breach reason string if the quote violates a guard, or
   * `undefined` if the slice is clear to send. Price impact is signed —
   * negative means price improvement — so only positive impact above the cap
   * trips the guard.
   */
  private checkGuards(
    priceImpactPct: number,
    inAmount: bigint,
    outAmount: bigint,
    swapMode: SwapMode,
  ): string | undefined {
    if (
      Number.isFinite(this.maxPriceImpactPct) &&
      Number.isFinite(priceImpactPct) &&
      priceImpactPct > this.maxPriceImpactPct
    ) {
      return (
        `price impact ${(priceImpactPct * 100).toFixed(4)}% exceeds cap ` +
        `${(this.maxPriceImpactPct * 100).toFixed(4)}%`
      );
    }

    if (this.minOutPerInBaseUnits !== undefined && inAmount > 0n) {
      // For ExactOut the input floats; the realized output-per-input ratio is
      // still meaningful as a price floor.
      const realized = Number(outAmount) / Number(inAmount);
      if (Number.isFinite(realized) && realized < this.minOutPerInBaseUnits) {
        return (
          `execution price ${realized.toPrecision(8)} out/in below limit ` +
          `${this.minOutPerInBaseUnits} (swapMode ${swapMode})`
        );
      }
    }

    return undefined;
  }

  /**
   * Rebroadcasts the signed transaction on a timer while polling its on-chain
   * status. Identical in spirit to the distributor's confirm loop: resolves to
   * `confirmed`, `tx_error`, `expired` (safe to retry), or `indeterminate`
   * (timed out — must not auto-retry to avoid a double-send).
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

      // (b) Blockhash expiry — the tx can never land now, so a retry is safe.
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

  // --- Preflight & summary ---------------------------------------------------

  /**
   * Verifies the wallet can fund the whole order before any swap is sent. For
   * ExactIn the input amount is known; for ExactOut it floats with price, so
   * only fees (and token-account presence) are checked, with a warning.
   */
  private async preflightBalance(order: TwapOrder, sliceCount: number): Promise<void> {
    const walletKey = this.wallet.publicKey;
    const feeReserve = this.estimatedFeePerSliceLamports() * BigInt(sliceCount);
    const inputIsNative = order.inputMint.equals(NATIVE_MINT);
    const isExactIn = order.swapMode === SwapMode.ExactIn;

    if (inputIsNative) {
      const required = isExactIn
        ? order.totalAmount + feeReserve + NATIVE_INPUT_RENT_BUFFER_LAMPORTS
        : feeReserve + NATIVE_INPUT_RENT_BUFFER_LAMPORTS;
      if (!isExactIn) {
        this.logger.warn(
          'ExactOut with native SOL input: cannot precheck input amount; ' +
            'verifying fee headroom only',
        );
      }
      await this.assertNativeBalance(walletKey, required, 'SOL input + fees');
      return;
    }

    // SPL input: token balance must cover the order (ExactIn), and the wallet
    // needs SOL for transaction fees.
    const sourceTokenAccount = getAssociatedTokenAddressSync(
      order.inputMint,
      walletKey,
      true,
      TOKEN_PROGRAM_ID,
    );
    let tokenBalance = 0n;
    try {
      const account = await this.cm.execute('getTokenAccount', (c) =>
        getAccount(c, sourceTokenAccount, this.commitment, TOKEN_PROGRAM_ID),
      );
      tokenBalance = account.amount;
    } catch (err) {
      if (err instanceof TokenAccountNotFoundError) {
        this.failPreflight(
          `wallet has no token account (${sourceTokenAccount.toBase58()}) for input mint ` +
            order.inputMint.toBase58(),
        );
      } else {
        throw err;
      }
    }

    if (isExactIn && tokenBalance < order.totalAmount) {
      this.failPreflight(
        `wallet input-token balance ${tokenBalance.toString()} < required ` +
          `${order.totalAmount.toString()} base units`,
      );
    }
    if (!isExactIn) {
      this.logger.warn(
        'ExactOut with SPL input: cannot precheck input amount; verifying fee headroom only',
      );
    }

    await this.assertNativeBalance(walletKey, feeReserve, 'transaction fees');
  }

  /** Worst-case fee reserve for one slice, in lamports. */
  private estimatedFeePerSliceLamports(): bigint {
    const priority =
      typeof this.priorityFeeLamports === 'number' && this.priorityFeeLamports > 0
        ? BigInt(Math.ceil(this.priorityFeeLamports))
        : DEFAULT_PRIORITY_FEE_RESERVE_LAMPORTS;
    return BASE_SIGNATURE_FEE_LAMPORTS + priority;
  }

  private async assertNativeBalance(
    wallet: PublicKey,
    requiredLamports: bigint,
    purpose: string,
  ): Promise<void> {
    const balance = BigInt(
      await this.cm.execute('getBalance', (c) => c.getBalance(wallet, this.commitment)),
    );
    if (balance < requiredLamports) {
      this.failPreflight(
        `wallet SOL balance ${balance.toString()} lamports < required ` +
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

  private summarize(
    order: TwapOrder,
    wallet: PublicKey,
    records: SliceRecord[],
    stopReason: TwapStopReason,
    stopDetail: string | undefined,
    startedAt: string,
  ): TwapSummary {
    let confirmed = 0;
    let failed = 0;
    let skipped = 0;
    let dryRunCount = 0;
    let filledInAmount = 0n;
    let filledOutAmount = 0n;

    for (const record of records) {
      switch (record.status) {
        case SliceStatus.Confirmed:
          confirmed++;
          filledInAmount += record.inAmount ?? 0n;
          filledOutAmount += record.outAmount ?? 0n;
          break;
        case SliceStatus.Failed:
          failed++;
          break;
        case SliceStatus.Skipped:
          skipped++;
          break;
        case SliceStatus.DryRun:
          dryRunCount++;
          break;
      }
    }

    const totalRequestedAmount = records.reduce((sum, r) => sum + r.amount, 0n);
    const summary: TwapSummary = {
      inputMint: order.inputMint.toBase58(),
      outputMint: order.outputMint.toBase58(),
      swapMode: order.swapMode,
      wallet: wallet.toBase58(),
      dryRun: this.dryRun,
      stopReason,
      ...(stopDetail !== undefined ? { stopDetail } : {}),
      totalSlices: records.length,
      confirmed,
      failed,
      skipped,
      dryRunCount,
      totalRequestedAmount,
      filledInAmount,
      filledOutAmount,
      ...(filledInAmount > 0n
        ? { averagePriceOutPerIn: Number(filledOutAmount) / Number(filledInAmount) }
        : {}),
      records,
      startedAt,
      finishedAt: new Date().toISOString(),
    };

    this.logger.info('TWAP execution finished', {
      stopReason,
      confirmed,
      failed,
      skipped,
      dryRun: dryRunCount,
      filledIn: filledInAmount.toString(),
      filledOut: filledOutAmount.toString(),
    });
    return summary;
  }
}

/** Parses a Jupiter base-unit string into a bigint, tolerating bad input. */
function safeBigInt(value: string | undefined): bigint {
  if (!value) {
    return 0n;
  }
  try {
    return BigInt(value);
  } catch {
    return 0n;
  }
}
