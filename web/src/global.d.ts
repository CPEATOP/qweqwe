export {};

declare global {
 interface PhantomPublicKey {
 toString(): string;
 toBytes?(): Uint8Array;
 }
 interface PhantomProvider {
 isPhantom?: boolean;
 publicKey?: PhantomPublicKey | null;
 isConnected?: boolean;
 connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: PhantomPublicKey }>;
 disconnect(): Promise<void>;
 on(event: string, handler: (args: unknown) => void): void;
 removeListener(event: string, handler: (args: unknown) => void): void;
 }
 interface Window {
 solana?: PhantomProvider;
 phantom?: { solana?: PhantomProvider };
 }
}
