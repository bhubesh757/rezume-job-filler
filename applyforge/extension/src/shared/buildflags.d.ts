// Compile-time flags (Vite `define` in scripts/build.mjs and vitest.config.ts).
/** true only in the e2e test build (dist-e2e/, `npm run build:e2e`); false in dist/ and in unit tests. */
declare const __AF_E2E__: boolean;
