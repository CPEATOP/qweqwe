import type { ReactNode } from "react";
import type { ApiJob } from "../lib/api";
import { truncateAddress } from "../lib/solana";
import { Badge, Spinner, cx, type Tone } from "./ui";
import { IconAlert, IconCheckCircle, IconExternal } from "./icons";

interface LaunchAttempt {
 attempt?: number;
 tier?: string;
 signature?: string;
 bundleId?: string;
 outcome?: string;
 detail?: string;
}
interface LaunchResult {
 status?: string;
 landed?: boolean;
 signature?: string;
 bundleId?: string;
 slot?: number;
 attempts?: LaunchAttempt[];
 transactionCount?: number;
 error?: string;
}
interface FundResult {
 confirmed?: number;
 failed?: number;
 skipped?: number;
 dryRunCount?: number;
 totalRecipients?: number;
 dryRun?: boolean;
}

const BOX: Record<Tone, string> = {
 neutral: "border-white/10 bg-white/5 text-slate-300",
 brand: "border-white",
 accent: "border-accent-500/30 bg-accent-500/10 text-white",
 success: "border-emerald-500/30 bg-emerald-500/10 text-emerald-200",
 warning: "border-amber-500/30 bg-amber-500/10 text-amber-200",
 danger: "border-red-500/30 bg-red-500/10 text-red-200",
};

function Box({ tone, title, icon, children }: { tone: Tone; title: ReactNode; icon?: ReactNode; children?: ReactNode }) {
 return (
 <div className={cx("rounded-none border p-3.5 text-sm", BOX[tone])}>
 <div className="flex items-center gap-2 font-semibold">
 {icon}
 {title}
 </div>
 {children ? <div className="mt-2 text-[13px] leading-relaxed">{children}</div> : null}
 </div>
 );
}

function prettify(value: string): string {
 return value.replace(/_/g, " ").toLowerCase();
}

function statusTone(status: string | undefined): Tone {
 switch (status) {
 case "LANDED":
 return "success";
 case "DRY_RUN":
 return "accent";
 case "SIMULATION_FAILED":
 case "REJECTED":
 case "FAILED":
 return "danger";
 default:
 return "neutral";
 }
}

function RawDetails({ result }: { result: unknown }) {
 return (
 <details className="mt-3 group">
 <summary className="cursor-pointer select-none text-xs text-slate-500 transition-colors hover:text-slate-300">
 Raw response
 </summary>
 <pre className="mt-2 max-h-52 overflow-auto rounded-sm border border-white/5 bg-ink-950 p-3 font-mono text-[11px] leading-relaxed text-slate-400">
 {JSON.stringify(result, null, 2)}
 </pre>
 </details>
 );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
 return (
 <div className="flex items-center justify-between gap-2 rounded-sm bg-black/20 px-2.5 py-1.5">
 <span className="text-xs text-slate-400">{label}</span>
 <span className="text-[13px]">{children}</span>
 </div>
 );
}

function TxLink({ sig }: { sig: string }) {
 return (
 <a
 href={"https://solscan.io/tx/" + sig}
 target="_blank"
 rel="noopener noreferrer"
 className="inline-flex items-center gap-1 font-mono text-white transition-colors hover:text-white"
 >
 {truncateAddress(sig, 6, 6)} <IconExternal size={12} />
 </a>
 );
}

function LaunchView({ result }: { result: unknown }) {
 const r = (result ?? {}) as LaunchResult;
 const tone = statusTone(r.status);
 return (
 <Box
 tone={tone}
 icon={tone === "danger" ? <IconAlert size={16} /> : <IconCheckCircle size={16} />}
 title={
 <span className="flex flex-wrap items-center gap-2">
 Bundle {r.status ? prettify(r.status) : "submitted"}
 <Badge tone={r.landed ? "success" : "neutral"}>{r.landed ? "landed" : "not landed"}</Badge>
 </span>
 }
 >
 <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
 {r.signature ? <Field label="Signature"><TxLink sig={r.signature} /></Field> : null}
 {r.bundleId ? (
 <Field label="Bundle ID">
 <span className="font-mono">{truncateAddress(r.bundleId, 6, 6)}</span>
 </Field>
 ) : null}
 {typeof r.slot === "number" ? (
 <Field label="Slot"><span className="font-mono">{r.slot}</span></Field>
 ) : null}
 {r.attempts ? (
 <Field label="Attempts"><span>{r.attempts.length}</span></Field>
 ) : null}
 {typeof r.transactionCount === "number" ? (
 <Field label="Bundle txs">
 <span>{r.transactionCount}</span>
 </Field>
 ) : null}
 </dl>
 {r.error ? <p className="mt-2 text-red-300">{r.error}</p> : null}
 <RawDetails result={result} />
 </Box>
 );
}

function FundView({ result }: { result: unknown }) {
 const r = (result ?? {}) as FundResult;
 return (
 <Box
 tone="success"
 icon={<IconCheckCircle size={16} />}
 title={
 <span className="flex flex-wrap items-center gap-2">
 Distribution complete
 {r.dryRun ? <Badge tone="accent">dry-run</Badge> : null}
 </span>
 }
 >
 <div className="flex flex-wrap gap-2">
 <Badge tone="success">{r.confirmed ?? 0} confirmed</Badge>
 {r.dryRunCount ? <Badge tone="accent">{r.dryRunCount} simulated</Badge> : null}
 {r.failed ? <Badge tone="danger">{r.failed} failed</Badge> : null}
 {r.skipped ? <Badge tone="warning">{r.skipped} skipped</Badge> : null}
 <Badge tone="neutral">{r.totalRecipients ?? 0} total</Badge>
 </div>
 <RawDetails result={result} />
 </Box>
 );
}

export interface JobStatusProps {
 job: ApiJob | null;
 loading: boolean;
 error: string | null;
 kind: "fund" | "launch";
}

export function JobStatus({ job, loading, error, kind }: JobStatusProps) {
 if (error) {
 return (
 <Box tone="danger" icon={<IconAlert size={16} />} title="Request failed">
 {error}
 </Box>
 );
 }
 if (!job) {
 if (loading) {
 return (
 <Box tone="brand" icon={<Spinner size={16} />} title="Submitting request">
 Reaching the ops API and starting a background job.
 </Box>
 );
 }
 return null;
 }
 if (job.state === "running") {
 return (
 <Box tone="brand" icon={<Spinner size={16} />} title="Job running">
 Polling job <span className="font-mono">{truncateAddress(job.id, 6, 4)}</span>
 </Box>
 );
 }
 if (job.state === "failed") {
 return (
 <Box tone="danger" icon={<IconAlert size={16} />} title="Job failed">
 {job.error ?? "The job ended with an error."}
 </Box>
 );
 }
 return kind === "launch" ? <LaunchView result={job.result} /> : <FundView result={job.result} />;
}
