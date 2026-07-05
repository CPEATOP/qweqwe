import { LAMPORTS_PER_SOL, PublicKey } from '@solana/web3.js';

import { JITO_TIP_FLOOR_URL } from '../constants';
import { Logger, rootLogger } from '../logger';
import { ConnectionManager } from '../rpc/connectionManager';
import { TipFloorSample, TipQuote, TipTier } from '../types';
import { clamp, toError, withTimeout } from '../util';

export interface CongestionOptions {
  enabled: boolean;
  /**
   * Recent median prioritization fee (micro-lamports per CU) that is treated as
   * a "1x" network. Higher observed fees scale the tip up proportionally.
   */
  baselineMicroLamports: number;
  /** Hard cap on the congestion multiplier so a spike can't blow the budget. */
  maxMultiplier: number;
  /** Optional writable accounts to scope the prioritization-fee sample. */
  writableAccounts?: PublicKey[];
}

export interface TipCalculatorOptions {
  tipFloorUrl?: string;
  /** Lower bound; Jito needs a positive tip and dust never lands. */
  minTipLamports?: number;
  /** Upper bound; protects against overpaying during extreme spikes. */
  maxTipLamports?: number;
  congestion?: Partial<CongestionOptions>;
  /** Used when the tip-floor endpoint is unreachable. */
  fallbackTipLamports?: Partial<Record<TipTier, number>>;
  /** How long a tip-floor sample is reused before refetching. */
  cacheTtlMs?: number;
  fetchTimeoutMs?: number;
  logger?: Logger;
}

export interface ComputeTipOverrides {
  /** Extra multiplier applied after congestion scaling (used by retries). */
  extraMultiplier?: number;
}

const DEFAULT_FALLBACK: Record<TipTier, number> = {
  [TipTier.Low]: 10_000,
  [TipTier.Medium]: 100_000,
  [TipTier.High]: 500_000,
  [TipTier.Ultra]: 1_000_000,
};

const DEFAULT_CONGESTION: CongestionOptions = {
  enabled: true,
  baselineMicroLamports: 100_000,
  maxMultiplier: 1.5,
};

/** Returns the p-th percentile (0..100) of a numeric array using nearest-rank. */
function percentile(values: number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = clamp(rank - 1, 0, sorted.length - 1);
  return sorted[index] ?? 0;
}

/**
 * Resolves a competitive Jito tip from the live tip floor, scaled by recent
 * on-chain congestion and clamped to a configured budget. The tip floor (landed
 * tips over a recent window) is the primary signal; the prioritization-fee
 * multiplier is a conservative secondary booster.
 */
export class TipCalculator {
  private readonly tipFloorUrl: string;
  private readonly minTipLamports: number;
  private readonly maxTipLamports: number;
  private readonly congestion: CongestionOptions;
  private readonly fallback: Record<TipTier, number>;
  private readonly cacheTtlMs: number;
  private readonly fetchTimeoutMs: number;
  private readonly logger: Logger;
  private readonly connectionManager?: ConnectionManager;
  private cache?: { fetchedAt: number; sample: TipFloorSample };

  constructor(
    options: TipCalculatorOptions = {},
    connectionManager?: ConnectionManager,
  ) {
    this.tipFloorUrl = options.tipFloorUrl ?? JITO_TIP_FLOOR_URL;
    this.minTipLamports = options.minTipLamports ?? 1_000;
    this.maxTipLamports = options.maxTipLamports ?? 10_000_000;
    this.congestion = { ...DEFAULT_CONGESTION, ...options.congestion };
    this.fallback = { ...DEFAULT_FALLBACK, ...options.fallbackTipLamports };
    this.cacheTtlMs = options.cacheTtlMs ?? 2_000;
    this.fetchTimeoutMs = options.fetchTimeoutMs ?? 2_000;
    this.logger = options.logger ?? rootLogger.child('tip');
    this.connectionManager = connectionManager;

    if (this.minTipLamports > this.maxTipLamports) {
      throw new Error(
        `minTipLamports (${this.minTipLamports}) cannot exceed maxTipLamports (${this.maxTipLamports})`,
      );
    }
  }

  /** Fetches and caches the latest tip-floor sample. Returns null on failure. */
  async getTipFloor(): Promise<TipFloorSample | null> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < this.cacheTtlMs) {
      return this.cache.sample;
    }
    try {
      const response = await withTimeout(
        fetch(this.tipFloorUrl, { headers: { accept: 'application/json' } }),
        this.fetchTimeoutMs,
        'tip_floor',
      );
      if (!response.ok) {
        throw new Error(`tip-floor HTTP ${response.status}`);
      }
      const payload = (await response.json()) as TipFloorSample[];
      const sample = Array.isArray(payload) ? payload[0] : undefined;
      if (!sample || typeof sample.landed_tips_50th_percentile !== 'number') {
        throw new Error('tip-floor response missing expected fields');
      }
      this.cache = { fetchedAt: now, sample };
      return sample;
    } catch (err) {
      this.logger.warn('Tip-floor fetch failed; will use fallback tiers', {
        error: toError(err).message,
      });
      return null;
    }
  }

  /** SOL-denominated tip floor value for a tier. */
  private percentileForTier(sample: TipFloorSample, tier: TipTier): number {
    switch (tier) {
      case TipTier.Low:
        return sample.landed_tips_50th_percentile;
      case TipTier.Medium:
        return sample.landed_tips_75th_percentile;
      case TipTier.High:
        return sample.landed_tips_95th_percentile;
      case TipTier.Ultra:
        return sample.landed_tips_99th_percentile;
      default:
        return sample.landed_tips_75th_percentile;
    }
  }

  /** Derives a >=1 multiplier from recent prioritization fees. */
  private async congestionMultiplier(): Promise<number> {
    if (!this.congestion.enabled || !this.connectionManager) {
      return 1;
    }
    try {
      const fees = await this.connectionManager.getRecentPrioritizationFees(
        this.congestion.writableAccounts,
      );
      const positive = fees
        .map((f) => f.prioritizationFee)
        .filter((v) => Number.isFinite(v) && v > 0);
      if (positive.length === 0) {
        return 1;
      }
      const median = percentile(positive, 50);
      const raw = median / this.congestion.baselineMicroLamports;
      return clamp(raw, 1, this.congestion.maxMultiplier);
    } catch (err) {
      this.logger.debug('Congestion sampling failed; multiplier=1', {
        error: toError(err).message,
      });
      return 1;
    }
  }

  /**
   * Computes a final tip for the requested tier. Always returns a positive,
   * clamped lamports value alongside a transparent breakdown.
   */
  async computeTip(
    tier: TipTier,
    overrides: ComputeTipOverrides = {},
  ): Promise<TipQuote> {
    const sample = await this.getTipFloor();
    const multiplier = await this.congestionMultiplier();
    const extra =
      overrides.extraMultiplier && overrides.extraMultiplier > 0
        ? overrides.extraMultiplier
        : 1;

    let basePercentileLamports: number;
    let source: TipQuote['source'];
    if (sample) {
      const sol = this.percentileForTier(sample, tier);
      basePercentileLamports = Math.max(
        0,
        Math.round(sol * LAMPORTS_PER_SOL),
      );
      source = 'tip_floor';
    } else {
      basePercentileLamports = this.fallback[tier];
      source = 'fallback';
    }

    const scaled = Math.round(basePercentileLamports * multiplier * extra);
    const lamports = clamp(scaled, this.minTipLamports, this.maxTipLamports);

    return {
      tier,
      lamports,
      basePercentileLamports,
      congestionMultiplier: multiplier,
      source,
    };
  }
}
