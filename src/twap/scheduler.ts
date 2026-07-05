import { clamp } from '../util';
import { TwapSlicePlan } from './types';

/**
 * Slice planning for the TWAP engine: how the parent order is cut into child
 * orders, and *when* each child fires across the time horizon.
 *
 * Everything here is PURE and synchronous — no clock, no network, no wallet —
 * so a full schedule can be computed, logged, and audited before any value
 * moves. Randomness is injected via an `rng` callback (defaulting to
 * `Math.random`) so runs are deterministic and unit-testable when seeded.
 *
 * Two independent dimensions are randomized, each behind its own knob:
 *   - SIZE:     `amountJitterPct` perturbs per-slice amounts around the mean.
 *   - TIME:     `intervalJitterPct` perturbs *when* within its time bucket each
 *               slice executes.
 * Both default conservatively; set them to introduce unpredictability that
 * makes the order harder to detect and front-run.
 */

/** A random source returning a float in [0, 1). Injected for determinism. */
export type Rng = () => number;

/** Raised when slice-planning inputs are invalid. */
export class TwapScheduleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TwapScheduleError';
  }
}

export interface PlanSlicesOptions {
  /** Parent order size in base units. Must be >= `sliceCount`. */
  totalAmount: bigint;
  /** Number of child orders to split into. Must be >= 1. */
  sliceCount: number;
  /** Total execution window in milliseconds. 0 fires every slice immediately. */
  horizonMs: number;
  /**
   * Per-slice size randomization, in [0, 0.9]. 0 => equal-sized slices (classic
   * TWAP). 0.3 => each slice is the mean weight ±30%. The exact sum is always
   * preserved (every base unit of the parent order is allocated). Default 0.
   */
  amountJitterPct?: number;
  /**
   * Timing randomization, in [0, 1]. The horizon is divided into `sliceCount`
   * equal buckets; this is the fraction of each bucket over which the slice's
   * execution time is uniformly randomized (centered). 0 => fixed cadence at
   * bucket centers. 1 => uniformly random anywhere in the bucket. Default 0.5.
   */
  intervalJitterPct?: number;
  /**
   * Fire the first slice immediately (offset 0) instead of waiting for its
   * bucket position. Most operators expect a TWAP to "start now". Default true.
   */
  immediateFirstSlice?: boolean;
  /** Injectable RNG for deterministic planning. Default Math.random. */
  rng?: Rng;
}

/** Upper bound on size jitter so every slice keeps a positive weight. */
const MAX_AMOUNT_JITTER = 0.9;

/**
 * Builds the full execution plan: a sized, time-stamped list of slices in
 * execution order. The returned offsets are non-decreasing and every slice
 * amount is >= 1 base unit, with the amounts summing EXACTLY to `totalAmount`.
 */
export function planSlices(options: PlanSlicesOptions): TwapSlicePlan[] {
  const {
    totalAmount,
    sliceCount,
    horizonMs,
    amountJitterPct = 0,
    intervalJitterPct = 0.5,
    immediateFirstSlice = true,
    rng = Math.random,
  } = options;

  if (!Number.isInteger(sliceCount) || sliceCount < 1) {
    throw new TwapScheduleError(
      `sliceCount must be a positive integer (received ${sliceCount})`,
    );
  }
  if (totalAmount <= 0n) {
    throw new TwapScheduleError(
      `totalAmount must be > 0 (received ${totalAmount.toString()})`,
    );
  }
  if (totalAmount < BigInt(sliceCount)) {
    throw new TwapScheduleError(
      `totalAmount (${totalAmount.toString()}) is smaller than sliceCount ` +
        `(${sliceCount}); each slice needs at least 1 base unit. Reduce sliceCount.`,
    );
  }
  if (!Number.isFinite(horizonMs) || horizonMs < 0) {
    throw new TwapScheduleError(`horizonMs must be >= 0 (received ${horizonMs})`);
  }

  const amounts = distributeAmount(
    totalAmount,
    sliceCount,
    clamp(amountJitterPct, 0, MAX_AMOUNT_JITTER),
    rng,
  );
  const offsets = planOffsets(
    sliceCount,
    horizonMs,
    clamp(intervalJitterPct, 0, 1),
    immediateFirstSlice,
    rng,
  );

  const plans: TwapSlicePlan[] = [];
  let previousOffset = 0;
  for (let index = 0; index < sliceCount; index++) {
    const scheduledOffsetMs = offsets[index] ?? previousOffset;
    const delayBeforeMs = Math.max(0, scheduledOffsetMs - previousOffset);
    plans.push({
      index,
      amount: amounts[index] ?? 0n,
      delayBeforeMs,
      scheduledOffsetMs,
    });
    previousOffset = scheduledOffsetMs;
  }
  return plans;
}

/**
 * Splits `total` base units into `count` positive integer amounts that sum
 * EXACTLY to `total`.
 *
 * Each slice is first floored at 1 base unit (reserving `count` units), then
 * the remainder is allocated by per-slice weights. With `jitter == 0` the
 * allocation is uniform (an even split); with `jitter > 0` each weight is drawn
 * from [1 - jitter, 1 + jitter]. Integer (bigint) math throughout avoids any
 * floating-point drift, and a deterministic remainder pass guarantees the sum
 * is preserved to the last base unit.
 */
export function distributeAmount(
  total: bigint,
  count: number,
  jitter: number,
  rng: Rng = Math.random,
): bigint[] {
  if (count === 1) {
    return [total];
  }

  const countBig = BigInt(count);
  // Reserve one base unit per slice so none can round down to zero.
  const remaining = total - countBig;

  // Per-slice integer weights (scaled to avoid floating point in the ratio).
  const SCALE = 1_000_000;
  const weights: bigint[] = new Array<bigint>(count);
  let totalWeight = 0n;
  for (let i = 0; i < count; i++) {
    const factor = jitter === 0 ? 1 : 1 + jitter * (2 * rng() - 1);
    // factor is in [1 - jitter, 1 + jitter]; with jitter <= 0.9 it stays > 0.
    const w = BigInt(Math.max(1, Math.round(factor * SCALE)));
    weights[i] = w;
    totalWeight += w;
  }

  const extras: bigint[] = new Array<bigint>(count).fill(0n);
  let allocated = 0n;
  for (let i = 0; i < count; i++) {
    const share = (remaining * (weights[i] ?? 0n)) / totalWeight;
    extras[i] = share;
    allocated += share;
  }

  // Distribute the rounding remainder (< count) one base unit at a time.
  let leftover = remaining - allocated;
  for (let i = 0; leftover > 0n; i = (i + 1) % count) {
    extras[i] = (extras[i] ?? 0n) + 1n;
    leftover -= 1n;
  }

  return extras.map((extra) => 1n + extra);
}

/**
 * Computes the cumulative execution offset (ms from run start) for each slice.
 *
 * The horizon is divided into `count` equal, non-overlapping buckets; slice `i`
 * executes somewhere inside bucket `i`, so offsets are strictly ordered by
 * construction. `jitter` controls how much of each bucket the execution time
 * ranges over, centered in the bucket: 0 pins every slice to its bucket center
 * (a fixed cadence), 1 spreads uniformly across the whole bucket.
 */
export function planOffsets(
  count: number,
  horizonMs: number,
  jitter: number,
  immediateFirstSlice: boolean,
  rng: Rng = Math.random,
): number[] {
  const offsets: number[] = new Array<number>(count);
  const bucket = count > 0 ? horizonMs / count : 0;
  const usableWindow = bucket * jitter;
  const startPad = (bucket - usableWindow) / 2;

  for (let i = 0; i < count; i++) {
    if (i === 0 && immediateFirstSlice) {
      offsets[i] = 0;
      continue;
    }
    const withinBucket = startPad + rng() * usableWindow;
    offsets[i] = Math.round(i * bucket + withinBucket);
  }

  // Guard against any float rounding that could invert adjacent offsets.
  for (let i = 1; i < count; i++) {
    const prev = offsets[i - 1] ?? 0;
    if ((offsets[i] ?? 0) < prev) {
      offsets[i] = prev;
    }
  }
  return offsets;
}
