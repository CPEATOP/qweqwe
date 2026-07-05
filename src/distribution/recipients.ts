import { readFileSync } from 'fs';

import { PublicKey } from '@solana/web3.js';

import { Recipient, RecipientInput } from './types';

/**
 * Raised when one or more recipient entries are invalid. It carries every
 * problem found (not just the first) so an operator can fix the whole list in
 * one pass — and, crucially, so a malformed list is rejected *before* any funds
 * move rather than failing halfway through a distribution.
 */
export class RecipientValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(
      `Invalid recipient list (${issues.length} issue${
        issues.length === 1 ? '' : 's'
      }):\n  - ${issues.join('\n  - ')}`,
    );
    this.name = 'RecipientValidationError';
  }
}

export interface NormalizeRecipientsOptions {
  /** Reject duplicate destination addresses. Default: true. */
  rejectDuplicates?: boolean;
  /** Reject amounts of zero. Default: true. */
  rejectZeroAmounts?: boolean;
}

/**
 * Converts a base-unit amount input into a validated positive `bigint`.
 * Accepts bigint, integer number, or a decimal/integer string. Plain `number`
 * inputs must be safe integers; anything larger must be passed as a string to
 * avoid silent precision loss (e.g. `"100000000000000000"`).
 *
 * @throws Error with a human-readable reason (caller attaches the row context).
 */
export function parseBaseUnitAmount(value: string | number | bigint): bigint {
  if (typeof value === 'bigint') {
    if (value <= 0n) {
      throw new Error(`amount must be > 0 (received ${value.toString()})`);
    }
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error(`amount must be a finite number (received ${value})`);
    }
    if (!Number.isInteger(value)) {
      throw new Error(
        `amount must be an integer in base units (received ${value}); ` +
          'use a UI->base-unit helper before building recipients',
      );
    }
    if (!Number.isSafeInteger(value)) {
      throw new Error(
        `amount ${value} exceeds the safe-integer range; pass it as a string ` +
          'to preserve precision',
      );
    }
    if (value <= 0) {
      throw new Error(`amount must be > 0 (received ${value})`);
    }
    return BigInt(value);
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    throw new Error('amount is empty');
  }
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `amount must be a non-negative integer string in base units (received "${value}")`,
    );
  }
  const parsed = BigInt(trimmed);
  if (parsed <= 0n) {
    throw new Error(`amount must be > 0 (received ${trimmed})`);
  }
  return parsed;
}

/** Parses and validates a base58 address, throwing a descriptive error. */
function parseAddress(address: unknown): PublicKey {
  if (typeof address !== 'string' || address.trim() === '') {
    throw new Error('address is missing or not a string');
  }
  try {
    return new PublicKey(address.trim());
  } catch {
    throw new Error(`address is not a valid public key ("${address}")`);
  }
}

/**
 * Validates and normalizes raw recipient inputs into {@link Recipient}s.
 * Collects all issues and throws a single {@link RecipientValidationError} if
 * any entry is invalid, so nothing is sent from a partially-bad list.
 */
export function normalizeRecipients(
  inputs: RecipientInput[],
  options: NormalizeRecipientsOptions = {},
): Recipient[] {
  const rejectDuplicates = options.rejectDuplicates ?? true;
  const rejectZeroAmounts = options.rejectZeroAmounts ?? true;

  if (!Array.isArray(inputs)) {
    throw new RecipientValidationError(['recipients must be an array']);
  }
  if (inputs.length === 0) {
    throw new RecipientValidationError(['recipients list is empty']);
  }

  const issues: string[] = [];
  const recipients: Recipient[] = [];
  const seen = new Map<string, number>();

  inputs.forEach((input, index) => {
    const row = `row ${index}`;
    let address: PublicKey;
    try {
      address = parseAddress(input?.address);
    } catch (err) {
      issues.push(`${row}: ${(err as Error).message}`);
      return;
    }

    let amount: bigint;
    try {
      amount = parseBaseUnitAmount(input.amount);
    } catch (err) {
      issues.push(`${row} (${address.toBase58()}): ${(err as Error).message}`);
      return;
    }
    if (rejectZeroAmounts && amount === 0n) {
      issues.push(`${row} (${address.toBase58()}): amount must be > 0`);
      return;
    }

    const key = address.toBase58();
    const previous = seen.get(key);
    if (previous !== undefined && rejectDuplicates) {
      issues.push(
        `${row}: duplicate address ${key} (first seen at row ${previous})`,
      );
      return;
    }
    seen.set(key, index);

    recipients.push({
      address,
      amount,
      ...(input.label !== undefined ? { label: input.label } : {}),
    });
  });

  if (issues.length > 0) {
    throw new RecipientValidationError(issues);
  }
  return recipients;
}

/**
 * Parses recipient JSON. Accepts either a bare array of entries or an object
 * with a `recipients` array, e.g.
 *   [{ "address": "...", "amount": "1000000" }]
 *   { "recipients": [{ "address": "...", "amount": "1000000" }] }
 */
export function parseRecipientsJson(text: string): RecipientInput[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new RecipientValidationError([
      `recipients JSON is not parseable: ${(err as Error).message}`,
    ]);
  }

  const list =
    Array.isArray(data) && data.length >= 0
      ? data
      : data && typeof data === 'object' && Array.isArray((data as { recipients?: unknown }).recipients)
        ? (data as { recipients: unknown[] }).recipients
        : undefined;

  if (!Array.isArray(list)) {
    throw new RecipientValidationError([
      'recipients JSON must be an array, or an object with a "recipients" array',
    ]);
  }
  return list as RecipientInput[];
}

/** Reads and parses a recipients JSON file (validation happens on normalize). */
export function loadRecipientInputsFromFile(path: string): RecipientInput[] {
  const contents = readFileSync(path, 'utf-8');
  return parseRecipientsJson(contents);
}

/** Sum of all recipient amounts, in base units. */
export function sumRecipientAmounts(recipients: Recipient[]): bigint {
  return recipients.reduce((total, recipient) => total + recipient.amount, 0n);
}

/**
 * Converts a human/UI amount (e.g. "1.5") into base units for a mint with the
 * given `decimals`. Useful when building recipient lists from human-entered
 * figures. Performs exact decimal-string math (no floating point).
 *
 * @throws Error if the input has more fractional digits than `decimals`.
 */
export function uiAmountToBaseUnits(
  uiAmount: string | number,
  decimals: number,
): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
    throw new Error(`decimals must be an integer in [0, 18] (received ${decimals})`);
  }
  const text = typeof uiAmount === 'number' ? uiAmount.toString() : uiAmount.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) {
    throw new Error(`ui amount must be a non-negative decimal (received "${uiAmount}")`);
  }
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > decimals) {
    throw new Error(
      `ui amount "${text}" has more than ${decimals} fractional digits`,
    );
  }
  const padded = fraction.padEnd(decimals, '0');
  return BigInt(`${whole}${padded}`);
}

/** Convenience: SOL (a 9-decimal "UI" amount) to lamports. */
export function solToLamports(sol: string | number): bigint {
  return uiAmountToBaseUnits(sol, 9);
}
