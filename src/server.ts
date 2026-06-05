import { Hono } from "hono";
import type { Context } from "hono";
import { StreamableHTTPTransport } from "@hono/mcp";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { IterasClient } from "./iteras.js";
import { registerIterasTools } from "./tools.js";
import { renderLoginPage } from "./login-page.js";
import { DEFAULT_ENV, baseUrlForEnv, normalizeEnv, type IterasEnv } from "./environments.js";
import {
  ACCESS_TTL_SECONDS,
  mintAccessToken,
  mintAuthCode,
  mintClientId,
  mintRefreshToken,
  readAccessToken,
  readAuthCode,
  readClient,
  readRefreshToken,
  verifyPkce,
} from "./oauth.js";

/** Public origin of this deployment, derived from the incoming request. */
function origin(c: Context): string {
  const host = c.req.header("host") ?? "localhost";
  const proto =
    c.req.header("x-forwarded-proto") ??
    (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https");
  return `${proto}://${host}`;
}

/**
 * Resolve the Iteras API key (and any environment bound to it) for a request.
 *
 * Primary path: a Bearer token issued by our OAuth flow (the Iteras key and the
 * environment the user chose at login are sealed inside it). Dev escape hatches:
 * an explicit X-Iteras-Key header or the ITERAS_API_KEY env var. A Bearer token
 * that is present but invalid is a hard failure — we do not silently fall
 * through to the env key.
 */
function resolveCredentials(c: Context): {
  key?: string;
  tokenEnv?: IterasEnv;
  badToken?: boolean;
} {
  const auth = c.req.header("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    const r = readAccessToken(token);
    return r ? { key: r.key, tokenEnv: normalizeEnv(r.env) } : { badToken: true };
  }
  const header = c.req.header("x-iteras-key");
  if (header) return { key: header };
  if (process.env.ITERAS_API_KEY) return { key: process.env.ITERAS_API_KEY };
  return {};
}

/**
 * Resolve the Iteras environment for a request. Precedence:
 *   explicit `X-Iteras-Env` header / `?env=` query  (unrecognized → rejected)
 *   → the `/mcp/<env>` path segment
 *   → the environment sealed into the OAuth token
 *   → the server default.
 *
 * Returns `{ invalid }` when an explicit header/query value was not understood.
 */
function resolveEnv(
  c: Context,
  opts: { pathEnv?: IterasEnv; tokenEnv?: IterasEnv } = {},
): { env?: IterasEnv; invalid?: string } {
  const explicit = c.req.header("x-iteras-env") ?? c.req.query("env");
  if (explicit) {
    const env = normalizeEnv(explicit);
    return env ? { env } : { invalid: explicit };
  }
  return { env: opts.pathEnv ?? opts.tokenEnv ?? DEFAULT_ENV };
}

/** Extract the environment from a resource URL like `https://host/mcp/test`. */
function envFromResource(resource?: string): IterasEnv | undefined {
  if (!resource) return undefined;
  try {
    const path = new URL(resource).pathname.replace(/\/+$/, "");
    const m = path.match(/\/mcp\/([^/]+)$/);
    return m ? normalizeEnv(m[1]) : undefined;
  } catch {
    return undefined;
  }
}

function buildMcpServer(getClient: () => IterasClient): McpServer {
  const server = new McpServer({ name: "iteras-mcp", version: "0.1.0" });
  registerIterasTools(server, getClient);
  return server;
}

export function createApp(): Hono {
  const app = new Hono();

  app.get("/", (c) =>
    c.json({
      name: "iteras-mcp",
      description:
        "Unofficial MCP server for the Iteras subscription management API. Not affiliated with Iteras.",
      mcp_endpoint: "/mcp",
      authorization: `${origin(c)}/.well-known/oauth-authorization-server`,
      environments: {
        default: DEFAULT_ENV,
        available: ["production", "test"],
        endpoints: {
          default: "/mcp",
          production: "/mcp/production",
          test: "/mcp/test",
        },
        select_via:
          "the /mcp/<env> URL, the X-Iteras-Env header or ?env= query, or the picker on the OAuth login page",
      },
      docs: "https://app.iteras.dk/api/docs/server/gettingstarted/",
    }),
  );

  app.get("/health", (c) => c.json({ status: "ok" }));

  // --- OAuth: discovery metadata ------------------------------------------
  // Protected Resource Metadata (RFC 9728). One per resource path so that
  // /mcp and /mcp/<env> each advertise their own resource — letting OAuth bind
  // the chosen environment from the connection URL alone.
  const protectedResourceMetadata = (resourcePath: string) => (c: Context) =>
    c.json({
      resource: `${origin(c)}${resourcePath}`,
      authorization_servers: [origin(c)],
      bearer_methods_supported: ["header"],
    });
  app.get("/.well-known/oauth-protected-resource", protectedResourceMetadata("/mcp"));
  app.get("/.well-known/oauth-protected-resource/mcp", protectedResourceMetadata("/mcp"));
  app.get("/.well-known/oauth-protected-resource/mcp/:env", (c) => {
    const env = normalizeEnv(c.req.param("env"));
    if (!env) return c.json({ error: "not_found" }, 404);
    return protectedResourceMetadata(`/mcp/${env}`)(c);
  });

  // Authorization Server Metadata (RFC 8414).
  app.get("/.well-known/oauth-authorization-server", (c) => {
    const o = origin(c);
    return c.json({
      issuer: o,
      authorization_endpoint: `${o}/authorize`,
      token_endpoint: `${o}/token`,
      registration_endpoint: `${o}/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: ["iteras"],
    });
  });

  // --- OAuth: dynamic client registration (RFC 7591) ----------------------
  app.post("/register", async (c) => {
    let body: Record<string, unknown> = {};
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_client_metadata" }, 400);
    }
    const redirectUris = Array.isArray(body.redirect_uris)
      ? (body.redirect_uris as unknown[]).filter((u): u is string => typeof u === "string")
      : [];
    if (redirectUris.length === 0) {
      return c.json(
        { error: "invalid_redirect_uri", error_description: "redirect_uris is required" },
        400,
      );
    }
    const clientId = mintClientId(redirectUris);
    return c.json(
      {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        client_name: typeof body.client_name === "string" ? body.client_name : undefined,
      },
      201,
    );
  });

  // --- OAuth: authorization endpoint --------------------------------------
  // GET renders the login page; POST validates the key and redirects with a code.
  app.get("/authorize", (c) => {
    const q = c.req.query();
    const error = validateAuthorizeParams(q);
    if (error) return c.text(error, 400);
    const selectedEnv = normalizeEnv(q.env) ?? envFromResource(q.resource) ?? DEFAULT_ENV;
    return c.html(
      renderLoginPage({
        selectedEnv,
        fields: {
          client_id: q.client_id ?? "",
          redirect_uri: q.redirect_uri ?? "",
          state: q.state ?? "",
          code_challenge: q.code_challenge ?? "",
          code_challenge_method: q.code_challenge_method ?? "",
          scope: q.scope ?? "",
          response_type: q.response_type ?? "code",
        },
      }),
    );
  });

  app.post("/authorize", async (c) => {
    const form = await c.req.parseBody();
    const f = (k: string) => (typeof form[k] === "string" ? (form[k] as string) : "");
    const params = {
      client_id: f("client_id"),
      redirect_uri: f("redirect_uri"),
      state: f("state"),
      code_challenge: f("code_challenge"),
      code_challenge_method: f("code_challenge_method"),
      scope: f("scope"),
      response_type: f("response_type") || "code",
    };
    const paramError = validateAuthorizeParams(params);
    if (paramError) return c.text(paramError, 400);

    const env = normalizeEnv(f("env")) ?? DEFAULT_ENV;
    const iterasKey = f("iteras_key").trim();
    const reshow = (error: string) =>
      c.html(renderLoginPage({ fields: params, selectedEnv: env, error }), 400);

    if (!iterasKey) return reshow("Please enter your Iteras API key.");

    // Validate the key against the chosen environment before issuing a code.
    try {
      await new IterasClient({ apiKey: iterasKey, baseUrl: baseUrlForEnv(env) }).access();
    } catch {
      return reshow(
        `That API key was rejected by Iteras (${env}). Check the key and environment, then try again.`,
      );
    }

    const code = mintAuthCode({
      iterasKey,
      env,
      codeChallenge: params.code_challenge,
      redirectUri: params.redirect_uri,
      clientId: params.client_id,
    });

    const redirect = new URL(params.redirect_uri);
    redirect.searchParams.set("code", code);
    if (params.state) redirect.searchParams.set("state", params.state);
    return c.redirect(redirect.toString(), 302);
  });

  // --- OAuth: token endpoint ----------------------------------------------
  app.post("/token", async (c) => {
    const form = await c.req.parseBody();
    const f = (k: string) => (typeof form[k] === "string" ? (form[k] as string) : "");
    const grantType = f("grant_type");

    if (grantType === "authorization_code") {
      const code = readAuthCode(f("code"));
      if (!code) return tokenError(c, "invalid_grant", "Authorization code is invalid or expired.");
      if (code.redirectUri !== f("redirect_uri"))
        return tokenError(c, "invalid_grant", "redirect_uri mismatch.");
      if (code.clientId !== f("client_id"))
        return tokenError(c, "invalid_grant", "client_id mismatch.");
      if (!verifyPkce(f("code_verifier"), code.codeChallenge))
        return tokenError(c, "invalid_grant", "PKCE verification failed.");

      return c.json({
        access_token: mintAccessToken(code.iterasKey, code.env),
        token_type: "Bearer",
        expires_in: ACCESS_TTL_SECONDS,
        refresh_token: mintRefreshToken(code.iterasKey, code.env),
        scope: "iteras",
      });
    }

    if (grantType === "refresh_token") {
      const r = readRefreshToken(f("refresh_token"));
      if (!r) return tokenError(c, "invalid_grant", "Refresh token is invalid or expired.");
      return c.json({
        access_token: mintAccessToken(r.key, r.env),
        token_type: "Bearer",
        expires_in: ACCESS_TTL_SECONDS,
        refresh_token: mintRefreshToken(r.key, r.env),
        scope: "iteras",
      });
    }

    return tokenError(c, "unsupported_grant_type", `Unsupported grant_type: ${grantType}`);
  });

  // --- MCP endpoint --------------------------------------------------------
  // Available at /mcp (environment via header/query/token/default) and at
  // /mcp/<env> (environment pinned by the URL — register two client connections
  // to use production and test at the same time).
  const handleMcp = async (c: Context, pathEnv?: IterasEnv) => {
    const { key, tokenEnv, badToken } = resolveCredentials(c);
    if (!key) {
      // Point clients at the matching protected-resource metadata so OAuth can
      // bind the right environment from the connection URL.
      const metaSuffix = pathEnv ? `/mcp/${pathEnv}` : "";
      c.header(
        "WWW-Authenticate",
        `Bearer resource_metadata="${origin(c)}/.well-known/oauth-protected-resource${metaSuffix}"`,
      );
      return c.json(
        {
          error: badToken ? "invalid_token" : "unauthorized",
          error_description: badToken
            ? "The access token is invalid or expired."
            : "Authentication required. Authorize via OAuth or send an X-Iteras-Key header.",
        },
        401,
      );
    }

    const { env, invalid } = resolveEnv(c, { pathEnv, tokenEnv });
    if (invalid) {
      return c.json(
        {
          error: "invalid_environment",
          error_description: `Unknown Iteras environment '${invalid}'. Use 'production' or 'test'.`,
        },
        400,
      );
    }

    const client = new IterasClient({ apiKey: key, baseUrl: baseUrlForEnv(env!) });
    const server = buildMcpServer(() => client);
    const transport = new StreamableHTTPTransport();
    await server.connect(transport);
    const res = await transport.handleRequest(c);
    return res ?? c.body(null, 204);
  };

  app.all("/mcp", (c) => handleMcp(c));
  app.all("/mcp/:env", (c) => {
    const raw = c.req.param("env");
    const pathEnv = normalizeEnv(raw);
    if (!pathEnv) {
      return c.json(
        {
          error: "invalid_environment",
          error_description: `Unknown Iteras environment '${raw}'. Use 'production' or 'test'.`,
        },
        400,
      );
    }
    return handleMcp(c, pathEnv);
  });

  return app;
}

/** Validate the shared subset of authorize params. Returns an error string or undefined. */
function validateAuthorizeParams(p: Record<string, string | undefined>): string | undefined {
  if ((p.response_type ?? "code") !== "code") return "Only response_type=code is supported.";
  if (!p.client_id) return "Missing client_id.";
  if (!p.redirect_uri) return "Missing redirect_uri.";
  if (!p.code_challenge) return "Missing code_challenge (PKCE is required).";
  if ((p.code_challenge_method ?? "S256") !== "S256")
    return "Only code_challenge_method=S256 is supported.";

  const client = readClient(p.client_id);
  if (!client) return "Unknown or expired client_id.";
  if (!client.redirectUris.includes(p.redirect_uri))
    return "redirect_uri is not registered for this client.";
  return undefined;
}

function tokenError(c: Context, error: string, description: string) {
  return c.json({ error, error_description: description }, 400);
}
