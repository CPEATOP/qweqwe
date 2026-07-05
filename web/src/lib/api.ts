// Thin client for the jito-mev-protect ops API. Endpoints start a background
// job and return 202 + jobId; we then poll GET /api/jobs/:id until it settles.

function stripTrailingSlashes(value: string): string {
 let out = value;
 while (out.endsWith("/")) {
 out = out.slice(0, -1);
 }
 return out;
}

// Empty base => same-origin relative calls routed through the Vite dev proxy.
const API_BASE = stripTrailingSlashes((import.meta.env.VITE_API_BASE ?? "") as string);
const TOKEN_KEY = "bandle.apiToken";

export function getApiBase(): string {
 return API_BASE;
}

export function getToken(): string {
 try {
 return localStorage.getItem(TOKEN_KEY) ?? "";
 } catch {
 return "";
 }
}

export function setToken(token: string): void {
 try {
 if (token) {
 localStorage.setItem(TOKEN_KEY, token);
 } else {
 localStorage.removeItem(TOKEN_KEY);
 }
 } catch {
 /* ignore storage errors (private mode, etc.) */
 }
}

export type JobState = "running" | "succeeded" | "failed";

export interface ApiJob {
 id: string;
 type: "fund" | "launch" | "exit";
 state: JobState;
 startedAt: string;
 finishedAt?: string;
 error?: string;
 result?: unknown;
}

export interface HealthResponse {
 status: string;
 execute: boolean;
}

export interface StartedJob {
 jobId: string;
 statusUrl: string;
 conflict: boolean;
}

export interface FundRecipient {
 address: string;
 amount: string;
 label?: string;
}

export class ApiError extends Error {
 status: number;
 body: unknown;
 constructor(message: string, status: number, body?: unknown) {
 super(message);
 this.name = "ApiError";
 this.status = status;
 this.body = body;
 }
}

function authHeaders(): Record<string, string> {
 const token = getToken();
 return token ? { Authorization: "Bearer " + token } : {};
}

async function parseBody(res: Response): Promise<unknown> {
 const text = await res.text();
 if (!text) {
 return undefined;
 }
 try {
 return JSON.parse(text);
 } catch {
 return text;
 }
}

function messageOf(data: unknown, fallback: string): string {
 if (data && typeof data === "object" && "error" in data) {
 const err = (data as { error?: unknown }).error;
 if (typeof err === "string" && err.trim() !== "") {
 return err;
 }
 }
 if (typeof data === "string" && data.trim() !== "") {
 return data;
 }
 return fallback;
}

export async function checkHealth(): Promise<HealthResponse> {
 const res = await fetch(API_BASE + "/api/health", { method: "GET" });
 const data = await parseBody(res);
 if (!res.ok) {
 throw new ApiError(messageOf(data, "Health check failed"), res.status, data);
 }
 return data as HealthResponse;
}

export async function getJob(id: string): Promise<ApiJob> {
 const res = await fetch(API_BASE + "/api/jobs/" + id, { headers: authHeaders() });
 const data = await parseBody(res);
 if (!res.ok) {
 throw new ApiError(messageOf(data, "Could not fetch job " + id), res.status, data);
 }
 return data as ApiJob;
}

async function startJob(path: string, body: unknown): Promise<StartedJob> {
 let res: Response;
 try {
 res = await fetch(API_BASE + path, {
 method: "POST",
 headers: { "Content-Type": "application/json", ...authHeaders() },
 body: JSON.stringify(body ?? {}),
 });
 } catch (err) {
 const reason = err instanceof Error ? err.message : "network error";
 throw new ApiError("Cannot reach the API at " + (API_BASE || "/api") + ". Is the backend running? (" + reason + ")", 0);
 }
 const data = await parseBody(res);
 if (res.status === 202) {
 const d = data as { jobId: string; statusUrl?: string };
 return { jobId: d.jobId, statusUrl: d.statusUrl ?? "/api/jobs/" + d.jobId, conflict: false };
 }
 if (res.status === 409) {
 const d = data as { jobId?: string };
 if (d && d.jobId) {
 return { jobId: d.jobId, statusUrl: "/api/jobs/" + d.jobId, conflict: true };
 }
 throw new ApiError(messageOf(data, "A job of this type is already running"), 409, data);
 }
 if (res.status === 401) {
 throw new ApiError("Unauthorized. Set a valid API token from the header.", 401, data);
 }
 throw new ApiError(messageOf(data, "Request failed (" + res.status + ")"), res.status, data);
}

export interface RunJobOptions {
 intervalMs?: number;
 timeoutMs?: number;
 onStart?: (started: StartedJob) => void;
 onUpdate?: (job: ApiJob) => void;
}

export async function pollJob(id: string, opts: RunJobOptions = {}): Promise<ApiJob> {
 const interval = opts.intervalMs ?? 1500;
 const timeout = opts.timeoutMs ?? 5 * 60 * 1000;
 const start = Date.now();
 for (;;) {
 const job = await getJob(id);
 opts.onUpdate?.(job);
 if (job.state !== "running") {
 return job;
 }
 if (Date.now() - start > timeout) {
 throw new ApiError("Timed out waiting for job " + id, 408);
 }
 await new Promise((resolve) => setTimeout(resolve, interval));
 }
}

export async function runJob(path: string, body: unknown, opts: RunJobOptions = {}): Promise<ApiJob> {
 const started = await startJob(path, body);
 opts.onStart?.(started);
 return pollJob(started.jobId, opts);
}

export function fund(recipients: FundRecipient[], opts: RunJobOptions = {}): Promise<ApiJob> {
 return runJob("/api/fund", { recipients }, opts);
}

export function launch(payload: Record<string, unknown>, opts: RunJobOptions = {}): Promise<ApiJob> {
 return runJob("/api/launch", payload, opts);
}
