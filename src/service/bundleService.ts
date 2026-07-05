import {
  AddressLookupTableAccount,
  Keypair,
  PublicKey,
  TransactionInstruction,
  VersionedTransaction,
} from '@solana/web3.js';

import {
  classifyBundleResult,
  JitoBundleClient,
} from '../jito/bundleClient';
import { TipCalculator } from '../jito/tipCalculator';
import { Logger, rootLogger } from '../logger';
import { ConnectionManager } from '../rpc/connectionManager';
import {
  buildProtectedTransaction,
  getTransactionSignature,
  serializedSize,
  TransactionSizeError,
} from '../tx/transactionBuilder';
import { JitoBundleResult, TIP_TIER_ORDER, TipQuote, TipTier } from '../types';
import { backoffDelay, sleep, toError } from '../util';

export interface BundleServiceOptions {
  connectionManager: ConnectionManager;
  bundleClient: JitoBundleClient;
  tipCalculator: TipCalculator;
  /** Tier used when a submission does not specify one. */
  defaultTier?: TipTier;
  /** Extra send attempts after the first (each escalates tier + tip). */
  maxRetries?: number;
  /** How long to wait for a single attempt to land before giving up on it. */
  landConfirmTimeoutMs?: number;
  /** Simulate via RPC before sending, to avoid burning tips on broken txs. */
  preflightSimulate?: boolean;
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
  /** Compounding tip multiplier applied per retry (attempt 1 => x, 2 => x^2). */
  retryTipMultiplier?: number;
  /** Confirmation poll cadence. */
  pollIntervalMs?: number;
  logger?: Logger;
}

export interface SubmitProtectedSwapParams {
  payer: Keypair;
  /** The execution instruction(s) to protect (e.g. a DEX swap). */
  instructions: TransactionInstruction[];
  addressLookupTables?: AddressLookupTableAccount[];
  tier?: TipTier;
  additionalSigners?: Keypair[];
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
  /** Build + simulate + quote a tip, but never broadcast. */
  dryRun?: boolean;
  maxRetries?: number;
}

export enum SubmitStatus {
  Landed = 'LANDED',
  DryRun = 'DRY_RUN',
  SimulationFailed = 'SIMULATION_FAILED',
  Rejected = 'REJECTED',
  Failed = 'FAILED',
}

export interface SubmitAttemptRecord {
  attempt: number;
  tier: TipTier;
  tip: TipQuote;
  signature: string;
  bundleId?: string;
  txSizeBytes: number;
  outcome: string;
  detail?: string;
}

export interface SubmitProtectedSwapResult {
  status: SubmitStatus;
  landed: boolean;
  signature?: string;
  bundleId?: string;
  slot?: number;
  attempts: SubmitAttemptRecord[];
  error?: string;
}

interface AttemptOutcome {
  kind: string;
  retryable: boolean;
  landed: boolean;
  slot?: number;
  detail?: string;
}

/** Escalates the tip tier by `steps`, saturating at the highest tier. */
function escalateTier(base: TipTier, steps: number): TipTier {
  const baseIndex = Math.max(0, TIP_TIER_ORDER.indexOf(base));
  const index = Math.min(baseIndex + steps, TIP_TIER_ORDER.length - 1);
  return TIP_TIER_ORDER[index] ?? base;
}

/**
 * High-level façade. Builds a protected, tip-bearing transaction, submits it as
 * a Jito bundle, and confirms it landed — escalating the tip and refreshing the
 * blockhash across retries. On-chain signature status is treated as the source
 * of truth for landing; the bundle-result stream is used for fast rejection.
 */
export class BundleService {
  private readonly connectionManager: ConnectionManager;
  private readonly bundleClient: JitoBundleClient;
  private readonly tipCalculator: TipCalculator;
  private readonly defaultTier: TipTier;
  private readonly maxRetries: number;
  private readonly landConfirmTimeoutMs: number;
  private readonly preflightSimulate: boolean;
  private readonly computeUnitLimit?: number;
  private readonly computeUnitPriceMicroLamports?: number;
  private readonly retryTipMultiplier: number;
  private readonly pollIntervalMs: number;
  private readonly logger: Logger;

  constructor(options: BundleServiceOptions) {
    this.connectionManager = options.connectionManager;
    this.bundleClient = options.bundleClient;
    this.tipCalculator = options.tipCalculator;
    this.defaultTier = options.defaultTier ?? TipTier.Medium;
    this.maxRetries = options.maxRetries ?? 3;
    this.landConfirmTimeoutMs = options.landConfirmTimeoutMs ?? 45_000;
    this.preflightSimulate = options.preflightSimulate ?? true;
    this.computeUnitLimit = options.computeUnitLimit;
    this.computeUnitPriceMicroLamports = options.computeUnitPriceMicroLamports;
    this.retryTipMultiplier = options.retryTipMultiplier ?? 1.5;
    this.pollIntervalMs = options.pollIntervalMs ?? 2_000;
    this.logger = options.logger ?? rootLogger.child('service');
    // Open the result stream eagerly so no early rejections are missed.
    this.bundleClient.startResultStream();
  }

  async submitProtectedSwap(
    params: SubmitProtectedSwapParams,
  ): Promise<SubmitProtectedSwapResult> {
    const baseTier = params.tier ?? this.defaultTier;
    const maxRetries = params.maxRetries ?? this.maxRetries;
    const attempts: SubmitAttemptRecord[] = [];
    let lastError: string | undefined;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const tier = escalateTier(baseTier, attempt);
      const extraMultiplier =
        attempt === 0 ? 1 : Math.pow(this.retryTipMultiplier, attempt);

      // 1. Fresh blockhash for every attempt (prevents stale-blockhash drops).
      let blockhash: string;
      let lastValidBlockHeight: number;
      try {
        const latest = await this.connectionManager.getLatestBlockhash();
        blockhash = latest.blockhash;
        lastValidBlockHeight = latest.lastValidBlockHeight;
      } catch (err) {
        lastError = `blockhash fetch failed: ${toError(err).message}`;
        this.logger.warn(lastError, { attempt });
        await sleep(backoffDelay(attempt + 1, 250, 2_000));
        continue;
      }

      // 2. Dynamic tip for this tier, scaled by congestion and retry pressure.
      const tip = await this.tipCalculator.computeTip(tier, { extraMultiplier });

      // 3. Pick a tip account (Block Engine set, else static fallback).
      let tipAccount: PublicKey;
      try {
        tipAccount = await this.bundleClient.pickTipAccount();
      } catch (err) {
        lastError = `tip account selection failed: ${toError(err).message}`;
        this.logger.warn(lastError, { attempt });
        continue;
      }

      // 4. Build + sign the protected transaction, enforcing the size limit.
      let signature: string;
      let txSizeBytes: number;
      let transaction: VersionedTransaction;
      try {
        transaction = buildProtectedTransaction({
          payer: params.payer,
          instructions: params.instructions,
          recentBlockhash: blockhash,
          tipAccount,
          tipLamports: tip.lamports,
          addressLookupTables: params.addressLookupTables,
          computeUnitLimit: params.computeUnitLimit ?? this.computeUnitLimit,
          computeUnitPriceMicroLamports:
            params.computeUnitPriceMicroLamports ??
            this.computeUnitPriceMicroLamports,
          additionalSigners: params.additionalSigners,
        });
        txSizeBytes = serializedSize(transaction);
        signature = getTransactionSignature(transaction);
      } catch (err) {
        const error = toError(err);
        const size = err instanceof TransactionSizeError ? err.size : 0;
        attempts.push({
          attempt,
          tier,
          tip,
          signature: '',
          txSizeBytes: size,
          outcome: 'BUILD_ERROR',
          detail: error.message,
        });
        // Same inputs would fail identically; do not retry.
        return {
          status: SubmitStatus.Failed,
          landed: false,
          attempts,
          error: error.message,
        };
      }

      // 5. Optional preflight simulation.
      if (this.preflightSimulate) {
        try {
          const sim = await this.connectionManager.simulateTransaction(
            transaction,
          );
          if (sim.value.err) {
            const detail = `preflight simulation failed: ${JSON.stringify(
              sim.value.err,
            )}`;
            attempts.push({
              attempt,
              tier,
              tip,
              signature,
              txSizeBytes,
              outcome: 'SIMULATION_FAILED',
              detail,
            });
            this.logger.warn('Preflight simulation failed; not sending', {
              detail,
              logsTail: sim.value.logs?.slice(-5),
            });
            return {
              status: SubmitStatus.SimulationFailed,
              landed: false,
              signature,
              attempts,
              error: detail,
            };
          }
        } catch (err) {
          // Simulation infrastructure failing should not block submission.
          this.logger.warn('Preflight simulation unavailable; proceeding', {
            error: toError(err).message,
          });
        }
      }

      // 6. Dry run stops before broadcasting.
      if (params.dryRun) {
        attempts.push({
          attempt,
          tier,
          tip,
          signature,
          txSizeBytes,
          outcome: 'DRY_RUN',
        });
        this.logger.info('Dry run complete (bundle not broadcast)', {
          tier,
          tipLamports: tip.lamports,
          tipSource: tip.source,
          congestionMultiplier: tip.congestionMultiplier,
          txSizeBytes,
          signature,
        });
        return {
          status: SubmitStatus.DryRun,
          landed: false,
          signature,
          attempts,
        };
      }

      // 7. Submit the single-transaction bundle.
      let bundleId: string;
      try {
        bundleId = await this.bundleClient.sendBundle([transaction]);
      } catch (err) {
        lastError = `sendBundle failed: ${toError(err).message}`;
        attempts.push({
          attempt,
          tier,
          tip,
          signature,
          txSizeBytes,
          outcome: 'SEND_ERROR',
          detail: lastError,
        });
        this.logger.warn(lastError, { attempt });
        await sleep(backoffDelay(attempt + 1, 250, 2_000));
        continue;
      }

      this.logger.info('Bundle submitted', {
        attempt,
        bundleId,
        signature,
        tier,
        tipLamports: tip.lamports,
        tipSource: tip.source,
        txSizeBytes,
      });

      // 8. Wait for the attempt to land (or fail) and record it.
      const outcome = await this.waitForOutcome(
        signature,
        bundleId,
        lastValidBlockHeight,
      );
      attempts.push({
        attempt,
        tier,
        tip,
        signature,
        bundleId,
        txSizeBytes,
        outcome: outcome.kind,
        detail: outcome.detail,
      });

      if (outcome.landed) {
        this.logger.info('Bundle landed', {
          bundleId,
          signature,
          slot: outcome.slot,
        });
        return {
          status: SubmitStatus.Landed,
          landed: true,
          signature,
          bundleId,
          slot: outcome.slot,
          attempts,
        };
      }

      if (!outcome.retryable) {
        this.logger.warn('Bundle failed without a retryable cause', {
          kind: outcome.kind,
          detail: outcome.detail,
        });
        return {
          status: SubmitStatus.Rejected,
          landed: false,
          signature,
          bundleId,
          attempts,
          error: outcome.detail ?? outcome.kind,
        };
      }

      lastError = outcome.detail ?? outcome.kind;
      this.logger.warn('Attempt did not land; escalating and retrying', {
        attempt,
        kind: outcome.kind,
        detail: outcome.detail,
      });
    }

    return {
      status: SubmitStatus.Failed,
      landed: false,
      attempts,
      error: lastError ?? 'exhausted retries without landing',
    };
  }

  /**
   * Resolves the fate of one submitted attempt by concurrently watching:
   *  - on-chain signature status (authoritative for landing / tx error),
   *  - the bundle-result stream (fast path for auction rejections),
   *  - blockhash expiry (bounded wait, then retry).
   */
  private async waitForOutcome(
    signature: string,
    bundleId: string,
    lastValidBlockHeight: number,
  ): Promise<AttemptOutcome> {
    const deadline = Date.now() + this.landConfirmTimeoutMs;
    let terminal: JitoBundleResult | null | undefined;
    void this.bundleClient
      .waitForTerminalResult(bundleId, this.landConfirmTimeoutMs)
      .then((result) => {
        terminal = result;
      });

    for (;;) {
      // (a) Authoritative on-chain check.
      try {
        const statuses = await this.connectionManager.getSignatureStatuses([
          signature,
        ]);
        const status = statuses.value[0];
        if (status) {
          if (status.err) {
            return {
              kind: 'TX_ERROR',
              retryable: false,
              landed: false,
              detail: `transaction failed on-chain: ${JSON.stringify(status.err)}`,
            };
          }
          const confirmation = status.confirmationStatus;
          if (confirmation === 'confirmed' || confirmation === 'finalized') {
            return {
              kind: 'LANDED',
              retryable: false,
              landed: true,
              slot: status.slot,
              detail: confirmation,
            };
          }
        }
      } catch (err) {
        this.logger.debug('Signature status check failed', {
          error: toError(err).message,
        });
      }

      // (b) Fast-path bundle rejection (or stream-reported landing).
      if (terminal !== undefined && terminal !== null) {
        const classification = classifyBundleResult(terminal);
        if (classification.landed) {
          return {
            kind: classification.kind,
            retryable: false,
            landed: true,
            detail: classification.detail,
          };
        }
        return {
          kind: classification.kind,
          retryable: classification.retryable,
          landed: false,
          detail: classification.detail,
        };
      }

      // (c) Blockhash expiry — the tx can no longer land; retry with a new one.
      try {
        const blockHeight = await this.connectionManager.getBlockHeight();
        if (blockHeight > lastValidBlockHeight) {
          return {
            kind: 'BLOCKHASH_EXPIRED',
            retryable: true,
            landed: false,
            detail: `block height ${blockHeight} exceeded lastValidBlockHeight ${lastValidBlockHeight}`,
          };
        }
      } catch (err) {
        this.logger.debug('Block height check failed', {
          error: toError(err).message,
        });
      }

      // (d) Overall timeout for this attempt.
      if (Date.now() >= deadline) {
        return {
          kind: 'TIMEOUT',
          retryable: true,
          landed: false,
          detail: 'confirmation timed out',
        };
      }

      await sleep(this.pollIntervalMs);
    }
  }

  /** Releases the bundle-result stream. Call when the service is no longer needed. */
  close(): void {
    this.bundleClient.close();
  }
}
