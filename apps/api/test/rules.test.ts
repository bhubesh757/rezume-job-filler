// GET /api/rules (#17): bundle loading + startup validation, ETag / If-None-Match, and the 404 when none is set.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import Fastify from "fastify";
import { etagMatches, loadRules, registerRules, rulesFromEnv } from "../src/rules/routes.ts";

const DEFAULT_RULES = new URL("../../extension/src/rules/default-rules.json", import.meta.url).pathname;
const dir = mkdtempSync(join(tmpdir(), "rjf-rules-"));
const write = (name: string, content: string) => { const p = join(dir, name); writeFileSync(p, content); return p; };
const valid = JSON.parse(readFileSync(DEFAULT_RULES, "utf8"));

async function appWith(path?: string) {
  const app = Fastify();
  registerRules(app, path ? (loadRules(path) as { ok: true; rules: Parameters<typeof registerRules>[1] & object }).rules : undefined);
  await app.ready();
  return app;
}

test("loadRules accepts the extension's bundled rules and computes a strong ETag", () => {
  const loaded = loadRules(DEFAULT_RULES);
  assert.equal(loaded.ok, true);
  if (!loaded.ok) return;
  assert.match(loaded.rules.etag, /^"[0-9a-f]{32}"$/);
  assert.equal(loaded.rules.bundle.version, valid.version);
  assert.deepEqual(JSON.parse(loaded.rules.body), valid);
});

test("loadRules: the ETag changes with the content and is stable across loads", () => {
  const a = loadRules(write("a.json", JSON.stringify(valid)));
  const b = loadRules(write("b.json", JSON.stringify(valid, null, 4)));
  const c = loadRules(write("c.json", JSON.stringify({ ...valid, version: "2026.12.24-7" })));
  assert.ok(a.ok && b.ok && c.ok);
  if (!a.ok || !b.ok || !c.ok) return;
  assert.equal(a.rules.etag, b.rules.etag, "formatting does not change the served body");
  assert.notEqual(a.rules.etag, c.rules.etag);
});

test("loadRules rejects invalid, unreadable and oversized files without echoing their content", () => {
  const bad = loadRules(write("bad.json", JSON.stringify({ ...valid, atsHosts: [{ system: "lever", pattern: "(a+)+$" }], secretNote: "do-not-echo" })));
  assert.equal(bad.ok, false);
  if (!bad.ok) { assert.match(bad.problem, /invalid/); assert.doesNotMatch(bad.problem, /do-not-echo/); }
  const missing = loadRules(join(dir, "nope.json"));
  assert.equal(missing.ok, false);
  const notJson = loadRules(write("x.json", "module.exports = {}"));
  assert.equal(notJson.ok, false);
  const huge = loadRules(write("huge.json", " ".repeat(300 * 1024)));
  assert.ok(!huge.ok && /larger than/.test(huge.problem));
});

test("rulesFromEnv: RULES_PATH wins, an invalid RULES_PATH is a startup problem, defaults are searched in order", () => {
  const custom = write("custom.json", JSON.stringify({ ...valid, version: "2026.12.01-9" }));
  assert.equal(rulesFromEnv({ RULES_PATH: custom }, [DEFAULT_RULES]).rules?.bundle.version, "2026.12.01-9");
  assert.match(rulesFromEnv({ RULES_PATH: write("broken.json", "{") }, [DEFAULT_RULES]).problem ?? "", /invalid/);
  assert.match(rulesFromEnv({ RULES_PATH: join(dir, "absent.json") }, [DEFAULT_RULES]).problem ?? "", /could not be read/);
  assert.equal(rulesFromEnv({}, [join(dir, "absent.json"), DEFAULT_RULES]).rules?.bundle.version, valid.version);
  assert.deepEqual(rulesFromEnv({ RULES_PATH: "  " }, [join(dir, "absent.json")]), {});
  assert.match(rulesFromEnv({}, [write("bad-default.json", "[]")]).problem ?? "", /invalid/);
});

test("etagMatches handles lists, weak validators and *", () => {
  assert.equal(etagMatches('"abc"', '"abc"'), true);
  assert.equal(etagMatches('W/"abc"', '"abc"'), true);
  assert.equal(etagMatches('"x", "abc"', '"abc"'), true);
  assert.equal(etagMatches("*", '"abc"'), true);
  assert.equal(etagMatches('"abd"', '"abc"'), false);
  assert.equal(etagMatches(undefined, '"abc"'), false);
  assert.equal(etagMatches(["\"x\"", "\"abc\""], '"abc"'), true);
});

test("GET /api/rules serves the bundle with ETag and cache headers", async () => {
  const app = await appWith(DEFAULT_RULES);
  const res = await app.inject({ method: "GET", url: "/api/rules" });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers["content-type"]), /application\/json/);
  assert.match(String(res.headers.etag), /^"[0-9a-f]{32}"$/);
  assert.match(String(res.headers["cache-control"]), /max-age=300/);
  assert.equal(res.headers["x-rules-version"], valid.version);
  assert.deepEqual(res.json(), valid);
  await app.close();
});

test("GET /api/rules with a matching If-None-Match answers 304 with no body", async () => {
  const app = await appWith(DEFAULT_RULES);
  const first = await app.inject({ method: "GET", url: "/api/rules" });
  const second = await app.inject({ method: "GET", url: "/api/rules", headers: { "if-none-match": String(first.headers.etag) } });
  assert.equal(second.statusCode, 304);
  assert.equal(second.body, "");
  assert.equal(second.headers.etag, first.headers.etag);
  const weak = await app.inject({ method: "GET", url: "/api/rules", headers: { "if-none-match": `W/${String(first.headers.etag)}` } });
  assert.equal(weak.statusCode, 304);
  await app.close();
});

test("GET /api/rules with a stale If-None-Match answers 200", async () => {
  const app = await appWith(DEFAULT_RULES);
  const res = await app.inject({ method: "GET", url: "/api/rules", headers: { "if-none-match": '"0000"' } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().version, valid.version);
  await app.close();
});

test("GET /api/rules answers 404 when the server has no rules file", async () => {
  const app = await appWith(undefined);
  const res = await app.inject({ method: "GET", url: "/api/rules" });
  assert.equal(res.statusCode, 404);
  assert.equal(res.json().error, "rules_unavailable");
  assert.equal(res.headers.etag, undefined);
  await app.close();
});

test("HEAD /api/rules returns headers only", async () => {
  const app = await appWith(DEFAULT_RULES);
  const res = await app.inject({ method: "HEAD", url: "/api/rules" });
  assert.equal(res.statusCode, 200);
  assert.ok(res.headers.etag);
  assert.equal(res.body, "");
  await app.close();
});

test("the served body is the validated copy: unknown content cannot pass through", async () => {
  const app = await appWith(write("served.json", JSON.stringify(valid)));
  const body = (await app.inject({ method: "GET", url: "/api/rules" })).json();
  assert.deepEqual(Object.keys(body).sort(), ["atsHosts", "atsMarkers", "issuedAt", "portals", "questionSynonyms", "schema", "sensitiveQuestions", "version"]);
  await app.close();
});
