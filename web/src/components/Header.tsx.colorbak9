import { useEffect, useState } from "react";
import { checkHealth, getApiBase, type HealthResponse } from "../lib/api";
import type { PhantomState } from "../lib/usePhantom";
import { truncateAddress } from "../lib/solana";
import { Badge, Button, Input, Label, cx } from "./ui";
import {
 IconAlert,
 IconCheck,
 IconCopy,
 IconExternal,
 IconRefresh,
 IconSparkles,
 IconWallet,
} from "./icons";

interface HeaderProps {
 phantom: PhantomState;
 token: string;
 onTokenChange: (token: string) => void;
}

export function Header({ phantom, token, onTokenChange }: HeaderProps) {
 const [apiOpen, setApiOpen] = useState(false);
 const [walletOpen, setWalletOpen] = useState(false);
 const [draft, setDraft] = useState(token);
 const [health, setHealth] = useState<HealthResponse | null>(null);
 const [healthError, setHealthError] = useState<string | null>(null);
 const [checking, setChecking] = useState(false);
 const [copied, setCopied] = useState(false);

 useEffect(() => setDraft(token), [token]);

 const refreshHealth = () => {
 setChecking(true);
 checkHealth()
 .then((h) => {
 setHealth(h);
 setHealthError(null);
 })
 .catch((err) => {
 setHealth(null);
 setHealthError(err instanceof Error ? err.message : "offline");
 })
 .finally(() => setChecking(false));
 };

 useEffect(() => {
 refreshHealth();
 const timer = window.setInterval(refreshHealth, 20000);
 return () => window.clearInterval(timer);
 // eslint-disable-next-line react-hooks/exhaustive-deps
 }, []);

 const online = health !== null && healthError === null;
 const dotClass = checking
 ? "bg-slate-400 animate-pulse"
 : online
 ? "bg-emerald-400"
 : "bg-red-400";

 const saveToken = () => {
 onTokenChange(draft.trim());
 setApiOpen(false);
 };

 const copyAddress = async () => {
 if (!phantom.publicKey) {
 return;
 }
 try {
 await navigator.clipboard.writeText(phantom.publicKey);
 setCopied(true);
 window.setTimeout(() => setCopied(false), 1400);
 } catch {
 /* clipboard unavailable */
 }
 };

 return (
 <header className="sticky top-0 z-40 border-b border-white/5 bg-ink-950/80 ">
 <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
 <div className="flex items-center gap-3">
 <div className="grid h-10 w-10 place-items-center bg-white">
 <IconSparkles className="text-black" size={20} />
 </div>
 <div className="leading-tight">
 <div className="text-sm font-bold tracking-tight text-white sm:text-base">
 Bundle Studio
 </div>
 <div className="text-[11px] text-slate-500">Jito Launch Console</div>
 </div>
 </div>

 <div className="flex items-center gap-2">
 <div className="relative">
 <button
 type="button"
 onClick={() => setApiOpen((v) => !v)}
 className="inline-flex h-10 items-center gap-2 rounded-none border border-white/10 bg-white/5 px-3 text-sm font-medium text-slate-200 transition-colors hover:bg-white/10"
 >
 <span className={cx("h-2 w-2 rounded-full", dotClass)} />
 <span className="hidden sm:inline">API</span>
 </button>
 {apiOpen ? (
 <>
 <div className="fixed inset-0 z-40" onClick={() => setApiOpen(false)} />
 <div className="absolute right-0 top-12 z-50 w-72 animate-fade-up rounded-none border border-white/10 bg-ink-850 p-4 shadow-2xl shadow-black/60">
 <div className="mb-3 flex items-center justify-between">
 <span className="text-sm font-semibold text-white">API connection</span>
 <button
 type="button"
 onClick={refreshHealth}
 className="text-slate-400 transition-colors hover:text-white"
 title="Refresh status"
 >
 <IconRefresh size={15} className={checking ? "animate-spin" : undefined} />
 </button>
 </div>
 <div className="mb-3 flex flex-wrap items-center gap-2">
 <Badge tone={online ? "success" : "danger"}>
 {online ? "Online" : "Offline"}
 </Badge>
 {online ? (
 <Badge tone={health?.execute ? "warning" : "neutral"}>
 {health?.execute ? "LIVE execute" : "Dry-run"}
 </Badge>
 ) : null}
 </div>
 <div className="mb-3 truncate rounded-none border border-white/5 bg-ink-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-400">
 {getApiBase() || "/api (vite proxy)"}
 </div>
 <Label htmlFor="api-token" hint="Bearer">
 Access token
 </Label>
 <Input
 id="api-token"
 type="password"
 autoComplete="off"
 placeholder="API_AUTH_TOKEN"
 value={draft}
 onChange={(e) => setDraft(e.target.value)}
 />
 <Button size="sm" className="mt-3 w-full" onClick={saveToken}>
 Save token
 </Button>
 <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
 Required to authorize Fund and Launch calls. Stored locally in your browser.
 </p>
 </div>
 </>
 ) : null}
 </div>

 {phantom.connected ? (
 <div className="relative">
 <button
 type="button"
 onClick={() => setWalletOpen((v) => !v)}
 className="inline-flex h-10 items-center gap-2 border border-white bg-transparent px-3 text-sm font-semibold text-white transition-colors hover:bg-white hover:text-black"
 >
 <span className="h-2 w-2 rounded-full bg-emerald-400" />
 <span className="font-mono text-xs">
 {truncateAddress(phantom.publicKey ?? "", 4, 4)}
 </span>
 </button>
 {walletOpen ? (
 <>
 <div className="fixed inset-0 z-40" onClick={() => setWalletOpen(false)} />
 <div className="absolute right-0 top-12 z-50 w-72 animate-fade-up rounded-none border border-white/10 bg-ink-850 p-4 shadow-2xl shadow-black/60">
 <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">
 Connected wallet
 </div>
 <div className="mb-3 break-all rounded-none border border-white/5 bg-ink-900 p-2.5 font-mono text-xs text-slate-300">
 {phantom.publicKey}
 </div>
 <div className="flex gap-2">
 <Button
 size="sm"
 variant="subtle"
 className="flex-1"
 onClick={copyAddress}
 leftIcon={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
 >
 {copied ? "Copied" : "Copy"}
 </Button>
 <a
 href={"https://solscan.io/account/" + (phantom.publicKey ?? "")}
 target="_blank"
 rel="noopener noreferrer"
 className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-none border border-white/10 bg-white/5 px-3 text-xs font-semibold text-slate-200 transition-colors hover:bg-white/10"
 >
 <IconExternal size={14} /> Explorer
 </a>
 </div>
 <Button
 size="sm"
 variant="danger"
 className="mt-2 w-full"
 onClick={() => {
 void phantom.disconnect();
 setWalletOpen(false);
 }}
 >
 Disconnect
 </Button>
 </div>
 </>
 ) : null}
 </div>
 ) : (
 <Button
 onClick={() => void phantom.connect()}
 loading={phantom.connecting}
 leftIcon={<IconWallet size={16} />}
 >
 <span className="hidden sm:inline">
 {phantom.available ? "Connect Wallet" : "Install Phantom"}
 </span>
 <span className="sm:hidden">{phantom.available ? "Connect" : "Phantom"}</span>
 </Button>
 )}
 </div>
 </div>
 {phantom.error ? (
 <div className="border-t border-red-500/20 bg-red-500/10 px-4 py-1.5 text-center text-xs text-red-300">
 <IconAlert size={12} className="mr-1 inline" /> {phantom.error}
 </div>
 ) : null}
 </header>
 );
}
