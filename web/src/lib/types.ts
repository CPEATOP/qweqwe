// Shared domain types for the launch wizard.

export type WizardMode = "snipe" | "bundle" | "devbuy";
export type TipLevel = "normal" | "premium";
export type WalletStatus = "idle" | "funding" | "funded" | "error";

export interface TokenMetadata {
 name: string;
 ticker: string;
 description: string;
 imageDataUrl: string | null;
 imageName: string | null;
 website?: string;
 twitter?: string;
 telegram?: string;
}

export interface GeneratedWallet {
 id: string;
 address: string;
 /** Base58-encoded 64-byte secret key (Phantom-compatible). Never sent to the API. */
 secretKey: string;
 role: string;
 balanceSol: number;
 fundSol: number;
 status: WalletStatus;
 detail?: string;
}

export interface LaunchSettings {
 slippagePct: number;
 tip: TipLevel;
}

export interface TipPreset {
 id: TipLevel;
 label: string;
 description: string;
 sol: number;
 speed: string;
}

export const TIP_PRESETS: TipPreset[] = [
 {
 id: "normal",
 label: "Normal",
 description: "Standard Jito tip. Good for calm network conditions.",
 sol: 0.001,
 speed: "Balanced inclusion",
 },
 {
 id: "premium",
 label: "Premium",
 description: "Aggressive tip that bids hard for top-of-block landing.",
 sol: 0.01,
 speed: "Priority inclusion",
 },
];
