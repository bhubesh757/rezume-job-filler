// Builds the extension (dist/) and/or the Playwright test bundle (dist-test/engine.iife.js) with Vite's JS API.
//   node scripts/build.mjs app   -> dist/: manifest.json, sidepanel.html + assets, background.js, content.js, icons/
//   node scripts/build.mjs test  -> dist-test/engine.iife.js (defines window.ApplyForge)
//   node scripts/build.mjs e2e   -> dist-e2e/: same extension with the e2e manifest (scripts/manifest.mjs) and
//                                   __AF_E2E__ = true (pinned target tab, see src/background/tabs.ts). Tests only.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { e2eManifest } from "./manifest.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2] ?? "app";
const config = (e2e) => ({ root, configFile: false, logLevel: "warn",
  define: { "process.env.NODE_ENV": JSON.stringify("production"), __AF_E2E__: JSON.stringify(e2e) } });

/** A single-file classic script (no imports), as content scripts and the test hook need. */
async function iife(entry, outDir, fileName, name, emptyOutDir, e2e = false) {
  await build({
    ...config(e2e), publicDir: false,
    build: { outDir, emptyOutDir, minify: false, sourcemap: false, target: "es2022",
      lib: { entry: join(root, entry), name, formats: ["iife"], fileName: () => fileName } },
  });
}

async function app(e2e = false) {
  const outDir = join(root, e2e ? "dist-e2e" : "dist");
  await build({
    ...config(e2e), plugins: [react()], publicDir: join(root, "public"), base: "./",
    build: { outDir, emptyOutDir: true, target: "es2022", sourcemap: false, modulePreload: false,
      rollupOptions: { input: { sidepanel: join(root, "sidepanel.html") } } },
  });
  await iife("src/background/index.ts", outDir, "background.js", "ApplyForgeBackground", false, e2e);
  await iife("src/content/index.ts", outDir, "content.js", "ApplyForgeContent", false, e2e);
  for (const f of ["manifest.json"]) if (!existsSync(join(outDir, f))) copyFileSync(join(root, "public", f), join(outDir, f));
  if (e2e) {
    const manifest = JSON.parse(readFileSync(join(root, "public", "manifest.json"), "utf8"));
    writeFileSync(join(outDir, "manifest.json"), JSON.stringify(e2eManifest(manifest), null, 2) + "\n");
    console.log("built e2e test extension -> dist-e2e/ (Playwright only; never load it for real use)");
  } else console.log("built extension -> dist/ (load unpacked from this folder)");
}

async function test() {
  const outDir = join(root, "dist-test");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  await iife("src/test-hook/index.ts", outDir, "engine.iife.js", "ApplyForgeEngine", false);
  console.log("built test hook -> dist-test/engine.iife.js (defines window.ApplyForge)");
}

if (mode === "app" || mode === "all") await app();
if (mode === "test" || mode === "all") await test();
if (mode === "e2e") await app(true);
