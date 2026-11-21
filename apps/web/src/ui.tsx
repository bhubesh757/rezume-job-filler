// Small shared pieces: a loader hook with loading/error state, list states, and hash navigation.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { errorText } from "./api";

export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    setLoading(true); setError(undefined);
    try { setData(await load()); } catch (e) { setError(errorText(e)); } finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { void reload(); }, [reload]);
  return { data, setData, error, loading, reload };
}

/** Renders the loading, error or empty state for a list, or the children when there is something to show. */
export function ListState({ loading, error, empty, emptyText, onRetry, children }: {
  loading: boolean; error?: string; empty: boolean; emptyText: ReactNode; onRetry?: () => void; children: ReactNode;
}) {
  if (loading && empty) return <p className="state" role="status">Loading…</p>;
  if (error) return <div className="state state--error" role="alert"><p>{error}</p>{onRetry && <button className="btn btn--quiet" onClick={onRetry}>Try again</button>}</div>;
  if (empty) return <div className="state state--empty">{emptyText}</div>;
  return <>{children}</>;
}

export function useHashRoute(): [string, URLSearchParams] {
  const read = () => {
    const raw = window.location.hash.replace(/^#/, "") || "/";
    const [path, query = ""] = raw.split("?");
    return [path, new URLSearchParams(query)] as [string, URLSearchParams];
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const go = (path: string) => { window.location.hash = path; };

export function Notice({ text, tone = "info", onClose }: { text?: string; tone?: "info" | "error" | "ok"; onClose?: () => void }) {
  if (!text) return null;
  return (
    <div className={`notice notice--${tone}`} role={tone === "error" ? "alert" : "status"}>
      <span>{text}</span>
      {onClose && <button className="link" onClick={onClose} aria-label="Dismiss">×</button>}
    </div>
  );
}

export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
export const splitList = (s: string) => s.split(",").map((v) => v.trim()).filter(Boolean);
