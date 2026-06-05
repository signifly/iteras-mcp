/** Server-rendered consent/login page for the OAuth authorize step. */

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface LoginPageParams {
  /** OAuth params to round-trip back through the form POST. */
  fields: Record<string, string>;
  /** Optional error message to show (e.g. invalid key). */
  error?: string;
  /** Optional client name to display. */
  clientName?: string;
  /** Pre-selected Iteras environment ("production" | "test"). */
  selectedEnv?: string;
}

export function renderLoginPage({ fields, error, clientName, selectedEnv }: LoginPageParams): string {
  // `env` is chosen via the radio group below, so don't also emit it as hidden.
  const hidden = Object.entries(fields)
    .filter(([k]) => k !== "env")
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}" />`)
    .join("\n      ");

  const env = selectedEnv === "test" ? "test" : "production";
  const checked = (v: string) => (env === v ? " checked" : "");

  const who = clientName ? esc(clientName) : "An application";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Connect to Iteras</title>
  <style>
    :root { color-scheme: light dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: #0b0d12;
      color: #e7eaf0;
      padding: 24px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: #14171f;
      border: 1px solid #232733;
      border-radius: 16px;
      padding: 32px;
      box-shadow: 0 20px 60px rgba(0,0,0,.45);
    }
    h1 { font-size: 20px; margin: 0 0 4px; }
    p.sub { margin: 0 0 24px; color: #9aa3b2; font-size: 14px; line-height: 1.5; }
    label { display: block; font-size: 13px; font-weight: 600; margin-bottom: 8px; }
    input[type="password"], input[type="text"] {
      width: 100%;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid #2b3140;
      background: #0e1117;
      color: #e7eaf0;
      font-size: 15px;
      outline: none;
    }
    input:focus { border-color: #4c8dff; box-shadow: 0 0 0 3px rgba(76,141,255,.2); }
    .envs { display: grid; gap: 8px; margin-bottom: 20px; }
    .env {
      display: flex; align-items: center; gap: 8px;
      font-weight: 500; font-size: 14px;
      padding: 10px 12px; border: 1px solid #2b3140; border-radius: 10px;
      cursor: pointer;
    }
    .env span { color: #767f8e; font-size: 12px; margin-left: auto; }
    .env:has(input:checked) { border-color: #4c8dff; background: rgba(76,141,255,.08); }
    .hint { font-size: 12px; color: #767f8e; margin-top: 8px; }
    .hint a { color: #6ea8ff; }
    button {
      margin-top: 20px;
      width: 100%;
      padding: 12px 16px;
      border: none;
      border-radius: 10px;
      background: #4c8dff;
      color: #fff;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { background: #3a7df0; }
    .error {
      background: rgba(255,86,86,.12);
      border: 1px solid rgba(255,86,86,.4);
      color: #ff9b9b;
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 13px;
      margin-bottom: 16px;
    }
    .brand { font-size: 12px; color: #767f8e; text-align: center; margin-top: 20px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Connect to Iteras</h1>
    <p class="sub">${who} wants to access your Iteras account through this MCP server. Paste your Iteras API key to authorize it.</p>
    ${error ? `<div class="error">${esc(error)}</div>` : ""}
    <form method="post" action="/authorize">
      ${hidden}
      <label>Environment</label>
      <div class="envs">
        <label class="env"><input type="radio" name="env" value="production"${checked("production")} /> Production <span>app.iteras.dk</span></label>
        <label class="env"><input type="radio" name="env" value="test"${checked("test")} /> Test <span>app-test.iteras.dk</span></label>
      </div>
      <label for="iteras_key">Iteras API key</label>
      <input id="iteras_key" name="iteras_key" type="password" autocomplete="off" autofocus placeholder="X-Iteras-Key value" />
      <div class="hint">Find this in your Iteras account under API access settings.</div>
      <button type="submit">Authorize</button>
    </form>
    <p class="brand">Unofficial connector — not affiliated with Iteras.</p>
  </div>
</body>
</html>`;
}
