import type { LaunchSettings, TipLevel } from "../lib/types";
import { TIP_PRESETS } from "../lib/types";
import { formatSol } from "../lib/solana";
import { cx } from "../components/ui";
import { IconAlert, IconInfo, IconSettings, IconZap } from "../components/icons";

const SLIPPAGE_PRESETS = [0.5, 1, 2, 5, 10];

interface SettingsStepProps {
 settings: LaunchSettings;
 onChange: (patch: Partial<LaunchSettings>) => void;
}

export function SettingsStep({ settings, onChange }: SettingsStepProps) {
 const slip = settings.slippagePct;
 const warnTone = slip > 15 ? "danger" : slip > 5 ? "warning" : "neutral";
 const warnText =
 slip > 15
 ? "Very high. Strong risk of unfavorable fills or being sandwiched."
 : slip > 5
 ? "Aggressive. Fills land faster but at a worse average price."
 : "Balanced tolerance for typical launch conditions.";
 const warnClass =
 warnTone === "danger"
 ? "text-red-300"
 : warnTone === "warning"
 ? "text-amber-300"
 : "text-slate-500";

 return (
 <div className="animate-fade-up">
 <div className="mb-6">
 <h2 className="text-lg font-semibold text-white">Execution settings</h2>
 <p className="mt-1 text-sm text-slate-400">
 Tune slippage tolerance and the Jito tip used to land the bundle.
 </p>
 </div>

 <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
 <div className="rounded-none border border-white/10 bg-ink-850/60 p-5">
 <div className="mb-5 flex items-start justify-between gap-3">
 <div className="flex items-center gap-2.5">
 <span className="grid h-9 w-9 place-items-center rounded-sm bg-white/5 text-white">
 <IconSettings size={18} />
 </span>
 <div>
 <div className="font-semibold text-white">Slippage</div>
 <div className="text-xs text-slate-500">Max price movement you accept</div>
 </div>
 </div>
 <div className="text-2xl font-bold tabular-nums text-white">
 {slip.toFixed(1)}
 <span className="text-base text-slate-500">%</span>
 </div>
 </div>
 <input
 type="range"
 min={0.1}
 max={50}
 step={0.1}
 value={slip}
 onChange={(e) => onChange({ slippagePct: Number(e.target.value) })}
 />
 <div className="mt-2 flex justify-between text-[11px] text-slate-600">
 <span>0.1%</span>
 <span>50%</span>
 </div>
 <div className="mt-4 flex flex-wrap gap-2">
 {SLIPPAGE_PRESETS.map((preset) => (
 <button
 key={preset}
 type="button"
 onClick={() => onChange({ slippagePct: preset })}
 className={cx(
 "rounded-sm border px-3 py-1.5 text-xs font-semibold transition-colors",
 Math.abs(slip - preset) < 0.001
 ? "border-white"
 : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10",
 )}
 >
 {preset}%
 </button>
 ))}
 </div>
 <div className={cx("mt-4 flex items-center gap-1.5 text-xs", warnClass)}>
 {warnTone === "neutral" ? <IconInfo size={13} /> : <IconAlert size={13} />}
 {warnText}
 </div>
 </div>

 <div className="rounded-none border border-white/10 bg-ink-850/60 p-5">
 <div className="mb-5 flex items-center gap-2.5">
 <span className="grid h-9 w-9 place-items-center rounded-sm bg-white/5 text-white">
 <IconZap size={18} />
 </span>
 <div>
 <div className="font-semibold text-white">Jito tip</div>
 <div className="text-xs text-slate-500">Priority paid to land the bundle</div>
 </div>
 </div>
 <div className="space-y-3">
 {TIP_PRESETS.map((preset) => {
 const selected = settings.tip === preset.id;
 return (
 <button
 key={preset.id}
 type="button"
 onClick={() => onChange({ tip: preset.id })}
 className={cx(
 "flex w-full items-center justify-between gap-3 rounded-none border p-4 text-left transition-all",
 selected
 ? "border-white"
 : "border-white/10 bg-ink-900/40 hover:border-white/25",
 )}
 >
 <div className="flex items-center gap-3">
 <span
 className={cx(
 "grid h-5 w-5 shrink-0 place-items-center rounded-full border-2 transition-colors",
 selected ? "border-white" : "border-white/20",
 )}
 >
 <span
 className={cx(
 "h-2 w-2 rounded-full transition-colors",
 selected ? "bg-brand-400" : "bg-transparent",
 )}
 />
 </span>
 <div>
 <div className="font-semibold text-white">{preset.label}</div>
 <div className="text-xs text-slate-400">{preset.description}</div>
 </div>
 </div>
 <div className="shrink-0 text-right">
 <div className="font-mono text-sm font-semibold text-white">
 {formatSol(preset.sol)} SOL
 </div>
 <div className="text-[11px] text-slate-500">{preset.speed}</div>
 </div>
 </button>
 );
 })}
 </div>
 <p className="mt-4 text-xs leading-relaxed text-slate-500">
 The tip is paid once per bundle to incentivize validators to include it in a block.
 </p>
 </div>
 </div>
 </div>
 );
}
