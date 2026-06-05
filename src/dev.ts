import { serve } from "@hono/node-server";
import { createApp } from "./server.js";

const port = Number(process.env.PORT ?? 3000);
const app = createApp();

serve({ fetch: app.fetch, port }, ({ port }) => {
  console.log(`iteras-mcp listening on http://localhost:${port}`);
  console.log(`MCP endpoint: http://localhost:${port}/mcp`);
});
