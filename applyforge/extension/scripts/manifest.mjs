// Manifest variants. The production manifest is public/manifest.json, copied unchanged into dist/.
// The e2e variant (dist-e2e/, `npm run build:e2e`) is for the Playwright suite only: it adds host access to
// 127.0.0.1 on any port (synthetic forms + the test backend on free ports), so chrome.scripting can inject the
// content script without a toolbar click, and lets extension pages connect to those ports. Never load it for real use.
export const E2E_HOST = "http://127.0.0.1/*";

export function e2eManifest(manifest) {
  const out = structuredClone(manifest);
  out.name = `${manifest.name} (e2e test build)`;
  out.host_permissions = [...new Set([...(manifest.host_permissions ?? []), E2E_HOST])];
  const csp = manifest.content_security_policy?.extension_pages ?? "";
  out.content_security_policy = { ...manifest.content_security_policy, extension_pages: csp.replace("connect-src 'self'", "connect-src 'self' http://127.0.0.1:*") };
  return out;
}
