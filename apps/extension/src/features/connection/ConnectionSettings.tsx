// Owner: Claude. API connection settings panel (local or hosted API such as Render).
import { useEffect, useId, useState } from "react";
import { checkHealth, loadConnection, normalizeBaseUrl, originPattern, saveConnection, type ApiConnection } from "./apiConfig";
import "../review-ui.css";

async function requestHostPermission(baseUrl: string): Promise<boolean> {
  const host = new URL(baseUrl).hostname;
  if (host === "localhost" || host === "127.0.0.1") return true; // already in host_permissions
  if (typeof chrome === "undefined" || !chrome.permissions?.request) return true; // web preview: CORS decides
  try {
    return await chrome.permissions.request({ origins: [originPattern(baseUrl)] });
  } catch {
    return false;
  }
}

export default function ConnectionSettings({ onSaved }: { onSaved?: (connection: ApiConnection) => void }) {
  const urlId = useId();
  const tokenId = useId();
  const statusId = useId();
  const [baseUrl, setBaseUrl] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; message: string }>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void loadConnection().then((connection) => { setBaseUrl(connection.baseUrl); setAccessToken(connection.accessToken); });
  }, []);

  async function save() {
    const normalized = normalizeBaseUrl(baseUrl);
    if ("error" in normalized) { setStatus({ ok: false, message: normalized.error }); return; }
    setBusy(true);
    try {
      // Must run directly from the click so Chrome shows its permission prompt.
      const granted = await requestHostPermission(normalized.url);
      if (!granted) { setStatus({ ok: false, message: "Chrome permission for this address was not granted, so the extension cannot call it." }); return; }
      const connection = { baseUrl: normalized.url, accessToken: accessToken.trim() };
      await saveConnection(connection);
      setBaseUrl(normalized.url);
      onSaved?.(connection);
      setStatus(await checkHealth(connection));
    } catch {
      setStatus({ ok: false, message: "Settings could not be saved in this browser." });
    } finally { setBusy(false); }
  }

  return <details className="rjf-review rjf-connection">
    <summary><strong>API connection</strong></summary>
    <p className="rjf-fineprint">Where tailoring and ATS checks are sent. Use http://localhost:8787 for the local API, or your hosted HTTPS address. Saved only in this browser.</p>
    <label className="rjf-field" htmlFor={urlId}>API address</label>
    <input id={urlId} className="rjf-input" type="url" inputMode="url" autoComplete="off" spellCheck={false} value={baseUrl} onChange={(event) => setBaseUrl(event.currentTarget.value)} placeholder="https://your-api.onrender.com" />
    <label className="rjf-field" htmlFor={tokenId}>Access token</label>
    <input id={tokenId} className="rjf-input" type="password" autoComplete="off" spellCheck={false} value={accessToken} onChange={(event) => setAccessToken(event.currentTarget.value)} placeholder="Leave empty for the local API" aria-describedby={statusId} />
    <div className="rjf-actions">
      <button type="button" className="rjf-btn rjf-btn-primary" disabled={busy} onClick={() => void save()}>{busy ? "Checking…" : "Save and test"}</button>
    </div>
    <p id={statusId} className={`rjf-fineprint ${status ? (status.ok ? "rjf-ok" : "rjf-error") : ""}`} role="status" aria-live="polite">
      {status ? `${status.ok ? "✓" : "⚠"} ${status.message}` : ""}
    </p>
  </details>;
}
