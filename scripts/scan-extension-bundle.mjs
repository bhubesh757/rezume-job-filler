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
// Test-only data (e2e fixtures/profile, regression-test sentinels, the harness's synthetic résumé) must never ship.
// The bundle's own synthetic sample profile ("Riley Chen") is intentional and not listed here.
const testDataStrings = ["RJF-SENTINEL", "RJF-SYNTHETIC-RESUME", "Quorra Vexley-Sentinel", "zebra-lattice ledger"];
try {
  const profile = JSON.parse(fs.readFileSync(path.join(root, "apps/extension/e2e/profile.json"), "utf8"));
  testDataStrings.push(...[profile.contact?.fullName, profile.contact?.email, profile.contact?.phone].filter((v) => typeof v === "string" && v.length >= 8));
} catch { /* e2e profile absent: keep the fixed list */ }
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
  const text = content.toString("utf8");
  if (secretPatterns.some((pattern) => pattern.test(text))) hits.push({ file, reason: "credential-like value detected" });
  const leaked = testDataStrings.find((value) => text.includes(value));
  if (leaked) hits.push({ file, reason: `test/sample data detected ("${leaked.slice(0, 40)}")` });
}
if (hits.length) {
  for (const hit of hits) console.error(`${path.relative(root, hit.file)}: ${hit.reason}`);
  process.exit(1);
}
console.log(`Scanned ${files.length} extension files; no environment files, credential-like values or test data found.`);
