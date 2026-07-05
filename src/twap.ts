import { submitMultiWalletBundle, type BundleLane } from "./service/multiWalletBundle";
import { classifyBundleResult } from "./jito/bundleClient";
import { randomUUID, timingSafeEqual } from 'crypto';

import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from '@solana/web3.js';

import {
  createBundleServiceFromEnv,
  loadKeypairFromFile,
  loadKeypairFromSecret,
} from './config';
import { createDistributorFromEnv } from './distribution/config';
import {
  loadRecipientInputsFromFile,
  normalizeRecipients,
} from './distribution/recipients';
import { AssetKind, type RecipientInput } from './distribution/types';
import { rootLogger } from './logger';
import {
  buildTwapOrder,
  buildTwapPlan,
  createTwapExecutor,
  loadTwapConfigFromEnv,
} from './twap/config';
import { TwapSlicePlan, TwapStopReason, TwapSummary } from './twap/types';
import { toError } from './util';
import { Pump4DevClient } from './pumpfun/client';
import type { VersionedTransaction } from '@solana/web3.js';

/** Renders the slice plan for logging (bigint -> string, ms -> seconds). */
function renderPlan(plan: TwapSlicePlan[]): Record<string, unknown> {
  const totalAmount = plan.reduce((sum, slice) => sum + slice.amount, 0n);
  return {
    slices: plan.length,
    totalAmount: totalAmount.toString(),
    horizonSeconds:
      plan.length > 0
        ? Math.round((plan[plan.length - 1]?.scheduledOffsetMs ?? 0) / 1000)
        : 0,
    schedule: plan.map((slice) => ({
      index: slice.index,
      amount: slice.amount.toString(),
      atSeconds: Math.round(slice.scheduledOffsetMs / 1000),
      delayBeforeSeconds: Math.round(slice.delayBeforeMs / 1000),
    })),
  };
}

/**
 * Renders a summary for logging, converting `bigint` amounts to strings so the
 * object is safe to serialize.
 */
function renderSummary(summary: TwapSummary): Record<string, unknown> {
  return {
    inputMint: summary.inputMint,
    outputMint: summary.outputMint,
    swapMode: summary.swapMode,
    wallet: summary.wallet,
    dryRun: summary.dryRun,
    stopReason: summary.stopReason,
    stopDetail: summary.stopDetail,
    totalSlices: summary.totalSlices,
    confirmed: summary.confirmed,
    failed: summary.failed,
    skipped: summary.skipped,
    dryRunCount: summary.dryRunCount,
    totalRequestedAmount: summary.totalRequestedAmount.toString(),
    filledInAmount: summary.filledInAmount.toString(),
    filledOutAmount: summary.filledOutAmount.toString(),
    averagePriceOutPerIn: summary.averagePriceOutPerIn,
    startedAt: summary.startedAt,
    finishedAt: summary.finishedAt,
    records: summary.records.map((record) => ({
      index: record.index,
      amount: record.amount.toString(),
      status: record.status,
      attempts: record.attempts,
      signature: record.signature,
      inAmount: record.inAmount?.toString(),
      outAmount: record.outAmount?.toString(),
      minOutAmount: record.minOutAmount?.toString(),
      priceImpactPct: record.priceImpactPct,
      error: record.error,
    })),
  };
}

/**
 * CLI entrypoint for the TWAP execution utility.
 *
 * Reads its entire configuration from the environment (see .env.example) and
 * splits a large parent order into slices executed across a time horizon via
 * the Jupiter aggregator. It dry-runs by default (quote + build + simulate, no
 * broadcast); set EXECUTE=true to actually send swaps.
 */
async function main(): Promise<number> {
  const logger = rootLogger.child('twap-cli');

  const config = loadTwapConfigFromEnv();
  const order = buildTwapOrder(config);
  const plan = buildTwapPlan(config);
  const { executor } = createTwapExecutor(config, logger);

  logger.info('Configuration loaded', {
    inputMint: order.inputMint.toBase58(),
    outputMint: order.outputMint.toBase58(),
    swapMode: order.swapMode,
    totalAmount: order.totalAmount.toString(),
    wallet: config.wallet.publicKey.toBase58(),
    rpcEndpointCount: config.rpcEndpoints.length,
    commitment: config.commitment,
    slices: config.sliceCount,
    horizonMs: config.horizonMs,
    amountJitterPct: config.amountJitterPct,
    intervalJitterPct: config.intervalJitterPct,
    slippageBps: config.slippageBps,
    maxPriceImpactPct: config.maxPriceImpactPct,
    preflightSimulate: config.preflightSimulate,
    preflightBalanceCheck: config.preflightBalanceCheck,
    execute: !config.dryRun,
  });

  logger.info('Planned slice schedule', renderPlan(plan));

  if (config.dryRun) {
    logger.info(
      'EXECUTE is not "true": running a dry run (quote + build + simulate, no broadcast)',
    );
  } else {
    logger.warn('EXECUTE=true: swaps WILL be broadcast and funds WILL move');
  }

  const summary = await executor.execute(order, plan);
  logger.info('TWAP summary', renderSummary(summary));

  // Non-zero exit if the run aborted or any slice failed, so this composes in
  // scripts/CI.
  return summary.stopReason === TwapStopReason.Aborted || summary.failed > 0 ? 1 : 0;
}

/**
 * Selects the run mode. By default this file runs a one-shot TWAP CLI; passing
 * `--serve` (or setting API_SERVER=true) starts the HTTP API defined below
 * instead. Guarded by `require.main === module` so importing this file never
 * triggers either path.
 */
const RUN_HTTP_SERVER =
  process.env.API_SERVER === 'true' || process.argv.includes('--serve');

if (require.main === module && !RUN_HTTP_SERVER) {
  main()
    .then((code) => {
      process.exit(code);
    })
    .catch((err) => {
      rootLogger.child('twap-cli').error('Fatal error', {
        error: toError(err).message,
      });
      process.exit(1);
    });
}

// =============================================================================
// HTTP API (Express) — wraps the fund / launch / exit operations
// =============================================================================
// SECURITY NOTE: these endpoints trigger REAL fund movements (token transfers,
// Jito bundles, TWAP swaps). The server therefore:
//   - REQUIRES a bearer token (API_AUTH_TOKEN) and refuses to start without one;
//   - binds to 127.0.0.1 by default (override with API_HOST at your own risk);
//   - inherits the EXECUTE dry-run gate — with EXECUTE!=true every job is a dry
//     run (built/simulated, never broadcast).
// Operations are long-running (the TWAP horizon defaults to 30 minutes), well
// beyond any HTTP client/proxy timeout, so each endpoint starts a BACKGROUND
// JOB and returns 202 + a jobId immediately. Poll GET /api/jobs/:id for the
// status and final result.

const apiLogger = rootLogger.child('api');

type JobType = 'fund' | 'launch' | 'exit';
type JobState = 'running' | 'succeeded' | 'failed';

interface ApiJob {
  id: string;
  type: JobType;
  state: JobState;
  startedAt: string;
  finishedAt?: string;
  result?: unknown;
  error?: string;
}

/** In-memory job registry (process-local; cleared on restart). */
const jobs = new Map<string, ApiJob>();
/** At most one job of each type runs at a time, to avoid double-spending. */
const inFlight = new Map<JobType, string>();

/** Recursively converts bigint values to strings so a payload is JSON-safe. */
function jsonSafe(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(jsonSafe);
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = jsonSafe(val);
    }
    return out;
  }
  return value;
}

function serializeJob(job: ApiJob): Record<string, unknown> {
  return {
    id: job.id,
    type: job.type,
    state: job.state,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error,
    result: job.result,
  };
}

/**
 * Starts a background job of `type`, unless one of that type is already
 * running. Returns the new job, or the id of the in-flight one (the 409 case).
 */
function startJob(
  type: JobType,
  run: () => Promise<unknown>,
): { job: ApiJob } | { conflictJobId: string } {
  const existing = inFlight.get(type);
  if (existing) {
    return { conflictJobId: existing };
  }
  const job: ApiJob = {
    id: randomUUID(),
    type,
    state: 'running',
    startedAt: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  inFlight.set(type, job.id);
  apiLogger.info('Job started', { id: job.id, type });

  void run()
    .then((result) => {
      job.state = 'succeeded';
      job.result = jsonSafe(result);
      apiLogger.info('Job succeeded', { id: job.id, type });
    })
    .catch((err) => {
      job.state = 'failed';
      job.error = toError(err).message;
      apiLogger.error('Job failed', { id: job.id, type, error: job.error });
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
      inFlight.delete(type);
    });

  return { job };
}

// --- Operation runners (thin wrappers over the existing functions) -----------

/** POST /api/fund -> bulk distribution (createDistributorFromEnv). */
async function runFundJob(body: Record<string, unknown>): Promise<unknown> {
  const { distributor, config } = createDistributorFromEnv();

  let recipientInputs: RecipientInput[];
  const fromBody = body['recipients'];
  if (Array.isArray(fromBody) && fromBody.length > 0) {
    // Untrusted input; normalizeRecipients validates each entry.
    recipientInputs = fromBody as RecipientInput[];
  } else if (config.recipientsFile) {
    recipientInputs = loadRecipientInputsFromFile(config.recipientsFile);
  } else {
    throw new Error(
      'No recipients provided: include "recipients" in the request body or set RECIPIENTS_FILE',
    );
  }
  const recipients = normalizeRecipients(recipientInputs);

  if (config.asset === AssetKind.Sol) {
    return distributor.distributeSol(config.treasury, recipients);
  }
  if (!config.mint) {
    throw new Error('SPL distribution requires DISTRIBUTION_MINT');
  }
  return distributor.distributeSplToken(config.treasury, config.mint, recipients);
}

/** Resolves the bundle payer from PAYER_* env (same precedence as example.ts). */
function resolvePayer(): Keypair {
  const env = process.env;
  if (env.PAYER_SECRET_KEY && env.PAYER_SECRET_KEY.trim() !== '') {
    return loadKeypairFromSecret(env.PAYER_SECRET_KEY);
  }
  if (env.PAYER_KEYPAIR_PATH && env.PAYER_KEYPAIR_PATH.trim() !== '') {
    return loadKeypairFromFile(env.PAYER_KEYPAIR_PATH.trim());
  }
  throw new Error('Set PAYER_KEYPAIR_PATH or PAYER_SECRET_KEY to launch a bundle');
}

/**
 * Builds the instruction protected inside the Jito bundle. As in example.ts
 * this defaults to a tiny self-transfer stand-in; pass {destination, lamports}
 * in the body, or replace it with your real swap/launch instruction.
 */
function buildLaunchInstruction(
  payer: PublicKey,
  body: Record<string, unknown>,
): TransactionInstruction {
  const rawLamports = body['lamports'];
  const lamports =
    typeof rawLamports === 'number' && Number.isFinite(rawLamports) && rawLamports > 0
      ? Math.floor(rawLamports)
      : Number.parseInt(process.env.EXAMPLE_LAMPORTS ?? '1000', 10) || 1000;

  let destination = payer;
  const rawDestination = body['destination'];
  if (typeof rawDestination === 'string' && rawDestination.trim() !== '') {
    destination = new PublicKey(rawDestination.trim());
  } else if (process.env.EXAMPLE_DESTINATION && process.env.EXAMPLE_DESTINATION.trim() !== '') {
    destination = new PublicKey(process.env.EXAMPLE_DESTINATION.trim());
  }

  return SystemProgram.transfer({ fromPubkey: payer, toPubkey: destination, lamports });
}

/**
 * Parses body.wallets into bundle lanes. Each wallet supplies a base58 secret
 * key (kept server-side only, never logged) and a buy amount in lamports. The
 * per-wallet instruction is a SOL transfer to the destination (default: the
 * payer) - the documented insertion point for a real DEX swap instruction.
 */
function buildWalletLanes(payer: Keypair, body: Record<string, unknown>): BundleLane[] {
 const raw = body["wallets"];
 if (!Array.isArray(raw) || raw.length === 0) {
 return [];
 }
 let destination = payer.publicKey;
 const rawDestination = body["destination"];
 if (typeof rawDestination === "string" && rawDestination.trim() !== "") {
 destination = new PublicKey(rawDestination.trim());
 }
 const FEE_BUFFER_LAMPORTS = 10000;
 return raw.map((entry, index): BundleLane => {
 const wallet = entry as { secretKey?: unknown; buyLamports?: unknown; lamports?: unknown };
 const secret = typeof wallet.secretKey === "string" ? wallet.secretKey.trim() : "";
 if (secret === "") {
 throw new Error("wallet " + index + " is missing a secretKey");
 }
 let signer: Keypair;
 try {
 signer = loadKeypairFromSecret(secret);
 } catch {
 throw new Error("wallet " + index + " has an invalid secretKey");
 }
 const rawAmount = wallet.buyLamports ?? wallet.lamports;
 let lamports =
 typeof rawAmount === "number" && Number.isFinite(rawAmount)
 ? Math.floor(rawAmount)
 : Number.parseInt(String(rawAmount ?? ""), 10);
 if (!Number.isFinite(lamports) || lamports <= 0) {
 lamports = 1000;
 }
 const sendLamports = Math.max(1, lamports - FEE_BUFFER_LAMPORTS);
 const instruction = SystemProgram.transfer({
 fromPubkey: signer.publicKey,
 toPubkey: destination,
 lamports: sendLamports,
 });
 return { signer, instructions: [instruction] };
 });
}

/** POST /api/launch -> pump.fun token creation + multi-wallet Jito bundle. */
async function runLaunchJob(body: Record<string, unknown>): Promise<unknown> {
  const execute = (process.env.EXECUTE ?? 'false').toLowerCase() === 'true';
  const payer = resolvePayer();
  const created = createBundleServiceFromEnv();
  const { connectionManager, bundleClient, tipCalculator, config, service } = created;

  try {
    const metadata = body['metadata'] as Record<string, unknown> | undefined;
    if (!metadata || !metadata.name || !metadata.ticker) {
      throw new Error('Missing token metadata');
    }

    const apiKey = process.env.PUMP4DEV_API_KEY;
    if (!apiKey) throw new Error("PUMP4DEV_API_KEY is required");
    const pumpClient = new Pump4DevClient({
      apiKey,
      ipfs: {
        pinataApiKey: process.env.PINATA_API_KEY,
        pinataSecretKey: process.env.PINATA_SECRET_KEY,
      },
    });

    apiLogger.info('Creating pump.fun token', { name: metadata.name, symbol: metadata.ticker });

    const { tx: createTx, mint } = await pumpClient.createToken({
      publicKey: payer.publicKey.toBase58(),
      name: String(metadata.name),
      symbol: String(metadata.ticker),
      description: String(metadata.description ?? ''),
      initialBuyAmount: 0,
    });

    createTx.sign([payer]);
    apiLogger.info('Built create-token transaction', { mint });

    const wallets = body['wallets'];
    const tradeTransactions = [];

    if (Array.isArray(wallets) && wallets.length > 0) {
      const slippageBps = typeof body['slippageBps'] === 'number' ? body['slippageBps'] : 500;

      for (let index = 0; index < wallets.length; index++) {
        const wallet = wallets[index] as { secretKey?: unknown; buyLamports?: unknown; role?: string };
        const secret = typeof wallet.secretKey === 'string' ? wallet.secretKey.trim() : '';
        if (!secret) throw new Error('wallet ' + index + ' missing secretKey');

        let signer;
        try {
          signer = loadKeypairFromSecret(secret);
        } catch {
          throw new Error('wallet ' + index + ' invalid secretKey');
        }

        const rawAmount = wallet.buyLamports;
        const lamports = typeof rawAmount === 'number' && Number.isFinite(rawAmount) ? Math.floor(rawAmount) : 1_000_000;
            const amountSol = lamports / 1e9;
 const role = typeof wallet.role === "string" ? wallet.role.toLowerCase() : "buyer";
 
 if (role === "seller" || role === "sell") {
 const sellTx = await pumpClient.sellToken({
 publicKey: signer.publicKey.toBase58(),
 mint,
 amount: amountSol * 1e9,
 slippageBps,
 });
 sellTx.sign([signer]);
 tradeTransactions.push(sellTx);
 apiLogger.debug("Added sell transaction", { wallet: index, amountSol });
 } else {

         const buyTx = await pumpClient.buyToken({
           publicKey: signer.publicKey.toBase58(),
           mint,
           amount: amountSol,
           slippageBps,
        });

         buyTx.sign([signer]);
         tradeTransactions.push(buyTx);
 apiLogger.debug("Added buy transaction", { wallet: index, amountSol });
 }
      }
    }

    const allTransactions = [createTx, ...tradeTransactions];

    if (!execute) {
      apiLogger.info('Dry run: pump.fun bundle built', { mint, transactions: allTransactions.length });
      return { status: 'DRY_RUN', mint, transactionCount: allTransactions.length };
    }

    const bundleId = await bundleClient.sendBundle(allTransactions);
    apiLogger.info('Submitted pump.fun bundle', { bundleId, mint, transactions: allTransactions.length });

    const timeout = config.landConfirmTimeoutMs ?? 45_000;
    const terminal = await bundleClient.waitForTerminalResult(bundleId, timeout);
    const classification = terminal ? classifyBundleResult(terminal) : null;

    if (classification?.landed) {
      return { status: 'LANDED', mint, bundleId, slot: terminal?.processed?.slot, transactionCount: allTransactions.length };
    }

    return { status: 'REJECTED', mint, bundleId, error: classification?.detail ?? 'Did not land' };
  } finally {
    service.close();
  }
}
async function runExitJob(): Promise<unknown> {
  const config = loadTwapConfigFromEnv();
  const order = buildTwapOrder(config);
  const plan = buildTwapPlan(config);
  const { executor } = createTwapExecutor(config, apiLogger);
  const summary: TwapSummary = await executor.execute(order, plan);
  return renderSummary(summary);
}

// --- Express wiring ----------------------------------------------------------

/** Extracts a token from `Authorization: Bearer <t>` or the `x-api-key` header. */
function extractBearerToken(req: Request): string | undefined {
  const auth = req.header('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  const apiKey = req.header('x-api-key');
  if (apiKey && apiKey.trim() !== '') {
    return apiKey.trim();
  }
  return undefined;
}

/** Constant-time token comparison (avoids leaking length/contents via timing). */
function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.API_AUTH_TOKEN ?? '';
  const provided = extractBearerToken(req);
  if (!provided || expected === '' || !tokensMatch(provided, expected)) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  next();
}

function respondStart(
  res: Response,
  started: { job: ApiJob } | { conflictJobId: string },
): void {
  if ('conflictJobId' in started) {
    res.status(409).json({
      error: 'a job of this type is already running',
      jobId: started.conflictJobId,
    });
    return;
  }
  res.status(202).json({
    jobId: started.job.id,
    type: started.job.type,
    state: started.job.state,
    statusUrl: `/api/jobs/${started.job.id}`,
  });
}

function buildApiServer(): Express {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  // Liveness check (unauthenticated; exposes nothing sensitive).
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      execute: (process.env.EXECUTE ?? 'false').toLowerCase() === 'true',
    });
  });

  // Everything below moves funds and requires the bearer token.
  app.use(requireAuth);

  // 1. Distribution.
  app.post('/api/fund', (req: Request, res: Response) => {
    respondStart(res, startJob('fund', () => runFundJob(req.body ?? {})));
  });

  // 2. Jito bundle launch.
  app.post('/api/launch', (req: Request, res: Response) => {
    respondStart(res, startJob('launch', () => runLaunchJob(req.body ?? {})));
  });

  // 3. TWAP execution.
  app.post('/api/exit', (_req: Request, res: Response) => {
    respondStart(res, startJob('exit', () => runExitJob()));
  });

  // Background-job status / result.
  app.get('/api/jobs/:id', (req: Request, res: Response) => {
    const id = req.params['id'];
    if (!id) {
      res.status(400).json({ error: 'missing job id' });
      return;
    }
    const job = jobs.get(id);
    if (!job) {
      res.status(404).json({ error: 'job not found' });
      return;
    }
    res.json(serializeJob(job));
  });

  return app;
}

/** Boots the HTTP API. Fails closed if no auth token is configured. */
function startApiServer(): void {
  const token = process.env.API_AUTH_TOKEN;
  if (!token || token.trim() === '') {
    apiLogger.error(
      'Refusing to start: API_AUTH_TOKEN is required because these endpoints move funds',
    );
    process.exit(1);
  }

  const host = process.env.API_HOST ?? '127.0.0.1';
  const port = Number.parseInt(process.env.API_PORT ?? '5000', 10) || 5000;
  const execute = (process.env.EXECUTE ?? 'false').toLowerCase() === 'true';

  const app = buildApiServer();
  app.listen(port, host, () => {
    apiLogger.info('Ops API listening', {
      host,
      port,
      execute,
      endpoints: [
        'POST /api/fund',
        'POST /api/launch',
        'POST /api/exit',
        'GET /api/jobs/:id',
      ],
    });
    if (execute) {
      apiLogger.warn('EXECUTE=true: jobs WILL broadcast transactions and move funds');
    } else {
      apiLogger.info('EXECUTE is not "true": all jobs run as dry runs (no broadcast)');
    }
    if (host !== '127.0.0.1' && host !== 'localhost') {
      apiLogger.warn(
        'API bound to a non-local host; ensure it is firewalled and the token is strong',
        { host },
      );
    }
  });
}

if (require.main === module && RUN_HTTP_SERVER) {
  startApiServer();
}
