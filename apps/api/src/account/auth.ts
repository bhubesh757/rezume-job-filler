// Sign-in and sessions for the hosted web app. Methods: emailed one-time code, the owner's API access token,
// and GitHub / Google / LinkedIn OAuth when their client credentials are configured. Only ALLOWED_EMAILS can sign in.
// Sessions are random 32-byte tokens in an HttpOnly cookie; only their SHA-256 hash is stored.
import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../db/index.js";
import type { AccountConfig, OAuthProviderId } from "./config.js";

export const SESSION_COOKIE = "rjf_session";
const OAUTH_COOKIE = "rjf_oauth";
export const CLIENT_HEADER = "x-rezume-client";
const SESSION_DAYS = 30;
const CODE_MINUTES = 10;
const CODE_ATTEMPTS = 5;

export interface AccountDeps {
  db: Db;
  config: AccountConfig;
  fetch?: typeof fetch;
  now?: () => Date;
  /** Where local-development sign-in codes are printed. */
  print?: (line: string) => void;
}

export interface User { id: string; email: string; name: string }

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const sameText = (a: string, b: string) => { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const key = part.slice(0, i).trim();
    try { out[key] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* malformed cookie: ignore */ }
  }
  return out;
}

function cookie(config: AccountConfig, name: string, value: string, maxAgeSeconds: number): string {
  const secure = config.publicUrl.startsWith("https://") ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

/** Simple fixed-window counters kept in memory (reset on restart). */
class Counter {
  private hits = new Map<string, { start: number; n: number }>();
  constructor(private readonly limit: number, private readonly windowMs: number) {}
  take(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h || now - h.start >= this.windowMs) { this.hits.set(key, { start: now, n: 1 }); return true; }
    if (h.n >= this.limit) return false;
    h.n += 1;
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (now - v.start >= this.windowMs) this.hits.delete(k);
    return true;
  }
}

const OAUTH: Record<OAuthProviderId, { label: string; authorize: string; token: string; scope: string }> = {
  github: { label: "GitHub", authorize: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token", scope: "read:user user:email" },
  google: { label: "Google", authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", scope: "openid email profile" },
  linkedin: { label: "LinkedIn", authorize: "https://www.linkedin.com/oauth/v2/authorization", token: "https://www.linkedin.com/oauth/v2/accessToken", scope: "openid profile email" },
};
const USERINFO: Record<Exclude<OAuthProviderId, "github">, string> = {
  google: "https://openidconnect.googleapis.com/v1/userinfo",
  linkedin: "https://api.linkedin.com/v2/userinfo",
};

export interface AccountApi {
  /** The signed-in user, or undefined. */
  currentUser(request: FastifyRequest): Promise<User | undefined>;
  /** Sends 401/403 and returns undefined unless the request is a signed-in, same-site call. */
  requireUser(request: FastifyRequest, reply: FastifyReply): Promise<User | undefined>;
}

export function registerAccount(app: FastifyInstance, deps: AccountDeps): AccountApi {
  const { db, config } = deps;
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const print = deps.print ?? ((line: string) => process.stderr.write(`${line}\n`));
  const publicOrigin = new URL(config.publicUrl).origin;
  const codeHash = (email: string, code: string) => createHmac("sha256", config.secret).update(`${email}:${code}`).digest("hex");
  const allowed = (email: string) => config.allowedEmails.includes(email.trim().toLowerCase());
  const perEmail = new Counter(5, 60 * 60_000);
  const perIp = new Counter(30, 60 * 60_000);
  const tokenTries = new Counter(10, 15 * 60_000);

  /** Mutating requests must come from our own pages: custom header (forces a CORS preflight) + matching Origin. */
  function sameSite(request: FastifyRequest): boolean {
    if (request.method === "GET" || request.method === "HEAD") return true;
    if (request.headers[CLIENT_HEADER] !== "web") return false;
    const origin = request.headers.origin;
    if (!origin) return true;
    const host = request.headers.host;
    return origin === publicOrigin || (Boolean(host) && (origin === `http://${host}` || origin === `https://${host}`));
  }

  async function currentUser(request: FastifyRequest): Promise<User | undefined> {
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    if (!token || token.length > 200) return undefined;
    const { rows } = await db.query<User>(
      "SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > $2",
      [sha256(token), now().toISOString()]);
    return rows[0];
  }

  async function requireUser(request: FastifyRequest, reply: FastifyReply): Promise<User | undefined> {
    if (!sameSite(request)) { reply.code(403).send({ error: "forbidden", message: "This request must come from the Rezume web app." }); return undefined; }
    const user = await currentUser(request);
    if (!user) { reply.code(401).send({ error: "signed_out", message: "You're signed out. Sign in again." }); return undefined; }
    return user;
  }

  async function startSession(reply: FastifyReply, email: string, name: string, method: string) {
    const normalized = email.trim().toLowerCase();
    await db.query("INSERT INTO users (id, email, name) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING", [randomUUID(), normalized, name.slice(0, 200)]);
    const { rows } = await db.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [normalized]);
    const token = randomBytes(32).toString("base64url");
    const expires = new Date(now().getTime() + SESSION_DAYS * 86_400_000);
    await db.query("INSERT INTO sessions (token_hash, user_id, expires_at, method) VALUES ($1, $2, $3, $4)", [sha256(token), rows[0].id, expires.toISOString(), method]);
    await db.query("DELETE FROM sessions WHERE expires_at < $1", [now().toISOString()]);
    reply.header("set-cookie", cookie(config, SESSION_COOKIE, token, SESSION_DAYS * 86_400));
  }

  const forbiddenUnlessSameSite = (request: FastifyRequest, reply: FastifyReply) => {
    if (sameSite(request)) return false;
    reply.code(403).send({ error: "forbidden", message: "This request must come from the Rezume web app." });
    return true;
  };

  app.get("/api/account/config", async (request, reply) => {
    reply.header("cache-control", "no-store");
    const user = await currentUser(request);
    return {
      signedIn: Boolean(user),
      user: user ?? null,
      methods: {
        email: Boolean(config.mail) || config.printCodes,
        accessToken: Boolean(config.accessToken),
        oauth: (Object.keys(config.oauth) as OAuthProviderId[]).map((id) => ({ id, label: OAUTH[id].label })),
      },
    };
  });

  const emailSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254) }).strict();
  app.post("/api/account/email/start", async (request, reply) => {
    if (forbiddenUnlessSameSite(request, reply)) return;
    const parsed = emailSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Enter a valid email address." });
    if (!config.mail && !config.printCodes) return reply.code(503).send({ error: "email_unavailable", message: "Email sign-in is not set up on this server." });
    const { email } = parsed.data;
    if (!perIp.take(request.ip) || !perEmail.take(email)) return reply.code(429).send({ error: "rate_limited", message: "Too many codes requested. Wait a while and try again." });
    // Same answer whether or not the address is allowed, so the allow-list can't be probed.
    if (allowed(email)) {
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      const expires = new Date(now().getTime() + CODE_MINUTES * 60_000);
      await db.query(
        "INSERT INTO sign_in_codes (email, code_hash, expires_at, attempts) VALUES ($1, $2, $3, 0) ON CONFLICT (email) DO UPDATE SET code_hash = $2, expires_at = $3, attempts = 0, created_at = now()",
        [email, codeHash(email, code), expires.toISOString()]);
      if (config.mail) {
        const res = await doFetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { authorization: `Bearer ${config.mail.resendApiKey}`, "content-type": "application/json" },
          body: JSON.stringify({ from: config.mail.from, to: [email], subject: `Your Rezume sign-in code: ${code}`, text: `Your sign-in code is ${code}. It expires in ${CODE_MINUTES} minutes. If you didn't ask for it, ignore this email.` }),
          signal: AbortSignal.timeout(10_000),
        }).catch(() => undefined);
        if (!res?.ok) return reply.code(502).send({ error: "email_failed", message: "The sign-in email could not be sent. Try again shortly." });
      } else {
        print(`[rezume] Sign-in code for ${email}: ${code} (local development only)`);
      }
    }
    return { sent: true, message: `If ${email} can sign in, a 6-digit code is on its way. It expires in ${CODE_MINUTES} minutes.` };
  });

  const verifySchema = z.object({ email: z.string().trim().toLowerCase().email().max(254), code: z.string().trim().regex(/^\d{6}$/) }).strict();
  app.post("/api/account/email/verify", async (request, reply) => {
    if (forbiddenUnlessSameSite(request, reply)) return;
    const parsed = verifySchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Enter the 6-digit code from the email." });
    const { email, code } = parsed.data;
    const { rows } = await db.query<{ code_hash: string; expires_at: string | Date; attempts: number }>("SELECT code_hash, expires_at, attempts FROM sign_in_codes WHERE email = $1", [email]);
    const row = rows[0];
    const fail = () => reply.code(400).send({ error: "invalid_code", message: "That code is wrong or has expired. Request a new one." });
    if (!row || new Date(row.expires_at).getTime() < now().getTime() || row.attempts >= CODE_ATTEMPTS) return fail();
    if (!sameText(row.code_hash, codeHash(email, code))) {
      await db.query("UPDATE sign_in_codes SET attempts = attempts + 1 WHERE email = $1", [email]);
      return fail();
    }
    await db.query("DELETE FROM sign_in_codes WHERE email = $1", [email]);
    if (!allowed(email)) return fail();
    await startSession(reply, email, "", "email");
    return { ok: true };
  });

  const tokenSchema = z.object({ accessToken: z.string().min(1).max(500) }).strict();
  app.post("/api/account/token", async (request, reply) => {
    if (forbiddenUnlessSameSite(request, reply)) return;
    if (!config.accessToken) return reply.code(503).send({ error: "token_unavailable", message: "Access-token sign-in is not set up on this server." });
    if (!tokenTries.take(request.ip)) return reply.code(429).send({ error: "rate_limited", message: "Too many attempts. Wait 15 minutes and try again." });
    const parsed = tokenSchema.safeParse(request.body);
    if (!parsed.success || !sameText(parsed.data.accessToken.trim(), config.accessToken)) return reply.code(401).send({ error: "invalid_token", message: "That access token is not correct." });
    await startSession(reply, config.allowedEmails[0], "", "access_token");
    return { ok: true };
  });

  app.get<{ Params: { provider: string } }>("/api/account/oauth/:provider/start", async (request, reply) => {
    const id = request.params.provider as OAuthProviderId;
    const client = config.oauth[id];
    if (!client || !OAUTH[id]) return reply.code(404).send({ error: "not_found", message: "That sign-in method is not set up." });
    const state = randomBytes(24).toString("base64url");
    const url = new URL(OAUTH[id].authorize);
    url.searchParams.set("client_id", client.clientId);
    url.searchParams.set("redirect_uri", `${config.publicUrl}/api/account/oauth/${id}/callback`);
    url.searchParams.set("scope", OAUTH[id].scope);
    url.searchParams.set("state", state);
    url.searchParams.set("response_type", "code");
    reply.header("set-cookie", cookie(config, OAUTH_COOKIE, `${id}.${state}`, 600));
    return reply.redirect(url.toString());
  });

  app.get<{ Params: { provider: string }; Querystring: { code?: string; state?: string; error?: string } }>("/api/account/oauth/:provider/callback", async (request, reply) => {
    const id = request.params.provider as OAuthProviderId;
    const client = config.oauth[id];
    const back = (reason: string) => {
      reply.header("set-cookie", cookie(config, OAUTH_COOKIE, "", 0));
      return reply.redirect(`/?signin=${encodeURIComponent(reason)}`);
    };
    if (!client || !OAUTH[id]) return back("unavailable");
    const expected = parseCookies(request.headers.cookie)[OAUTH_COOKIE] ?? "";
    const { code, state } = request.query;
    if (!code || !state || !sameText(expected, `${id}.${state}`)) return back("expired");
    try {
      const redirectUri = `${config.publicUrl}/api/account/oauth/${id}/callback`;
      const tokenRes = await doFetch(OAUTH[id].token, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: client.clientId, client_secret: client.clientSecret }).toString(),
        signal: AbortSignal.timeout(10_000),
      });
      const tokenJson = await tokenRes.json() as { access_token?: string };
      if (!tokenRes.ok || !tokenJson.access_token) return back("failed");
      const auth = { authorization: `Bearer ${tokenJson.access_token}`, accept: "application/json", "user-agent": "rezume-job-filler" };
      let email = ""; let name = "";
      if (id === "github") {
        const emails = await (await doFetch("https://api.github.com/user/emails", { headers: auth, signal: AbortSignal.timeout(10_000) })).json() as Array<{ email: string; primary: boolean; verified: boolean }>;
        email = (Array.isArray(emails) ? emails.find((e) => e.primary && e.verified)?.email : undefined) ?? "";
        const profile = await (await doFetch("https://api.github.com/user", { headers: auth, signal: AbortSignal.timeout(10_000) })).json() as { name?: string; login?: string };
        name = profile.name ?? profile.login ?? "";
      } else {
        const info = await (await doFetch(USERINFO[id], { headers: auth, signal: AbortSignal.timeout(10_000) })).json() as { email?: string; email_verified?: boolean | string; name?: string };
        if (info.email_verified === true || info.email_verified === "true") email = info.email ?? "";
        name = info.name ?? "";
      }
      if (!email) return back("no_verified_email");
      if (!allowed(email)) return back("not_allowed");
      await startSession(reply, email, name, id);
      reply.header("set-cookie", cookie(config, OAUTH_COOKIE, "", 0)); // Fastify appends Set-Cookie headers
      return reply.redirect("/#/");
    } catch {
      return back("failed");
    }
  });

  app.post("/api/account/sign-out", async (request, reply) => {
    if (forbiddenUnlessSameSite(request, reply)) return;
    const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
    if (token) await db.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
    reply.header("set-cookie", cookie(config, SESSION_COOKIE, "", 0));
    return { ok: true };
  });

  app.get("/api/me", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    reply.header("cache-control", "no-store");
    return { user };
  });

  /** Deletes the account and everything stored for it (all user tables cascade). */
  app.delete("/api/me", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    await db.query("DELETE FROM users WHERE id = $1", [user.id]);
    reply.header("set-cookie", cookie(config, SESSION_COOKIE, "", 0));
    return { ok: true };
  });

  return { currentUser, requireUser };
}
