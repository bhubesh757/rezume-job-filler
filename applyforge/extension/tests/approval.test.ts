import { describe, expect, it } from "vitest";
import { ApprovalService, sessionKeyProvider, KEY_STORAGE } from "../src/core/ApprovalService";
import { JsHmacSigner, WebCryptoHmacSigner, base64url, fromBase64url, hmacSha256Sync, randomBytes, safeEqual, sha256Hex, toHex, utf8 } from "../src/core/crypto";
import { MemoryStore } from "../src/core/storage";

class FakeClock { t = 1_000_000; now() { return this.t; } }
const key = randomBytes(32);
const make = (clock = new FakeClock(), store = new MemoryStore()) => ({ svc: new ApprovalService(new WebCryptoHmacSigner(async () => key), store, clock), clock, store });
const S = { fp: "fp-1", vh: "vh-1" };

describe("crypto", () => {
  it("sha256 matches known vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(sha256Hex("a".repeat(1000))).toBe("41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3");
  });
  it("HMAC-SHA256 matches RFC 4231 test case 2", () => {
    expect(toHex(hmacSha256Sync(utf8("Jefe"), utf8("what do ya want for nothing?")))).toBe("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
  });
  it("sync JS signer equals WebCrypto signer", async () => {
    const msg = "payload.123";
    expect(new JsHmacSigner(key).sign(msg)).toBe(await new WebCryptoHmacSigner(async () => key).sign(msg));
  });
  it("base64url round trip and constant-time compare", () => {
    const b = randomBytes(33);
    expect(fromBase64url(base64url(b))).toEqual(b);
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "ab")).toBe(false);
  });
});

describe("ApprovalService", () => {
  it("issues a token that verifies and consumes once", async () => {
    const { svc } = make();
    const t = await svc.issue("app-1", S.fp, S.vh);
    expect(t.split(".")).toHaveLength(2);
    expect(await svc.verify(t, S)).toMatchObject({ ok: true, claims: { aid: "app-1", ovr: false } });
    expect((await svc.consume(t, S)).ok).toBe(true);
    expect(await svc.consume(t, S)).toEqual({ ok: false, reason: "approval token was already used" });
    expect((await svc.verify(t, S)).ok).toBe(false);
  });
  it("expires after 5 minutes", async () => {
    const { svc, clock } = make();
    const t = await svc.issue("a", S.fp, S.vh);
    clock.t += 4 * 60_000;
    expect((await svc.verify(t, S)).ok).toBe(true);
    clock.t += 60_001;
    expect(await svc.verify(t, S)).toMatchObject({ ok: false, reason: expect.stringContaining("expired") });
  });
  it("rejects a tampered payload or signature", async () => {
    const { svc } = make();
    const t = await svc.issue("a", S.fp, S.vh);
    const [payload, sig] = t.split(".");
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    const forged = base64url(utf8(JSON.stringify({ ...claims, exp: claims.exp + 3_600_000 })));
    expect(await svc.verify(`${forged}.${sig}`, S)).toMatchObject({ ok: false, reason: expect.stringContaining("signature") });
    expect((await svc.verify(`${payload}.${sig.slice(0, -2)}xx`, S)).ok).toBe(false);
    expect((await svc.verify("garbage", S)).ok).toBe(false);
    expect((await svc.verify("", S)).ok).toBe(false);
  });
  it("rejects a token signed with another session's key", async () => {
    const other = new ApprovalService(new JsHmacSigner(randomBytes(32)), new MemoryStore(), new FakeClock());
    const t = await other.issue("a", S.fp, S.vh);
    expect((await make().svc.verify(t, S)).ok).toBe(false);
  });
  it("rejects when the form fingerprint or the values changed", async () => {
    const { svc } = make();
    const t = await svc.issue("a", S.fp, S.vh);
    expect(await svc.verify(t, { fp: "fp-2", vh: S.vh })).toMatchObject({ ok: false, reason: expect.stringContaining("fingerprint") });
    expect(await svc.verify(t, { fp: S.fp, vh: "vh-2" })).toMatchObject({ ok: false, reason: expect.stringContaining("answers changed") });
    expect(await svc.verify(t, { ...S, aid: "b" })).toMatchObject({ ok: false, reason: expect.stringContaining("another application") });
    expect((await svc.consume(t, { fp: "fp-2", vh: S.vh })).ok).toBe(false);
    expect((await svc.consume(t, S)).ok).toBe(true); // a refused consume did not burn the token
  });
  it("single use survives a service restart (used nonces persisted)", async () => {
    const store = new MemoryStore();
    const clock = new FakeClock();
    const a = make(clock, store).svc;
    const t = await a.issue("a", S.fp, S.vh);
    await a.consume(t, S);
    const b = make(clock, store).svc;
    expect(await b.consume(t, S)).toMatchObject({ ok: false, reason: expect.stringContaining("already used") });
  });
  it("concurrent consumes: only one wins", async () => {
    const { svc } = make();
    const t = await svc.issue("a", S.fp, S.vh);
    const results = await Promise.all([svc.consume(t, S), svc.consume(t, S), svc.consume(t, S)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
  });
  it("carries the duplicate override", async () => {
    const { svc } = make();
    expect(await svc.verify(await svc.issue("a", S.fp, S.vh, true), S)).toMatchObject({ ok: true, claims: { ovr: true } });
  });
  it("issueSync needs a sync signer", async () => {
    const { svc } = make();
    expect(() => svc.issueSync("a", S.fp, S.vh)).toThrow();
    const sync = new ApprovalService(new JsHmacSigner(key), new MemoryStore(), new FakeClock());
    const t = sync.issueSync("a", S.fp, S.vh);
    expect((await sync.verify(t, S)).ok).toBe(true);
  });
  it("refuses to issue without fingerprint / values / id", async () => {
    await expect(make().svc.issue("", S.fp, S.vh)).rejects.toThrow();
  });
  it("session key is generated once and kept in session storage", async () => {
    const store = new MemoryStore();
    const k1 = await sessionKeyProvider(store)();
    const k2 = await sessionKeyProvider(store)();
    expect(k1).toEqual(k2);
    expect(k1).toHaveLength(32);
    expect(typeof (await store.get(KEY_STORAGE))).toBe("string");
  });
});
