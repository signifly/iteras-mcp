# iteras-mcp

A [Model Context Protocol](https://modelcontextprotocol.io) server that exposes
the [Iteras](https://app.iteras.dk/api/docs/server/gettingstarted/) subscription
management API as tools an AI agent can call. Built with [Hono](https://hono.dev)
and deployable to Vercel as a single serverless function.

It includes a built-in, **stateless OAuth 2.1 authorization server**, so a
developer can connect it from Claude with a one-click "Connect" → login page →
redirect-back experience, without ever copy-pasting a raw key into a config file.

> [!IMPORTANT]
> **Disclaimer — unofficial and unaffiliated.**
> This project is an independent, community-built tool. It is **not affiliated
> with, endorsed by, sponsored by, or supported by Iteras** in any way. "Iteras"
> and any related marks belong to their respective owners. It merely calls the
> publicly documented Iteras HTTP API on your behalf using credentials you
> supply. Use it at your own risk. No warranty of any kind is provided. Always
> review the [official Iteras API docs](https://app.iteras.dk/api/docs/server/gettingstarted/)
> and your agreement with Iteras before using it against production data.

## What it can do

32 tools covering the full documented Iteras server API:

- **Customers** — read (all `fields` sub-resources), create, update, delete, authenticate
- **Subscriptions** — create, update, switch plan, cancel, restart
- **Products** — assign, update, cancel assignment
- **Financial** — payments, ad-hoc invoices, complaints, one-time passwords,
  gateway payment/agreement URLs, accounting-transactions CSV, revenue-report CSV
- **Orders** — read, place order against an ordering form
- **Catalog/config** — campaigns, field definitions, business policies, distribution days
- **Events** — read system events with prefetch and cursor pagination
- **Migrations** — customer overrides + a raw batch-operations tool
- **Invoice delivery integration** — prepare deliveries, report delivery status

See the [full tool table](#tools) below.

## Architecture

```
api/index.ts        Vercel entrypoint (hono/vercel handle)
src/dev.ts          Local Node dev server (@hono/node-server)
src/server.ts       Hono app: OAuth endpoints + MCP transport at /mcp
src/oauth.ts        Stateless OAuth tokens (AES-256-GCM sealed blobs) + PKCE
src/login-page.ts   Server-rendered API-key login/consent page
src/tools.ts        All MCP tool definitions (zod-validated inputs)
src/iteras.ts       Typed Iteras HTTP client (JSON + CSV)
vercel.json         Rewrites all routes to the function
```

The MCP endpoint is **`POST /mcp`** using the Streamable HTTP transport
(`@hono/mcp` + `@modelcontextprotocol/sdk`). A fresh stateless MCP server is
created per request.

## Authentication

Every Iteras call needs a pre-shared API key. This server supports two ways to
provide it.

### 1. OAuth 2.1 (recommended — the "login screen" experience)

The server is its own OAuth authorization server **and** resource server, fully
stateless (no database). The flow Claude drives automatically:

```
Claude → POST /mcp (no token)
       ← 401 + WWW-Authenticate: resource_metadata=".../.well-known/oauth-protected-resource"
Claude → GET /.well-known/oauth-protected-resource          (discovers the AS)
Claude → GET /.well-known/oauth-authorization-server        (discovers endpoints)
Claude → POST /register                                     (dynamic client registration, RFC 7591)
Claude → opens browser → GET /authorize                     ←── the login page (API-key input)
  dev pastes their Iteras key → server validates it via Iteras GET /access/
       ← 302 redirect back to Claude with ?code=… (PKCE-bound)
Claude → POST /token  (authorization_code + PKCE code_verifier)
       ← { access_token, refresh_token }
Claude → POST /mcp  with  Authorization: Bearer <access_token>   ✅
```

**How statelessness works:** the developer's Iteras key is sealed *inside* the
access and refresh tokens with AES-256-GCM (authenticated encryption) using the
`OAUTH_SECRET`. Authorization codes and dynamically-registered client ids are
sealed the same way. Tampering fails the GCM auth tag; an embedded `exp` bounds
lifetimes. On each `/mcp` request the server decrypts the Bearer token back into
the Iteras key — no session store, no DB, perfect for serverless.

Standards: OAuth 2.1, PKCE S256 required (RFC 7636), Dynamic Client Registration
(RFC 7591), Authorization Server Metadata (RFC 8414), Protected Resource Metadata
(RFC 9728).

### 2. Static header (Claude Code / programmatic clients)

For local/dev use you can skip OAuth and pass the key directly:

- `X-Iteras-Key: <key>` header, or
- `Authorization: Bearer <key>` is **not** used for raw keys (that's the OAuth
  token); use `X-Iteras-Key` instead, or
- `ITERAS_API_KEY` env var as a single-tenant server-wide default.

A request carrying an `Authorization: Bearer` token that fails to decode is
rejected with `401 invalid_token` — it does **not** silently fall back to the env
key.

## Environments (production / test)

Iteras runs the same API on two hosts, and (per Iteras) typically the same login
/ API key works on both:

| Environment | Base URL |
| --- | --- |
| `production` (default) | `https://app.iteras.dk/api/` |
| `test` | `https://app-test.iteras.dk/api/` |

A single deployment serves both, and each environment has its own URL:

| Environment | MCP URL |
| --- | --- |
| default (resolves via header/query/token/default) | `https://<deployment>/mcp` |
| production | `https://<deployment>/mcp/production` |
| test | `https://<deployment>/mcp/test` |

### Using both environments at the same time

An MCP *connection* is bound to one environment — by design, so every tool call
is unambiguous about which host it hits. To work with production **and** test
simultaneously, register **two connections**, one per environment URL:

```bash
claude mcp add iteras       https://<deployment>/mcp/production --header "X-Iteras-Key: PROD_KEY"
claude mcp add iteras-test  https://<deployment>/mcp/test       --header "X-Iteras-Key: TEST_KEY"
```

Both stay connected at once; the client namespaces their tools
(`mcp__iteras__…` vs `mcp__iteras-test__…`), so there's no collision.

### How the environment is selected (precedence)

1. **`X-Iteras-Env: test` header** or **`?env=test` query** — overrides everything.
2. **The `/mcp/<env>` URL** — pins the connection (works for URL-only clients
   like claude.ai Custom Connectors; the OAuth flow binds the env from the URL).
3. **OAuth token** — the Production/Test choice on the login page is sealed into
   the token.
4. **Server default** (`ITERAS_DEFAULT_ENV`, default `production`).

The API key is validated against the **selected** environment at OAuth login, so
a wrong key/environment pairing fails immediately. An unrecognized environment
returns `400 invalid_environment`.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `OAUTH_SECRET` | Yes (prod) | Secret used to seal/verify OAuth tokens. Use a long random string. If unset, an insecure dev fallback is used and a warning is logged. |
| `ITERAS_API_KEY` | No | Single-tenant default key (skips OAuth). Leave unset for multi-tenant OAuth deployments. |
| `ITERAS_DEFAULT_ENV` | No | Default environment when a request doesn't specify one (`production` \| `test`, default `production`). |
| `ITERAS_PROD_BASE_URL` | No | Override the production base URL (default `https://app.iteras.dk/api/`). |
| `ITERAS_TEST_BASE_URL` | No | Override the test base URL (default `https://app-test.iteras.dk/api/`). |
| `ITERAS_BASE_URL` | No | Hard override — if set, ALL requests use it regardless of the selected environment. |

## Local development

```bash
pnpm install
cp .env.example .env        # optionally set ITERAS_API_KEY / OAUTH_SECRET
pnpm dev                    # http://localhost:3000  (MCP at /mcp)
```

Smoke test (header auth):

```bash
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'X-Iteras-Key: YOUR_KEY' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

## Deploy to Vercel

```bash
vercel                                  # preview
vercel env add OAUTH_SECRET             # required: a long random string
vercel --prod                           # production
```

Your endpoints are then served from `https://<deployment>/…` and the MCP URL is
`https://<deployment>/mcp`.

## Connecting from a client

### claude.ai / Claude Desktop — Custom Connector (OAuth)

Add a custom connector pointing at `https://<deployment>/mcp`. Claude discovers
the OAuth metadata, opens the login page, and you paste your Iteras key once.
Done.

### Claude Code (header auth)

```bash
claude mcp add --transport http iteras https://<deployment>/mcp \
  --header "X-Iteras-Key: YOUR_ITERAS_KEY"
```

Or OAuth via Claude Code by omitting the header — it will run the browser flow.

## Tools

| Tool | Iteras endpoint | Purpose |
| --- | --- | --- |
| `iteras_check_access` | `GET /access/` | Verify the API key |
| `iteras_get_customers` | `GET /customers/` | Read customers + subscriptions, invoices, payments, history, etc. |
| `iteras_authenticate_customer` | `POST /authenticatecustomer/` | Authenticate a customer (password/OTP, optional preauth token) |
| `iteras_customer_operations` | `POST /customers/update/` | Run a raw batch of customer operations |
| `iteras_create_customer` | `POST /customers/update/` | Create a customer |
| `iteras_update_customer` | `POST /customers/update/` | Update a customer |
| `iteras_delete_customer` | `POST /customers/update/` | Delete a customer |
| `iteras_create_subscription` | `POST /customers/update/` | Create a subscription |
| `iteras_update_subscription` | `POST /customers/update/` | Update a subscription |
| `iteras_switch_subscription_plan` | `POST /customers/update/` | Switch a subscription to a new campaign |
| `iteras_cancel_subscription` | `POST /customers/update/` | Stop a subscription |
| `iteras_restart_subscription` | `POST /customers/update/` | Restart a stopped subscription |
| `iteras_assign_product` | `POST /customers/update/` | Assign a product/voucher |
| `iteras_update_product_assignment` | `POST /customers/update/` | Update a product assignment |
| `iteras_cancel_product_assignment` | `POST /customers/update/` | Cancel a product assignment (optional credit) |
| `iteras_create_payment` | `POST /customers/update/` | Register a payment |
| `iteras_invoice` | `POST /customers/update/` | Create an ad-hoc invoice |
| `iteras_register_complaint` | `POST /customers/update/` | Register a distribution complaint |
| `iteras_generate_onetime_password` | `POST /customers/update/` | Generate a one-time password |
| `iteras_create_customer_override` | `POST /customers/update/` | Vacations / address changes (also for migrations) |
| `iteras_get_campaigns` | `GET /campaigns/` | Read campaign definitions and prices |
| `iteras_get_orders` | `GET /orders/` | Read orders |
| `iteras_place_order` | `POST /placeorder/<id>/` | Submit an order against an ordering form |
| `iteras_get_events` | `GET /events/` | Read system events (with prefetch & cursors) |
| `iteras_get_fields` | `GET /fields/` | Read field definitions |
| `iteras_get_policies` | `GET /policies/` | Read business policies |
| `iteras_get_distribution_days` | `GET /distributiondays/` | Read distribution/publication days |
| `iteras_create_payment_url` | `POST /createpaymenturl/` | Create a gateway payment / agreement URL |
| `iteras_get_accounting_transactions` | `GET /accountingtransactions/` | Stream an accounting export (CSV) |
| `iteras_get_revenue_report` | `GET /revenuereport/` | Generate a revenue report (CSV) |
| `iteras_prepare_invoice_deliveries` | `POST /prepareinvoicedeliveries/<id>/` | Pull pending invoice deliveries |
| `iteras_update_invoice_deliveries` | `POST /updateinvoicedeliveries/<id>/` | Report invoice delivery status |

### Not exposed as tools

- **Event webhooks** are configured in the Iteras UI (no programmatic CRUD
  endpoint exists). To consume them, build a separate HTTPS receiver that
  validates the `Authorization: Bearer` token Iteras sends.
- **JavaScript / paywall / iframe APIs** are browser-side and out of scope for a
  server MCP.

## Notes

- Iteras returns user-input errors as JSON with HTTP 200; the client surfaces
  those bodies directly. Auth/permission problems return 40x and become MCP
  `isError` results.
- Monetary amounts are in minor units (e.g. `1050` = `10.50`).
- Iteras rate limit: ~5 req/s average, bursts to 20; `429` on excess.

## Security considerations

- Set a strong, unique `OAUTH_SECRET`. Rotating it invalidates all previously
  issued tokens (every client must re-authorize).
- The login page validates the key against Iteras before issuing a code, so bad
  keys fail at the screen rather than later.
- Tokens carry the Iteras key encrypted; treat your deployment and its logs as
  sensitive regardless.

### Supply-chain hardening

- **pnpm `minimumReleaseAge`** (`pnpm-workspace.yaml`) refuses to install any
  package version younger than 2 days (`2880` minutes) — at install time, for
  direct *and* transitive dependencies — so a freshly published malicious
  version can't be pulled in before it has had time to be caught and yanked.
- **pnpm build-script blocking**: dependency install/postinstall scripts are
  blocked by default; only packages in `onlyBuiltDependencies` (currently just
  `esbuild`) may run them.
- **Dependabot `cooldown`** (`.github/dependabot.yml`) applies the same 2-day
  minimum (5 days for majors) to automated update PRs.

## License

MIT. Provided "as is", without warranty of any kind. See the disclaimer above.
