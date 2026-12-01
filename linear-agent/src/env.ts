// Bindings and secrets the Worker reads (wrangler.toml and `wrangler secret put`).
export interface Env {
  DB: D1Database
  TOKENS: KVNamespace
  LINEAR_CLIENT_ID: string
  LINEAR_CLIENT_SECRET: string
  LINEAR_WEBHOOK_SECRET: string
  SESSION_TOKEN: string
  // Slack interactivity (0.3.0); POST /slack/interact answers 503 unless both are set.
  SLACK_SIGNING_SECRET?: string
  // Comma-separated Slack user ids allowed to decide waits.
  SLACK_ALLOWED_USERS?: string
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
