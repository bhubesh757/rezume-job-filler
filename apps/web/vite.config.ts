import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development the web app runs on Vite and forwards /api to the local API, so cookies stay same-origin.
export default defineConfig({
  plugins: [react()],
  server: { port: 5174, proxy: { "/api": "http://127.0.0.1:8787" } },
  build: { outDir: "dist", sourcemap: false },
});
