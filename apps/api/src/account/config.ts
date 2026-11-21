// Account configuration, read once from the environment. Nothing here has a usable default secret:
// sign-in is impossible until ALLOWED_EMAILS lists at least one address.

export type OAuthProviderId = "github" | "google" | "linkedin";

export interface OAuthClient { clientId: string; clientSecret: string }

export interface AccountConfig {
  /** Public origin of this service, e.g. https://rezume.onrender.com (OAuth redirects, Secure cookies, Origin checks). */
  publicUrl: string;
  /** HMAC key for sign-in codes. */
  secret: string;
  /** Only these addresses can sign in (lower-cased). The first one is the owner. */
  allowedEmails: string[];
  /** The API access token; signing in with it signs in as the owner. Empty disables that method. */
  accessToken: string;
  mail?: { resendApiKey: string; from: string };
  /** Local development: sign-in codes are printed to the server console instead of emailed. */
  printCodes: boolean;
  oauth: Partial<Record<OAuthProviderId, OAuthClient>>;
}

const list = (value: string | undefined) => (value ?? "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);

export function accountConfigFromEnv(env: NodeJS.ProcessEnv, opts: { isLoopback: boolean; port: number }): AccountConfig {
  const oauth: AccountConfig["oauth"] = {};
  for (const id of ["github", "google", "linkedin"] as const) {
    const clientId = env[`${id.toUpperCase()}_CLIENT_ID`]?.trim();
    const clientSecret = env[`${id.toUpperCase()}_CLIENT_SECRET`]?.trim();
    if (clientId && clientSecret) oauth[id] = { clientId, clientSecret };
  }
  const resendApiKey = env.RESEND_API_KEY?.trim();
  const from = env.MAIL_FROM?.trim();
  const secret = env.SESSION_SECRET?.trim() || (opts.isLoopback ? "local-development-only" : "");
  return {
    publicUrl: (env.PUBLIC_URL?.trim() || `http://localhost:${opts.port}`).replace(/\/+$/, ""),
    secret,
    allowedEmails: list(env.ALLOWED_EMAILS),
    accessToken: env.API_ACCESS_TOKEN?.trim() ?? "",
    mail: resendApiKey && from ? { resendApiKey, from } : undefined,
    printCodes: opts.isLoopback && !(resendApiKey && from),
    oauth,
  };
}

/** Why accounts cannot run with this configuration, or undefined when they can. */
export function accountConfigProblem(config: AccountConfig, isLoopback: boolean): string | undefined {
  if (!config.secret) return "SESSION_SECRET is not set.";
  if (!config.allowedEmails.length) return "ALLOWED_EMAILS is empty, so nobody can sign in.";
  if (!isLoopback && !config.publicUrl.startsWith("https://")) return "PUBLIC_URL must be the https:// address of this service.";
  return undefined;
}
