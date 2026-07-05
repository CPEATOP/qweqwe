// Solana helpers: real Ed25519 keypairs (tweetnacl), base58, and mainnet RPC.
import nacl from "tweetnacl";
import type { GeneratedWallet } from "./types";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export const LAMPORTS_PER_SOL = 1_000_000_000;

// Mainnet RPC. The public endpoint is heavily rate-limited; set VITE_SOLANA_RPC
// to a dedicated provider (Helius, QuickNode, Triton) for reliable balances.
export const SOLANA_RPC =
 ((import.meta.env.VITE_SOLANA_RPC ?? "") as string).trim() ||
 "https://api.mainnet-beta.solana.com";

export function base58Encode(bytes: Uint8Array): string {
 let zeros = 0;
 while (zeros < bytes.length && bytes[zeros] === 0) {
 zeros += 1;
 }
 let num = 0n;
 for (let i = 0; i < bytes.length; i += 1) {
 num = num * 256n + BigInt(bytes[i] ?? 0);
 }
 let out = "";
 while (num > 0n) {
 const rem = Number(num % 58n);
 num = num / 58n;
 out = BASE58[rem] + out;
 }
 for (let i = 0; i < zeros; i += 1) {
 out = "1" + out;
 }
 return out;
}

export function base58Decode(value: string): Uint8Array {
 let num = 0n;
 for (const ch of value) {
 const idx = BASE58.indexOf(ch);
 if (idx < 0) {
 throw new Error("Invalid base58 character: " + ch);
 }
 num = num * 58n + BigInt(idx);
 }
 const bytes: number[] = [];
 while (num > 0n) {
 bytes.unshift(Number(num % 256n));
 num = num / 256n;
 }
 for (let i = 0; i < value.length && value[i] === "1"; i += 1) {
 bytes.unshift(0);
 }
 return Uint8Array.from(bytes);
}

function randomId(): string {
 if (typeof crypto !== "undefined" && crypto.randomUUID) {
 return crypto.randomUUID();
 }
 return Math.random().toString(36).slice(2);
}

export interface SolanaKeypair {
 address: string;
 secretKey: string;
}

/** Generates a real Ed25519 keypair. secretKey is base58 of the 64-byte secret. */
export function generateKeypair(): SolanaKeypair {
 const kp = nacl.sign.keyPair();
 return {
 address: base58Encode(kp.publicKey),
 secretKey: base58Encode(kp.secretKey),
 };
}

/** Converts a base58 secret key into the JSON byte array used by solana-keygen. */
export function secretKeyToArray(secretKeyBase58: string): number[] {
 return Array.from(base58Decode(secretKeyBase58));
}

export function truncateAddress(address: string, lead = 4, tail = 4): string {
 if (address.length <= lead + tail + 1) {
 return address;
 }
 return address.slice(0, lead) + "..." + address.slice(-tail);
}

export function solToLamports(sol: number): string {
 const lamports = Math.max(0, Math.round(sol * LAMPORTS_PER_SOL));
 return String(lamports);
}

export function formatSol(value: number, maxDecimals = 4): string {
 if (!Number.isFinite(value)) {
 return "0";
 }
 const fixed = value.toFixed(maxDecimals);
 return fixed.indexOf(".") >= 0 ? fixed.replace(/0+$/, "").replace(/\.$/, "") : fixed;
}

export function makeWallet(role: string, fundSol = 0.1): GeneratedWallet {
 const kp = generateKeypair();
 return {
 id: randomId(),
 address: kp.address,
 secretKey: kp.secretKey,
 role,
 balanceSol: 0,
 fundSol,
 status: "idle",
 };
}

export function generateWallets(count: number): GeneratedWallet[] {
 const wallets: GeneratedWallet[] = [];
 for (let i = 0; i < count; i += 1) {
 wallets.push(makeWallet(i === 0 ? "Dev" : "Bundler " + i, i === 0 ? 0.5 : 0.1));
 }
 return wallets;
}

/** Fetches on-chain SOL balances for many addresses in one getMultipleAccounts call. */
export async function fetchBalances(addresses: string[]): Promise<Record<string, number>> {
 const out: Record<string, number> = {};
 if (addresses.length === 0) {
 return out;
 }
 const res = await fetch(SOLANA_RPC, {
 method: "POST",
 headers: { "Content-Type": "application/json" },
 body: JSON.stringify({
 jsonrpc: "2.0",
 id: 1,
 method: "getMultipleAccounts",
 params: [addresses, { commitment: "confirmed" }],
 }),
 });
 if (!res.ok) {
 throw new Error("RPC request failed (" + res.status + ")");
 }
 const data = (await res.json()) as {
 error?: { message?: string };
 result?: { value?: Array<{ lamports?: number } | null> };
 };
 if (data.error) {
 throw new Error(data.error.message ?? "RPC error");
 }
 const values = data.result?.value ?? [];
 addresses.forEach((address, i) => {
 const lamports = values[i]?.lamports ?? 0;
 out[address] = lamports / LAMPORTS_PER_SOL;
 });
 return out;
}
