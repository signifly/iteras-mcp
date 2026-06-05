/**
 * Iteras environments.
 *
 * Iteras runs the same API (and, per Iteras, the same login / API key) on two
 * hosts: production and a test environment. An "environment" here is therefore
 * just a base-URL selector; the API key is unchanged.
 *
 * Base URLs can be overridden per environment via env vars, e.g. if Iteras ever
 * moves the test host.
 */
export type IterasEnv = "production" | "test";

export const ITERAS_BASE_URLS: Record<IterasEnv, string> = {
  production: process.env.ITERAS_PROD_BASE_URL ?? "https://app.iteras.dk/api/",
  test: process.env.ITERAS_TEST_BASE_URL ?? "https://app-test.iteras.dk/api/",
};

/** Normalize a user-supplied environment string, or undefined if unrecognized. */
export function normalizeEnv(value?: string | null): IterasEnv | undefined {
  if (!value) return undefined;
  const s = value.trim().toLowerCase();
  if (s === "production" || s === "prod" || s === "live") return "production";
  if (s === "test" || s === "sandbox" || s === "staging") return "test";
  return undefined;
}

/** The default environment when none is specified. Set ITERAS_DEFAULT_ENV to change. */
export const DEFAULT_ENV: IterasEnv = normalizeEnv(process.env.ITERAS_DEFAULT_ENV) ?? "production";

/**
 * Resolve the base URL for an environment. An explicit ITERAS_BASE_URL env var
 * is an operator-level hard override that wins over the environment selector.
 */
export function baseUrlForEnv(env: IterasEnv): string {
  return process.env.ITERAS_BASE_URL ?? ITERAS_BASE_URLS[env];
}
