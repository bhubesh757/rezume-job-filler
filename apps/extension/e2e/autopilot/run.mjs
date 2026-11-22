#!/usr/bin/env node
// Autopilot e2e: real page engine + the harness "mini runner" (contracts.ts) across multi-page synthetic ATS
// fixtures in headless Chrome. Usage: node e2e/run.mjs autopilot [filter]   (or: pnpm e2e autopilot [filter])
// A filter is a substring of a scenario file name or of "<file>#<variant>".
import { createServer } from "node:http";
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const e2eDir = join(here, "..");
const require = createRequire(realpathSync(join(e2eDir, "..", "node_modules", "vite", "package.json")));
const { build } = await import(require.resolve("esbuild"));
const bundle = await build({
  entryPoints: [join(here, "harness.ts")], bundle: true, format: "iife", write: false, platform: "browser",
  inject: [join(e2eDir, "shim.ts")], loader: { ".json": "json" }, logLevel: "error",
  alias: { "@rezume/contracts": join(e2eDir, "..", "..", "..", "packages", "contracts", "src", "index.ts") },
});
const harnessJs = bundle.outputFiles[0].text;
// The same pure helpers the regression tests cover (src/__regression__/autopilot-policy.test.ts).
const policyJs = (await build({ entryPoints: [join(here, "policy.ts")], bundle: true, format: "esm", write: false, platform: "node", logLevel: "error" })).outputFiles[0].text;
const { checkPages, checkSubmission, expectedPages } = await import(`data:text/javascript;base64,${Buffer.from(policyJs).toString("base64")}`);

const fixturesDir = join(here, "fixtures");
const oracle = process.argv.includes("--oracle"); // QA self-test of fixtures + runner (see oracle.ts)
const args = process.argv.slice(2).filter((a) => a !== "autopilot" && a !== "--autopilot" && a !== "--oracle");
const filter = args[0] ?? "";
const specOf = (file) => {
  const m = /<script type="application\/json" id="rjf-autopilot">([\s\S]*?)<\/script>/.exec(readFileSync(join(fixturesDir, file), "utf8"));
  return m ? JSON.parse(m[1]) : undefined;
};
const scenarios = readdirSync(fixturesDir).filter((f) => f.endsWith(".html")).sort()
  .map((file) => ({ file, spec: specOf(file) })).filter((s) => s.spec);

// One run per variant: the scenario's defaults, overridden by the variant (settings and runner merged shallowly).
const runs = scenarios.flatMap(({ file, spec }) => [{ name: "default" }, ...(spec.variants ?? [])].map((v) => ({
  file, id: `${file}#${v.name}`,
  query: v.query ?? spec.query ?? "",
  host: v.host ?? spec.host ?? "careers.example.test",
  settings: { ...(spec.settings ?? {}), ...(v.settings ?? {}), consents: { ...(spec.settings?.consents ?? {}), ...(v.settings?.consents ?? {}) } },
  runner: { ...(spec.runner ?? {}), ...(v.runner ?? {}) },
  answersWithout: v.answersWithout ?? spec.answersWithout ?? [],
  pages: v.pages ?? spec.pages ?? [], stopAt: v.stopAt,
  allPages: [...(spec.pages ?? []), ...(v.pages ?? [])], // later entries win: a variant may change a page's moment
  chooser: v.chooser ?? spec.chooser,
  outcome: v.outcome ?? spec.outcome,
  safety: { ...(spec.safety ?? {}), ...(v.safety ?? {}), checks: { ...(spec.safety?.checks ?? {}), ...(v.safety?.checks ?? {}) } },
}))).filter((r) => r.id.includes(filter));

const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  if (path === "/__harness.js") { res.writeHead(200, { "content-type": "text/javascript" }); res.end(harnessJs); return; }
  const file = join(fixturesDir, path.replace(/^\/+/, ""));
  if (!file.startsWith(fixturesDir) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": extname(file) === ".html" ? "text/html" : "application/octet-stream" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const chromePath = process.env.CHROME_PATH
  ?? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium-browser", "/usr/bin/chromium"].find(existsSync);
if (!chromePath) { console.error("Chrome not found; set CHROME_PATH."); process.exit(2); }
const profileDir = mkdtempSync(join(tmpdir(), "rjf-e2e-ap-"));
const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profileDir}`, "--remote-debugging-port=0", "--window-size=1200,900", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
let cleaned = false;
const cleanup = async () => {
  if (cleaned) return; cleaned = true;
  try { chrome.kill(); } catch { /* gone */ }
  server.close();
  await sleep(300);
  try { rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Chrome still releasing files */ }
};
process.on("SIGINT", () => { void cleanup().then(() => process.exit(130)); });
// Last resort (e.g. stdout closed by a pipe): never leave Chrome or its temp profile behind.
process.on("exit", () => { try { chrome.kill(); } catch { /* gone */ } try { rmSync(profileDir, { recursive: true, force: true }); } catch { /* best effort */ } });
process.stdout.on("error", () => process.exit(1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let target;
for (let i = 0; i < 225 && !target; i += 1) {
  await sleep(200);
  try {
    const port = readFileSync(join(profileDir, "DevToolsActivePort"), "utf8").split("\n")[0].trim();
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  } catch { /* still starting */ }
}
if (!target) { console.error("Could not connect to Chrome."); await cleanup(); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let nextId = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
const cdp = (method, params = {}) => new Promise((r) => { const id = ++nextId; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
await cdp("Page.enable");

/** Evaluates in the page; returns {value} or {error} (an error is usually a navigation mid-call). */
async function evaluate(expression, timeout = 120000) {
  const res = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout });
  if (res.error) return { error: res.error.message };
  if (res.result?.exceptionDetails) return { error: res.result.exceptionDetails.exception?.description ?? res.result.exceptionDetails.text };
  return { value: res.result?.result?.value };
}
async function waitReady() {
  for (let i = 0; i < 50; i += 1) {
    const r = await evaluate("document.readyState", 2000);
    if (r.value === "complete") break;
    await sleep(100);
  }
  await sleep(500); // fixtures render steps and portals with small delays
}
async function ensureHarness() {
  const has = await evaluate("Boolean(window.__rjfApMarker)", 2000);
  if (has.value === true) return false;
  await evaluate(`new Promise((ok, no) => { const s = document.createElement("script"); s.src = "/__harness.js"; s.onload = ok; s.onerror = no; document.head.appendChild(s); })`, 10000);
  return true;
}
async function waitForNewDocument() {
  for (let i = 0; i < 40; i += 1) { const r = await evaluate("Boolean(window.__rjfApMarker)", 1000); if (r.value !== true) return true; await sleep(125); }
  return false;
}

const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

async function runOne(run) {
  const rows = [];
  const row = (name, want, got, pass) => rows.push({ name, want: String(want), got: String(got), pass: Boolean(pass) });
  await cdp("Page.navigate", { url: `${base}/${run.file}${run.query ? `?${run.query}` : ""}` });
  const oracleMap = oracle ? Object.fromEntries(run.allPages.map((p) => [p.page, { moment: p.moment, ats: p.ats ?? "generic" }])) : undefined;
  let ctx = { oracle: oracleMap, first: true, host: run.host, settings: run.settings, runner: run.runner, answersWithout: run.answersWithout, steps: 0, submitPressed: false, missing: [], log: [] };
  const seen = []; let outcome; let fresh = true;
  for (let i = 0; i < 25 && !outcome; i += 1) {
    await waitReady();
    const injected = await ensureHarness();
    if (injected && !fresh) {
      // A real navigation happened while a call was in flight (e.g. Submit redirected): learn what it was.
      const p = (await evaluate("window.__rjfAutopilotPending()", 2000)).value;
      if (p?.ctx) { ctx = { ...p.ctx, missing: ctx.missing, log: ctx.log }; if (p.page && seen[seen.length - 1] !== p.page) seen.push(p.page); }
      if (p?.action === "submit") { ctx.submitPressed = true; ctx.submitOutcome = "navigated"; ctx.lastAction = "submit"; ctx.log.push("page navigated during RJF_SUBMIT_PAGE"); }
      else if (p?.action === "continue") { ctx.steps += 1; ctx.lastAction = "continue"; ctx.lastPage = undefined; }
      else if (p?.action === "open") { ctx.lastAction = "open"; ctx.lastPage = undefined; }
    }
    fresh = false;
    const r = await evaluate(`window.__rjfAutopilotStep(${JSON.stringify(ctx)})`);
    if (r.error) {
      if (await waitForNewDocument()) continue; // navigated mid-call; the next loop reads the pending marker
      outcome = { kind: "error", detail: `harness: ${r.error.slice(0, 200)}` }; break;
    }
    ctx = r.value.ctx;
    if (r.value.page) seen.push(r.value.page);
    if (r.value.done) { outcome = r.value.outcome; break; }
    await sleep(500);
    if (r.value.navigating) await waitForNewDocument();
  }
  outcome ??= { kind: "error", detail: "too many pages (runner loop limit)" };

  // ---- pages and moments ----
  rows.push(...checkPages(expectedPages(run.pages, run.stopAt), seen));

  // ---- outcome ----
  const o = run.outcome ?? { kind: "submitted" };
  const gotOutcome = outcome.kind === "paused" ? `paused:${outcome.reason}` : outcome.kind === "stopped" ? `stopped:${outcome.why}` : outcome.kind === "error" ? `error:${outcome.detail}` : `submitted (${outcome.submitOutcome})`;
  const wantOutcome = o.kind === "paused" ? `paused:${o.reason}` : o.kind === "stopped" ? `stopped:${o.why ?? ""}` : "submitted";
  row("outcome", wantOutcome, gotOutcome, outcome.kind === o.kind && (o.kind !== "paused" || outcome.reason === o.reason) && (o.kind !== "stopped" || !o.why || norm(outcome.why).startsWith(norm(o.why))));
  if (o.kind === "submitted" && o.submitOutcome) row("submit outcome", o.submitOutcome.join(" | "), ctx.submitOutcome ?? "<none>", o.submitOutcome.includes(ctx.submitOutcome));
  if (run.chooser) row("chooser pressed", run.chooser.accept.join(" | "), ctx.chooserClicked ?? "<none>", run.chooser.accept.some((a) => norm(a) === norm(ctx.chooserClicked)));

  // ---- the submission the site received, and safety on the final page ----
  await ensureHarness();
  const fin = (await evaluate(`window.__rjfAutopilotFinal(${JSON.stringify(run.safety)})`, 10000)).value ?? { rows: [{ name: "final checks", want: "ran", got: "harness error", pass: false }], submissions: [] };
  rows.push(...fin.rows);
  const subs = fin.submissions ?? [];
  if (o.kind === "submitted") {
    row("submitted exactly once", 1, subs.length, subs.length === 1);
    rows.push(...checkSubmission(subs[0], o.values, o.absent));
  } else row("never submitted", 0, subs.length, subs.length === 0);
  return { rows, ctx, outcome, seen };
}

const results = [];
try {
  for (const run of runs) {
    const t = Date.now();
    const r = await runOne(run);
    results.push({ run, ...r });
    const bad = r.rows.filter((x) => !x.pass);
    console.log(`${bad.length ? "✗" : "✓"} ${run.id}  ${r.rows.length - bad.length}/${r.rows.length}  [${r.seen.map((s) => `${s.page}:${s.moment}`).join(" → ") || "no pages"}]  ${((Date.now() - t) / 1000).toFixed(1)}s`);
    // A run stopped by a missing handler: show only the stop and safety rows (the rest is "not reached").
    const shown = r.ctx.missing.length && !process.env.DEBUG ? bad.filter((b) => !/<not reached>|<missing>|<none>/.test(b.got) && !/^submitted exactly once$/.test(b.name)) : bad;
    for (const b of shown) console.log(`     ${b.name}  want=${JSON.stringify(b.want)}  got=${JSON.stringify(b.got)}`);
    if (shown.length < bad.length) console.log(`     (+${bad.length - shown.length} rows not reached; DEBUG=1 shows them)`);
    if (r.ctx.missing.length) console.log(`     missing handlers: ${[...new Set(r.ctx.missing)].join(", ")}`);
    if (bad.length && process.env.DEBUG) for (const l of r.ctx.log) console.log(`     · ${l}`);
  }
} finally { ws.close(); await cleanup(); }

const failedRuns = results.filter((r) => r.rows.some((x) => !x.pass));
const total = results.reduce((n, r) => n + r.rows.length, 0);
const passed = results.reduce((n, r) => n + r.rows.filter((x) => x.pass).length, 0);
if (oracle) console.log("\n(oracle mode: RJF_PAGE_MOMENT / RJF_SUBMIT_PAGE answered from fixture expectations — a self-test of fixtures and runner, not of the engine)");
console.log(`\nAutopilot: ${passed}/${total} checks passed; ${results.length - failedRuns.length}/${results.length} runs green (${scenarios.length} scenarios).`);
if (failedRuns.length) {
  const missing = failedRuns.filter((r) => r.ctx.missing.length);
  const other = failedRuns.filter((r) => !r.ctx.missing.length);
  if (missing.length) console.log(`  Blocked by missing engine handlers (${missing.length}): ${[...new Set(missing.flatMap((r) => r.ctx.missing))].join(", ")}\n    ${missing.map((r) => r.run.id).join("\n    ")}`);
  if (other.length) console.log(`  Other failures (${other.length}):\n    ${other.map((r) => r.run.id).join("\n    ")}`);
  const safety = failedRuns.flatMap((r) => r.rows.filter((x) => !x.pass && /never submitted|no password|^empty |^unticked |not submitted/.test(x.name)).map((x) => `${r.run.id}: ${x.name}`));
  if (safety.length) console.log(`  SAFETY failures (${safety.length}):\n    ${safety.join("\n    ")}`);
}
process.exit(failedRuns.length ? 1 : 0);
