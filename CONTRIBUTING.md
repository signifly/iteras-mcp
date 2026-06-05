# Contributing to iteras-mcp

Thanks for your interest! This is an **unofficial, community-built** tool and is
not affiliated with Iteras. Contributions are welcome.

## Getting started

This project uses [pnpm](https://pnpm.io).

```bash
pnpm install
cp .env.example .env     # optional: ITERAS_API_KEY / OAUTH_SECRET
pnpm dev                 # http://localhost:3000 (MCP at /mcp)
pnpm run typecheck       # must pass before pushing
```

## Project layout

| Path | Purpose |
| --- | --- |
| `src/server.ts` | Hono app: OAuth endpoints + MCP transport at `/mcp` |
| `src/tools.ts` | MCP tool definitions (zod-validated inputs) |
| `src/iteras.ts` | Typed Iteras HTTP client |
| `src/oauth.ts` | Stateless OAuth token sealing + PKCE |
| `src/login-page.ts` | Server-rendered authorize/login page |
| `api/index.ts` | Vercel entrypoint |

### Adding a tool

1. Add a typed method to `IterasClient` in `src/iteras.ts` if the endpoint is new.
2. Register the tool in `src/tools.ts` with a clear `description` and a zod
   `inputSchema`. Mirror the parameter names and semantics from the
   [official Iteras docs](https://app.iteras.dk/api/docs/server/gettingstarted/).
3. Run `pnpm run typecheck`.
4. Update the tool table in `README.md`.

## Conventional Commits

This repo uses [Conventional Commits](https://www.conventionalcommits.org/) and
[release-please](https://github.com/googleapis/release-please). The PR title is
used as the squash-merge commit message and drives versioning and the changelog:

- `feat: …` → minor release
- `fix: …` → patch release
- `feat!: …` or a `BREAKING CHANGE:` footer → major release
- `docs: …`, `chore: …`, `refactor: …`, `ci: …` → no release

## Security & data hygiene

- **Never commit** API keys, `OAUTH_SECRET` values, tokens, or customer data.
- Don't paste real keys or customer records into issues, PRs, or test fixtures.
- See [SECURITY.md](./SECURITY.md) for reporting vulnerabilities.

## Releases

Maintainers merge the release-please PR on `main`; that tags the version and
publishes a GitHub Release with the generated changelog. No manual versioning.
