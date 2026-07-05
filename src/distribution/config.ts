import { Commitment, Keypair, PublicKey } from '@solana/web3.js';

import { loadKeypairFromFile, loadKeypairFromSecret } from '../config';
import { Logger } from '../logger';
import { ConnectionManager } from '../rpc/connectionManager';
import { Distributor } from './distributor';
import { AssetKind } from './types';

/** Fully resolved configuration for a distribution run. */
export interface DistributionConfig {
  rpcEndpoints: string[];
  commitment: Commitment;
  asset: AssetKind;
  /** Required when `asset` is {@link AssetKind.SplToken}. */
  mint?: PublicKey;
  /** The single source wallet. Bears a secret key; never logged. */
  treasury: Keypair;
  /** Path to the recipients JSON file. */
  recipientsFile?: string;
  maxRetries: number;
  pollIntervalMs: number;
  rebroadcastIntervalMs: number;
  maxConfirmWaitMs: number;
  preflightSimulate: boolean;
  preflightBalanceCheck: boolean;
  stopOnError: boolean;
  /** True unless EXECUTE=true; a dry run builds/simulates but never broadcasts. */
  dryRun: boolean;
  computeUnitLimit?: number;
  computeUnitPriceMicroLamports?: number;
  delayBetweenTransfersMs: number;
  allowSelfTransfer: boolean;
  allowOwnerOffCurve: boolean;
}

type Env = Record<string, string | undefined>;

function parseInteger(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

function parseAsset(value: string | undefined): AssetKind {
  switch ((value ?? '').trim().toUpperCase()) {
    case '':
    case 'SOL':
    case 'NATIVE':
      return AssetKind.Sol;
    case 'SPL':
    case 'SPL_TOKEN':
    case 'TOKEN':
      return AssetKind.SplToken;
    default:
      throw new Error(
        `Unknown DISTRIBUTION_ASSET "${value}". Use "SOL" or "SPL_TOKEN".`,
      );
  }
}

/**
 * Loads the treasury keypair from the environment. Prefers TREASURY_* and
 * falls back to PAYER_* so a wallet already configured for the rest of the
 * project can be reused.
 *
 * @throws Error if no treasury secret/path is configured.
 */
export function loadTreasuryKeypair(env: Env = process.env): Keypair {
  const secret = env.TREASURY_SECRET_KEY ?? env.PAYER_SECRET_KEY;
  if (secret && secret.trim() !== '') {
    return loadKeypairFromSecret(secret);
  }
  const path = env.TREASURY_KEYPAIR_PATH ?? env.PAYER_KEYPAIR_PATH;
  if (path && path.trim() !== '') {
    return loadKeypairFromFile(path.trim());
  }
  throw new Error(
    'No treasury wallet configured. Set TREASURY_KEYPAIR_PATH or ' +
      'TREASURY_SECRET_KEY (PAYER_* is accepted as a fallback).',
  );
}

/** Builds a {@link DistributionConfig} from environment variables. */
export function loadDistributionConfigFromEnv(
  env: Env = process.env,
): DistributionConfig {
  const rpcEndpoints = (env.RPC_ENDPOINTS ?? 'https://api.mainnet-beta.solana.com')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e.length > 0);

  const asset = parseAsset(env.DISTRIBUTION_ASSET);

  let mint: PublicKey | undefined;
  const mintRaw = (env.DISTRIBUTION_MINT ?? '').trim();
  if (asset === AssetKind.SplToken) {
    if (mintRaw === '') {
      throw new Error('DISTRIBUTION_MINT is required when DISTRIBUTION_ASSET=SPL_TOKEN');
    }
    try {
      mint = new PublicKey(mintRaw);
    } catch {
      throw new Error(`DISTRIBUTION_MINT is not a valid public key ("${mintRaw}")`);
    }
  }

  const computeUnitLimit = env.COMPUTE_UNIT_LIMIT
    ? parseInteger(env.COMPUTE_UNIT_LIMIT, 0)
    : undefined;
  const computeUnitPriceMicroLamports = env.COMPUTE_UNIT_PRICE_MICROLAMPORTS
    ? parseInteger(env.COMPUTE_UNIT_PRICE_MICROLAMPORTS, 0)
    : undefined;

  return {
    rpcEndpoints,
    commitment: (env.COMMITMENT ?? 'confirmed') as Commitment,
    asset,
    ...(mint ? { mint } : {}),
    treasury: loadTreasuryKeypair(env),
    ...(env.RECIPIENTS_FILE && env.RECIPIENTS_FILE.trim() !== ''
      ? { recipientsFile: env.RECIPIENTS_FILE.trim() }
      : {}),
    maxRetries: parseInteger(env.DISTRIBUTION_MAX_RETRIES, 3),
    pollIntervalMs: parseInteger(env.DISTRIBUTION_POLL_INTERVAL_MS, 2_000),
    rebroadcastIntervalMs: parseInteger(env.DISTRIBUTION_REBROADCAST_INTERVAL_MS, 4_000),
    maxConfirmWaitMs: parseInteger(env.DISTRIBUTION_CONFIRM_TIMEOUT_MS, 90_000),
    preflightSimulate: parseBoolean(env.DISTRIBUTION_PREFLIGHT_SIMULATE, true),
    preflightBalanceCheck: parseBoolean(env.DISTRIBUTION_PREFLIGHT_BALANCE_CHECK, true),
    stopOnError: parseBoolean(env.DISTRIBUTION_STOP_ON_ERROR, false),
    dryRun: !parseBoolean(env.EXECUTE, false),
    computeUnitLimit:
      computeUnitLimit && computeUnitLimit > 0 ? computeUnitLimit : undefined,
    computeUnitPriceMicroLamports:
      computeUnitPriceMicroLamports && computeUnitPriceMicroLamports > 0
        ? computeUnitPriceMicroLamports
        : undefined,
    delayBetweenTransfersMs: parseInteger(env.DISTRIBUTION_DELAY_MS, 0),
    allowSelfTransfer: parseBoolean(env.DISTRIBUTION_ALLOW_SELF_TRANSFER, false),
    allowOwnerOffCurve: parseBoolean(env.DISTRIBUTION_ALLOW_OWNER_OFF_CURVE, false),
  };
}

export interface CreatedDistributor {
  distributor: Distributor;
  connectionManager: ConnectionManager;
  config: DistributionConfig;
}

/** Wires a ready-to-use {@link Distributor} from a config object. */
export function createDistributor(
  config: DistributionConfig,
  logger?: Logger,
): CreatedDistributor {
  const connectionManager = new ConnectionManager({
    endpoints: config.rpcEndpoints,
    commitment: config.commitment,
    ...(logger ? { logger: logger.child('rpc') } : {}),
  });

  const distributor = new Distributor({
    connectionManager,
    ...(logger ? { logger } : {}),
    maxRetries: config.maxRetries,
    pollIntervalMs: config.pollIntervalMs,
    rebroadcastIntervalMs: config.rebroadcastIntervalMs,
    maxConfirmWaitMs: config.maxConfirmWaitMs,
    preflightSimulate: config.preflightSimulate,
    preflightBalanceCheck: config.preflightBalanceCheck,
    stopOnError: config.stopOnError,
    dryRun: config.dryRun,
    delayBetweenTransfersMs: config.delayBetweenTransfersMs,
    allowSelfTransfer: config.allowSelfTransfer,
    allowOwnerOffCurve: config.allowOwnerOffCurve,
    ...(config.computeUnitLimit !== undefined
      ? { computeUnitLimit: config.computeUnitLimit }
      : {}),
    ...(config.computeUnitPriceMicroLamports !== undefined
      ? { computeUnitPriceMicroLamports: config.computeUnitPriceMicroLamports }
      : {}),
  });

  return { distributor, connectionManager, config };
}

/** Convenience: build a distributor straight from environment variables. */
export function createDistributorFromEnv(env: Env = process.env): CreatedDistributor {
  return createDistributor(loadDistributionConfigFromEnv(env));
}
