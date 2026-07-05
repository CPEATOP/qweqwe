import { PublicKey } from '@solana/web3.js';

/**
 * Domain types for the bulk-distribution utility. A "distribution" moves a
 * single asset (native SOL or one SPL token) from one treasury wallet to many
 * destinations, one transfer per transaction, confirming each before moving on.
 *
 * Amounts are always expressed in BASE UNITS (integers) and carried as `bigint`
 * to avoid the precision loss that plagues floating-point token math:
 *   - SOL  -> lamports            (1 SOL  = 1_000_000_000 lamports)
 *   - SPL  -> the mint's smallest unit (1 token = 10^decimals base units)
 */

/** The kind of asset a distribution moves. */
export enum AssetKind {
  Sol = 'SOL',
  SplToken = 'SPL_TOKEN',
}

/**
 * A payout target exactly as supplied by the caller, before validation.
 * `amount` is accepted as a string (preferred for large values), a number, or a
 * bigint; {@link normalizeRecipients} converts it to a validated `bigint`.
 */
export interface RecipientInput {
  /** Base58 destination address (a wallet/owner address, not a token account). */
  address: string;
  /** Amount in base units (lamports for SOL, raw token units for SPL). */
  amount: string | number | bigint;
  /** Optional caller-side label, surfaced in results. Never sent on-chain. */
  label?: string;
}

/** A validated, normalized payout target ready for transfer. */
export interface Recipient {
  /** Destination owner/wallet address. */
  address: PublicKey;
  /** Amount in base units (always > 0n after normalization). */
  amount: bigint;
  /** Optional caller-side label, surfaced in results. */
  label?: string;
}

/** Terminal status for a single recipient's transfer. */
export enum TransferStatus {
  /** The transfer landed and reached the target commitment. */
  Confirmed = 'CONFIRMED',
  /** The transfer was attempted but did not confirm (see `error`). */
  Failed = 'FAILED',
  /** The recipient was intentionally not sent (e.g. self-transfer guard). */
  Skipped = 'SKIPPED',
  /** Dry run: the transfer was built (and optionally simulated) but not sent. */
  DryRun = 'DRY_RUN',
}

/** The outcome of attempting one recipient's transfer. */
export interface TransferRecord {
  /** Zero-based position of this recipient in the input list. */
  index: number;
  /** Destination address, base58-encoded. */
  address: string;
  /** Amount in base units that was requested for this recipient. */
  amount: bigint;
  /** Optional caller-side label echoed from the input. */
  label?: string;
  status: TransferStatus;
  /** Transaction signature, present once a transaction was built/sent. */
  signature?: string;
  /** Number of send attempts made (each with a fresh blockhash). */
  attempts: number;
  /** True when a destination associated-token account had to be created (SPL). */
  createdDestinationAccount?: boolean;
  /** Human-readable failure/skip reason when not `Confirmed`. */
  error?: string;
}

/** Aggregate result of a full distribution run. */
export interface DistributionSummary {
  asset: AssetKind;
  /** Mint address (base58) for SPL distributions; omitted for SOL. */
  mint?: string;
  /** Treasury (source) address, base58-encoded. */
  treasury: string;
  /** Whether this was a dry run (nothing broadcast). */
  dryRun: boolean;
  totalRecipients: number;
  confirmed: number;
  failed: number;
  skipped: number;
  dryRunCount: number;
  /** Sum of base-unit amounts that confirmed on-chain. */
  totalConfirmedAmount: bigint;
  /** Sum of base-unit amounts requested across all recipients. */
  totalRequestedAmount: bigint;
  /** Per-recipient records, in input order. */
  records: TransferRecord[];
  /** ISO-8601 timestamps bounding the run. */
  startedAt: string;
  finishedAt: string;
}
