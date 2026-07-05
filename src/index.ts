// Public API for the defensive Jito bundle module.

export * from './constants';
export * from './types';

export { Logger, rootLogger } from './logger';
export type { LogLevel } from './logger';

export { ConnectionManager, AllEndpointsFailedError } from './rpc/connectionManager';
export type { ConnectionManagerOptions } from './rpc/connectionManager';

export { TipCalculator } from './jito/tipCalculator';
export type {
  TipCalculatorOptions,
  CongestionOptions,
  ComputeTipOverrides,
} from './jito/tipCalculator';

export {
  JitoBundleClient,
  BundleOutcomeKind,
  classifyBundleResult,
  isTerminalResult,
} from './jito/bundleClient';
export type { BundleClassification } from './jito/bundleClient';

export {
  buildProtectedTransaction,
  buildTipInstruction,
  assertWithinSizeLimit,
  serializedSize,
  getTransactionSignature,
  TransactionSizeError,
} from './tx/transactionBuilder';
export type { BuildProtectedTransactionParams } from './tx/transactionBuilder';

export { BundleService, SubmitStatus } from './service/bundleService';
export type {
  BundleServiceOptions,
  SubmitProtectedSwapParams,
  SubmitProtectedSwapResult,
  SubmitAttemptRecord,
} from './service/bundleService';

export {
  loadConfigFromEnv,
  createBundleService,
  createBundleServiceFromEnv,
  loadKeypairFromFile,
  loadKeypairFromSecret,
  resolveBlockEngineHost,
} from './config';
export type { JitoProtectConfig, CreatedBundleService } from './config';

// --- Bulk distribution utility ----------------------------------------------

export { AssetKind, TransferStatus } from './distribution/types';
export type {
  RecipientInput,
  Recipient,
  TransferRecord,
  DistributionSummary,
} from './distribution/types';

export {
  normalizeRecipients,
  parseBaseUnitAmount,
  parseRecipientsJson,
  loadRecipientInputsFromFile,
  sumRecipientAmounts,
  uiAmountToBaseUnits,
  solToLamports,
  RecipientValidationError,
} from './distribution/recipients';
export type { NormalizeRecipientsOptions } from './distribution/recipients';

export {
  withComputeBudget,
  buildSignedTransferTransaction,
  buildSolTransferInstruction,
  deriveAssociatedTokenAccount,
  buildSplTransferInstructions,
} from './distribution/transferBuilder';
export type {
  ComputeBudgetOptions,
  BuildSplTransferParams,
} from './distribution/transferBuilder';

export {
  Distributor,
  InsufficientFundsError,
  DistributionInputError,
} from './distribution/distributor';
export type { DistributorOptions } from './distribution/distributor';

export {
  loadDistributionConfigFromEnv,
  loadTreasuryKeypair,
  createDistributor,
  createDistributorFromEnv,
} from './distribution/config';
export type { DistributionConfig, CreatedDistributor } from './distribution/config';

// --- TWAP (Time-Weighted Average Price) execution ---------------------------

export { SwapMode, SliceStatus, TwapStopReason } from './twap/types';
export type {
  TwapOrder,
  TwapSlicePlan,
  SliceRecord,
  SliceQuoteSnapshot,
  TwapSummary,
  JupiterQuote,
  JupiterRoutePlanStep,
} from './twap/types';

export {
  planSlices,
  distributeAmount,
  planOffsets,
  TwapScheduleError,
} from './twap/scheduler';
export type { PlanSlicesOptions, Rng } from './twap/scheduler';

export {
  JupiterClient,
  JupiterApiError,
  NoRouteError,
  DEFAULT_JUPITER_BASE_URL,
  DEFAULT_SWAP_API_PATH,
} from './twap/jupiterClient';
export type {
  JupiterClientOptions,
  QuoteParams,
  SwapParams,
  BuiltSwap,
} from './twap/jupiterClient';

export {
  TwapExecutor,
  InsufficientFundsError as TwapInsufficientFundsError,
  TwapInputError,
} from './twap/executor';
export type { TwapExecutorOptions } from './twap/executor';

export {
  loadTwapConfigFromEnv,
  loadTwapWalletKeypair,
  buildTwapOrder,
  buildTwapPlan,
  createTwapExecutor,
  createTwapExecutorFromEnv,
} from './twap/config';
export type { TwapConfig, CreatedTwapExecutor } from './twap/config';
