import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const version = (JSON.parse(readFileSync(resolve(import.meta.dirname, "package.json"), "utf8")) as { version: string }).version;
// One id per build, shared by the panel, background and page engine so a stale part can be detected.
const BUILD_ID = `${version}-${Date.now().toString(36)}`;

export default defineConfig({
  define: { __RJF_BUILD__: JSON.stringify(BUILD_ID) },
  plugins: [
    react(),
    {
      // content.js is injected as a classic script, possibly more than once per page: it must not import
      // chunks, and its top-level bindings are wrapped so a second injection cannot redeclare them.
      name: "rezume-content-script-iife",
      renderChunk(code, chunk) {
        if (chunk.name !== "content") return null;
        if (chunk.imports.length || chunk.exports.length) this.error("content.js must be self-contained: do not import modules shared with other entries.");
        return { code: `(() => {\n${code}\n})();\n`, map: null };
      },
    },
  ],
  base: "./",
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: {
        app: resolve(import.meta.dirname, "index.html"),
        background: resolve(import.meta.dirname, "src/background.ts"),
        content: resolve(import.meta.dirname, "src/content.ts"),
      },
      output: {
        entryFileNames: (chunk) => chunk.name === "app" ? "assets/[name]-[hash].js" : chunk.name === "content" ? "content.js" : "assets/[name].js",
        chunkFileNames: "assets/chunk-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
