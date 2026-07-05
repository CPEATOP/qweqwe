import { useCallback, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { GeneratedWallet } from "../lib/types";
import { fund, type ApiJob } from "../lib/api";
import {
 SOLANA_RPC,
 fetchBalances,
 formatSol,
 generateWallets,
 makeWallet,
 secretKeyToArray,
 solToLamports,
 truncateAddress,
} from "../lib/solana";
import { Badge, Button, Input, Spinner, cx } from "../components/ui";
import {
 IconAlert,
 IconCheck,
 IconCoins,
 IconCopy,
 IconDownload,
 IconInfo,
 IconKey,
 IconPlus,
 IconRefresh,
 IconShield,
} from "../components/icons";
import { JobStatus } from "../components/JobStatus";

interface WalletsStepProps {
 wallets: GeneratedWallet[];
 setWallets: Dispatch<SetStateAction<GeneratedWallet[]>>;
 tokenSet: boolean;
}

interface FundTarget {
 id: string;
 address: string;
 fundSol: number;
 label: string;
}

export function WalletsStep({ wallets, setWallets, tokenSet }: WalletsStepProps) {
 const [busy, setBusy] = useState(false);
 const [job, setJob] = useState<ApiJob | null>(null);
 const [jobError, setJobError] = useState<string | null>(null);
 const [copiedId, setCopiedId] = useState<string | null>(null);
 const [copiedSecretId, setCopiedSecretId] = useState<string | null>(null);
 const [refreshing, setRefreshing] = useState(false);
 const [rpcError, setRpcError] = useState<string | null>(null);

 const totalFund = wallets.reduce((sum, w) => sum + (w.fundSol || 0), 0);
 const totalBalance = wallets.reduce((sum, w) => sum + (w.balanceSol || 0), 0);

 const loadBalances = useCallback(
 (addresses: string[]) => {
 if (addresses.length === 0) {
 return;
 }
 setRefreshing(true);
 setRpcError(null);
 fetchBalances(addresses)
 .then((map) =>
 setWallets((prev) =>
 prev.map((w) => (map[w.address] != null ? { ...w, balanceSol: map[w.address] as number } : w)),
 ),
 )
 .catch((err) => setRpcError(err instanceof Error ? err.message : "Could not load balances"))
 .finally(() => setRefreshing(false));
 },
 [setWallets],
 );

 const addressesKey = wallets.map((w) => w.address).join(",");
 useEffect(() => {
 loadBalances(addressesKey ? addressesKey.split(",") : []);
 }, [addressesKey, loadBalances]);

 const setFund = (id: string, value: number) => {
 const next = Number.isFinite(value) && value >= 0 ? value : 0;
 setWallets((prev) => prev.map((w) => (w.id === id ? { ...w, fundSol: next } : w)));
 };

 const regenerate = () => setWallets((prev) => generateWallets(Math.max(1, prev.length)));
 const addWallet = () => setWallets((prev) => [...prev, makeWallet("Bundler " + prev.length)]);
 const removeWallet = (id: string) =>
 setWallets((prev) => (prev.length <= 1 ? prev : prev.filter((w) => w.id !== id)));

 const copyAddress = (wallet: GeneratedWallet) => {
 navigator.clipboard?.writeText(wallet.address).then(
 () => {
 setCopiedId(wallet.id);
 window.setTimeout(() => setCopiedId(null), 1200);
 },
 () => undefined,
 );
 };

 const copySecret = (wallet: GeneratedWallet) => {
 navigator.clipboard?.writeText(wallet.secretKey).then(
 () => {
 setCopiedSecretId(wallet.id);
 window.setTimeout(() => setCopiedSecretId(null), 1400);
 },
 () => undefined,
 );
 };

 const exportAll = () => {
 const payload = wallets.map((w) => ({
 address: w.address,
 role: w.role,
 secretKeyBase58: w.secretKey,
 secretKeyArray: secretKeyToArray(w.secretKey),
 }));
 const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
 const url = URL.createObjectURL(blob);
 const a = document.createElement("a");
 a.href = url;
 a.download = "bundle-wallets.json";
 a.click();
 URL.revokeObjectURL(url);
 };

 const fundTargets = (targets: FundTarget[]) => {
 const valid = targets.filter((t) => t.fundSol > 0 && solToLamports(t.fundSol) !== "0");
 if (valid.length === 0) {
 setJob(null);
 setJobError("Set a fund amount greater than 0 before funding.");
 return;
 }
 const ids = valid.map((t) => t.id);
 const recipients = valid.map((t) => ({
 address: t.address,
 amount: solToLamports(t.fundSol),
 label: t.label,
 }));
 setBusy(true);
 setJob(null);
 setJobError(null);
 setWallets((prev) =>
 prev.map((w) => (ids.includes(w.id) ? { ...w, status: "funding", detail: undefined } : w)),
 );
 fund(recipients, { onUpdate: (j) => setJob(j) })
 .then((finished) => {
 setJob(finished);
 const ok = finished.state === "succeeded";
 const reason = finished.error ?? "Job failed";
 setWallets((prev) =>
 prev.map((w) =>
 ids.includes(w.id)
 ? { ...w, status: ok ? "funded" : "error", detail: ok ? "Funded" : reason }
 : w,
 ),
 );
 if (ok) {
 loadBalances(wallets.map((w) => w.address));
 }
 })
 .catch((err) => {
 const msg = err instanceof Error ? err.message : "Request failed";
 setJobError(msg);
 setWallets((prev) =>
 prev.map((w) => (ids.includes(w.id) ? { ...w, status: "error", detail: msg } : w)),
 );
 })
 .finally(() => setBusy(false));
 };

 const fundOne = (wallet: GeneratedWallet) =>
 fundTargets([{ id: wallet.id, address: wallet.address, fundSol: wallet.fundSol, label: wallet.role }]);
 const fundAll = () =>
 fundTargets(wallets.map((w) => ({ id: w.id, address: w.address, fundSol: w.fundSol, label: w.role })));

 let rpcHost = SOLANA_RPC;
 try {
 rpcHost = new URL(SOLANA_RPC).host;
 } catch {
 /* keep raw string */
 }

 return (
 <div className="animate-fade-up">
 <div className="mb-5">
 <h2 className="text-lg font-semibold text-white">Wallets</h2>
 <p className="mt-1 text-sm text-slate-400">
 Real keypairs generated in your browser. Fund them with SOL before launch.
 </p>
 </div>

 <div className="mb-4 flex items-start gap-2.5 rounded-none border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-200">
 <IconShield size={18} className="mt-0.5 shrink-0" />
 <div className="leading-relaxed">
 <span className="font-semibold">Mainnet - real private keys.</span> These wallets hold real
 Ed25519 keys generated locally. Anyone with a key controls the wallet and its funds. Export and
 back them up now - keys are kept in memory only and are lost on page reload.
 </div>
 </div>

 {!tokenSet ? (
 <div className="mb-4 flex items-start gap-2 rounded-none border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200">
 <IconInfo size={16} className="mt-0.5 shrink-0" />
 <span>Set your API token from the header to authorize funding. Without it the backend returns 401.</span>
 </div>
 ) : null}

 <div className="mb-4 grid grid-cols-3 gap-3">
 <Stat label="Wallets" value={String(wallets.length)} />
 <Stat label="On-chain balance" value={formatSol(totalBalance) + " SOL"} />
 <Stat label="To fund" value={formatSol(totalFund) + " SOL"} accent />
 </div>

 <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
 <div className="flex flex-wrap gap-2">
 <Button variant="subtle" size="sm" leftIcon={<IconRefresh size={15} />} loading={refreshing} onClick={() => loadBalances(wallets.map((w) => w.address))}>
 Balances
 </Button>
 <Button variant="subtle" size="sm" leftIcon={<IconKey size={15} />} onClick={regenerate} disabled={busy}>
 Regenerate
 </Button>
 <Button variant="subtle" size="sm" leftIcon={<IconPlus size={15} />} onClick={addWallet} disabled={busy}>
 Add
 </Button>
 <Button variant="subtle" size="sm" leftIcon={<IconDownload size={15} />} onClick={exportAll}>
 Export keys
 </Button>
 </div>
 <Button size="sm" leftIcon={<IconCoins size={15} />} onClick={fundAll} loading={busy}>
 Fund all
 </Button>
 </div>

 {rpcError ? (
 <div className="mb-3 text-xs text-amber-400/80">
 Balance load failed: {rpcError}. Public RPC is rate-limited - set VITE_SOLANA_RPC to your own endpoint.
 </div>
 ) : null}

 <div className="overflow-hidden rounded-none border border-white/5 bg-ink-900/40">
 <div className="overflow-x-auto">
 <table className="w-full min-w-[720px] text-sm">
 <thead>
 <tr className="border-b border-white/5 text-left text-[11px] uppercase tracking-wider text-slate-500">
 <th className="px-4 py-3 font-medium">Wallet</th>
 <th className="px-4 py-3 text-right font-medium">Balance</th>
 <th className="px-4 py-3 font-medium">Fund (SOL)</th>
 <th className="px-4 py-3 text-right font-medium">Action</th>
 </tr>
 </thead>
 <tbody>
 {wallets.map((wallet, index) => (
 <tr key={wallet.id} className="border-b border-white/5 transition-colors last:border-0 hover:bg-white/[0.02]">
 <td className="px-4 py-3">
 <div className="flex items-center gap-3">
 <span className="grid h-8 w-8 shrink-0 place-items-center rounded-sm bg-white/5 text-xs font-semibold text-slate-400">
 {index + 1}
 </span>
 <div className="min-w-0">
 <Badge tone={wallet.role === "Dev" ? "brand" : "neutral"}>{wallet.role}</Badge>
 <button
 type="button"
 onClick={() => copyAddress(wallet)}
 className="mt-1 flex items-center gap-1.5 font-mono text-xs text-slate-400 transition-colors hover:text-white"
 title="Copy address"
 >
 {truncateAddress(wallet.address, 5, 5)}
 {copiedId === wallet.id ? (
 <IconCheck size={12} className="text-emerald-400" />
 ) : (
 <IconCopy size={12} />
 )}
 </button>
 </div>
 </div>
 </td>
 <td className="px-4 py-3 text-right font-mono text-slate-200">{formatSol(wallet.balanceSol)}</td>
 <td className="px-4 py-3">
 <Input
 type="number"
 min={0}
 step={0.01}
 value={wallet.fundSol}
 onChange={(e) => setFund(wallet.id, Number(e.target.value))}
 className="h-9 w-24 px-2.5 py-1 font-mono"
 />
 </td>
 <td className="px-4 py-3">
 <div className="flex items-center justify-end gap-2">
 <StatusTag status={wallet.status} detail={wallet.detail} />
 <Button
 size="sm"
 variant={wallet.status === "funded" ? "subtle" : "primary"}
 onClick={() => fundOne(wallet)}
 disabled={busy || wallet.fundSol <= 0}
 loading={wallet.status === "funding"}
 >
 Fund
 </Button>
 <button
 type="button"
 onClick={() => copySecret(wallet)}
 title="Copy private key"
 className="grid h-8 w-8 shrink-0 place-items-center rounded-sm text-slate-500 transition-colors hover:bg-white/5 hover:text-amber-300"
 >
 {copiedSecretId === wallet.id ? (
 <IconCheck size={14} className="text-emerald-400" />
 ) : (
 <IconKey size={14} />
 )}
 </button>
 <button
 type="button"
 onClick={() => removeWallet(wallet.id)}
 disabled={busy || wallets.length <= 1}
 title="Remove wallet"
 className="grid h-8 w-8 shrink-0 place-items-center rounded-sm text-slate-500 transition-colors hover:bg-white/5 hover:text-red-300 disabled:opacity-30"
 >
 <IconPlus size={15} className="rotate-45" />
 </button>
 </div>
 </td>
 </tr>
 ))}
 </tbody>
 </table>
 </div>
 </div>

 <p className="mt-2 text-right text-[11px] text-slate-600">Balances via {rpcHost}</p>

 {job || jobError || busy ? (
 <div className="mt-4">
 <JobStatus job={job} loading={busy} error={jobError} kind="fund" />
 </div>
 ) : null}
 </div>
 );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
 return (
 <div
 className={cx(
 "rounded-none border p-3",
 accent ? "border-white" : "border-white/5 bg-ink-850/60",
 )}
 >
 <div className="text-[11px] uppercase tracking-wider text-slate-500">{label}</div>
 <div className={cx("mt-1 truncate text-base font-semibold", accent ? "text-white" : "text-white")}>
 {value}
 </div>
 </div>
 );
}

function StatusTag({ status, detail }: { status: GeneratedWallet["status"]; detail?: string }) {
 if (status === "funding") {
 return (
 <span className="hidden items-center gap-1 text-xs text-white sm:inline-flex">
 <Spinner size={12} /> Funding
 </span>
 );
 }
 if (status === "funded") {
 return (
 <span className="hidden items-center gap-1 text-xs text-emerald-300 sm:inline-flex">
 <IconCheck size={13} /> Funded
 </span>
 );
 }
 if (status === "error") {
 return (
 <span title={detail} className="hidden items-center gap-1 text-xs text-red-300 sm:inline-flex">
 <IconAlert size={13} /> Failed
 </span>
 );
 }
 return null;
}
