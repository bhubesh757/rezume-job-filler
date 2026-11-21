// Serves the built web app (apps/web/dist) from this same origin, so the session cookie never has to cross sites.
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import type { FastifyInstance } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
};

// Strict policy: only our own scripts/styles; API calls go to this origin.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function findWebDist(candidates: string[]): string | undefined {
  return candidates.map((c) => resolve(c)).find((dir) => existsSync(join(dir, "index.html")));
}

export function registerWeb(app: FastifyInstance, distDir: string) {
  const root = resolve(distDir);
  const index = readFileSync(join(root, "index.html"));
  const security = (reply: { header(k: string, v: string): unknown }) => {
    reply.header("content-security-policy", CSP);
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "same-origin");
    reply.header("x-frame-options", "DENY");
  };
  app.get("/*", async (request, reply) => {
    const path = decodeURIComponent(request.url.split("?")[0]);
    if (path.startsWith("/api/")) return reply.code(404).send({ error: "not_found", message: "No API route exists at this path." });
    const file = normalize(join(root, path));
    security(reply);
    if (file.startsWith(root + sep) && existsSync(file) && statSync(file).isFile()) {
      reply.header("content-type", TYPES[extname(file)] ?? "application/octet-stream");
      reply.header("cache-control", path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache");
      return reply.send(readFileSync(file));
    }
    reply.header("content-type", TYPES[".html"]).header("cache-control", "no-cache");
    return reply.send(index); // client-side routes
  });
}
