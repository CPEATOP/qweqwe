import { useCallback, useEffect, useState } from "react";

/** Resolves the injected Phantom provider, if the extension is installed. */
function getProvider(): PhantomProvider | null {
 if (typeof window === "undefined") {
 return null;
 }
 const fromPhantom = window.phantom?.solana;
 if (fromPhantom?.isPhantom) {
 return fromPhantom;
 }
 const fromWindow = window.solana;
 if (fromWindow?.isPhantom) {
 return fromWindow;
 }
 return null;
}

export interface PhantomState {
 available: boolean;
 connected: boolean;
 connecting: boolean;
 publicKey: string | null;
 error: string | null;
 connect: () => Promise<void>;
 disconnect: () => Promise<void>;
}

export function usePhantom(): PhantomState {
 const [provider] = useState<PhantomProvider | null>(() => getProvider());
 const [publicKey, setPublicKey] = useState<string | null>(null);
 const [connecting, setConnecting] = useState(false);
 const [error, setError] = useState<string | null>(null);

 useEffect(() => {
 if (!provider) {
 return;
 }
 const readKey = (): string | null => {
 const pk = provider.publicKey;
 return pk ? pk.toString() : null;
 };
 const handleConnect = () => setPublicKey(readKey());
 const handleDisconnect = () => setPublicKey(null);
 const handleAccountChanged = () => setPublicKey(readKey());
 provider.on("connect", handleConnect);
 provider.on("disconnect", handleDisconnect);
 provider.on("accountChanged", handleAccountChanged);
 // Restore a previously authorized session without a popup.
 provider
 .connect({ onlyIfTrusted: true })
 .then((res) => setPublicKey(res.publicKey.toString()))
 .catch(() => undefined);
 return () => {
 provider.removeListener("connect", handleConnect);
 provider.removeListener("disconnect", handleDisconnect);
 provider.removeListener("accountChanged", handleAccountChanged);
 };
 }, [provider]);

 const connect = useCallback(async () => {
 if (!provider) {
 window.open("https://phantom.app/", "_blank", "noopener,noreferrer");
 return;
 }
 try {
 setConnecting(true);
 setError(null);
 const res = await provider.connect();
 setPublicKey(res.publicKey.toString());
 } catch (err) {
 setError(err instanceof Error ? err.message : "Connection rejected");
 } finally {
 setConnecting(false);
 }
 }, [provider]);

 const disconnect = useCallback(async () => {
 if (!provider) {
 return;
 }
 try {
 await provider.disconnect();
 } catch {
 /* ignore */
 } finally {
 setPublicKey(null);
 }
 }, [provider]);

 return {
 available: provider !== null,
 connected: publicKey !== null,
 connecting,
 publicKey,
 error,
 connect,
 disconnect,
 };
}
