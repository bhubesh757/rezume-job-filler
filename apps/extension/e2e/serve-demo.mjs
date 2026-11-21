#!/usr/bin/env node
// Serves the disposable demo job application (e2e/demo-form/) for manual QA of the real extension.
// Bound to 127.0.0.1 only. Usage: node apps/extension/e2e/serve-demo.mjs [port]   (default 5180)
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, extname, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "demo-form");
const port = Number(process.argv[2] ?? process.env.PORT ?? 5180);
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8" };

const server = createServer((req, res) => {
  let path = decodeURIComponent((req.url ?? "/").split("?")[0]);
  if (path.endsWith("/")) path += "index.html";
  const file = normalize(join(root, path));
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); res.end("Not found"); return; }
  res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
  res.end(readFileSync(file));
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Demo job application: http://127.0.0.1:${port}/  (Ctrl+C to stop)`);
  console.log("Nothing is sent anywhere: the form never submits to a server.");
});
