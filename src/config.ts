import { readFileSync } from 'fs';

import { Commitment, Keypair } from '@solana/web3.js';
import bs58 from 'bs58';

import {
  BLOCK_ENGINE_HOSTS,
  BlockEngineRegion,
  normalizeBlockEngineHost,
} from './constants';
import { JitoBundleClient } from './jito/bundleClient';
import { TipCalculator } from './jito/tipCalculator';
import { ConnectionManager } from './rpc/connectionManager';
import { BundleService } from './service/bundleService';
import { TipTier } from './types';

export interface JitoProtectConfig {
  rpcEndpoints: string[];
  commitment: Commitment;
  blockEngineHost: string;
  authKeypair?: Keypair;
  defaultTier: TipTier;
  minTipLamports: number;
  maxTipLamports: number;
  congestion: {
    enabled: boolean;
    baselineMicroLamports: number;
    maxMultiplier: number;
  };
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
  maxRetries: number;
  landConfirmTimeoutMs: number;
  preflightSimulate: boolean;
}

export interface CreatedBundleService {
  service: BundleService;
  connectionManager: ConnectionManager;
  bundleClient: JitoBundleClient;
  tipCalculator: TipCalculator;
  config: JitoProtectConfig;
}

/** Loads a Keypair from a JSON byte-array file (Solana CLI keypair format). */
export function loadKeypairFromFile(path: string): Keypair {
  const contents = readFileSync(path, 'utf-8');
  const bytes = JSON.parse(contents) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}

/** Loads a Keypair from a base58 string or a JSON byte-array string. */
export function loadKeypairFromSecret(secret: string): Keypair {
  const trimmed = secret.trim();
  if (trimmed.startsWith('[')) {
    const bytes = JSON.parse(trimmed) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(bytes));
  }
  return Keypair.fromSecretKey(bs58.decode(trimmed));
}

function parseTier(value: string | undefined, fallback: TipTier): TipTier {
  switch ((value ?? '').toUpperCase()) {
    case 'LOW':
      return TipTier.Low;
    case 'MEDIUM':
      return TipTier.Medium;
    case 'HIGH':
      return TipTier.High;
    case 'ULTRA':
      return TipTier.Ultra;
    default:
      return fallback;
  }
}

function parseInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseFloatOr(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

/** Accepts either a region key (e.g. "frankfurt") or a full/partial host. */
export function resolveBlockEngineHost(input: string | undefined): string {
  const value = (input ?? '').trim();
  if (value === '') {
    return BLOCK_ENGINE_HOSTS.mainnet;
  }
  if (value in BLOCK_ENGINE_HOSTS) {
    return BLOCK_ENGINE_HOSTS[value as BlockEngineRegion];
  }
  return normalizeBlockEngineHost(value);
}

type Env = Record<string, string | undefined>;

/** Builds a config object from environment variables. */
export function loadConfigFromEnv(env: Env = process.env): JitoProtectConfig {
  const rpcEndpoints = (env.RPC_ENDPOINTS ?? 'https://api.mainnet-beta.solana.com')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e.length > 0);

  const commitment = (env.COMMITMENT ?? 'confirmed') as Commitment;

  let authKeypair: Keypair | undefined;
  if (env.AUTH_KEYPAIR_PATH && env.AUTH_KEYPAIR_PATH.trim() !== '') {
    authKeypair = loadKeypairFromFile(env.AUTH_KEYPAIR_PATH.trim());
  }

  const computeUnitLimit = env.COMPUTE_UNIT_LIMIT
    ? parseInteger(env.COMPUTE_UNIT_LIMIT, 0)
    : undefined;
  const computeUnitPriceMicroLamports = env.COMPUTE_UNIT_PRICE_MICROLAMPORTS
    ? parseInteger(env.COMPUTE_UNIT_PRICE_MICROLAMPORTS, 0)
    : undefined;

  return {
    rpcEndpoints,
    commitment,
    blockEngineHost: resolveBlockEngineHost(env.BLOCK_ENGINE_HOST),
    authKeypair,
    defaultTier: parseTier(env.TIP_TIER, TipTier.Medium),
    minTipLamports: parseInteger(env.MIN_TIP_LAMPORTS, 1_000),
    maxTipLamports: parseInteger(env.MAX_TIP_LAMPORTS, 10_000_000),
    congestion: {
      enabled: parseBoolean(env.TIP_CONGESTION_ENABLED, true),
      baselineMicroLamports: parseInteger(
        env.TIP_CONGESTION_BASELINE_MICROLAMPORTS,
        100_000,
      ),
      maxMultiplier: parseFloatOr(env.TIP_CONGESTION_MAX_MULTIPLIER, 1.5),
    },
    computeUnitLimit:
      computeUnitLimit && computeUnitLimit > 0 ? computeUnitLimit : undefined,
    computeUnitPriceMicroLamports:
      computeUnitPriceMicroLamports && computeUnitPriceMicroLamports > 0
        ? computeUnitPriceMicroLamports
        : undefined,
    maxRetries: parseInteger(env.BUNDLE_MAX_RETRIES, 3),
    landConfirmTimeoutMs: parseInteger(env.BUNDLE_LAND_TIMEOUT_MS, 45_000),
    preflightSimulate: parseBoolean(env.BUNDLE_PREFLIGHT_SIMULATE, true),
  };
}

/** Wires a ready-to-use {@link BundleService} from a config object. */
export function createBundleService(
  config: JitoProtectConfig,
): CreatedBundleService {
  const connectionManager = new ConnectionManager({
    endpoints: config.rpcEndpoints,
    commitment: config.commitment,
  });

  const tipCalculator = new TipCalculator(
    {
      minTipLamports: config.minTipLamports,
      maxTipLamports: config.maxTipLamports,
      congestion: config.congestion,
    },
    connectionManager,
  );

  const bundleClient = new JitoBundleClient(
    config.blockEngineHost,
    config.authKeypair,
  );

  const service = new BundleService({
    connectionManager,
    bundleClient,
    tipCalculator,
    defaultTier: config.defaultTier,
    maxRetries: config.maxRetries,
    landConfirmTimeoutMs: config.landConfirmTimeoutMs,
    preflightSimulate: config.preflightSimulate,
    computeUnitLimit: config.computeUnitLimit,
    computeUnitPriceMicroLamports: config.computeUnitPriceMicroLamports,
  });

  return { service, connectionManager, bundleClient, tipCalculator, config };
}

/** Convenience: build a service straight from environment variables. */
export function createBundleServiceFromEnv(env: Env = process.env): CreatedBundleService {
  return createBundleService(loadConfigFromEnv(env));
}
