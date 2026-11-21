// Test harness bundled into each fixture page: runs the real page engine + matcher.
import "../src/content.ts";
import { flattenProfile, mapFields, type SavedAnswer } from "../src/features/autofill/chrome-api.ts";
import profileJson from "./profile.json";
import answersJson from "./answers.json";

type Listener = (message: Record<string, unknown>, sender: unknown, respond: (value: unknown) => void) => unknown;
const listeners: Listener[] = (globalThis as any).__rjfListeners;
const call = (message: Record<string, unknown>) => new Promise<any>((resolve) => { for (const l of listeners) l(message, {}, resolve); });

function resolve(selector: string): Element | null {
  const [host, inner] = selector.split(" >>> ");
  if (!inner) return document.querySelector(host);
  const el = document.querySelector(host) as any;
  const root = el?.tagName === "IFRAME" ? el.contentDocument : el?.shadowRoot;
  return root?.querySelector(inner.trim()) ?? null;
}

function valueOf(el: Element | null): string {
  if (!el) return "<missing>";
  const anyEl = el as any;
  if (el.tagName === "SELECT") return anyEl.selectedIndex > 0 || (anyEl.selectedIndex === 0 && anyEl.options[0]?.value) ? anyEl.options[anyEl.selectedIndex].text.trim() : "";
  if (el.tagName === "INPUT" && anyEl.type === "radio") return anyEl.checked ? "checked" : "";
  if (el.tagName === "INPUT" && anyEl.type === "checkbox") return anyEl.checked ? "checked" : "";
  if ("value" in anyEl) return String(anyEl.value);
  return (el.querySelector("input") as HTMLInputElement | null)?.value ?? el.textContent?.trim() ?? "";
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

(window as any).__rjfRun = async () => {
  const expected = JSON.parse(document.getElementById("rjf-expected")!.textContent!);
  const before = Object.fromEntries(Object.keys(expected.fields).map((sel) => [sel, valueOf(resolve(sel))]));
  const answers: SavedAnswer[] = (answersJson as any[]).map((a) => ({ ...a, updatedAt: "2026-11-01T00:00:00Z" }));
  const scan = await call({ type: "RJF_SCAN_PAGE", reveal: true });
  const mapping = mapFields(scan.fields, profileJson as any, answers);
  // Test mode fills every suggestion (including "check" ones), field by field like the panel.
  const prefilled = new Set(scan.fields.filter((f: any) => f.hasValue).map((f: any) => f.id));
  const fills: string[] = [];
  for (const c of mapping.candidates.filter((c) => !prefilled.has(c.fieldId))) {
    const r = await call({ type: "RJF_FILL_FIELDS", fields: [{ fieldId: c.fieldId, value: c.value }], final: false });
    fills.push(`${c.label.slice(0, 40)} <- ${JSON.stringify(c.value.slice(0, 40))} [${c.source}] ${r.results?.[0]?.ok ? "ok" : "FAILED: " + r.results?.[0]?.reason}`);
  }
  await call({ type: "RJF_FINISH_FILL" });
  await new Promise((r) => setTimeout(r, 300));
  const facts = flattenProfile(profileJson as any, new Date("2026-11-21T00:00:00Z"));
  const answerById = Object.fromEntries((answersJson as any[]).map((a) => [a.id, a.answer]));
  const rows = Object.entries(expected.fields as Record<string, string>).map(([sel, expect]) => {
    const now = valueOf(resolve(sel));
    let want: string;
    if (expect === "skip") want = before[sel];
    else if (expect.startsWith("answer:")) want = expected.expectedValues?.[sel] ?? answerById[expect.slice(7)] ?? "?";
    else want = expected.expectedValues?.[sel] ?? facts[expect] ?? "?";
    const pass = norm(now) === norm(want);
    return { sel, expect, want, got: now, pass };
  });
  return { fills, submitted: Boolean((window as any).__submitted), scanned: scan.fields.length, suggestions: mapping.candidates.length, rows };
};
