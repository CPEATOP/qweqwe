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
import { rootLogger } from './logger';
import { SubmitStatus } from './service/bundleService';
import { toError } from './util';

type Env = NodeJS.ProcessEnv;

function resolvePayer(env: Env): Keypair {
  if (env.PAYER_SECRET_KEY && env.PAYER_SECRET_KEY.trim() !== '') {
    return loadKeypairFromSecret(env.PAYER_SECRET_KEY);
  }
  if (env.PAYER_KEYPAIR_PATH && env.PAYER_KEYPAIR_PATH.trim() !== '') {
    return loadKeypairFromFile(env.PAYER_KEYPAIR_PATH.trim());
  }
  throw new Error(
    'Set PAYER_KEYPAIR_PATH or PAYER_SECRET_KEY in the environment to run the example',
  );
}

/**
 * The instruction to protect. This example uses a tiny self-transfer as a
 * concrete, runnable stand-in. To protect a real trade, return the swap
 * instruction produced by your AMM SDK (e.g. Raydium or Jupiter) here; the
 * tip, bundling, and confirmation logic around it is unchanged.
 */
function buildInstructionToProtect(
  payer: PublicKey,
  env: Env,
): TransactionInstruction {
  const parsedLamports = Number.parseInt(env.EXAMPLE_LAMPORTS ?? '1000', 10);
  const lamports = Number.isFinite(parsedLamports) ? parsedLamports : 1000;
  const destination =
    env.EXAMPLE_DESTINATION && env.EXAMPLE_DESTINATION.trim() !== ''
      ? new PublicKey(env.EXAMPLE_DESTINATION.trim())
      : payer;
  return SystemProgram.transfer({
    fromPubkey: payer,
    toPubkey: destination,
    lamports,
  });
}

async function main(): Promise<number> {
  const logger = rootLogger.child('example');
  const env = process.env;
  const execute = (env.EXECUTE ?? 'false').toLowerCase() === 'true';

  const payer = resolvePayer(env);
  const { service, config } = createBundleServiceFromEnv(env);

  logger.info('Configuration loaded', {
    rpcEndpointCount: config.rpcEndpoints.length,
    blockEngineHost: config.blockEngineHost,
    defaultTier: config.defaultTier,
    payer: payer.publicKey.toBase58(),
    preflightSimulate: config.preflightSimulate,
    execute,
  });

  if (!execute) {
    logger.info(
      'EXECUTE is not "true": running a dry run (build + simulate + tip quote, no broadcast)',
    );
  }

  const instruction = buildInstructionToProtect(payer.publicKey, env);

  try {
    const result = await service.submitProtectedSwap({
      payer,
      instructions: [instruction],
      dryRun: !execute,
    });

    logger.info('Submission finished', {
      status: result.status,
      landed: result.landed,
      signature: result.signature,
      bundleId: result.bundleId,
      slot: result.slot,
      attemptCount: result.attempts.length,
      error: result.error,
    });

    for (const attempt of result.attempts) {
      logger.info(`Attempt #${attempt.attempt}`, {
        tier: attempt.tier,
        tipLamports: attempt.tip.lamports,
        tipSource: attempt.tip.source,
        congestionMultiplier: attempt.tip.congestionMultiplier,
        txSizeBytes: attempt.txSizeBytes,
        outcome: attempt.outcome,
        detail: attempt.detail,
      });
    }

    const success =
      result.landed || result.status === SubmitStatus.DryRun;
    return success ? 0 : 1;
  } finally {
    service.close();
  }
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch((err) => {
    rootLogger.child('example').error('Fatal error', {
      error: toError(err).message,
    });
    process.exit(1);
  });
