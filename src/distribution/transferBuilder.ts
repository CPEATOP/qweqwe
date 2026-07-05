import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';

import { assertWithinSizeLimit } from '../tx/transactionBuilder';

/** Optional priority-fee / compute controls applied to every transfer tx. */
export interface ComputeBudgetOptions {
  /** Explicit compute-unit cap. */
  computeUnitLimit?: number;
  /** Priority fee in micro-lamports per compute unit. */
  computeUnitPriceMicroLamports?: number;
}

/**
 * Prepends ComputeBudget instructions (when configured) so the priority fee and
 * CU cap are evaluated before the transfer itself — matching the ordering used
 * elsewhere in this project.
 */
export function withComputeBudget(
  instructions: TransactionInstruction[],
  options: ComputeBudgetOptions = {},
): TransactionInstruction[] {
  const ordered: TransactionInstruction[] = [];
  if (options.computeUnitLimit && options.computeUnitLimit > 0) {
    ordered.push(
      ComputeBudgetProgram.setComputeUnitLimit({ units: options.computeUnitLimit }),
    );
  }
  if (
    options.computeUnitPriceMicroLamports &&
    options.computeUnitPriceMicroLamports > 0
  ) {
    ordered.push(
      ComputeBudgetProgram.setComputeUnitPrice({
        microLamports: options.computeUnitPriceMicroLamports,
      }),
    );
  }
  ordered.push(...instructions);
  return ordered;
}

/**
 * Compiles and signs a single v0 transaction carrying `instructions`, enforcing
 * the one-packet size limit. The treasury is the sole signer (it is the payer,
 * the SOL source, and the SPL source-account authority and ATA-creation payer).
 *
 * @throws {TransactionSizeError} if the signed transaction exceeds the limit.
 */
export function buildSignedTransferTransaction(
  treasury: Keypair,
  instructions: TransactionInstruction[],
  recentBlockhash: string,
  compute: ComputeBudgetOptions = {},
): VersionedTransaction {
  if (instructions.length === 0) {
    throw new Error('buildSignedTransferTransaction requires at least one instruction');
  }
  const message = new TransactionMessage({
    payerKey: treasury.publicKey,
    recentBlockhash,
    instructions: withComputeBudget(instructions, compute),
  }).compileToV0Message();

  const transaction = new VersionedTransaction(message);
  transaction.sign([treasury]);
  assertWithinSizeLimit(transaction);
  return transaction;
}

/** Builds a native SOL transfer instruction (amount in lamports). */
export function buildSolTransferInstruction(
  from: PublicKey,
  to: PublicKey,
  lamports: bigint,
): TransactionInstruction {
  if (lamports <= 0n) {
    throw new Error(`SOL transfer lamports must be > 0 (received ${lamports.toString()})`);
  }
  return SystemProgram.transfer({
    fromPubkey: from,
    toPubkey: to,
    lamports,
  });
}

/** Deterministically derives the associated token account for an owner+mint. */
export function deriveAssociatedTokenAccount(
  mint: PublicKey,
  owner: PublicKey,
  tokenProgramId: PublicKey = TOKEN_PROGRAM_ID,
  allowOwnerOffCurve = false,
): PublicKey {
  return getAssociatedTokenAddressSync(
    mint,
    owner,
    allowOwnerOffCurve,
    tokenProgramId,
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
}

export interface BuildSplTransferParams {
  /** Treasury: payer, source-account owner, and ATA-creation funder. */
  treasury: PublicKey;
  mint: PublicKey;
  /** Mint decimals — passed to transferChecked to guard against decimal errors. */
  decimals: number;
  /** The treasury's source associated token account. */
  sourceTokenAccount: PublicKey;
  /** The destination *owner* (wallet) address. */
  destinationOwner: PublicKey;
  /** The destination associated token account (derived from owner+mint). */
  destinationTokenAccount: PublicKey;
  /** Amount in base units. */
  amount: bigint;
  /**
   * When true, an idempotent create-ATA instruction is prepended so the
   * destination account exists before the transfer. Idempotent creation is a
   * no-op if the account already exists, which keeps re-runs safe.
   */
  createDestination: boolean;
  tokenProgramId?: PublicKey;
}

/**
 * Builds the instruction(s) for a single SPL token transfer: an optional
 * idempotent ATA-creation followed by a checked transfer. `transferChecked`
 * (rather than `transfer`) is used deliberately — it verifies the mint and
 * decimals on-chain, so a wrong-decimals bug fails fast instead of moving the
 * wrong quantity.
 */
export function buildSplTransferInstructions(
  params: BuildSplTransferParams,
): TransactionInstruction[] {
  if (params.amount <= 0n) {
    throw new Error(
      `SPL transfer amount must be > 0 (received ${params.amount.toString()})`,
    );
  }
  const tokenProgramId = params.tokenProgramId ?? TOKEN_PROGRAM_ID;
  const instructions: TransactionInstruction[] = [];

  if (params.createDestination) {
    instructions.push(
      createAssociatedTokenAccountIdempotentInstruction(
        params.treasury,
        params.destinationTokenAccount,
        params.destinationOwner,
        params.mint,
        tokenProgramId,
        ASSOCIATED_TOKEN_PROGRAM_ID,
      ),
    );
  }

  instructions.push(
    createTransferCheckedInstruction(
      params.sourceTokenAccount,
      params.mint,
      params.destinationTokenAccount,
      params.treasury,
      params.amount,
      params.decimals,
      [],
      tokenProgramId,
    ),
  );

  return instructions;
}
