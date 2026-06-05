import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { IterasClient, IterasError } from "./iteras.js";

/** Render any tool result as MCP text content, surfacing Iteras errors cleanly. */
function ok(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

/** Render a raw text body (e.g. CSV) as-is. */
function okText(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function fail(error: unknown) {
  const detail =
    error instanceof IterasError
      ? { status: error.status, body: error.body }
      : { message: error instanceof Error ? error.message : String(error) };
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Iteras request failed:\n${JSON.stringify(detail, null, 2)}`,
      },
    ],
  };
}

/** Wrap a tool handler so thrown Iteras/network errors become MCP error results. */
function handler<T>(fn: (args: T) => Promise<unknown>) {
  return async (args: T) => {
    try {
      return ok(await fn(args));
    } catch (error) {
      return fail(error);
    }
  };
}

/** Like `handler`, but renders the resolved string as raw text (CSV streams). */
function textHandler<T>(fn: (args: T) => Promise<string>) {
  return async (args: T) => {
    try {
      return okText(await fn(args));
    } catch (error) {
      return fail(error);
    }
  };
}

/**
 * Register every Iteras tool on the given MCP server.
 *
 * `getClient` is called per-tool-invocation so the API key can come from the
 * request context (header) or fall back to an env-configured client.
 */
export function registerIterasTools(
  server: McpServer,
  getClient: () => IterasClient,
) {
  // --- Diagnostics ---------------------------------------------------------
  server.registerTool(
    "iteras_check_access",
    {
      title: "Check API access",
      description:
        "Verify the configured Iteras API key works. Returns the access/permission info for the key.",
      inputSchema: {},
    },
    handler(async () => getClient().access()),
  );

  // --- Customers (read) ----------------------------------------------------
  server.registerTool(
    "iteras_get_customers",
    {
      title: "Get customers",
      description:
        "Retrieve customer data from Iteras. Omit `id` to list all customers (paginated, max_results up to 10000). Use `fields` to control which data categories are returned.",
      inputSchema: {
        id: z
          .string()
          .optional()
          .describe("Comma-separated customer IDs, e.g. '12345,42312'. Omit to list all."),
        fields: z
          .string()
          .optional()
          .describe(
            "Comma-separated data categories. Default 'data,active_subscriptions'. Options: data, active_subscriptions, balance, subscriptions, products, invoices, payments, overrides, complaints, segments, estimated_invoicings, history, password, password_url, preauth_token. Sub-resources like 'subscriptions.price' or 'invoices.lines' are allowed.",
          ),
        filter: z
          .string()
          .optional()
          .describe("JSON-encoded filter conditions (field/subscription/segment)."),
        filter_from: z
          .string()
          .optional()
          .describe("Omit data older than this date. Supports relative dates like '-3m'."),
        max_results: z.number().int().min(1).max(10000).optional(),
        extrafield: z
          .string()
          .optional()
          .describe("Request an additional formatted field, e.g. 'delivered_to:formatted'."),
        preauthseconds: z
          .number()
          .int()
          .optional()
          .describe("Validity (seconds) for self-service / preauth_token URLs."),
        estimated_invoicings_until: z
          .string()
          .optional()
          .describe("Simulation horizon for estimated_invoicings (max 2 years ahead)."),
        iframe: z
          .union([z.literal(0), z.literal(1)])
          .optional()
          .describe("Set 1 if returned URLs will be embedded in an iframe."),
      },
    },
    handler(async (args) => getClient().customers(args)),
  );

  server.registerTool(
    "iteras_authenticate_customer",
    {
      title: "Authenticate customer",
      description:
        "Authenticate a customer by password or one-time password. Provide `password` plus either `id` or `email`. WARNING: apply your own rate limiting; Iteras does not rate-limit this endpoint against brute force.",
      inputSchema: {
        password: z.string().describe("Customer password or one-time password."),
        id: z.string().optional().describe("Customer ID (provide this or email)."),
        email: z.string().optional().describe("Customer email (provide this or id)."),
        preauthseconds: z
          .number()
          .int()
          .optional()
          .describe("Request a preauth token valid for this many seconds, e.g. 3600."),
      },
    },
    handler(async (args) => getClient().authenticateCustomer(args)),
  );

  // --- Customers (write) ---------------------------------------------------
  // The Iteras `/customers/update/` endpoint takes a batch of operation objects.
  // We expose one generic batch tool plus ergonomic single-operation tools.
  server.registerTool(
    "iteras_customer_operations",
    {
      title: "Run customer operations (batch)",
      description:
        "Execute a batch of customer-modifying operations against /customers/update/. Each operation object must include an `operation` field. Supported operations: createcustomer, updatecustomer, deletecustomer, createsubscription, updatesubscription, switchsubscriptionplan, cancelsubscription, restartsubscription, assignproduct, updateproductassignment, cancelproductassignment, createpayment, invoice, registercomplaint, generateonetimepassword. Returns {succeeded, failed, errors, results}.",
      inputSchema: {
        operations: z
          .array(z.record(z.string(), z.any()))
          .min(1)
          .describe(
            "Array of operation objects. Example: [{\"operation\":\"updatecustomer\",\"id\":\"123\",\"data\":{\"email\":\"a@b.com\"}}]",
          ),
      },
    },
    handler(async ({ operations }) => getClient().customerOperations(operations)),
  );

  server.registerTool(
    "iteras_create_customer",
    {
      title: "Create customer",
      description:
        "Create a new customer. `data` holds customer attributes (name, email, country, etc.; custom fields prefixed with ':').",
      inputSchema: {
        data: z.record(z.string(), z.any()).describe("Customer attribute object."),
        id: z.string().optional().describe("Force a specific customer ID."),
        use_external_lookup: z
          .union([z.literal(0), z.literal(1)])
          .optional()
          .describe("Validate values via external services (default 1)."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "createcustomer", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_update_customer",
    {
      title: "Update customer",
      description: "Update fields on an existing customer.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        data: z.record(z.string(), z.any()).describe("Fields to modify."),
        create: z
          .boolean()
          .optional()
          .describe("Create the customer if not found."),
        use_external_lookup: z.union([z.literal(0), z.literal(1)]).optional(),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "updatecustomer", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_delete_customer",
    {
      title: "Delete customer",
      description:
        "Delete a customer. Fail-safe checks block deletion if financial transactions or active subscriptions exist.",
      inputSchema: { id: z.string().describe("Customer ID.") },
    },
    handler(async ({ id }) =>
      getClient().customerOperations([{ operation: "deletecustomer", id }]),
    ),
  );

  // --- Subscriptions -------------------------------------------------------
  server.registerTool(
    "iteras_create_subscription",
    {
      title: "Create subscription",
      description:
        "Create a subscription for a customer. `periods` is an array of period objects (each needs campaign_id; optional begin/end/remaining_assignments/invoicing/renewed).",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        periods: z
          .array(z.record(z.string(), z.any()))
          .min(1)
          .describe("Period objects; each requires campaign_id."),
        data: z.record(z.string(), z.any()).optional(),
        quantity: z.number().int().optional(),
        cancelled: z.boolean().optional(),
        created: z.string().optional().describe("Override creation timestamp."),
        invoiced_by: z.enum(["netsdk", "email", "manual"]).optional(),
        group_subscription_id: z.string().optional(),
        addon_base_subscription_id: z.string().optional(),
        policy: z.record(z.string(), z.any()).optional(),
        create_mandatory_addon_subscriptions: z.boolean().optional(),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "createsubscription", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_update_subscription",
    {
      title: "Update subscription",
      description: "Update fields on an existing subscription.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        subscription_id: z.string().describe("Subscription to modify."),
        data: z.record(z.string(), z.any()).describe("Fields to change."),
        reinvoice: z
          .boolean()
          .optional()
          .describe("Immediately reinvoice changed pricing."),
        created: z.string().optional(),
        policy: z
          .record(z.string(), z.any())
          .nullable()
          .optional()
          .describe("Business policy object, or null to remove."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "updatesubscription", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_switch_subscription_plan",
    {
      title: "Switch subscription plan",
      description:
        "Stop the ongoing period and create a successor on a new campaign.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        subscription_id: z.string().describe("Subscription to switch."),
        new_campaign_id: z.string().describe("Target campaign ID."),
        renewed: z.boolean().optional(),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "switchsubscriptionplan", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_cancel_subscription",
    {
      title: "Cancel subscription",
      description: "Stop a subscription immediately or at a future timestamp.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        subscription_id: z.string().describe("Subscription to stop."),
        stop_at: z
          .string()
          .optional()
          .describe("Future stop timestamp. Default: immediate."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "cancelsubscription", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_restart_subscription",
    {
      title: "Restart subscription",
      description:
        "Restart a subscription that is stopped or marked for a future stop.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        subscription_id: z.string().describe("Subscription to restart."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "restartsubscription", ...args }]),
    ),
  );

  // --- Products ------------------------------------------------------------
  server.registerTool(
    "iteras_assign_product",
    {
      title: "Assign product",
      description:
        "Assign a product to a customer. Identify the product by `name` or `external_id`. Provide subscription_id for recurring/individual product assignment; omit it for an event product on the customer.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        name: z.string().optional().describe("Product name (or use external_id)."),
        external_id: z.string().optional().describe("Product external ID (or use name)."),
        subscription_id: z.string().optional(),
        period: z
          .union([z.number().int(), z.literal("current")])
          .optional()
          .describe("Period index or 'current' (default)."),
        data: z.record(z.string(), z.any()).optional(),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "assignproduct", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_update_product_assignment",
    {
      title: "Update product assignment",
      description: "Update fields on an existing product assignment.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        product_assignment_id: z.string().describe("Assignment ID."),
        data: z.record(z.string(), z.any()).describe("Fields to update."),
        reinvoice: z.boolean().optional(),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([
        { operation: "updateproductassignment", ...args },
      ]),
    ),
  );

  server.registerTool(
    "iteras_cancel_product_assignment",
    {
      title: "Cancel product assignment",
      description: "Cancel a product assignment, optionally crediting an amount.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        product_assignment_id: z.string().describe("Assignment to cancel."),
        credit_amount: z
          .number()
          .int()
          .optional()
          .describe("Credit in minor units; cannot exceed the originally invoiced amount."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([
        { operation: "cancelproductassignment", ...args },
      ]),
    ),
  );

  // --- Financial -----------------------------------------------------------
  server.registerTool(
    "iteras_create_payment",
    {
      title: "Create payment",
      description:
        "Register a payment for a customer. Amount is in minor units (e.g. €10.50 = 1050).",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        amount: z.number().int().describe("Amount in minor units, e.g. 1050 for 10.50."),
        currency: z.string().length(3).describe("ISO 4217 currency code, e.g. 'DKK'."),
        invoice_number: z.string().optional().describe("Allocate to a specific invoice."),
        business_entity: z.string().optional().describe("Business entity external ID."),
        method: z.enum(["manual", "internal", "external"]).optional(),
        note: z.string().optional().describe("Internal note."),
        data: z.record(z.string(), z.any()).optional(),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "createpayment", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_invoice",
    {
      title: "Create invoice",
      description:
        "Create an invoice for a customer from line items. Each line: text, amount (incl. tax, minor units), currency, tax_rate (e.g. 0.25). Provide business_entity unless a subscription_id is given.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        lines: z
          .array(
            z.object({
              text: z.string(),
              amount: z.number().int(),
              currency: z.string().length(3),
              tax_rate: z.number(),
            }),
          )
          .min(1),
        business_entity: z
          .string()
          .optional()
          .describe("Required if no subscription_id is given."),
        subscription_id: z.string().optional(),
        period: z.union([z.number().int(), z.literal("current")]).optional(),
        due: z.string().optional().describe("Due date, YYYY-MM-DD."),
        send: z.boolean().optional().describe("Default true; false prevents sending."),
        note: z.string().optional(),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "invoice", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_register_complaint",
    {
      title: "Register distribution complaint",
      description:
        "Register a distribution complaint for a subscription. Creates compensation using the reason code defaults.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        subscription_id: z.string().describe("Subscription with the complaint."),
        reason_code: z.string().describe("Complaint reason code from the distribution integration."),
        complaint_date: z.string().describe("Incident date."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "registercomplaint", ...args }]),
    ),
  );

  server.registerTool(
    "iteras_generate_onetime_password",
    {
      title: "Generate one-time password",
      description:
        "Generate a one-time password for a customer (single use, valid 20 minutes). With send=false the OTP is returned in results instead of emailed.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        send: z
          .boolean()
          .optional()
          .describe("Default true (email it). Set false to return it in results."),
        business_entity: z
          .string()
          .optional()
          .describe("Business entity external ID (required when sending email)."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([
        { operation: "generateonetimepassword", ...args },
      ]),
    ),
  );

  // --- Campaigns -----------------------------------------------------------
  server.registerTool(
    "iteras_get_campaigns",
    {
      title: "Get campaigns",
      description:
        "Retrieve campaign definitions. A campaign defines what a customer receives in a period, how it is billed, and renewal behaviour.",
      inputSchema: {
        campaign_id: z.string().optional().describe("Specific campaign, e.g. '12MPRO'."),
        include_archived: z
          .union([z.literal(0), z.literal(1)])
          .optional()
          .describe("Include archived campaigns."),
        business_entity: z.string().optional().describe("Business entity external ID."),
        price_calculated_for_customer: z
          .string()
          .optional()
          .describe("Calculate prices for this customer ID."),
        price_calculated_for_date: z
          .string()
          .optional()
          .describe("Calculate prices for this date (YYYY-MM-DD)."),
      },
    },
    handler(async (args) => getClient().campaigns(args)),
  );

  // --- Orders --------------------------------------------------------------
  server.registerTool(
    "iteras_get_orders",
    {
      title: "Get orders",
      description:
        "Retrieve orders (max 10000 per call; use date filters for large datasets).",
      inputSchema: {
        order_id: z.string().optional().describe("Retrieve a specific order."),
        customer: z.string().optional().describe("Filter by customer ID."),
        campaign: z.string().optional().describe("Filter by campaign ID."),
        status: z
          .string()
          .optional()
          .describe(
            "Filter by order status: awaiting, awaitingconfirmation, awaitingpaymentprocessor, awaitingemailconfirmation, awaitingapproval, denied.",
          ),
        fields: z
          .string()
          .optional()
          .describe("Comma-separated: 'data' (default) or 'invoice_lines'."),
        created_before: z.string().optional().describe("YYYY-MM-DD."),
        created_after: z.string().optional().describe("YYYY-MM-DD."),
        iframe: z.union([z.literal(0), z.literal(1)]).optional(),
      },
    },
    handler(async (args) => getClient().orders(args)),
  );

  server.registerTool(
    "iteras_place_order",
    {
      title: "Place order",
      description:
        "Submit an order against a configured ordering form. `fields` contents depend on the form (name, email, custom fields, campaignid-<ID> / productid-<ID> quantities). Payment-flow query params (return_url, cancel_url, iframe, test, language) go in `query`.",
      inputSchema: {
        ordering_url_id: z.string().describe("The ordering-form / ordering URL ID."),
        fields: z
          .record(z.string(), z.any())
          .describe("Form field values, posted as the order body."),
        query: z
          .record(z.string(), z.union([z.string(), z.number()]))
          .optional()
          .describe("Optional query params: return_url, cancel_url, iframe, test, language."),
      },
    },
    handler(async ({ ordering_url_id, fields, query }) =>
      getClient().placeOrder(ordering_url_id, fields, query),
    ),
  );

  // --- Events --------------------------------------------------------------
  server.registerTool(
    "iteras_get_events",
    {
      title: "Get events",
      description:
        "Retrieve system events (max 10000 per call). Use created_after_id / created_before_id for ID-based pagination and `prefetch` to inline related data.",
      inputSchema: {
        event_id: z.string().optional().describe("Specific event by ID."),
        customer: z.string().optional().describe("Events for a customer ID."),
        types: z
          .string()
          .optional()
          .describe("Comma-separated event types, e.g. 'customer-created,subscription-renewed'."),
        prefetch: z
          .string()
          .optional()
          .describe("Comma-separated related data to inline: customer, subscription, payment, campaign."),
        created_after: z.string().optional(),
        created_before: z.string().optional(),
        created_after_id: z.string().optional().describe("ID-based forward pagination cursor."),
        created_before_id: z.string().optional().describe("ID-based backward pagination cursor."),
        max_results: z.number().int().min(1).max(10000).optional(),
      },
    },
    handler(async (args) => getClient().events(args)),
  );

  // --- Payments ------------------------------------------------------------
  server.registerTool(
    "iteras_create_payment_url",
    {
      title: "Create payment / payment-agreement URL",
      description:
        "Create a gateway redirect URL for a customer to pay or set up a payment agreement. Choose exactly one payment target (invoice_number, payment_agreement_id, subscription_id, or customer_number+business_entity) and one payment_method. return_url/cancel_url are required.",
      inputSchema: {
        return_url: z.string().describe("Redirect after successful payment."),
        cancel_url: z.string().describe("Redirect if the payment is cancelled."),
        payment_method: z
          .enum([
            "adyen-recurring-card",
            "adyen-onetime-card",
            "quickpay-recurring-card",
            "quickpay-onetime-card",
            "epay-recurring-card",
            "epay-onetime-card",
            "vippsmobilepay-recurring",
          ])
          .describe("Payment gateway integration to use."),
        invoice_number: z.string().optional(),
        payment_agreement_id: z.string().optional(),
        subscription_id: z.string().optional(),
        customer_number: z.string().optional().describe("Use together with business_entity."),
        business_entity: z.string().optional(),
        iframe: z.union([z.literal(0), z.literal(1)]).optional(),
        test: z.union([z.literal(0), z.literal(1)]).optional(),
      },
    },
    handler(async ({ return_url, cancel_url, iframe, test, ...body }) =>
      getClient().createPaymentUrl(body, { return_url, cancel_url, iframe, test }),
    ),
  );

  // --- Customer overrides (migrations & vacations/address changes) ---------
  server.registerTool(
    "iteras_create_customer_override",
    {
      title: "Create customer override",
      description:
        "Create a customer override such as a vacation (pause-delivery) or future address change (change-delivery-address). Used both operationally and when migrating data into Iteras.",
      inputSchema: {
        id: z.string().describe("Customer ID."),
        type: z
          .string()
          .describe(
            "Override type, e.g. 'pause-delivery' or 'change-delivery-address'.",
          ),
        begin: z.string().optional().describe("Start date (YYYY-MM-DD)."),
        end: z.string().optional().describe("End date (YYYY-MM-DD)."),
        subscription_id: z.string().optional(),
        data: z
          .record(z.string(), z.any())
          .optional()
          .describe("Override-specific fields (e.g. the new delivery address)."),
      },
    },
    handler(async (args) =>
      getClient().customerOperations([{ operation: "createcustomeroverride", ...args }]),
    ),
  );

  // --- Field definitions ---------------------------------------------------
  server.registerTool(
    "iteras_get_fields",
    {
      title: "Get field definitions",
      description:
        "Retrieve field definitions (metadata for custom and built-in fields). Filter with `id` using ':FieldName' or a configured external id.",
      inputSchema: {
        id: z
          .string()
          .optional()
          .describe("Comma-separated field ids, e.g. ':Title,subscription_type'."),
      },
    },
    handler(async (args) => getClient().fields(args)),
  );

  // --- Business policies ---------------------------------------------------
  server.registerTool(
    "iteras_get_policies",
    {
      title: "Get business policies",
      description:
        "Retrieve business policies. Omit identifiers to list all; filter by policy_id or external_id.",
      inputSchema: {
        policy_id: z.string().optional().describe("Specific policy by internal ID."),
        external_id: z.string().optional().describe("Specific policy by external ID."),
        include_archived: z
          .union([z.literal(0), z.literal(1)])
          .optional()
          .describe("Include archived policies."),
      },
    },
    handler(async (args) => getClient().policies(args)),
  );

  // --- Distribution days ---------------------------------------------------
  server.registerTool(
    "iteras_get_distribution_days",
    {
      title: "Get distribution days",
      description:
        "Retrieve distribution (publication) days and their field values for a date range.",
      inputSchema: {
        start_date: z.string().optional().describe("Inclusive start date (YYYY-MM-DD)."),
        end_date: z.string().optional().describe("Inclusive end date (YYYY-MM-DD)."),
      },
    },
    handler(async (args) => getClient().distributionDays(args)),
  );

  // --- Accounting transactions (CSV) ---------------------------------------
  server.registerTool(
    "iteras_get_accounting_transactions",
    {
      title: "Get accounting transactions (CSV)",
      description:
        "Stream accounting transactions for a configured export as CSV (same format as the in-app export download).",
      inputSchema: {
        export: z.string().describe("Accounting export configuration ID, e.g. 'annual_export'."),
        start_date: z.string().optional().describe("Inclusive start date (YYYY-MM-DD)."),
        end_date: z.string().optional().describe("Inclusive end date (YYYY-MM-DD)."),
        encoding: z.enum(["UTF-8", "ISO-8559-1"]).optional().describe("CSV character set."),
      },
    },
    textHandler(async (args) => getClient().accountingTransactions(args)),
  );

  // --- Revenue report (CSV) ------------------------------------------------
  server.registerTool(
    "iteras_get_revenue_report",
    {
      title: "Get revenue report (CSV)",
      description:
        "Generate a revenue report as CSV. `calculate` selects the basis; `columns` selects amount columns; optional distribute_on (max 4) splits rows.",
      inputSchema: {
        calculate: z
          .enum(["invoiced", "accrued", "notyetaccrued"])
          .describe("Calculation basis."),
        start_date: z.string().describe("Inclusive start date (YYYY-MM-DD)."),
        end_date: z.string().describe("Inclusive end date (YYYY-MM-DD)."),
        columns: z
          .string()
          .describe("Comma-separated, min one of: invoices, without_vat, vat, with_vat."),
        distribute_on: z
          .string()
          .optional()
          .describe("Comma-separated distribution criteria (max 4), e.g. 'country'."),
        product: z
          .string()
          .optional()
          .describe("Product external IDs, or 'none' for unassigned items."),
        business_entity: z
          .string()
          .optional()
          .describe("Business entity external ID (required if `product` not set)."),
        encoding: z.enum(["UTF-8", "ISO-8559-1"]).optional(),
      },
    },
    textHandler(async (args) => getClient().revenueReport(args)),
  );

  // --- Invoicing / delivery integration ------------------------------------
  server.registerTool(
    "iteras_prepare_invoice_deliveries",
    {
      title: "Prepare invoice deliveries",
      description:
        "Pull a batch of pending invoice deliveries for a custom delivery method, marking them in-flight. Report results afterwards with iteras_update_invoice_deliveries.",
      inputSchema: {
        delivery_method_id: z.string().describe("The delivery method / integration ID."),
        max_results: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Number of deliveries to return (max 100)."),
        reschedule_seconds: z
          .number()
          .int()
          .optional()
          .describe("Delay before unconfirmed deliveries reappear in the queue."),
        fields: z
          .string()
          .optional()
          .describe("Extra fields to include, e.g. 'lines,payment_url'."),
      },
    },
    handler(async ({ delivery_method_id, ...body }) =>
      getClient().prepareInvoiceDeliveries(delivery_method_id as string, body),
    ),
  );

  server.registerTool(
    "iteras_update_invoice_deliveries",
    {
      title: "Report invoice delivery status",
      description:
        "Report success/failure for invoice deliveries previously pulled via iteras_prepare_invoice_deliveries.",
      inputSchema: {
        delivery_method_id: z.string().describe("The delivery method / integration ID."),
        deliveries: z
          .array(
            z.object({
              id: z.string().describe("Delivery ID from the prepare response."),
              error: z.boolean().optional().describe("True if delivery failed."),
              text: z.string().optional().describe("Status description / error detail."),
              retry_seconds: z
                .array(z.number().int())
                .optional()
                .describe("Retry backoff intervals in seconds, e.g. [86400,172800]."),
            }),
          )
          .min(1),
      },
    },
    handler(async ({ delivery_method_id, deliveries }) =>
      getClient().updateInvoiceDeliveries(
        delivery_method_id as string,
        deliveries as unknown[],
      ),
    ),
  );
}
