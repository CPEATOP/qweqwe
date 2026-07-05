import { PublicKey, VersionedTransaction } from '@solana/web3.js';

import { Logger, rootLogger } from '../logger';
import { backoffDelay, sleep, toError } from '../util';
import { JupiterQuote, SwapMode } from './types';

/**
 * Default Jupiter API host. `api.jup.ag` serves keyless traffic at a low rate
 * limit (good for testing) and unlocks higher limits with an `x-api-key`. Point
 * this at `lite-api.jup.ag` or a self-hosted instance via configuration.
 */
export const DEFAULT_JUPITER_BASE_URL = 'https://api.jup.ag';

/** Path prefix for the Swap (Metis) V1 endpoints, relative to the base URL. */
export const DEFAULT_SWAP_API_PATH = '/swap/v1';

/** Raised when the Jupiter API returns a non-2xx response or invalid payload. */
export class JupiterApiError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly body?: string,
  ) {
    super(message);
    this.name = 'JupiterApiError';
  }
}

/** Raised specifically when no route exists for the requested pair/size. */
export class NoRouteError extends JupiterApiError {
  constructor(message: string, status?: number, body?: string) {
    super(message, status, body);
    this.name = 'NoRouteError';
  }
}

export interface JupiterClientOptions {
  /** API host, no trailing slash. Default {@link DEFAULT_JUPITER_BASE_URL}. */
  baseUrl?: string;
  /** Path prefix for the swap endpoints. Default {@link DEFAULT_SWAP_API_PATH}. */
  swapApiPath?: string;
  /** Optional API key, sent as the `x-api-key` header for higher rate limits. */
  apiKey?: string;
  /** Per-request timeout in ms. Default 15000. */
  requestTimeoutMs?: number;
  /** Retries for transient (network / 429 / 5xx) failures. Default 3. */
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  logger?: Logger;
}

/** Parameters for a quote request (`GET /swap/v1/quote`). */
export interface QuoteParams {
  inputMint: PublicKey | string;
  outputMint: PublicKey | string;
  /** Amount in base units: input for ExactIn, output for ExactOut. */
  amount: bigint;
  /** Allowed slippage in basis points (1 bps = 0.01%). */
  slippageBps: number;
  swapMode?: SwapMode;
  /**
   * Prefer routes through liquid intermediate tokens (SOL/USDC). Recommended
   * on for large orders: it trims exotic multi-hop routes that quote well but
   * fill poorly. Default true.
   */
  restrictIntermediateTokens?: boolean;
  /** Force a single-hop route. Default false. */
  onlyDirectRoutes?: boolean;
  /** Cap accounts referenced by the route (helps keep the tx under 1232 bytes). */
  maxAccounts?: number;
  /** Restrict routing to these DEX labels. */
  dexes?: string[];
  /** Exclude these DEX labels from routing. */
  excludeDexes?: string[];
  /** Optional integrator platform fee, in basis points. */
  platformFeeBps?: number;
}

/** Parameters for building a swap transaction (`POST /swap/v1/swap`). */
export interface SwapParams {
  /** The exact quote object returned by {@link JupiterClient.getQuote}. */
  quote: JupiterQuote;
  /** The wallet that will sign and pay (the fee payer / token authority). */
  userPublicKey: PublicKey | string;
  /** Auto-wrap SOL into wSOL and unwrap leftovers. Default true. */
  wrapAndUnwrapSol?: boolean;
  /** Let Jupiter simulate to size the compute-unit limit. Default true. */
  dynamicComputeUnitLimit?: boolean;
  /**
   * Let Jupiter re-estimate slippage at build time (RTSE). May be a boolean or
   * an explicit `{ minBps, maxBps }` band. Default true.
   */
  dynamicSlippage?: boolean | { minBps?: number; maxBps?: number };
  /**
   * Priority-fee policy. Accepts Jupiter's structured object (e.g.
   * `{ priorityLevelWithMaxLamports: { maxLamports, priorityLevel } }`),
   * `"auto"`, or a fixed lamport integer.
   */
  prioritizationFeeLamports?: unknown;
  /** Explicit CU price (micro-lamports). Ignored when dynamicComputeUnitLimit drives it. */
  computeUnitPriceMicroLamports?: number | 'auto';
}

/** Decoded result of a swap-transaction build. */
export interface BuiltSwap {
  /** The unsigned, deserialized v0 transaction ready to sign and send. */
  transaction: VersionedTransaction;
  /** Block height after which the transaction's blockhash is invalid. */
  lastValidBlockHeight: number;
  /** Priority fee Jupiter embedded, in lamports (when reported). */
  prioritizationFeeLamports?: number;
  /** Compute-unit limit Jupiter set on the transaction (when reported). */
  computeUnitLimit?: number;
  /** Slippage Jupiter's dynamic estimator settled on, if it ran. */
  dynamicSlippageReport?: unknown;
  /** Raw base64 transaction, preserved for logging/debugging. */
  swapTransactionBase64: string;
}

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);

/**
 * Thin, dependency-free client over Jupiter's Swap (Metis) V1 REST API.
 *
 * Two calls model the whole flow:
 *   1. {@link getQuote} — `GET /quote` returns the best route plus the amounts
 *      and price-impact fields the TWAP engine uses for its guards.
 *   2. {@link buildSwapTransaction} — `POST /swap` turns a chosen quote into a
 *      ready-to-sign v0 transaction. We sign and land it ourselves through the
 *      project's {@link ConnectionManager}, keeping confirmation logic uniform
 *      with the rest of the codebase.
 *
 * Transient failures (network errors, 429s, 5xx) are retried with exponential
 * backoff + jitter; deterministic failures (4xx, no-route) surface immediately.
 */
export class JupiterClient {
  private readonly baseUrl: string;
  private readonly swapApiPath: string;
  private readonly apiKey?: string;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly logger: Logger;

  constructor(options: JupiterClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_JUPITER_BASE_URL).replace(/\/+$/, '');
    this.swapApiPath = `/${(options.swapApiPath ?? DEFAULT_SWAP_API_PATH).replace(/^\/+|\/+$/g, '')}`;
    if (options.apiKey && options.apiKey.trim() !== '') {
      this.apiKey = options.apiKey.trim();
    }
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? 400;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 4_000;
    this.logger = options.logger ?? rootLogger.child('jupiter');
  }

  /** Fetches the best-route quote for a swap. */
  async getQuote(params: QuoteParams): Promise<JupiterQuote> {
    if (params.amount <= 0n) {
      throw new JupiterApiError(
        `quote amount must be > 0 (received ${params.amount.toString()})`,
      );
    }

    const query = new URLSearchParams({
      inputMint: toMintString(params.inputMint),
      outputMint: toMintString(params.outputMint),
      amount: params.amount.toString(),
      slippageBps: String(params.slippageBps),
      swapMode: params.swapMode ?? SwapMode.ExactIn,
    });
    if (params.restrictIntermediateTokens !== false) {
      // Default-on; only omit when explicitly disabled.
      query.set('restrictIntermediateTokens', 'true');
    }
    if (params.onlyDirectRoutes) {
      query.set('onlyDirectRoutes', 'true');
    }
    if (params.maxAccounts && params.maxAccounts > 0) {
      query.set('maxAccounts', String(params.maxAccounts));
    }
    if (params.dexes && params.dexes.length > 0) {
      query.set('dexes', params.dexes.join(','));
    }
    if (params.excludeDexes && params.excludeDexes.length > 0) {
      query.set('excludeDexes', params.excludeDexes.join(','));
    }
    if (params.platformFeeBps && params.platformFeeBps > 0) {
      query.set('platformFeeBps', String(params.platformFeeBps));
    }

    const url = `${this.baseUrl}${this.swapApiPath}/quote?${query.toString()}`;
    const body = await this.requestText('quote', url, { method: 'GET' });

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (err) {
      throw new JupiterApiError(
        `quote response was not valid JSON: ${toError(err).message}`,
        undefined,
        body.slice(0, 512),
      );
    }

    const quote = parsed as JupiterQuote;
    if (!quote || typeof quote !== 'object' || typeof quote.outAmount !== 'string') {
      // Jupiter signals "no route" with an error body rather than an HTTP error.
      const message =
        (parsed as { error?: string })?.error ??
        'quote response missing expected fields (no route?)';
      throw new NoRouteError(message, undefined, body.slice(0, 512));
    }
    return quote;
  }

  /** Builds a signable v0 transaction from a chosen quote. */
  async buildSwapTransaction(params: SwapParams): Promise<BuiltSwap> {
    const payload: Record<string, unknown> = {
      quoteResponse: params.quote,
      userPublicKey: toMintString(params.userPublicKey),
      wrapAndUnwrapSol: params.wrapAndUnwrapSol ?? true,
      dynamicComputeUnitLimit: params.dynamicComputeUnitLimit ?? true,
      dynamicSlippage: params.dynamicSlippage ?? true,
    };
    if (params.prioritizationFeeLamports !== undefined) {
      payload.prioritizationFeeLamports = params.prioritizationFeeLamports;
    }
    if (params.computeUnitPriceMicroLamports !== undefined) {
      payload.computeUnitPriceMicroLamports = params.computeUnitPriceMicroLamports;
    }

    const url = `${this.baseUrl}${this.swapApiPath}/swap`;
    const body = await this.requestText('swap', url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

    let parsed: {
      swapTransaction?: string;
      lastValidBlockHeight?: number;
      prioritizationFeeLamports?: number;
      computeUnitLimit?: number;
      dynamicSlippageReport?: unknown;
      simulationError?: unknown;
      error?: string;
    };
    try {
      parsed = JSON.parse(body);
    } catch (err) {
      throw new JupiterApiError(
        `swap response was not valid JSON: ${toError(err).message}`,
        undefined,
        body.slice(0, 512),
      );
    }

    if (!parsed.swapTransaction) {
      throw new JupiterApiError(
        `swap response missing swapTransaction: ${parsed.error ?? 'unknown error'}`,
        undefined,
        body.slice(0, 512),
      );
    }
    if (parsed.simulationError) {
      throw new JupiterApiError(
        `Jupiter reported a simulation error while building the swap: ${JSON.stringify(
          parsed.simulationError,
        )}`,
      );
    }

    const transaction = deserializeTransaction(parsed.swapTransaction);
    const result: BuiltSwap = {
      transaction,
      lastValidBlockHeight: parsed.lastValidBlockHeight ?? 0,
      swapTransactionBase64: parsed.swapTransaction,
    };
    if (parsed.prioritizationFeeLamports !== undefined) {
      result.prioritizationFeeLamports = parsed.prioritizationFeeLamports;
    }
    if (parsed.computeUnitLimit !== undefined) {
      result.computeUnitLimit = parsed.computeUnitLimit;
    }
    if (parsed.dynamicSlippageReport !== undefined) {
      result.dynamicSlippageReport = parsed.dynamicSlippageReport;
    }
    return result;
  }

  // --- Internals -------------------------------------------------------------

  /**
   * Performs one HTTP request with a hard timeout and bounded retries. Retries
   * only transient failures (network errors, request timeouts, 429, and 5xx);
   * 4xx responses are returned to the caller as a {@link JupiterApiError}.
   */
  private async requestText(
    label: string,
    url: string,
    init: RequestInit,
  ): Promise<string> {
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      try {
        const headers: Record<string, string> = {
          accept: 'application/json',
          ...(init.headers as Record<string, string> | undefined),
        };
        if (this.apiKey) {
          headers['x-api-key'] = this.apiKey;
        }

        const response = await fetch(url, {
          ...init,
          headers,
          signal: controller.signal,
        });
        const text = await response.text();

        if (response.ok) {
          return text;
        }

        // Non-2xx. Retry transient status codes; fail fast on the rest.
        if (RETRYABLE_STATUS.has(response.status) && attempt < this.maxRetries) {
          lastError = new JupiterApiError(
            `${label} returned HTTP ${response.status}`,
            response.status,
            text.slice(0, 512),
          );
          const delay = backoffDelay(
            attempt + 1,
            this.baseRetryDelayMs,
            this.maxRetryDelayMs,
          );
          this.logger.debug(`Retrying Jupiter ${label} after transient status`, {
            status: response.status,
            attempt: attempt + 1,
            delay,
          });
          await sleep(delay);
          continue;
        }

        throw new JupiterApiError(
          `${label} request failed with HTTP ${response.status}`,
          response.status,
          text.slice(0, 512),
        );
      } catch (err) {
        const error = toError(err);
        // A deterministic API error (4xx) must not be retried — rethrow as-is.
        if (error instanceof JupiterApiError && error.status !== undefined) {
          throw error;
        }
        lastError = error;
        if (attempt >= this.maxRetries) {
          break;
        }
        const delay = backoffDelay(
          attempt + 1,
          this.baseRetryDelayMs,
          this.maxRetryDelayMs,
        );
        this.logger.debug(`Retrying Jupiter ${label} after transient error`, {
          attempt: attempt + 1,
          delay,
          error: error.message,
        });
        await sleep(delay);
      } finally {
        clearTimeout(timer);
      }
    }

    throw new JupiterApiError(
      `${label} request failed after ${this.maxRetries + 1} attempts: ${
        lastError?.message ?? 'unknown error'
      }`,
    );
  }
}

/** Normalizes a mint/pubkey input to its base58 string form. */
function toMintString(value: PublicKey | string): string {
  return typeof value === 'string' ? value : value.toBase58();
}

/** Decodes a base64-encoded serialized v0 transaction. */
function deserializeTransaction(base64: string): VersionedTransaction {
  try {
    const bytes = Buffer.from(base64, 'base64');
    return VersionedTransaction.deserialize(bytes);
  } catch (err) {
    throw new JupiterApiError(
      `failed to deserialize swap transaction: ${toError(err).message}`,
    );
  }
}
