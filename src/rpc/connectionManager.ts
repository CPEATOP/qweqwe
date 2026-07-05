import {
  Commitment,
  Connection,
  PublicKey,
  RecentPrioritizationFees,
  RpcResponseAndContext,
  SignatureStatus,
  SimulatedTransactionResponse,
  VersionedTransaction,
} from '@solana/web3.js';

import { Logger, rootLogger } from '../logger';
import { backoffDelay, sleep, toError, withTimeout } from '../util';

export interface ConnectionManagerOptions {
  /** Full RPC URLs. Index 0 is primary; the rest are failover targets. */
  endpoints: string[];
  commitment?: Commitment;
  /** Retries on a single endpoint before failing over to the next. */
  maxRetriesPerEndpoint?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  /** Per-request timeout. A slow node is treated as a failure and rotated. */
  requestTimeoutMs?: number;
  logger?: Logger;
}

/** Thrown when every configured endpoint fails an operation. */
export class AllEndpointsFailedError extends Error {
  constructor(
    public readonly label: string,
    public readonly errors: Error[],
  ) {
    super(
      `All RPC endpoints failed for "${label}": ${errors
        .map((e) => e.message)
        .join(' | ')}`,
    );
    this.name = 'AllEndpointsFailedError';
  }
}

const RETRYABLE_PATTERNS = [
  'timed out',
  'timeout',
  'econnreset',
  'etimedout',
  'enotfound',
  'eai_again',
  'socket hang up',
  'fetch failed',
  'network',
  'rate limit',
  'too many requests',
  '429',
  '500',
  '502',
  '503',
  '504',
  'gateway',
  'connection',
  'blockhashnotfound',
  'node is behind',
  'service unavailable',
];

function isRetryableRpcError(error: Error): boolean {
  const message = error.message.toLowerCase();
  return RETRYABLE_PATTERNS.some((pattern) => message.includes(pattern));
}

/**
 * Wraps a pool of RPC endpoints with per-endpoint retry/backoff and automatic
 * failover. The cursor sticks to whichever endpoint last succeeded so a healthy
 * primary keeps serving traffic, and rotates away from a dead one.
 */
export class ConnectionManager {
  private readonly connections: Connection[];
  private readonly endpoints: string[];
  private readonly commitment: Commitment;
  private readonly maxRetriesPerEndpoint: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly requestTimeoutMs: number;
  private readonly logger: Logger;
  private cursor = 0;

  constructor(options: ConnectionManagerOptions) {
    const endpoints = options.endpoints
      .map((e) => e.trim())
      .filter((e) => e.length > 0);
    if (endpoints.length === 0) {
      throw new Error('ConnectionManager requires at least one RPC endpoint');
    }
    this.endpoints = endpoints;
    this.commitment = options.commitment ?? 'confirmed';
    this.maxRetriesPerEndpoint = options.maxRetriesPerEndpoint ?? 2;
    this.baseDelayMs = options.baseDelayMs ?? 300;
    this.maxDelayMs = options.maxDelayMs ?? 4000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15000;
    this.logger = options.logger ?? rootLogger.child('rpc');
    this.connections = this.endpoints.map(
      (endpoint) =>
        new Connection(endpoint, {
          commitment: this.commitment,
          disableRetryOnRateLimit: false,
          confirmTransactionInitialTimeout: this.requestTimeoutMs,
        }),
    );
  }

  get endpointCount(): number {
    return this.connections.length;
  }

  get defaultCommitment(): Commitment {
    return this.commitment;
  }

  /** The connection most recently known to be healthy. */
  get activeConnection(): Connection {
    const connection = this.connections[this.cursor];
    if (!connection) {
      throw new Error('ConnectionManager has no active connection');
    }
    return connection;
  }

  /**
   * Runs `operation` against the pool. Tries the active endpoint first (with
   * retries), then fails over through the remaining endpoints. Throws
   * {@link AllEndpointsFailedError} only when every endpoint is exhausted.
   */
  async execute<T>(
    label: string,
    operation: (connection: Connection) => Promise<T>,
  ): Promise<T> {
    const errors: Error[] = [];
    const total = this.connections.length;

    for (let offset = 0; offset < total; offset++) {
      const index = (this.cursor + offset) % total;
      const connection = this.connections[index];
      const endpoint = this.endpoints[index];
      if (!connection || endpoint === undefined) {
        continue;
      }

      try {
        const result = await this.runWithRetries(
          label,
          connection,
          endpoint,
          operation,
        );
        this.cursor = index;
        return result;
      } catch (err) {
        const error = toError(err);
        errors.push(new Error(`[${endpoint}] ${error.message}`));
        this.logger.warn(`Endpoint exhausted for "${label}"; failing over`, {
          endpoint,
          error: error.message,
        });
      }
    }

    // Every endpoint failed; advance the cursor so the next call starts fresh.
    this.cursor = (this.cursor + 1) % total;
    throw new AllEndpointsFailedError(label, errors);
  }

  private async runWithRetries<T>(
    label: string,
    connection: Connection,
    endpoint: string,
    operation: (connection: Connection) => Promise<T>,
  ): Promise<T> {
    let attempt = 0;
    for (;;) {
      try {
        return await withTimeout(
          operation(connection),
          this.requestTimeoutMs,
          `${label}@${endpoint}`,
        );
      } catch (err) {
        const error = toError(err);
        attempt++;
        if (attempt > this.maxRetriesPerEndpoint || !isRetryableRpcError(error)) {
          throw error;
        }
        const delay = backoffDelay(attempt, this.baseDelayMs, this.maxDelayMs);
        this.logger.debug(`Retrying "${label}" on ${endpoint}`, {
          attempt,
          delay,
          error: error.message,
        });
        await sleep(delay);
      }
    }
  }

  // --- Convenience wrappers used by the rest of the module -------------------

  getLatestBlockhash(
    commitment?: Commitment,
  ): Promise<Readonly<{ blockhash: string; lastValidBlockHeight: number }>> {
    return this.execute('getLatestBlockhash', (c) =>
      c.getLatestBlockhash(commitment ?? this.commitment),
    );
  }

  getBlockHeight(commitment?: Commitment): Promise<number> {
    return this.execute('getBlockHeight', (c) =>
      c.getBlockHeight(commitment ?? this.commitment),
    );
  }

  getRecentPrioritizationFees(
    lockedWritableAccounts?: PublicKey[],
  ): Promise<RecentPrioritizationFees[]> {
    return this.execute('getRecentPrioritizationFees', (c) =>
      c.getRecentPrioritizationFees(
        lockedWritableAccounts ? { lockedWritableAccounts } : {},
      ),
    );
  }

  getSignatureStatuses(
    signatures: string[],
    searchTransactionHistory = false,
  ): Promise<RpcResponseAndContext<(SignatureStatus | null)[]>> {
    return this.execute('getSignatureStatuses', (c) =>
      c.getSignatureStatuses(signatures, { searchTransactionHistory }),
    );
  }

  simulateTransaction(
    transaction: VersionedTransaction,
  ): Promise<RpcResponseAndContext<SimulatedTransactionResponse>> {
    return this.execute('simulateTransaction', (c) =>
      c.simulateTransaction(transaction, {
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: 'processed',
      }),
    );
  }
}
