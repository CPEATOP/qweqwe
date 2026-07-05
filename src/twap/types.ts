import { PublicKey } from '@solana/web3.js';

/**
 * Domain types for the TWAP (Time-Weighted Average Price) execution engine.
 *
 * A TWAP run takes one large parent order — a swap of `totalAmount` base units
 * from `inputMint` into `outputMint` — and breaks it into many small child
 * orders ("slices") that are executed at randomized intervals across a fixed
 * time horizon. Spreading the order over time, rather than firing it as a
 * single trade, is what limits market impact and reduces the average price
 * concession paid to liquidity.
 *
 * As elsewhere in this project, all on-chain amounts are integers in BASE UNITS
 * and carried as `bigint` to avoid floating-point precision loss:
 *   - SOL  -> lamports            (1 SOL  = 1_000_000_000 lamports)
 *   - SPL  -> the mint's smallest unit (1 token = 10^decimals base units)
 */

/**
 * Direction of the quote/amount semantics, mirroring Jupiter's `swapMode`.
 *  - ExactIn:  `amount` is the exact INPUT spent; output floats with the market.
 *  - ExactOut: `amount` is the exact OUTPUT received; input floats.
 *
 * A classic TWAP sells/acquires a known quantity over time, so {@link SwapMode.ExactIn}
 * is the default and most common mode. ExactOut is supported for completeness
 * (e.g. accumulating a precise target amount of the output token).
 */
export enum SwapMode {
  ExactIn = 'ExactIn',
  ExactOut = 'ExactOut',
}

/** Terminal status for a single slice. */
export enum SliceStatus {
  /** The slice's swap landed and reached the target commitment. */
  Confirmed = 'CONFIRMED',
  /** The slice was attempted but did not confirm (see `error`). */
  Failed = 'FAILED',
  /** The slice was intentionally not sent (e.g. a guard tripped). */
  Skipped = 'SKIPPED',
  /** Dry run: the slice was quoted (and optionally built/simulated) but not sent. */
  DryRun = 'DRY_RUN',
}

/** Why a TWAP run stopped before every slice was attempted. */
export enum TwapStopReason {
  /** All slices were processed (each confirmed, failed, skipped, or dry-run). */
  Completed = 'COMPLETED',
  /** A guard (price-impact / limit-price / consecutive failures) aborted the run. */
  Aborted = 'ABORTED',
}

/**
 * A single entry in Jupiter's `routePlan`, describing one hop of the route.
 * Only the fields this module surfaces for logging are typed; the raw object
 * is preserved verbatim and round-tripped back to the swap endpoint.
 */
export interface JupiterRoutePlanStep {
  swapInfo: {
    ammKey: string;
    label?: string;
    inputMint: string;
    outputMint: string;
    inAmount: string;
    outAmount: string;
    feeAmount: string;
    feeMint: string;
  };
  percent: number;
}

/**
 * The quote object returned by `GET /swap/v1/quote`. This is treated as an
 * opaque, round-trippable payload: the executor reads a few fields (amounts,
 * price impact) for its guards and logging, then passes the *entire* object
 * back to `POST /swap/v1/swap` unchanged, exactly as Jupiter requires.
 *
 * All token amounts are decimal STRINGS in base units (they routinely exceed
 * `Number.MAX_SAFE_INTEGER`); convert with `BigInt(...)` before doing math.
 */
export interface JupiterQuote {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  /**
   * The minimum output (ExactIn) or maximum input (ExactOut) the swap will
   * accept on-chain after slippage — the hard, program-enforced bound.
   */
  otherAmountThreshold: string;
  swapMode: SwapMode | string;
  slippageBps: number;
  /** Signed decimal string, e.g. "-0.00013"; negative means price improvement. */
  priceImpactPct: string;
  routePlan: JupiterRoutePlanStep[];
  contextSlot?: number;
  timeTaken?: number;
  platformFee?: {
    amount: string;
    feeBps: number;
  } | null;
  /** Tolerate forward-compatible additions without dropping them on round-trip. */
  [key: string]: unknown;
}

/**
 * One planned slice, produced by the scheduler before any network activity.
 * The plan is fully materialized up front so the whole schedule can be logged,
 * audited, and reasoned about before a single swap is sent.
 */
export interface TwapSlicePlan {
  /** Zero-based slice index in execution order. */
  index: number;
  /** Amount for this slice in base units (input for ExactIn, output for ExactOut). */
  amount: bigint;
  /**
   * Delay (ms) to wait *after the previous slice* before starting this one.
   * The first slice's value is the initial delay from run start.
   */
  delayBeforeMs: number;
  /** Cumulative offset (ms) from run start at which this slice is scheduled. */
  scheduledOffsetMs: number;
}

/** A concise, serialization-safe snapshot of the quote used for a slice. */
export interface SliceQuoteSnapshot {
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct: string;
  slippageBps: number;
}

/** The outcome of attempting one slice. */
export interface SliceRecord {
  index: number;
  /** Requested amount for this slice in base units. */
  amount: bigint;
  status: SliceStatus;
  /** Number of send attempts made (each with a fresh quote + blockhash). */
  attempts: number;
  /** Transaction signature, present once a transaction was built/sent. */
  signature?: string;
  /** Input base units actually routed, from the realized quote. */
  inAmount?: bigint;
  /** Expected output base units, from the realized quote (pre-slippage). */
  outAmount?: bigint;
  /** Guaranteed-minimum output base units (ExactIn) the swap enforced on-chain. */
  minOutAmount?: bigint;
  /** Parsed price impact as a fraction (e.g. 0.0021 == 0.21%). */
  priceImpactPct?: number;
  /** A compact snapshot of the quote backing this slice. */
  quote?: SliceQuoteSnapshot;
  /** Human-readable failure/skip reason when not `Confirmed`. */
  error?: string;
  /** ISO-8601 timestamp when this slice began executing. */
  startedAt?: string;
}

/** Aggregate result of a full TWAP run. */
export interface TwapSummary {
  inputMint: string;
  outputMint: string;
  swapMode: SwapMode;
  wallet: string;
  /** Whether this was a dry run (nothing broadcast). */
  dryRun: boolean;
  /** Why the run ended. */
  stopReason: TwapStopReason;
  /** Detail for the stop reason (e.g. which guard tripped). */
  stopDetail?: string;
  totalSlices: number;
  confirmed: number;
  failed: number;
  skipped: number;
  dryRunCount: number;
  /** Sum of base-unit amounts requested across all slices (the parent order). */
  totalRequestedAmount: bigint;
  /** Sum of input base units actually routed by confirmed slices. */
  filledInAmount: bigint;
  /** Sum of expected output base units across confirmed slices. */
  filledOutAmount: bigint;
  /**
   * Realized time-weighted average execution price, expressed as output base
   * units per ONE WHOLE input token unit is *not* assumed here; instead this is
   * the simple ratio filledOut / filledIn in raw base units. Callers that need
   * a decimal-adjusted price can scale by 10^(inDecimals - outDecimals).
   */
  averagePriceOutPerIn?: number;
  /** Per-slice records, in execution order. */
  records: SliceRecord[];
  /** ISO-8601 timestamps bounding the run. */
  startedAt: string;
  finishedAt: string;
}

/** A validated swap pair plus the parent-order size. */
export interface TwapOrder {
  inputMint: PublicKey;
  outputMint: PublicKey;
  /** Parent order size in base units (input for ExactIn, output for ExactOut). */
  totalAmount: bigint;
  swapMode: SwapMode;
}
