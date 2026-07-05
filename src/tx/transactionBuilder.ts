import bs58 from 'bs58';
import {
  AddressLookupTableAccount,
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

import { MAX_TX_SIZE_BYTES } from '../constants';

/** Raised when a built transaction exceeds the single-packet size limit. */
export class TransactionSizeError extends Error {
  constructor(
    public readonly size: number,
    public readonly limit: number = MAX_TX_SIZE_BYTES,
  ) {
    super(
      `Serialized transaction is ${size} bytes, exceeding the ${limit}-byte limit. ` +
        'Reduce the number of instructions/accounts, or pass Address Lookup Tables to compress account references.',
    );
    this.name = 'TransactionSizeError';
  }
}

export interface BuildProtectedTransactionParams {
  payer: Keypair;
  /** The execution instruction(s) to protect (e.g. a Raydium/Jupiter swap). */
  instructions: TransactionInstruction[];
  recentBlockhash: string;
  /** A Jito tip-payment account to receive the tip transfer. */
  tipAccount: PublicKey;
  /** Tip amount in lamports; embedded as the final instruction. */
  tipLamports: number;
  /** Address Lookup Tables used to compress the v0 message. */
  addressLookupTables?: AddressLookupTableAccount[];
  /** Optional explicit compute-unit cap. */
  computeUnitLimit?: number;
  /** Optional priority fee (micro-lamports per CU) set via ComputeBudget. */
  computeUnitPriceMicroLamports?: number;
  /** Co-signers besides the payer (e.g. if the swap needs another signature). */
  additionalSigners?: Keypair[];
}

/** Builds a SystemProgram transfer that pays a Jito tip. */
export function buildTipInstruction(
  from: PublicKey,
  tipAccount: PublicKey,
  lamports: number,
): TransactionInstruction {
  if (!Number.isInteger(lamports) || lamports <= 0) {
    throw new Error(`Tip lamports must be a positive integer, received ${lamports}`);
  }
  return SystemProgram.transfer({
    fromPubkey: from,
    toPubkey: tipAccount,
    lamports,
  });
}

/** Serialized wire size of a (signed or unsigned) versioned transaction. */
export function serializedSize(transaction: VersionedTransaction): number {
  return transaction.serialize().length;
}

/**
 * Verifies the transaction fits in a single packet. Returns the size on
 * success; throws {@link TransactionSizeError} otherwise.
 */
export function assertWithinSizeLimit(transaction: VersionedTransaction): number {
  const size = serializedSize(transaction);
  if (size > MAX_TX_SIZE_BYTES) {
    throw new TransactionSizeError(size);
  }
  return size;
}

/** Base58 signature (the payer's) of a signed versioned transaction. */
export function getTransactionSignature(transaction: VersionedTransaction): string {
  const signature = transaction.signatures[0];
  if (!signature || signature.every((byte) => byte === 0)) {
    throw new Error('Transaction is unsigned; cannot derive a signature');
  }
  return bs58.encode(signature);
}

/**
 * Builds a single, signed v0 transaction that embeds the protected
 * instruction(s) together with the Jito tip. Keeping the tip in the same
 * transaction makes the protected action and its payment atomic, and produces a
 * compact one-transaction bundle. Optional ComputeBudget instructions are
 * prepended so they are evaluated before the protected logic.
 *
 * @throws {TransactionSizeError} if the signed transaction exceeds 1232 bytes.
 */
export function buildProtectedTransaction(
  params: BuildProtectedTransactionParams,
): VersionedTransaction {
  const {
    payer,
    instructions,
    recentBlockhash,
    tipAccount,
    tipLamports,
    addressLookupTables = [],
    computeUnitLimit,
    computeUnitPriceMicroLamports,
    additionalSigners = [],
  } = params;

  if (instructions.length === 0) {
    throw new Error('buildProtectedTransaction requires at least one instruction');
  }

  const orderedInstructions: TransactionInstruction[] = [];
  if (computeUnitLimit && computeUnitLimit > 0) {
    orderedInstructions.push(
      ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnitLimit }),
    );
  }
  if (computeUnitPriceMicroLamports && computeUnitPriceMicroLamports > 0) {
    orderedInstructions.push(
      ComputeBudgetProgram.setComputeUnitPrice({
        microLamports: computeUnitPriceMicroLamports,
      }),
    );
  }
  orderedInstructions.push(...instructions);
  orderedInstructions.push(
    buildTipInstruction(payer.publicKey, tipAccount, tipLamports),
  );

  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash,
    instructions: orderedInstructions,
  }).compileToV0Message(addressLookupTables);

  const transaction = new VersionedTransaction(message);
  transaction.sign([payer, ...additionalSigners]);

  assertWithinSizeLimit(transaction);
  return transaction;
}

/** Parameters for {@link buildSignedTransaction}. */
export interface BuildSignedTransactionParams {
 /** Fee payer and first signer of the transaction. */
 feePayer: Keypair;
 instructions: TransactionInstruction[];
 recentBlockhash: string;
 /** Co-signers besides the fee payer (deduplicated against it). */
 signers?: Keypair[];
 addressLookupTables?: AddressLookupTableAccount[];
 computeUnitLimit?: number;
 computeUnitPriceMicroLamports?: number;
}

/**
 * Builds and signs a v0 transaction from arbitrary instructions, WITHOUT
 * embedding a Jito tip. Used to assemble the per-wallet lanes of a
 * multi-transaction bundle, where exactly one lane carries the shared tip.
 * Enforces the single-packet size limit.
 */
export function buildSignedTransaction(
 params: BuildSignedTransactionParams,
): VersionedTransaction {
 const {
 feePayer,
 instructions,
 recentBlockhash,
 signers = [],
 addressLookupTables = [],
 computeUnitLimit,
 computeUnitPriceMicroLamports,
 } = params;
 if (instructions.length === 0) {
 throw new Error("buildSignedTransaction requires at least one instruction");
 }
 const ordered: TransactionInstruction[] = [];
 if (computeUnitLimit && computeUnitLimit > 0) {
 ordered.push(ComputeBudgetProgram.setComputeUnitLimit({ units: computeUnitLimit }));
 }
 if (computeUnitPriceMicroLamports && computeUnitPriceMicroLamports > 0) {
 ordered.push(
 ComputeBudgetProgram.setComputeUnitPrice({ microLamports: computeUnitPriceMicroLamports }),
 );
 }
 ordered.push(...instructions);
 const message = new TransactionMessage({
 payerKey: feePayer.publicKey,
 recentBlockhash,
 instructions: ordered,
 }).compileToV0Message(addressLookupTables);
 const transaction = new VersionedTransaction(message);
 const seen = new Set<string>();
 const allSigners = [feePayer, ...signers].filter((kp) => {
 const key = kp.publicKey.toBase58();
 if (seen.has(key)) {
 return false;
 }
 seen.add(key);
 return true;
 });
 transaction.sign(allSigners);
 assertWithinSizeLimit(transaction);
 return transaction;
}
