/**
 * Shared domain types. Notably this file mirrors the structure of jito-ts's
 * generated `BundleResult` protobuf type. We deliberately avoid importing the
 * generated type via a deep path (which is brittle across package layouts);
 * because every field is structurally identical, the SDK's real `BundleResult`
 * is assignable to {@link JitoBundleResult} with no cast.
 */

/** Tip aggressiveness, mapped to tip-floor percentiles by the calculator. */
export enum TipTier {
  Low = 'LOW',
  Medium = 'MEDIUM',
  High = 'HIGH',
  Ultra = 'ULTRA',
}

/** Ordered tiers, lowest to highest. Used for retry escalation. */
export const TIP_TIER_ORDER: readonly TipTier[] = [
  TipTier.Low,
  TipTier.Medium,
  TipTier.High,
  TipTier.Ultra,
];

/** Raw tip-floor sample as returned by the Jito tip-floor endpoint (SOL units). */
export interface TipFloorSample {
  time: string;
  landed_tips_25th_percentile: number;
  landed_tips_50th_percentile: number;
  landed_tips_75th_percentile: number;
  landed_tips_95th_percentile: number;
  landed_tips_99th_percentile: number;
  ema_landed_tips_50th_percentile: number;
}

/** A fully resolved tip recommendation with a transparent breakdown. */
export interface TipQuote {
  tier: TipTier;
  /** Final lamports to tip, after congestion scaling and min/max clamping. */
  lamports: number;
  /** Tier's base percentile value (lamports) before any scaling. */
  basePercentileLamports: number;
  /** Multiplier applied from recent prioritization-fee congestion (>= 1). */
  congestionMultiplier: number;
  /** Where the base figure came from. */
  source: 'tip_floor' | 'fallback';
}

// --- Mirror of jito-ts BundleResult (structural, no import) ------------------

export interface JitoAccepted {
  slot: number;
  validatorIdentity: string;
}

export interface JitoProcessed {
  validatorIdentity: string;
  slot: number;
  bundleIndex: number;
}

export type JitoFinalized = Record<string, never>;

export interface JitoDropped {
  /** 0 = BlockhashExpired, 1 = PartiallyProcessed, 2 = NotFinalized. */
  reason: number;
}

export interface JitoBidRejected {
  auctionId: string;
  simulatedBidLamports: number;
  msg?: string;
}

export interface JitoSimulationFailure {
  txSignature: string;
  msg?: string;
}

export interface JitoMsgError {
  msg: string;
}

export interface JitoRejected {
  stateAuctionBidRejected?: JitoBidRejected;
  winningBatchBidRejected?: JitoBidRejected;
  simulationFailure?: JitoSimulationFailure;
  internalError?: JitoMsgError;
  droppedBundle?: JitoMsgError;
}

export interface JitoBundleResult {
  bundleId: string;
  accepted?: JitoAccepted;
  rejected?: JitoRejected;
  finalized?: JitoFinalized;
  processed?: JitoProcessed;
  dropped?: JitoDropped;
}

/** DroppedReason enum values, mirroring the protobuf definition. */
export enum DroppedReason {
  BlockhashExpired = 0,
  PartiallyProcessed = 1,
  NotFinalized = 2,
}
