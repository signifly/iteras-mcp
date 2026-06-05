/**
 * Stateless OAuth 2.1 helpers for the Iteras MCP server.
 *
 * The deployment needs no database: every artifact the OAuth flow produces
 * (authorization code, access token, refresh token, dynamically-registered
 * client id) is an AES-256-GCM sealed JSON blob. Authenticated encryption means
 * the server can verify a token it issued without storing anything — tampering
 * fails the GCM auth tag, and the embedded `exp` bounds its lifetime.
 *
 * The customer's Iteras API key is sealed *inside* the access/refresh tokens, so
 * the MCP endpoint recovers it per-request without a session store.
 */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";

const SECRET =
  process.env.OAUTH_SECRET ?? "iteras-mcp-INSECURE-dev-secret-set-OAUTH_SECRET";

if (!process.env.OAUTH_SECRET) {
  console.warn(
    "[iteras-mcp] OAUTH_SECRET is not set — using an insecure dev fallback. Set OAUTH_SECRET in production.",
  );
}

const ENC_KEY = scryptSync(SECRET, "iteras-mcp/oauth/v1", 32);

const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const ACCESS_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const REFRESH_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 year
const CLIENT_TTL_MS = 365 * 24 * 60 * 60 * 1000; // 1 year

type Purpose = "code" | "access" | "refresh" | "client";

interface Sealed {
  p: Purpose;
  exp: number;
  /** Iteras API key (code/access/refresh). */
  k?: string;
  /** Iteras environment the credential is bound to (code/access/refresh). */
  e?: string;
  /** PKCE code_challenge (code). */
  cc?: string;
  /** redirect_uri the code was issued for (code). */
  ru?: string;
  /** client_id the code was issued for (code). */
  ci?: string;
  /** allowed redirect_uris (client). */
  rl?: string[];
}

function seal(payload: Sealed): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", ENC_KEY, iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, data]).toString("base64url");
}

function open(token: string, purpose: Purpose): Sealed | null {
  try {
    const buf = Buffer.from(token, "base64url");
    if (buf.length < 28) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const data = buf.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", ENC_KEY, iv);
    decipher.setAuthTag(tag);
    const out = Buffer.concat([decipher.update(data), decipher.final()]);
    const payload = JSON.parse(out.toString("utf8")) as Sealed;
    if (payload.p !== purpose) return null;
    if (typeof payload.exp !== "number" || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

// --- Client registration (RFC 7591) ---------------------------------------

export function mintClientId(redirectUris: string[]): string {
  return seal({ p: "client", rl: redirectUris, exp: Date.now() + CLIENT_TTL_MS });
}

export function readClient(clientId: string): { redirectUris: string[] } | null {
  const payload = open(clientId, "client");
  if (!payload?.rl) return null;
  return { redirectUris: payload.rl };
}

// --- Authorization code ----------------------------------------------------

export function mintAuthCode(args: {
  iterasKey: string;
  env: string;
  codeChallenge: string;
  redirectUri: string;
  clientId: string;
}): string {
  return seal({
    p: "code",
    k: args.iterasKey,
    e: args.env,
    cc: args.codeChallenge,
    ru: args.redirectUri,
    ci: args.clientId,
    exp: Date.now() + CODE_TTL_MS,
  });
}

export function readAuthCode(code: string): {
  iterasKey: string;
  env?: string;
  codeChallenge: string;
  redirectUri: string;
  clientId: string;
} | null {
  const p = open(code, "code");
  if (!p?.k || !p.cc || !p.ru || !p.ci) return null;
  return { iterasKey: p.k, env: p.e, codeChallenge: p.cc, redirectUri: p.ru, clientId: p.ci };
}

// --- Access & refresh tokens ----------------------------------------------

export function mintAccessToken(iterasKey: string, env?: string): string {
  return seal({ p: "access", k: iterasKey, e: env, exp: Date.now() + ACCESS_TTL_MS });
}

export function mintRefreshToken(iterasKey: string, env?: string): string {
  return seal({ p: "refresh", k: iterasKey, e: env, exp: Date.now() + REFRESH_TTL_MS });
}

/** Recover the Iteras key + bound environment from a Bearer access token. */
export function readAccessToken(token: string): { key: string; env?: string } | null {
  const p = open(token, "access");
  return p?.k ? { key: p.k, env: p.e } : null;
}

export function readRefreshToken(token: string): { key: string; env?: string } | null {
  const p = open(token, "refresh");
  return p?.k ? { key: p.k, env: p.e } : null;
}

export const ACCESS_TTL_SECONDS = Math.floor(ACCESS_TTL_MS / 1000);

// --- PKCE (RFC 7636, S256 only) -------------------------------------------

export function verifyPkce(codeVerifier: string, codeChallenge: string): boolean {
  const computed = createHash("sha256").update(codeVerifier).digest("base64url");
  const a = Buffer.from(computed);
  const b = Buffer.from(codeChallenge);
  return a.length === b.length && timingSafeEqual(a, b);
}
