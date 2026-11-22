#!/usr/bin/env node
// Engine fixtures (Autopilot): page moments, submit press, Workday widgets, repeaters — in headless Chrome.
// Usage (from apps/extension): node src/engine/__fixtures__/run.mjs [filter]
import { createServer } from "node:http";
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const ext = join(here, "..", "..", "..");
const require = createRequire(realpathSync(join(ext, "node_modules", "vite", "package.json")));
const { build } = await import(require.resolve("esbuild"));
const bundle = await build({ entryPoints: [join(here, "harness.ts")], bundle: true, format: "iife", write: false, platform: "browser", inject: [join(here, "shim.ts")], logLevel: "error", define: { __RJF_BUILD__: '"engine-fixtures"' } });
const harnessJs = bundle.outputFiles[0].text;
const filter = process.argv[2] ?? "";
const fixtures = readdirSync(here).filter((f) => f.endsWith(".html") && f.includes(filter)).sort();

const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  if (path === "/__harness.js") { res.writeHead(200, { "content-type": "text/javascript" }); res.end(harnessJs); return; }
  const file = join(here, path.replace(/^\/+/, "").replace(/\/.*$/, "") || "index.html");
  if (!file.startsWith(here) || !existsSync(file) || !file.endsWith(".html")) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(readFileSync(file));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const chromePath = process.env.CHROME_PATH ?? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find(existsSync);
if (!chromePath) { console.error("Chrome not found; set CHROME_PATH."); process.exit(2); }
const profileDir = mkdtempSync(join(tmpdir(), "rjf-engine-"));
const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profileDir}`, "--remote-debugging-port=0", "--window-size=1200,900", "--disk-cache-size=1", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanup = async () => { try { chrome.kill(); } catch { /* gone */ } server.close(); await sleep(400); try { rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* busy */ } };
let target;
for (let i = 0; i < 150 && !target; i += 1) {
  await sleep(200);
  try {
    const port = readFileSync(join(profileDir, "DevToolsActivePort"), "utf8").split("\n")[0].trim();
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  } catch { /* starting */ }
}
if (!target) { console.error("Could not connect to Chrome."); await cleanup(); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let nextId = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
const cdp = (method, params = {}) => new Promise((r) => { const id = ++nextId; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
await cdp("Page.enable");
let failed = 0; let total = 0;
for (const fixture of fixtures) {
  await cdp("Page.navigate", { url: `${base}/${fixture}` });
  await sleep(700);
  await cdp("Runtime.evaluate", { expression: `new Promise((ok, no) => { const s = document.createElement("script"); s.src = "/__harness.js"; s.onload = ok; s.onerror = no; document.head.appendChild(s); })`, awaitPromise: true });
  const res = await cdp("Runtime.evaluate", { expression: "window.__engineRun()", awaitPromise: true, returnByValue: true, timeout: 120000 });
  const rows = res.result?.result?.value;
  if (!Array.isArray(rows)) { failed += 1; total += 1; console.log(`✗ ${fixture}: harness error ${JSON.stringify(res.result?.exceptionDetails ?? res).slice(0, 400)}`); continue; }
  const bad = rows.filter((r) => !r.pass);
  total += rows.length; failed += bad.length;
  console.log(`${bad.length ? "✗" : "✓"} ${fixture}  ${rows.length - bad.length}/${rows.length}`);
  for (const r of process.env.VERBOSE ? rows : bad) console.log(`     ${r.pass ? "ok " : "BAD"} ${r.name}${r.got !== undefined ? `  got=${JSON.stringify(r.got).slice(0, 400)}` : ""}`);
}
console.log(`\n${total - failed}/${total} engine checks passed across ${fixtures.length} fixtures.`);
ws.close(); await cleanup();
process.exit(failed ? 1 : 0);
