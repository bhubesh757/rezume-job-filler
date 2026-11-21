// Fetch wrapper for the same-origin API. Every call sends the web-app header (the server refuses mutating
// requests without it), has a timeout, and turns error responses into typed errors. A GET that fails with a
// network error is retried once after 400 ms; other methods are never retried automatically.

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly body?: Record<string, unknown>) { super(message); }
}
export class SignedOutError extends ApiError {}
export class StaleError extends ApiError { get currentVersion() { return Number(this.body?.currentVersion) || undefined; } }
export class RateLimitError extends ApiError {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Notified on any 401 so the app can show the sign-in screen. */
let onSignedOut: (() => void) | undefined;
export function setSignedOutHandler(fn: () => void) { onSignedOut = fn; }

export async function api<T>(path: string, options: { method?: string; body?: unknown; timeoutMs?: number; fetchImpl?: typeof fetch } = {}): Promise<T> {
  const method = options.method ?? "GET";
  const doFetch = options.fetchImpl ?? fetch;
  const attempt = () => doFetch(path, {
    method,
    credentials: "same-origin",
    headers: { "x-rezume-client": "web", ...(options.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
  });
  let res: Response;
  try {
    res = await attempt();
  } catch (error) {
    if (method === "GET" && error instanceof TypeError) {
      await sleep(400);
      try { res = await attempt(); } catch { throw new ApiError(0, "network", "Can't reach the server. Check your connection and try again."); }
    } else if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new ApiError(0, "timeout", "The server took too long to answer. Try again.");
    } else {
      throw new ApiError(0, "network", "Can't reach the server. Check your connection and try again.");
    }
  }
  let body: Record<string, unknown> = {};
  try { body = await res.json() as Record<string, unknown>; } catch { body = { error: `HTTP ${res.status}` }; }
  if (res.ok) return body as T;
  const code = typeof body.error === "string" ? body.error : `http_${res.status}`;
  const message = typeof body.message === "string" ? body.message : `Request failed (${res.status}).`;
  if (res.status === 401) { onSignedOut?.(); throw new SignedOutError(401, code, message, body); }
  if (res.status === 409 && code === "stale") throw new StaleError(409, code, message, body);
  if (res.status === 429) throw new RateLimitError(429, code, message, body);
  throw new ApiError(res.status, code, message, body);
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");
