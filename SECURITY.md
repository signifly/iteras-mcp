# Security Policy

This project handles **Iteras API keys** and mints **OAuth tokens**, so security
matters. Thanks for helping keep users safe.

## Reporting a vulnerability

Please report security issues **privately**, not as public GitHub issues:

- Open a [private security advisory](https://github.com/signifly/iteras-mcp/security/advisories/new), or
- Email **cj@signifly.com**.

We'll acknowledge your report as quickly as we can and keep you updated on a fix.
Please give us a reasonable window to address the issue before public disclosure.

## Scope & good practices for operators

- **`OAUTH_SECRET`** seals all OAuth tokens (the Iteras key is encrypted inside
  them). Use a long random value and keep it secret. Rotating it invalidates all
  issued tokens, forcing clients to re-authorize.
- Do not log decrypted tokens, API keys, or customer data.
- Prefer the OAuth flow over a server-wide `ITERAS_API_KEY` for multi-tenant
  deployments.
- This is an unofficial tool; it is not covered by any Iteras security program.

## Supported versions

This is a young project; security fixes target the latest release on `main`.
