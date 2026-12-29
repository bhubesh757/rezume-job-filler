// ApprovalService: issues and checks the one-time approval token that SubmitGuard needs before it may click Submit.
// token = base64url(claims) "." HMAC-SHA256(base64url(claims)), claims bind application_id + form fingerprint + values hash.
// 5-minute expiry, single use (nonce recorded on consume), key generated per browser session (chrome.storage.session).
import { base64url, fromBase64url, randomBytes, safeEqual, utf8, type Signer } from "./crypto";
import type { KeyValueStore } from "./storage";
import { systemClock, type Clock } from "./CacheManager";

export const APPROVAL_TTL_MS = 5 * 60 * 1000;
export const KEY_STORAGE = "af.approval.key";
const USED_STORAGE = "af.approval.used";

export interface ApprovalClaims {
  aid: string;       // application id
  fp: string;        // form fingerprint
  vh: string;        // values hash
  exp: number;       // epoch ms
  nonce: string;
  ovr: boolean;      // duplicate override explicitly confirmed by the user
}

export interface ExpectedState { fp: string; vh: string; aid?: string }
export type VerifyResult = { ok: true; claims: ApprovalClaims } | { ok: false; reason: string };

/** What SubmitGuard needs: check a token (read-only) and consume it (single use). */
export interface TokenVerifier {
  verify(token: string, expected: ExpectedState): Promise<VerifyResult>;
  consume(token: string, expected: ExpectedState): Promise<VerifyResult>;
}

/** Reads the session key from storage or creates one (32 random bytes). */
export function sessionKeyProvider(store: KeyValueStore): () => Promise<Uint8Array> {
  let pending: Promise<Uint8Array> | undefined;
  return () => (pending ??= (async () => {
    const existing = await store.get<string>(KEY_STORAGE);
    if (existing) return fromBase64url(existing);
    const key = randomBytes(32);
    await store.set(KEY_STORAGE, base64url(key));
    return key;
  })());
}

export class ApprovalService implements TokenVerifier {
  private readonly used = new Map<string, number>();
  private loaded = false;

  constructor(private readonly signer: Signer, private readonly store: KeyValueStore, private readonly clock: Clock = systemClock, private readonly ttlMs = APPROVAL_TTL_MS) {}

  private claimsFor(aid: string, fp: string, vh: string, ovr: boolean): string {
    if (!aid || !fp || !vh) throw new Error("approval needs application id, form fingerprint and values hash");
    const claims: ApprovalClaims = { aid, fp, vh, exp: this.clock.now() + this.ttlMs, nonce: base64url(randomBytes(16)), ovr };
    return base64url(utf8(JSON.stringify(claims)));
  }

  async issue(aid: string, fp: string, vh: string, overrideDuplicate = false): Promise<string> {
    const payload = this.claimsFor(aid, fp, vh, overrideDuplicate);
    return `${payload}.${await this.signer.sign(payload)}`;
  }

  /** Synchronous issue, only with a synchronous signer (the in-memory test hook). */
  issueSync(aid: string, fp: string, vh: string, overrideDuplicate = false): string {
    if (!this.signer.sync) throw new Error("issueSync needs a synchronous signer");
    const payload = this.claimsFor(aid, fp, vh, overrideDuplicate);
    return `${payload}.${this.signer.sign(payload) as string}`;
  }

  async verify(token: string, expected: ExpectedState): Promise<VerifyResult> {
    const parts = typeof token === "string" ? token.split(".") : [];
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: "missing or malformed approval token" };
    const [payload, sig] = parts;
    const good = await this.signer.sign(payload);
    if (!safeEqual(good, sig)) return { ok: false, reason: "approval token signature is invalid" };
    let claims: ApprovalClaims;
    try { claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload))) as ApprovalClaims; } catch { return { ok: false, reason: "approval token is unreadable" }; }
    if (typeof claims.exp !== "number" || this.clock.now() >= claims.exp) return { ok: false, reason: "approval expired (older than 5 minutes); approve again" };
    await this.loadUsed();
    if (this.used.has(claims.nonce)) return { ok: false, reason: "approval token was already used" };
    if (expected.aid && expected.aid !== claims.aid) return { ok: false, reason: "approval is for another application" };
    if (!safeEqual(claims.fp, expected.fp)) return { ok: false, reason: "the form changed since you approved it (fingerprint differs)" };
    if (!safeEqual(claims.vh, expected.vh)) return { ok: false, reason: "the answers changed since you approved them" };
    return { ok: true, claims };
  }

  async consume(token: string, expected: ExpectedState): Promise<VerifyResult> {
    const result = await this.verify(token, expected);
    if (!result.ok) return result;
    if (this.used.has(result.claims.nonce)) return { ok: false, reason: "approval token was already used" };
    this.used.set(result.claims.nonce, result.claims.exp); // synchronous mark: no second consume can slip in
    await this.persistUsed();
    return result;
  }

  private async loadUsed(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const stored = (await this.store.get<Record<string, number>>(USED_STORAGE)) ?? {};
    for (const [nonce, exp] of Object.entries(stored)) if (!this.used.has(nonce)) this.used.set(nonce, exp);
  }

  private async persistUsed(): Promise<void> {
    const now = this.clock.now();
    for (const [nonce, exp] of this.used) if (exp < now) this.used.delete(nonce);
    await this.store.set(USED_STORAGE, Object.fromEntries(this.used));
  }
}
