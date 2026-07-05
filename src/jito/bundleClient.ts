import { Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { bundle, searcher } from 'jito-ts';

import { MAX_BUNDLE_TX_COUNT, staticTipAccountPubkeys } from '../constants';
import { Logger, rootLogger } from '../logger';
import { DroppedReason, JitoBundleResult } from '../types';
import { toError } from '../util';

const MAX_BUFFERED_RESULTS = 256;

export enum BundleOutcomeKind {
  Finalized = 'FINALIZED',
  Processed = 'PROCESSED',
  Accepted = 'ACCEPTED',
  RejectedAuctionBid = 'REJECTED_STATE_AUCTION_BID',
  RejectedWinningBatch = 'REJECTED_WINNING_BATCH_BID',
  RejectedSimulation = 'REJECTED_SIMULATION_FAILURE',
  RejectedInternal = 'REJECTED_INTERNAL_ERROR',
  RejectedNoLeader = 'REJECTED_DROPPED_NO_LEADER',
  DroppedBlockhashExpired = 'DROPPED_BLOCKHASH_EXPIRED',
  DroppedPartiallyProcessed = 'DROPPED_PARTIALLY_PROCESSED',
  DroppedNotFinalized = 'DROPPED_NOT_FINALIZED',
  Unknown = 'UNKNOWN',
}

export interface BundleClassification {
  kind: BundleOutcomeKind;
  /** Resending (usually with a higher tip and/or fresh blockhash) is sensible. */
  retryable: boolean;
  /** The Block Engine reported the bundle landed on-chain. */
  landed: boolean;
  detail?: string;
}

/** A result is terminal once the Block Engine reports land/reject/drop. */
export function isTerminalResult(result: JitoBundleResult): boolean {
  return Boolean(
    result.finalized || result.processed || result.rejected || result.dropped,
  );
}

/** Maps a raw BundleResult to an actionable classification. */
export function classifyBundleResult(
  result: JitoBundleResult,
): BundleClassification {
  if (result.finalized) {
    return { kind: BundleOutcomeKind.Finalized, retryable: false, landed: true };
  }
  if (result.processed) {
    return {
      kind: BundleOutcomeKind.Processed,
      retryable: false,
      landed: true,
      detail: `slot ${result.processed.slot}`,
    };
  }
  if (result.rejected) {
    const r = result.rejected;
    if (r.simulationFailure) {
      return {
        kind: BundleOutcomeKind.RejectedSimulation,
        retryable: false,
        landed: false,
        detail:
          r.simulationFailure.msg ??
          `simulation failed for ${r.simulationFailure.txSignature}`,
      };
    }
    if (r.stateAuctionBidRejected) {
      return {
        kind: BundleOutcomeKind.RejectedAuctionBid,
        retryable: true,
        landed: false,
        detail: `bid ${r.stateAuctionBidRejected.simulatedBidLamports} lamports lost state auction`,
      };
    }
    if (r.winningBatchBidRejected) {
      return {
        kind: BundleOutcomeKind.RejectedWinningBatch,
        retryable: true,
        landed: false,
        detail: `bid ${r.winningBatchBidRejected.simulatedBidLamports} lamports below batch threshold`,
      };
    }
    if (r.droppedBundle) {
      return {
        kind: BundleOutcomeKind.RejectedNoLeader,
        retryable: true,
        landed: false,
        detail: r.droppedBundle.msg,
      };
    }
    if (r.internalError) {
      return {
        kind: BundleOutcomeKind.RejectedInternal,
        retryable: true,
        landed: false,
        detail: r.internalError.msg,
      };
    }
    return {
      kind: BundleOutcomeKind.RejectedInternal,
      retryable: true,
      landed: false,
      detail: 'unspecified rejection',
    };
  }
  if (result.dropped) {
    switch (result.dropped.reason) {
      case DroppedReason.BlockhashExpired:
        return {
          kind: BundleOutcomeKind.DroppedBlockhashExpired,
          retryable: true,
          landed: false,
        };
      case DroppedReason.PartiallyProcessed:
        // Part of the bundle may have landed. Blindly resending risks a
        // double execution, so this is intentionally not retryable here.
        return {
          kind: BundleOutcomeKind.DroppedPartiallyProcessed,
          retryable: false,
          landed: false,
          detail: 'one or more transactions may have landed; verify on-chain',
        };
      case DroppedReason.NotFinalized:
        return {
          kind: BundleOutcomeKind.DroppedNotFinalized,
          retryable: true,
          landed: false,
        };
      default:
        return {
          kind: BundleOutcomeKind.Unknown,
          retryable: true,
          landed: false,
        };
    }
  }
  if (result.accepted) {
    // Forwarded to a validator but not yet landed; non-terminal.
    return {
      kind: BundleOutcomeKind.Accepted,
      retryable: false,
      landed: false,
      detail: `forwarded at slot ${result.accepted.slot}`,
    };
  }
  return { kind: BundleOutcomeKind.Unknown, retryable: true, landed: false };
}

/**
 * Thin, resilient wrapper around the jito-ts searcher client. Owns a single
 * long-lived bundle-result stream, buffers results by bundle id, and exposes
 * a promise-based wait for terminal outcomes.
 */
export class JitoBundleClient {
  private readonly client: searcher.SearcherClient;
  private readonly logger: Logger;
  private cancelStream?: () => void;
  private streaming = false;
  private cachedTipAccounts?: PublicKey[];
  private readonly latestByBundleId = new Map<string, JitoBundleResult>();
  private readonly terminalWaiters = new Map<
    string,
    (result: JitoBundleResult) => void
  >();

  constructor(
    blockEngineHost: string,
    authKeypair?: Keypair,
    logger: Logger = rootLogger.child('bundle'),
  ) {
    this.client = searcher.searcherClient(blockEngineHost, authKeypair);
    this.logger = logger;
  }

  /** Idempotently opens the bundle-result subscription. */
  startResultStream(): void {
    if (this.streaming) {
      return;
    }
    this.streaming = true;
    this.cancelStream = this.client.onBundleResult(
      (result) => this.handleResult(result as unknown as JitoBundleResult),
      (error) => {
        this.logger.warn('Bundle result stream error', {
          error: error.message,
        });
        // Allow the stream to be re-opened on the next use.
        this.streaming = false;
      },
    );
  }

  private handleResult(result: JitoBundleResult): void {
    if (!result.bundleId) {
      return;
    }
    this.latestByBundleId.set(result.bundleId, result);
    this.pruneBuffer();
    if (isTerminalResult(result)) {
      const waiter = this.terminalWaiters.get(result.bundleId);
      if (waiter) {
        this.terminalWaiters.delete(result.bundleId);
        waiter(result);
      }
    }
  }

  private pruneBuffer(): void {
    while (this.latestByBundleId.size > MAX_BUFFERED_RESULTS) {
      const oldest = this.latestByBundleId.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.latestByBundleId.delete(oldest);
    }
  }

  /**
   * Returns the Block Engine's tip accounts, falling back to the static set if
   * the RPC is unavailable. Cached after the first successful fetch.
   */
  async getTipAccounts(forceRefresh = false): Promise<PublicKey[]> {
    if (!forceRefresh && this.cachedTipAccounts) {
      return this.cachedTipAccounts;
    }
    try {
      const result = await this.client.getTipAccounts();
      if (result.ok && result.value.length > 0) {
        this.cachedTipAccounts = result.value.map((a) => new PublicKey(a));
        return this.cachedTipAccounts;
      }
      this.logger.warn('getTipAccounts unavailable; using static fallback', {
        reason: result.ok ? 'empty list' : result.error.message,
      });
    } catch (err) {
      this.logger.warn('getTipAccounts threw; using static fallback', {
        error: toError(err).message,
      });
    }
    this.cachedTipAccounts = staticTipAccountPubkeys();
    return this.cachedTipAccounts;
  }

  /** Selects a random tip account to spread load across payment pipelines. */
  async pickTipAccount(): Promise<PublicKey> {
    const accounts = await this.getTipAccounts();
    const index = Math.floor(Math.random() * accounts.length);
    const account = accounts[index];
    if (!account) {
      throw new Error('No Jito tip accounts available');
    }
    return account;
  }

  /**
   * Submits a signed bundle and returns its uuid. Throws on a transport-level
   * or Block Engine submission error (distinct from an auction rejection,
   * which is surfaced later through the result stream).
   */
  async sendBundle(transactions: VersionedTransaction[]): Promise<string> {
    if (transactions.length === 0) {
      throw new Error('Cannot send an empty bundle');
    }
    if (transactions.length > MAX_BUNDLE_TX_COUNT) {
      throw new Error(
        `Bundle has ${transactions.length} transactions, exceeding the Jito limit of ${MAX_BUNDLE_TX_COUNT}`,
      );
    }
    this.startResultStream();
    const jitoBundle = new bundle.Bundle(transactions, MAX_BUNDLE_TX_COUNT);
    const result = await this.client.sendBundle(jitoBundle);
    if (!result.ok) {
      throw new Error(`Jito sendBundle failed: ${result.error.message}`);
    }
    return result.value;
  }

  /**
   * Resolves with the first terminal result for `bundleId`, or null on timeout.
   * Buffered terminal results that arrived before the call are honored.
   */
  waitForTerminalResult(
    bundleId: string,
    timeoutMs: number,
  ): Promise<JitoBundleResult | null> {
    this.startResultStream();
    const existing = this.latestByBundleId.get(bundleId);
    if (existing && isTerminalResult(existing)) {
      return Promise.resolve(existing);
    }
    return new Promise<JitoBundleResult | null>((resolve) => {
      const timer = setTimeout(() => {
        this.terminalWaiters.delete(bundleId);
        resolve(null);
      }, timeoutMs);
      this.terminalWaiters.set(bundleId, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
    });
  }

  /** Most recent buffered result for a bundle id, if any. */
  getLatestResult(bundleId: string): JitoBundleResult | undefined {
    return this.latestByBundleId.get(bundleId);
  }

  /** Cancels the result stream and releases resources. */
  close(): void {
    if (this.cancelStream) {
      try {
        this.cancelStream();
      } catch (err) {
        this.logger.debug('Error cancelling bundle stream', {
          error: toError(err).message,
        });
      }
      this.cancelStream = undefined;
    }
    this.streaming = false;
    this.terminalWaiters.clear();
  }
}
