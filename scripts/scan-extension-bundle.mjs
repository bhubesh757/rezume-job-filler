import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = path.resolve(process.argv[2] ?? path.join(root, "apps/extension/dist"));
if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
  console.error(`Extension bundle directory not found: ${path.relative(root, target)}`);
  process.exit(2);
}

const secretPatterns = [
  /sk-[A-Za-z0-9_-]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{30,}/,
  /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----/,
];
const hits = [];
const files = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(file);
    else files.push(file);
  }
}
walk(target);
for (const file of files) {
  if (/^\.env(?:\.|$)/i.test(path.basename(file))) hits.push({ file, reason: "environment file included" });
  const content = fs.readFileSync(file);
  if (secretPatterns.some((pattern) => pattern.test(content.toString("utf8")))) hits.push({ file, reason: "credential-like value detected" });
}
if (hits.length) {
  for (const hit of hits) console.error(`${path.relative(root, hit.file)}: ${hit.reason}`);
  process.exit(1);
}
console.log(`Scanned ${files.length} extension files; no environment files or credential-like values found.`);
