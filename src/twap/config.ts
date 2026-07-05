import { Commitment, Keypair, PublicKey } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';

import { loadKeypairFromFile, loadKeypairFromSecret } from '../config';
import { Logger } from '../logger';
import { ConnectionManager } from '../rpc/connectionManager';
import { TwapExecutor } from './executor';
import { JupiterClient } from './jupiterClient';
import { planSlices } from './scheduler';
import { SwapMode, TwapOrder, TwapSlicePlan } from './types';

/** Fully resolved configuration for a TWAP run. */
export interface TwapConfig {
  // --- RPC -------------------------------------------------------------------
  rpcEndpoints: string[];
  commitment: Commitment;

  // --- Order -----------------------------------------------------------------
  inputMint: PublicKey;
  outputMint: PublicKey;
  /** Parent order size in base units (input for ExactIn, output for ExactOut). */
  totalAmount: bigint;
  swapMode: SwapMode;

  // --- Wallet (bears a secret key; never logged) -----------------------------
  wallet: Keypair;

  // --- Slicing / schedule ----------------------------------------------------
  sliceCount: number;
  horizonMs: number;
  amountJitterPct: number;
  intervalJitterPct: number;
  immediateFirstSlice: boolean;

  // --- Pricing / routing -----------------------------------------------------
  slippageBps: number;
  maxPriceImpactPct: number;
  minOutPerInBaseUnits?: number;
  haltOnGuardBreach: boolean;
  restrictIntermediateTokens: boolean;
  onlyDirectRoutes: boolean;
  maxAccounts?: number;
  dexes?: string[];
  excludeDexes?: string[];
  platformFeeBps?: number;

  // --- Transaction landing ---------------------------------------------------
  wrapAndUnwrapSol: boolean;
  dynamicComputeUnitLimit: boolean;
  priorityFeeLamports: number | 'auto';

  // --- Reliability -----------------------------------------------------------
  maxRetriesPerSlice: number;
  maxConsecutiveFailures: number;
  pollIntervalMs: number;
  rebroadcastIntervalMs: number;
  maxConfirmWaitMs: number;

  // --- Safety ----------------------------------------------------------------
  preflightSimulate: boolean;
  preflightBalanceCheck: boolean;
  /** True unless EXECUTE=true; a dry run quotes/builds/simulates but never sends. */
  dryRun: boolean;

  // --- Jupiter API -----------------------------------------------------------
  jupiterBaseUrl?: string;
  jupiterApiKey?: string;
  jupiterSwapApiPath?: string;
}

type Env = Record<string, string | undefined>;

/** Common base58 mint aliases accepted for the input/output token. */
const MINT_ALIASES: Record<string, string> = {
  SOL: NATIVE_MINT.toBase58(),
  WSOL: NATIVE_MINT.toBase58(),
  NATIVE: NATIVE_MINT.toBase58(),
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  USDT: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
};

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

function parseStringList(value: string | undefined): string[] | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const list = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return list.length > 0 ? list : undefined;
}

function parseSwapMode(value: string | undefined): SwapMode {
  switch ((value ?? '').trim().toLowerCase()) {
    case '':
    case 'exactin':
    case 'in':
      return SwapMode.ExactIn;
    case 'exactout':
    case 'out':
      return SwapMode.ExactOut;
    default:
      throw new Error(
        `Unknown TWAP_SWAP_MODE "${value}". Use "ExactIn" or "ExactOut".`,
      );
  }
}

/** Resolves a mint from a base58 address or a known alias (SOL/USDC/...). */
function parseMint(value: string | undefined, label: string): PublicKey {
  const raw = (value ?? '').trim();
  if (raw === '') {
    throw new Error(`${label} is required`);
  }
  const aliased = MINT_ALIASES[raw.toUpperCase()] ?? raw;
  try {
    return new PublicKey(aliased);
  } catch {
    throw new Error(`${label} is not a valid mint address or alias ("${raw}")`);
  }
}

/** Parses a non-negative base-unit amount (a big integer) from a string. */
function parseBaseUnitAmount(value: string | undefined, label: string): bigint {
  const raw = (value ?? '').trim();
  if (raw === '') {
    throw new Error(`${label} is required (in base units, e.g. lamports for SOL)`);
  }
  // Reject decimals/scientific notation: amounts must be whole base units.
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `${label} must be a whole number of base units (got "${raw}"). ` +
        'Convert UI amounts to base units (multiply by 10^decimals).',
    );
  }
  const parsed = BigInt(raw);
  if (parsed <= 0n) {
    throw new Error(`${label} must be greater than 0`);
  }
  return parsed;
}

/** Parses the priority-fee policy: a lamport integer or the string "auto". */
function parsePriorityFee(value: string | undefined): number | 'auto' {
  const raw = (value ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'auto') {
    return 'auto';
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`TWAP_PRIORITY_FEE_LAMPORTS must be "auto" or a non-negative integer`);
  }
  return parsed;
}

/**
 * Loads the TWAP wallet keypair from the environment. Prefers TWAP_WALLET_* and
 * falls back to PAYER_* so a wallet already configured for the project can be
 * reused.
 *
 * @throws Error if no wallet secret/path is configured.
 */
export function loadTwapWalletKeypair(env: Env = process.env): Keypair {
  const secret = env.TWAP_WALLET_SECRET_KEY ?? env.PAYER_SECRET_KEY;
  if (secret && secret.trim() !== '') {
    return loadKeypairFromSecret(secret);
  }
  const path = env.TWAP_WALLET_KEYPAIR_PATH ?? env.PAYER_KEYPAIR_PATH;
  if (path && path.trim() !== '') {
    return loadKeypairFromFile(path.trim());
  }
  throw new Error(
    'No TWAP wallet configured. Set TWAP_WALLET_KEYPAIR_PATH or ' +
      'TWAP_WALLET_SECRET_KEY (PAYER_* is accepted as a fallback).',
  );
}

/** Builds a {@link TwapConfig} from environment variables. */
export function loadTwapConfigFromEnv(env: Env = process.env): TwapConfig {
  const rpcEndpoints = (env.RPC_ENDPOINTS ?? 'https://api.mainnet-beta.solana.com')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e.length > 0);

  const swapMode = parseSwapMode(env.TWAP_SWAP_MODE);
  const inputMint = parseMint(env.TWAP_INPUT_MINT, 'TWAP_INPUT_MINT');
  const outputMint = parseMint(env.TWAP_OUTPUT_MINT, 'TWAP_OUTPUT_MINT');
  if (inputMint.equals(outputMint)) {
    throw new Error('TWAP_INPUT_MINT and TWAP_OUTPUT_MINT must differ');
  }

  const sliceCount = parseInteger(env.TWAP_SLICES, 10);
  if (sliceCount < 1) {
    throw new Error('TWAP_SLICES must be >= 1');
  }

  const minOutRaw = parseFloatOr(env.TWAP_MIN_OUT_PER_IN_BASE_UNITS, Number.NaN);
  const maxAccounts = env.TWAP_MAX_ACCOUNTS
    ? parseInteger(env.TWAP_MAX_ACCOUNTS, 0)
    : undefined;
  const platformFeeBps = env.TWAP_PLATFORM_FEE_BPS
    ? parseInteger(env.TWAP_PLATFORM_FEE_BPS, 0)
    : undefined;

  return {
    rpcEndpoints,
    commitment: (env.COMMITMENT ?? 'confirmed') as Commitment,

    inputMint,
    outputMint,
    totalAmount: parseBaseUnitAmount(env.TWAP_TOTAL_AMOUNT, 'TWAP_TOTAL_AMOUNT'),
    swapMode,

    wallet: loadTwapWalletKeypair(env),

    sliceCount,
    horizonMs: parseInteger(env.TWAP_HORIZON_MS, 30 * 60_000),
    amountJitterPct: parseFloatOr(env.TWAP_AMOUNT_JITTER_PCT, 0),
    intervalJitterPct: parseFloatOr(env.TWAP_INTERVAL_JITTER_PCT, 0.5),
    immediateFirstSlice: parseBoolean(env.TWAP_IMMEDIATE_FIRST_SLICE, true),

    slippageBps: parseInteger(env.TWAP_SLIPPAGE_BPS, 50),
    maxPriceImpactPct: parseFloatOr(env.TWAP_MAX_PRICE_IMPACT_PCT, 0.01),
    ...(Number.isFinite(minOutRaw) ? { minOutPerInBaseUnits: minOutRaw } : {}),
    haltOnGuardBreach: parseBoolean(env.TWAP_HALT_ON_GUARD_BREACH, true),
    restrictIntermediateTokens: parseBoolean(env.TWAP_RESTRICT_INTERMEDIATE_TOKENS, true),
    onlyDirectRoutes: parseBoolean(env.TWAP_ONLY_DIRECT_ROUTES, false),
    ...(maxAccounts && maxAccounts > 0 ? { maxAccounts } : {}),
    ...(parseStringList(env.TWAP_DEXES) ? { dexes: parseStringList(env.TWAP_DEXES) } : {}),
    ...(parseStringList(env.TWAP_EXCLUDE_DEXES)
      ? { excludeDexes: parseStringList(env.TWAP_EXCLUDE_DEXES) }
      : {}),
    ...(platformFeeBps && platformFeeBps > 0 ? { platformFeeBps } : {}),

    wrapAndUnwrapSol: parseBoolean(env.TWAP_WRAP_AND_UNWRAP_SOL, true),
    dynamicComputeUnitLimit: parseBoolean(env.TWAP_DYNAMIC_COMPUTE_UNIT_LIMIT, true),
    priorityFeeLamports: parsePriorityFee(env.TWAP_PRIORITY_FEE_LAMPORTS),

    maxRetriesPerSlice: parseInteger(env.TWAP_MAX_RETRIES_PER_SLICE, 3),
    maxConsecutiveFailures: parseInteger(env.TWAP_MAX_CONSECUTIVE_FAILURES, 3),
    pollIntervalMs: parseInteger(env.TWAP_POLL_INTERVAL_MS, 2_000),
    rebroadcastIntervalMs: parseInteger(env.TWAP_REBROADCAST_INTERVAL_MS, 4_000),
    maxConfirmWaitMs: parseInteger(env.TWAP_CONFIRM_TIMEOUT_MS, 90_000),

    preflightSimulate: parseBoolean(env.TWAP_PREFLIGHT_SIMULATE, true),
    preflightBalanceCheck: parseBoolean(env.TWAP_PREFLIGHT_BALANCE_CHECK, true),
    dryRun: !parseBoolean(env.EXECUTE, false),

    ...(env.TWAP_JUPITER_BASE_URL && env.TWAP_JUPITER_BASE_URL.trim() !== ''
      ? { jupiterBaseUrl: env.TWAP_JUPITER_BASE_URL.trim() }
      : {}),
    ...(env.TWAP_JUPITER_API_KEY && env.TWAP_JUPITER_API_KEY.trim() !== ''
      ? { jupiterApiKey: env.TWAP_JUPITER_API_KEY.trim() }
      : {}),
    ...(env.TWAP_JUPITER_SWAP_API_PATH && env.TWAP_JUPITER_SWAP_API_PATH.trim() !== ''
      ? { jupiterSwapApiPath: env.TWAP_JUPITER_SWAP_API_PATH.trim() }
      : {}),
  };
}

/** The validated parent order derived from config. */
export function buildTwapOrder(config: TwapConfig): TwapOrder {
  return {
    inputMint: config.inputMint,
    outputMint: config.outputMint,
    totalAmount: config.totalAmount,
    swapMode: config.swapMode,
  };
}

/**
 * Builds the slice plan from config. `rng` is injectable so a caller can seed
 * planning deterministically (e.g. for previews or tests).
 */
export function buildTwapPlan(config: TwapConfig, rng?: () => number): TwapSlicePlan[] {
  return planSlices({
    totalAmount: config.totalAmount,
    sliceCount: config.sliceCount,
    horizonMs: config.horizonMs,
    amountJitterPct: config.amountJitterPct,
    intervalJitterPct: config.intervalJitterPct,
    immediateFirstSlice: config.immediateFirstSlice,
    ...(rng ? { rng } : {}),
  });
}

export interface CreatedTwapExecutor {
  executor: TwapExecutor;
  connectionManager: ConnectionManager;
  jupiterClient: JupiterClient;
  config: TwapConfig;
}

/** Wires a ready-to-use {@link TwapExecutor} from a config object. */
export function createTwapExecutor(
  config: TwapConfig,
  logger?: Logger,
): CreatedTwapExecutor {
  const connectionManager = new ConnectionManager({
    endpoints: config.rpcEndpoints,
    commitment: config.commitment,
    ...(logger ? { logger: logger.child('rpc') } : {}),
  });

  const jupiterClient = new JupiterClient({
    ...(config.jupiterBaseUrl ? { baseUrl: config.jupiterBaseUrl } : {}),
    ...(config.jupiterApiKey ? { apiKey: config.jupiterApiKey } : {}),
    ...(config.jupiterSwapApiPath ? { swapApiPath: config.jupiterSwapApiPath } : {}),
    ...(logger ? { logger: logger.child('jupiter') } : {}),
  });

  const executor = new TwapExecutor({
    connectionManager,
    jupiterClient,
    wallet: config.wallet,
    ...(logger ? { logger } : {}),
    slippageBps: config.slippageBps,
    maxPriceImpactPct: config.maxPriceImpactPct,
    ...(config.minOutPerInBaseUnits !== undefined
      ? { minOutPerInBaseUnits: config.minOutPerInBaseUnits }
      : {}),
    haltOnGuardBreach: config.haltOnGuardBreach,
    restrictIntermediateTokens: config.restrictIntermediateTokens,
    onlyDirectRoutes: config.onlyDirectRoutes,
    ...(config.maxAccounts !== undefined ? { maxAccounts: config.maxAccounts } : {}),
    ...(config.dexes !== undefined ? { dexes: config.dexes } : {}),
    ...(config.excludeDexes !== undefined ? { excludeDexes: config.excludeDexes } : {}),
    ...(config.platformFeeBps !== undefined
      ? { platformFeeBps: config.platformFeeBps }
      : {}),
    wrapAndUnwrapSol: config.wrapAndUnwrapSol,
    dynamicComputeUnitLimit: config.dynamicComputeUnitLimit,
    priorityFeeLamports: config.priorityFeeLamports,
    maxRetriesPerSlice: config.maxRetriesPerSlice,
    maxConsecutiveFailures: config.maxConsecutiveFailures,
    pollIntervalMs: config.pollIntervalMs,
    rebroadcastIntervalMs: config.rebroadcastIntervalMs,
    maxConfirmWaitMs: config.maxConfirmWaitMs,
    preflightSimulate: config.preflightSimulate,
    preflightBalanceCheck: config.preflightBalanceCheck,
    dryRun: config.dryRun,
  });

  return { executor, connectionManager, jupiterClient, config };
}

/** Convenience: build a TWAP executor straight from environment variables. */
export function createTwapExecutorFromEnv(env: Env = process.env): CreatedTwapExecutor {
  return createTwapExecutor(loadTwapConfigFromEnv(env));
}
