import type { ReactNode } from "react";
import type { GeneratedWallet, LaunchSettings, TokenMetadata, WizardMode } from "../lib/types";
import { TIP_PRESETS } from "../lib/types";
import type { ApiJob } from "../lib/api";
import type { PhantomState } from "../lib/usePhantom";
import { formatSol } from "../lib/solana";
import { Badge, Button, cx } from "../components/ui";
import {
 IconAlert,
 IconCheck,
 IconCrosshair,
 IconInfo,
 IconLayers,
 IconRocket,
 IconSettings,
 IconWallet,
 IconZap,
} from "../components/icons";
import { JobStatus } from "../components/JobStatus";

const MODE_LABEL: Record<WizardMode, string> = {
 snipe: "Snipe",
 bundle: "Bundle",
 devbuy: "Dev Buy",
};
const MODE_ICON: Record<WizardMode, ReactNode> = {
 snipe: <IconCrosshair size={18} />,
 bundle: <IconLayers size={18} />,
 devbuy: <IconZap size={18} />,
};

interface ReviewStepProps {
 metadata: TokenMetadata;
 mode: WizardMode | null;
 wallets: GeneratedWallet[];
 settings: LaunchSettings;
 phantom: PhantomState;
 tokenSet: boolean;
 launching: boolean;
 job: ApiJob | null;
 jobError: string | null;
 onLaunch: () => void;
 onReset: () => void;
}

function SummaryCard({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
 return (
 <div className="rounded-2xl border border-white/5 bg-ink-850/60 p-4">
 <div className="mb-3 flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">
 {icon}
 {label}
 </div>
 {children}
 </div>
 );
}

function Check({ ok, label, optional }: { ok: boolean; label: string; optional?: boolean }) {
 const tone = ok ? "text-emerald-300" : optional ? "text-amber-300" : "text-red-300";
 return (
 <li className={cx("flex items-center gap-2 text-sm", tone)}>
 {ok ? <IconCheck size={15} /> : optional ? <IconInfo size={15} /> : <IconAlert size={15} />}
 <span className={ok ? "text-slate-300" : undefined}>{label}</span>
 </li>
 );
}

export function ReviewStep(props: ReviewStepProps) {
 const { metadata, mode, wallets, settings, phantom, tokenSet, launching, job, jobError, onLaunch, onReset } = props;
 const tip = TIP_PRESETS.find((p) => p.id === settings.tip) ?? TIP_PRESETS[0];
 const totalFund = wallets.reduce((sum, w) => sum + (w.fundSol || 0), 0);
 const fundedCount = wallets.filter((w) => w.status === "funded").length;
 const nameOk = metadata.name.trim().length > 0;
 const tickerOk = metadata.ticker.trim().length > 0;
 const modeOk = mode !== null;
 const succeeded = job?.state === "succeeded";
 const canLaunch = nameOk && tickerOk && modeOk && tokenSet && !launching;
 const disabledReason = !nameOk || !tickerOk
 ? "Add a token name and ticker in step 1."
 : !modeOk
 ? "Pick an execution mode in step 2."
 : !tokenSet
 ? "Set your API token from the header to authorize the launch."
 : "";

 return (
 <div className="animate-fade-up">
 <div className="mb-6">
 <h2 className="text-lg font-semibold text-white">Review and launch</h2>
 <p className="mt-1 text-sm text-slate-400">
 Confirm the configuration below, then submit the bundle.
 </p>
 </div>

 <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
 <SummaryCard icon={<span className="text-brand-400">@</span>} label="Token">
 <div className="flex items-center gap-3">
 <div className="h-11 w-11 shrink-0 overflow-hidden rounded-full">
 {metadata.imageDataUrl ? (
 <img src={metadata.imageDataUrl} alt="" className="h-full w-full object-cover" />
 ) : (
 <div className="grid h-full w-full place-items-center bg-gradient-to-br from-brand-500 to-accent-500 font-bold text-white">
 {(metadata.ticker || metadata.name || "?").slice(0, 1).toUpperCase()}
 </div>
 )}
 </div>
 <div className="min-w-0">
 <div className="truncate font-semibold text-white">{metadata.name || "Unnamed"}</div>
 <div className="font-mono text-xs text-brand-300">${metadata.ticker || "TICKER"}</div>
 </div>
 </div>
 </SummaryCard>

 <SummaryCard icon={<IconLayers size={13} />} label="Mode">
 <div className="flex items-center gap-2.5">
 <span className="grid h-9 w-9 place-items-center rounded-lg bg-white/5 text-brand-300">
 {mode ? MODE_ICON[mode] : <IconInfo size={18} />}
 </span>
 <span className="font-semibold text-white">
 {mode ? MODE_LABEL[mode] : "Not selected"}
 </span>
 </div>
 </SummaryCard>

 <SummaryCard icon={<IconWallet size={13} />} label="Wallets">
 <div className="text-xl font-bold text-white">{wallets.length}</div>
 <div className="mt-0.5 text-xs text-slate-400">
 {formatSol(totalFund)} SOL to fund - {fundedCount} funded
 </div>
 </SummaryCard>

 <SummaryCard icon={<IconSettings size={13} />} label="Settings">
 <div className="space-y-1.5">
 <div className="flex items-center justify-between text-sm">
 <span className="text-slate-400">Slippage</span>
 <span className="font-mono font-semibold text-white">{settings.slippagePct.toFixed(1)}%</span>
 </div>
 <div className="flex items-center justify-between text-sm">
 <span className="text-slate-400">Jito tip</span>
 <span className="font-semibold text-white">{tip.label}</span>
 </div>
 </div>
 </SummaryCard>
 </div>

 <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
 <div className="rounded-2xl border border-white/5 bg-ink-850/60 p-5">
 <div className="mb-3 text-sm font-semibold text-white">Pre-flight checks</div>
 <ul className="space-y-2.5">
 <Check ok={nameOk && tickerOk} label="Token name and ticker" />
 <Check ok={modeOk} label="Execution mode selected" />
 <Check ok={tokenSet} label="API token configured" />
 <Check ok={phantom.connected} label="Phantom wallet connected" optional />
 <Check ok={fundedCount > 0} label="At least one wallet funded" optional />
 </ul>
 </div>

 <div className="rounded-2xl border border-brand-500/20 bg-gradient-to-br from-brand-500/10 to-accent-500/5 p-5 lg:col-span-2">
 <div className="flex items-start gap-3">
 <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-accent-500 text-white">
 <IconRocket size={22} />
 </span>
 <div>
 <div className="text-base font-semibold text-white">Launch bundle</div>
 <p className="mt-1 text-sm leading-relaxed text-slate-400">
 Submits the configured bundle to the Jito block engine through the ops API. Runs as a dry run unless the backend has EXECUTE enabled.
 </p>
 </div>
 </div>

 <div className="mt-4 flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
 <IconAlert size={14} className="mt-0.5 shrink-0" />
 <span>
 Launching transmits each wallet private key to your local backend (localhost) so it can sign the bundle. Keys are sent only on launch and are not stored by the UI.
 </span>
 </div>
 {succeeded ? (
 <Button
 className="mt-4 w-full"
 size="lg"
 variant="secondary"
 onClick={onReset}
 leftIcon={<IconCheck size={18} />}
 >
 Start a new launch
 </Button>
 ) : (
 <Button
 className="mt-4 w-full"
 size="lg"
 onClick={onLaunch}
 loading={launching}
 disabled={!canLaunch}
 leftIcon={<IconRocket size={18} />}
 >
 Launch Bundle
 </Button>
 )}
 {!canLaunch && !launching && !succeeded && disabledReason ? (
 <p className="mt-2 text-center text-xs text-amber-300/80">{disabledReason}</p>
 ) : null}

 {job || jobError || launching ? (
 <div className="mt-4">
 <JobStatus job={job} loading={launching} error={jobError} kind="launch" />
 </div>
 ) : null}
 </div>
 </div>
 </div>
 );
}
