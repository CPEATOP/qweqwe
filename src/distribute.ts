import { createDistributorFromEnv } from './distribution/config';
import {
  loadRecipientInputsFromFile,
  normalizeRecipients,
} from './distribution/recipients';
import { AssetKind, DistributionSummary } from './distribution/types';
import { rootLogger } from './logger';
import { toError } from './util';

/**
 * Renders a summary for logging, converting `bigint` amounts to strings so the
 * object is safe to serialize.
 */
function renderSummary(summary: DistributionSummary): Record<string, unknown> {
  return {
    asset: summary.asset,
    mint: summary.mint,
    treasury: summary.treasury,
    dryRun: summary.dryRun,
    totalRecipients: summary.totalRecipients,
    confirmed: summary.confirmed,
    failed: summary.failed,
    skipped: summary.skipped,
    dryRunCount: summary.dryRunCount,
    totalRequestedAmount: summary.totalRequestedAmount.toString(),
    totalConfirmedAmount: summary.totalConfirmedAmount.toString(),
    startedAt: summary.startedAt,
    finishedAt: summary.finishedAt,
    records: summary.records.map((record) => ({
      index: record.index,
      address: record.address,
      amount: record.amount.toString(),
      label: record.label,
      status: record.status,
      attempts: record.attempts,
      signature: record.signature,
      createdDestinationAccount: record.createdDestinationAccount,
      error: record.error,
    })),
  };
}

/**
 * CLI entrypoint for the bulk-distribution utility.
 *
 * Reads its entire configuration from the environment (see .env.example) and a
 * recipients JSON file (RECIPIENTS_FILE). It dry-runs by default; set
 * EXECUTE=true to actually broadcast transfers.
 */
async function main(): Promise<number> {
  const logger = rootLogger.child('distribute');
  const { distributor, config } = createDistributorFromEnv();

  if (!config.recipientsFile) {
    throw new Error(
      'Set RECIPIENTS_FILE to a JSON file of recipients, e.g.\n' +
        '  [{ "address": "<base58>", "amount": "1000000" }]\n' +
        'where "amount" is in base units (lamports for SOL, raw token units for SPL).',
    );
  }

  const recipients = normalizeRecipients(
    loadRecipientInputsFromFile(config.recipientsFile),
  );

  logger.info('Configuration loaded', {
    asset: config.asset,
    mint: config.mint?.toBase58(),
    treasury: config.treasury.publicKey.toBase58(),
    rpcEndpointCount: config.rpcEndpoints.length,
    commitment: config.commitment,
    recipients: recipients.length,
    preflightSimulate: config.preflightSimulate,
    preflightBalanceCheck: config.preflightBalanceCheck,
    stopOnError: config.stopOnError,
    execute: !config.dryRun,
  });

  if (config.dryRun) {
    logger.info(
      'EXECUTE is not "true": running a dry run (build + simulate, no broadcast)',
    );
  } else {
    logger.warn('EXECUTE=true: transfers WILL be broadcast and SOL/tokens WILL move');
  }

  let summary: DistributionSummary;
  if (config.asset === AssetKind.Sol) {
    summary = await distributor.distributeSol(config.treasury, recipients);
  } else {
    if (!config.mint) {
      throw new Error('internal: SPL distribution requires a mint');
    }
    summary = await distributor.distributeSplToken(
      config.treasury,
      config.mint,
      recipients,
    );
  }

  logger.info('Distribution summary', renderSummary(summary));

  // Non-zero exit if any recipient failed, so this composes in scripts/CI.
  return summary.failed > 0 ? 1 : 0;
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch((err) => {
    rootLogger.child('distribute').error('Fatal error', {
      error: toError(err).message,
    });
    process.exit(1);
  });
