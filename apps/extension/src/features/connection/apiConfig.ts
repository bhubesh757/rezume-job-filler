// Owner: Claude. API connection settings (base URL + personal access token).
// Stored only in this browser's extension storage; never bundled, never logged.

export interface ApiConnection {
  baseUrl: string;
  accessToken: string;
}

export const CONNECTION_KEY = "rezume.connection.v1";
export const ACCESS_HEADER = "x-rezume-access";
export const DEFAULT_BASE_URL = (import.meta.env?.VITE_API_BASE_URL as string | undefined) || "http://localhost:8787";

/** Returns a normalized origin-style base URL, or an error message. Remote APIs must use HTTPS. */
export function normalizeBaseUrl(input: string): { url: string } | { error: string } {
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return { error: "Enter a full address, for example https://your-api.onrender.com" };
  }
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) {
    return { error: "Remote APIs must use https://. Plain http:// is only allowed for localhost." };
  }
  if (parsed.username || parsed.password) return { error: "Do not put credentials in the address; use the access token field." };
  return { url: `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}` };
}

/** Host permission pattern Chrome needs to call this API from the extension. */
export function originPattern(baseUrl: string): string {
  const url = new URL(baseUrl);
  return `${url.protocol}//${url.hostname}/*`;
}

export async function loadConnection(): Promise<ApiConnection> {
  const fallback: ApiConnection = { baseUrl: DEFAULT_BASE_URL, accessToken: "" };
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const stored = (await chrome.storage.local.get(CONNECTION_KEY))[CONNECTION_KEY] as Partial<ApiConnection> | undefined;
      return { ...fallback, ...stored };
    }
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(CONNECTION_KEY) : null;
    return raw ? { ...fallback, ...(JSON.parse(raw) as Partial<ApiConnection>) } : fallback;
  } catch {
    return fallback;
  }
}

export async function saveConnection(connection: ApiConnection): Promise<void> {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ [CONNECTION_KEY]: connection });
    return;
  }
  localStorage.setItem(CONNECTION_KEY, JSON.stringify(connection));
}

/** POST JSON to the configured API with the access header. Throws an Error with a user-safe message. */
export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const { baseUrl, accessToken } = await loadConnection();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(accessToken ? { [ACCESS_HEADER]: accessToken } : {}) },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error(`Could not reach the API at ${baseUrl}. Check the connection settings; hosted APIs on a free plan may take up to a minute to wake.`);
  }
  if (!response.ok) {
    const errorBody = await response.json().catch(() => ({})) as { message?: unknown };
    throw new Error(typeof errorBody.message === "string" ? errorBody.message : `API returned ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export interface HealthResult { ok: boolean; message: string }

export async function checkHealth(connection: ApiConnection): Promise<HealthResult> {
  try {
    const response = await fetch(`${connection.baseUrl}/api/health`);
    if (!response.ok) return { ok: false, message: `The API answered with status ${response.status}.` };
    const body = await response.json() as { provider?: string; aiReady?: boolean; accessRequired?: boolean };
    if (body.accessRequired) {
      if (!connection.accessToken) return { ok: false, message: "Connected, but this API requires an access token." };
      const verify = await fetch(`${connection.baseUrl}/api/verify`, { headers: { [ACCESS_HEADER]: connection.accessToken } });
      if (verify.status === 401) return { ok: false, message: "Connected, but the access token is incorrect." };
      if (!verify.ok) return { ok: false, message: `Token check failed with status ${verify.status}.` };
    }
    let ai = "";
    if (body.provider && body.provider !== "mock") {
      // Live model check: one tiny synthetic prompt on the server (no resume data).
      try {
        const check = await fetch(`${connection.baseUrl}/api/ai/check`, { headers: connection.accessToken ? { [ACCESS_HEADER]: connection.accessToken } : {}, signal: AbortSignal.timeout(30000) });
        const r = await check.json() as { ok?: boolean; model?: string; latencyMs?: number; message?: string };
        ai = r.ok ? ` Live AI check passed: ${r.model} answered in ${r.latencyMs} ms.` : ` Live AI check failed (${r.model ?? "unknown model"}): ${r.message ?? "no details"}`;
        if (!r.ok) return { ok: false, message: `Connected, but the AI model is not working.${ai}` };
      } catch {
        ai = " Live AI check timed out; the model may be waking up — try again.";
      }
    }
    return { ok: true, message: `Connected. AI provider: ${body.provider ?? "unknown"}${body.aiReady === false ? " (not configured)" : ""}.${ai}` };
  } catch {
    return { ok: false, message: "Could not reach the API. Check the address, or wait a minute if it is waking up." };
  }
}
