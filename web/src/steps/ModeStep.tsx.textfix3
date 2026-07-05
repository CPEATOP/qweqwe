import type { ReactNode } from "react";
import type { WizardMode } from "../lib/types";
import { Badge, cx } from "../components/ui";
import { IconCheck, IconCrosshair, IconLayers, IconZap } from "../components/icons";

interface ModeOption {
 id: WizardMode;
 title: string;
 tagline: string;
 description: string;
 icon: ReactNode;
 features: string[];
 recommended?: boolean;
}

const MODES: ModeOption[] = [
 {
 id: "snipe",
 title: "Snipe",
 tagline: "First-block entry",
 description:
 "Watch for fresh liquidity and fire the instant the pool goes live, racing the crowd into the launch.",
 icon: <IconCrosshair size={22} />,
 features: ["New-pool watch", "Single priority buy", "Lowest-latency entry"],
 },
 {
 id: "bundle",
 title: "Bundle",
 tagline: "Atomic multi-wallet",
 description:
 "Submit many wallet buys inside one Jito bundle so they all land together in a single block.",
 icon: <IconLayers size={22} />,
 features: ["Many wallets, one bundle", "Same-block execution", "MEV-protected ordering"],
 recommended: true,
 },
 {
 id: "devbuy",
 title: "Dev Buy",
 tagline: "Creator allocation",
 description:
 "Seed the launch from the dev wallet with a controlled opening buy before the bundlers go in.",
 icon: <IconZap size={22} />,
 features: ["Creator opening buy", "Set allocation size", "Bootstraps initial price"],
 },
];

interface ModeStepProps {
 mode: WizardMode | null;
 onSelect: (mode: WizardMode) => void;
}

export function ModeStep({ mode, onSelect }: ModeStepProps) {
 return (
 <div className="animate-fade-up">
 <div className="mb-6">
 <h2 className="text-lg font-semibold text-white">Execution mode</h2>
 <p className="mt-1 text-sm text-slate-400">
 Choose how the opening buys are executed against the new token.
 </p>
 </div>

 <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
 {MODES.map((option) => {
 const selected = mode === option.id;
 return (
 <button
 key={option.id}
 type="button"
 onClick={() => onSelect(option.id)}
 className={cx(
 "group relative flex flex-col rounded-none border p-5 text-left transition-all duration-200",
 selected
 ? "border-white"
 : "border-white/10 bg-ink-850/60 hover:border-white/25 hover:bg-ink-800",
 )}
 >
 <div className="mb-4 flex items-center justify-between">
 <div
 className={cx(
 "grid h-11 w-11 place-items-center rounded-none transition-colors",
 selected
 ? "bg-white text-black"
 : "bg-white/5 text-slate-300 group-hover:text-white",
 )}
 >
 {option.icon}
 </div>
 <span
 className={cx(
 "grid h-6 w-6 place-items-center rounded-full border transition-all",
 selected
 ? "border-white"
 : "border-white/15 text-transparent",
 )}
 >
 <IconCheck size={14} />
 </span>
 </div>

 <div className="mb-1 flex items-center gap-2">
 <h3 className="text-base font-semibold text-white">{option.title}</h3>
 {option.recommended ? <Badge tone="brand">Popular</Badge> : null}
 </div>
 <p className="text-xs font-medium uppercase tracking-wide text-white/80">
 {option.tagline}
 </p>
 <p className="mt-3 text-sm leading-relaxed text-slate-400">{option.description}</p>

 <ul className="mt-4 space-y-1.5 border-t border-white/5 pt-4">
 {option.features.map((feature) => (
 <li key={feature} className="flex items-center gap-2 text-xs text-slate-400">
 <span className="h-1 w-1 rounded-full bg-brand-400" />
 {feature}
 </li>
 ))}
 </ul>
 </button>
 );
 })}
 </div>
 </div>
 );
}
