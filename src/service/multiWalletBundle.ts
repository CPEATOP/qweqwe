import {
 Keypair,
 TransactionInstruction,
 VersionedTransaction,
} from "@solana/web3.js";
import { MAX_BUNDLE_TX_COUNT } from "../constants";
import { classifyBundleResult, JitoBundleClient } from "../jito/bundleClient";
import { TipCalculator } from "../jito/tipCalculator";
import { Logger, rootLogger } from "../logger";
import { ConnectionManager } from "../rpc/connectionManager";
import {
 buildSignedTransaction,
 buildTipInstruction,
 getTransactionSignature,
 serializedSize,
} from "../tx/transactionBuilder";
import { TipTier } from "../types";
import { toError } from "../util";

/** One transaction in the bundle: a wallet that signs its own instruction(s). */
export interface BundleLane {
 signer: Keypair;
 instructions: TransactionInstruction[];
 additionalSigners?: Keypair[];
}

export interface SubmitMultiWalletBundleParams {
 connectionManager: ConnectionManager;
 bundleClient: JitoBundleClient;
 tipCalculator: TipCalculator;
 /** Pays the single Jito tip embedded in the first lane. */
 payer: Keypair;
 /** One lane per wallet (1..MAX_BUNDLE_TX_COUNT). */
 lanes: BundleLane[];
 tier?: TipTier;
 dryRun?: boolean;
 preflightSimulate?: boolean;
 computeUnitLimit?: number;
 computeUnitPriceMicroLamports?: number;
 landConfirmTimeoutMs?: number;
 logger?: Logger;
}

export type MultiWalletBundleStatus =
 | "LANDED"
 | "DRY_RUN"
 | "SIMULATION_FAILED"
 | "REJECTED"
 | "FAILED";

export interface MultiWalletBundleResult {
 status: MultiWalletBundleStatus;
 landed: boolean;
 bundleId?: string;
 slot?: number;
 /** First lane signature (mirrors the single-tx result shape). */
 signature?: string;
 signatures: string[];
 transactionCount: number;
 maxTxSizeBytes: number;
 tipLamports: number;
 tier: TipTier;
 error?: string;
}

/**
 * Builds one signed transaction per wallet lane, embeds a single shared Jito
 * tip (paid by the payer) in the first lane, and submits all of them as one
 * atomic Jito bundle so they land together in the same slot - or not at all.
 *
 * Each lane is signed by its own wallet keypair, so this is a genuine
 * multi-wallet bundle. Dry run builds + simulates but never broadcasts.
 */
export async function submitMultiWalletBundle(
 params: SubmitMultiWalletBundleParams,
): Promise<MultiWalletBundleResult> {
 const logger = params.logger ?? rootLogger.child("launch-bundle");
 const tier = params.tier ?? TipTier.Medium;
 const lanes = params.lanes;
 if (lanes.length === 0) {
 throw new Error("submitMultiWalletBundle requires at least one wallet lane");
 }
 if (lanes.length > MAX_BUNDLE_TX_COUNT) {
 throw new Error(
 "A Jito bundle accepts at most " + MAX_BUNDLE_TX_COUNT + " transactions; received " + lanes.length,
 );
 }

 const { blockhash } = await params.connectionManager.getLatestBlockhash();
 const tip = await params.tipCalculator.computeTip(tier);
 const tipAccount = await params.bundleClient.pickTipAccount();

 const transactions: VersionedTransaction[] = [];
 lanes.forEach((lane, index) => {
 const isTipLane = index === 0;
 const instructions = isTipLane
 ? [...lane.instructions, buildTipInstruction(params.payer.publicKey, tipAccount, tip.lamports)]
 : lane.instructions;
 // The payer co-signs the tip lane because the tip transfers from the payer.
 const signers = isTipLane
 ? [params.payer, ...(lane.additionalSigners ?? [])]
 : lane.additionalSigners ?? [];
 transactions.push(
 buildSignedTransaction({
 feePayer: lane.signer,
 instructions,
 recentBlockhash: blockhash,
 signers,
 computeUnitLimit: params.computeUnitLimit,
 computeUnitPriceMicroLamports: params.computeUnitPriceMicroLamports,
 }),
 );
 });

 const signatures = transactions.map(getTransactionSignature);
 const maxTxSizeBytes = transactions.reduce((max, tx) => Math.max(max, serializedSize(tx)), 0);
 const transactionCount = transactions.length;
 const base = {
 signatures,
 signature: signatures[0],
 transactionCount,
 maxTxSizeBytes,
 tipLamports: tip.lamports,
 tier,
 };

 if (params.preflightSimulate !== false) {
 for (const [index, tx] of transactions.entries()) {
 try {
 const sim = await params.connectionManager.simulateTransaction(tx);
 if (sim.value.err) {
 const detail =
 "transaction " + index + " simulation failed: " + JSON.stringify(sim.value.err);
 logger.warn(detail, { logsTail: sim.value.logs?.slice(-5) });
 return { ...base, status: "SIMULATION_FAILED", landed: false, error: detail };
 }
 } catch (err) {
 logger.warn("Preflight simulation unavailable; proceeding", {
 error: toError(err).message,
 });
 }
 }
 }

 if (params.dryRun) {
 logger.info("Dry run: multi-wallet bundle built and simulated, not broadcast", {
 transactionCount,
 tipLamports: tip.lamports,
 maxTxSizeBytes,
 });
 return { ...base, status: "DRY_RUN", landed: false };
 }

 let bundleId: string;
 try {
 bundleId = await params.bundleClient.sendBundle(transactions);
 } catch (err) {
 return { ...base, status: "FAILED", landed: false, error: "sendBundle failed: " + toError(err).message };
 }
 logger.info("Multi-wallet bundle submitted", { bundleId, transactionCount, tipLamports: tip.lamports });

 const timeout = params.landConfirmTimeoutMs ?? 45_000;
 const terminal = await params.bundleClient.waitForTerminalResult(bundleId, timeout);
 if (terminal) {
 const classification = classifyBundleResult(terminal);
 if (classification.landed) {
 return {
 ...base,
 status: "LANDED",
 landed: true,
 bundleId,
 slot: terminal.processed?.slot,
 };
 }
 return {
 ...base,
 status: "REJECTED",
 landed: false,
 bundleId,
 error: classification.detail ?? classification.kind,
 };
 }

 // No stream verdict within the window: fall back to on-chain signature status.
 try {
 const statuses = await params.connectionManager.getSignatureStatuses(signatures);
 const allLanded =
 statuses.value.length === signatures.length &&
 statuses.value.every(
 (s) =>
 s != null &&
 !s.err &&
 (s.confirmationStatus === "confirmed" || s.confirmationStatus === "finalized"),
 );
 if (allLanded) {
 return { ...base, status: "LANDED", landed: true, bundleId };
 }
 } catch (err) {
 logger.debug("Signature status check failed", { error: toError(err).message });
 }
 return { ...base, status: "FAILED", landed: false, bundleId, error: "bundle confirmation timed out" };
}
