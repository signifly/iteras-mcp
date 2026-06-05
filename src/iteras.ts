/**
 * Thin typed client for the Iteras server API.
 *
 * Docs: https://app.iteras.dk/api/docs/server/gettingstarted/
 *
 * Auth is a pre-shared key passed in the `X-Iteras-Key` header. Iteras returns
 * user-input errors inside the JSON body with an HTTP 200, and only uses 40x for
 * authentication/authorization problems, so we surface both shapes.
 */

const DEFAULT_BASE_URL = "https://app.iteras.dk/api/";

export class IterasError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "IterasError";
  }
}

export interface IterasClientOptions {
  apiKey: string;
  baseUrl?: string;
}

type QueryValue = string | number | boolean | undefined | null;
type Query = Record<string, QueryValue>;

export class IterasClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor({ apiKey, baseUrl }: IterasClientOptions) {
    if (!apiKey) throw new Error("Iteras API key is required");
    this.apiKey = apiKey;
    this.baseUrl = (baseUrl ?? DEFAULT_BASE_URL).replace(/\/?$/, "/");
  }

  /** Build a URL against the API base, dropping undefined/null query params. */
  private url(path: string, query?: Query): string {
    const url = new URL(path.replace(/^\//, ""), this.baseUrl);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    opts: { query?: Query; json?: unknown; raw?: boolean } = {},
  ): Promise<unknown> {
    const headers: Record<string, string> = {
      "X-Iteras-Key": this.apiKey,
      Accept: opts.raw ? "*/*" : "application/json",
    };
    let body: string | undefined;
    if (opts.json !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(opts.json);
    }

    const res = await fetch(this.url(path, opts.query), { method, headers, body });
    const text = await res.text();

    if (!res.ok) {
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Non-JSON error body; keep the raw text.
      }
      throw new IterasError(
        `Iteras API ${method} ${path} failed with HTTP ${res.status}`,
        res.status,
        parsed,
      );
    }

    // Raw endpoints (CSV streams) are returned verbatim.
    if (opts.raw) return text;
    if (!text) return text;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  get(path: string, query?: Query) {
    return this.request("GET", path, { query });
  }

  /** GET an endpoint that streams non-JSON (CSV) and return the raw body text. */
  getText(path: string, query?: Query) {
    return this.request("GET", path, { query, raw: true }) as Promise<string>;
  }

  post(path: string, json?: unknown, query?: Query) {
    return this.request("POST", path, { json, query });
  }

  // --- Convenience wrappers for documented endpoints -----------------------

  /** Verify the API key is configured correctly. */
  access() {
    return this.get("access/");
  }

  customers(query: Query) {
    return this.get("customers/", query);
  }

  /** Batch customer mutations. Body is `{ operations: [...] }`. */
  customerOperations(operations: unknown[]) {
    return this.post("customers/update/", { operations });
  }

  authenticateCustomer(body: Query) {
    return this.post("authenticatecustomer/", body);
  }

  campaigns(query: Query) {
    return this.get("campaigns/", query);
  }

  orders(query: Query) {
    return this.get("orders/", query);
  }

  events(query: Query) {
    return this.get("events/", query);
  }

  placeOrder(orderingUrlId: string, body: unknown, query?: Query) {
    return this.post(`placeorder/${encodeURIComponent(orderingUrlId)}/`, body, query);
  }

  createPaymentUrl(body: unknown, query: Query) {
    return this.post("createpaymenturl/", body, query);
  }

  fields(query: Query) {
    return this.get("fields/", query);
  }

  policies(query: Query) {
    return this.get("policies/", query);
  }

  distributionDays(query: Query) {
    return this.get("distributiondays/", query);
  }

  /** CSV stream of accounting transactions for a configured export. */
  accountingTransactions(query: Query) {
    return this.getText("accountingtransactions/", query);
  }

  /** CSV revenue report. */
  revenueReport(query: Query) {
    return this.getText("revenuereport/", query);
  }

  prepareInvoiceDeliveries(deliveryMethodId: string, body: unknown) {
    return this.post(
      `prepareinvoicedeliveries/${encodeURIComponent(deliveryMethodId)}/`,
      body,
    );
  }

  updateInvoiceDeliveries(deliveryMethodId: string, deliveries: unknown[]) {
    return this.post(
      `updateinvoicedeliveries/${encodeURIComponent(deliveryMethodId)}/`,
      { deliveries },
    );
  }
}
