import { PublicKey } from '@solana/web3.js';

/**
 * Maximum serialized size, in bytes, of a single Solana transaction (one UDP
 * packet on the wire). Every transaction in a Jito bundle must independently
 * respect this limit. Versioned transactions + Address Lookup Tables are the
 * primary tools for staying under it.
 */
export const MAX_TX_SIZE_BYTES = 1232;

/** Maximum number of transactions the Jito Block Engine accepts per bundle. */
export const MAX_BUNDLE_TX_COUNT = 5;

/**
 * Jito tip-floor REST endpoint. Returns landed-tip percentiles aggregated over
 * a recent rolling window, denominated in SOL. This is the canonical
 * congestion signal used to size a competitive tip.
 */
export const JITO_TIP_FLOOR_URL =
  'https://bundles.jito.wtf/api/v1/bundles/tip_floor';

/**
 * Regional Jito Block Engine gRPC hosts. These are bare hosts (no scheme and no
 * port); the SDK connects over TLS on 443. Choosing the region nearest your
 * infrastructure reduces submit latency, which matters during contested slots.
 */
export const BLOCK_ENGINE_HOSTS = {
  mainnet: 'mainnet.block-engine.jito.wtf',
  amsterdam: 'amsterdam.mainnet.block-engine.jito.wtf',
  frankfurt: 'frankfurt.mainnet.block-engine.jito.wtf',
  london: 'london.mainnet.block-engine.jito.wtf',
  ny: 'ny.mainnet.block-engine.jito.wtf',
  slc: 'slc.mainnet.block-engine.jito.wtf',
  singapore: 'singapore.mainnet.block-engine.jito.wtf',
  tokyo: 'tokyo.mainnet.block-engine.jito.wtf',
} as const;

export type BlockEngineRegion = keyof typeof BLOCK_ENGINE_HOSTS;

/**
 * The eight canonical on-chain Jito tip-payment accounts. The Block Engine's
 * getTipAccounts RPC returns this same set, but we keep a static copy as a
 * resilient fallback for when that call is briefly unavailable. Tipping a
 * randomly chosen account spreads load across Jito's parallel payment
 * pipelines. Source: Jito MEV documentation (on-chain addresses).
 */
export const STATIC_TIP_ACCOUNTS: readonly string[] = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
];

/** Returns the static fallback tip accounts as PublicKey instances. */
export function staticTipAccountPubkeys(): PublicKey[] {
  return STATIC_TIP_ACCOUNTS.map((address) => new PublicKey(address));
}

/** Normalizes a Block Engine host by stripping scheme, path, and trailing slash. */
export function normalizeBlockEngineHost(input: string): string {
  let host = input.trim();
  host = host.replace(/^https?:\/\//i, '');
  host = host.replace(/\/.*$/, '');
  return host;
}
