import type { ReactNode } from "react";
import { IconCheck } from "./icons";
import { cx } from "./ui";

export interface StepperStep {
 id: number;
 title: string;
 icon: ReactNode;
}

interface StepperProps {
 steps: StepperStep[];
 current: number;
 maxReached: number;
 onStepClick: (index: number) => void;
}

export function Stepper({ steps, current, maxReached, onStepClick }: StepperProps) {
 const pct = ((current + 1) / steps.length) * 100;
 const active = steps[current];

 return (
 <nav aria-label="Progress">
 <ol className="hidden items-center md:flex">
 {steps.map((step, i) => {
 const done = i < current;
 const isCurrent = i === current;
 const clickable = i <= maxReached;
 const isLast = i === steps.length - 1;
 return (
 <li key={step.id} className={cx("flex items-center", !isLast && "flex-1")}>
 <button
 type="button"
 disabled={!clickable}
 onClick={() => onStepClick(i)}
 className={cx(
 "group flex items-center gap-3 rounded-none p-1 pr-2 text-left transition-opacity",
 clickable ? "cursor-pointer hover:opacity-90" : "cursor-not-allowed opacity-60",
 )}
 >
 <span
 className={cx(
 "grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold transition-all",
 done && "bg-white text-black",
 isCurrent &&
 "bg-white/10 text-white ring-2 ring-brand-400 ring-offset-2 ring-offset-ink-950",
 !done && !isCurrent && "border border-white/10 bg-ink-800 text-slate-500",
 )}
 >
 {done ? <IconCheck size={16} /> : step.icon}
 </span>
 <span className="flex flex-col">
 <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500">
 Step {i + 1}
 </span>
 <span
 className={cx(
 "text-sm font-semibold transition-colors",
 isCurrent ? "text-white" : done ? "text-slate-300" : "text-slate-500",
 )}
 >
 {step.title}
 </span>
 </span>
 </button>
 {!isLast ? (
 <span
 className={cx(
 "mx-3 h-0.5 flex-1 rounded-full transition-colors",
 done ? "bg-white" : "bg-ink-700",
 )}
 />
 ) : null}
 </li>
 );
 })}
 </ol>

 <div className="md:hidden">
 <div className="mb-2 flex items-center justify-between">
 <span className="flex items-center gap-2 text-sm font-semibold text-white">
 <span className="grid h-7 w-7 place-items-center rounded-full bg-white text-black">
 {active?.icon}
 </span>
 {active?.title}
 </span>
 <span className="text-xs text-slate-500">
 Step {current + 1} / {steps.length}
 </span>
 </div>
 <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-700">
 <div
 className="h-full rounded-full bg-white transition-all duration-500"
 style={{ width: pct + "%" }}
 />
 </div>
 </div>
 </nav>
 );
}
