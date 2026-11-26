#!/usr/bin/env node
// End-to-end autofill tests: real page engine + matcher against every fixture in headless Chrome.
// Usage: node apps/extension/e2e/run.mjs [filter | 01-18]   (CHROME_PATH to override the browser)
//        node apps/extension/e2e/run.mjs autopilot [filter]   (the autopilot suite: e2e/autopilot/run.mjs)
import { createServer } from "node:http";
import { readFileSync, readdirSync, existsSync, mkdtempSync, rmSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
// The autopilot suite has its own runner (it exits the process when done).
if (process.argv[2] === "autopilot" || process.argv[2] === "--autopilot") await import("./autopilot/run.mjs");
const require = createRequire(realpathSync(join(here, "..", "node_modules", "vite", "package.json")));
const { build } = await import(require.resolve("esbuild"));
const bundle = await build({
  entryPoints: [join(here, "harness.ts")], bundle: true, format: "iife", write: false, platform: "browser",
  inject: [join(here, "shim.ts")], loader: { ".json": "json" }, logLevel: "error",
  alias: { "@rezume/contracts": join(here, "..", "..", "..", "packages", "contracts", "src", "index.ts") },
});
const harnessJs = bundle.outputFiles[0].text;

const fixturesDir = join(here, "fixtures");
// Filter: a substring of the file name, or a numeric range of fixture numbers such as "01-18" or "19-30".
const filter = process.argv[2] ?? "";
const range = /^(\d+)-(\d+)$/.exec(filter);
const inRange = (f) => { const n = Number.parseInt(f, 10); return Number.isFinite(n) && n >= Number(range[1]) && n <= Number(range[2]); };
const fixtures = readdirSync(fixturesDir).filter((f) => f.endsWith(".html") && (range ? inRange(f) : f.includes(filter))).sort();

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
const profileDir = mkdtempSync(join(tmpdir(), "rjf-e2e-"));
// Port 0: Chrome picks a free port and writes it to DevToolsActivePort (no collisions, works on slow CI).
const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${profileDir}`, "--remote-debugging-port=0", "--window-size=1200,900", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 225 && !target; i += 1) {
  await sleep(200);
  try {
    const port = readFileSync(join(profileDir, "DevToolsActivePort"), "utf8").split("\n")[0].trim();
    target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page");
  } catch { /* still starting */ }
}
if (!target) { console.error("Could not connect to Chrome."); chrome.kill(); process.exit(2); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let nextId = 0; const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
const cdp = (method, params = {}) => new Promise((r) => { const id = ++nextId; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
await cdp("Page.enable");

let failed = 0; let total = 0;
for (const fixture of fixtures) {
  // Fixtures named "*reduced-motion*" run with prefers-reduced-motion: reduce; every other one with no preference.
  await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: fixture.includes("reduced-motion") ? "reduce" : "no-preference" }] });
  await cdp("Page.navigate", { url: `${base}/${fixture}` });
  await sleep(900);
  await cdp("Runtime.evaluate", { expression: `new Promise((ok, no) => { const s = document.createElement("script"); s.src = "/__harness.js"; s.onload = ok; s.onerror = no; document.head.appendChild(s); })`, awaitPromise: true });
  const res = await cdp("Runtime.evaluate", { expression: "window.__rjfRun()", awaitPromise: true, returnByValue: true, timeout: 60000 });
  const report = res.result?.result?.value;
  if (!report) { failed += 1; console.log(`✗ ${fixture}: harness error ${JSON.stringify(res.result?.exceptionDetails?.exception?.description ?? res).slice(0, 300)}`); continue; }
  const bad = report.rows.filter((r) => !r.pass);
  total += report.rows.length; failed += bad.length + (report.submitted ? 1 : 0);
  console.log(`${bad.length || report.submitted ? "✗" : "✓"} ${fixture}  ${report.rows.length - bad.length}/${report.rows.length} fields  (scanned ${report.scanned}, suggested ${report.suggestions})${report.submitted ? "  SUBMITTED!" : ""}`);
  if (bad.length && process.env.DEBUG) for (const f of report.fills) console.log(`     · ${f}`);
  for (const r of bad) console.log(`     ${r.sel}  [${r.expect}]  want=${JSON.stringify(r.want)}  got=${JSON.stringify(r.got)}`);
}
console.log(`\n${total - failed}/${total} field checks passed across ${fixtures.length} fixtures.`);
ws.close(); chrome.kill(); server.close(); await sleep(300); try { rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Chrome still releasing files */ }
process.exit(failed ? 1 : 0);
