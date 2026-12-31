#!/usr/bin/env bash
# Created: 2027-01-01
# Purpose: Check on the real engine what auto-claude/hooks/outage.ts rests on: a turn the API
#   refuses with 402 raises classic.StopFailure and a turn.complete whose reason is `error`,
#   and an answered turn raises neither. `claude plugin test` stubs both events.
# Dependencies: claude (no login: the key is fake), bun
# Test Status: run by hand; not part of scripts/ci.sh
set -uo pipefail
dir=$(mktemp -d)
trap 'kill "${server:-}" 2>/dev/null; echo "e2e-outage: output kept in $dir"' EXIT

cat > "$dir/api.ts" <<'TS'
import { writeFileSync } from 'node:fs'
const sse = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname.startsWith('/402')) return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'Your account has no available balance.' } }, { status: 402 })
    if (req.method !== 'POST' || !url.pathname.endsWith('/v1/messages')) return Response.json({}, { status: 404 })
    const usage = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', content: [], stop_reason: null, stop_sequence: null, usage }
    return new Response(
      sse('message_start', { message }) + sse('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + sse('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'ok' } }) +
        sse('content_block_stop', { index: 0 }) + sse('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage }) + sse('message_stop', {}),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  },
})
writeFileSync(`${process.argv[2]}/port`, String(server.port))
TS
mkdir -p "$dir/mod/.claude-plugin" "$dir/mod/hooks"
echo '{ "name": "outage-probe", "version": "0.0.1", "description": "logs how a turn ends" }' > "$dir/mod/.claude-plugin/plugin.json"
echo '{ "modules": ["./register.ts"] }' > "$dir/mod/hooks/hooks.json"
cat > "$dir/mod/hooks/register.ts" <<'TS'
const log: string[] = []
async function note($: any, line: string) {
  log.push(line)
  await $.fs.write(`${await $.session.cwd()}/events`, log.join('\n') + '\n')
}
export function register(on: any) {
  on('classic.StopFailure', async ($: any, e: any, next: any) => {
    await note($, `StopFailure ${e.error} | ${e.error_details ?? ''} | ${e.last_assistant_message ?? ''}`)
    return next(e)
  })
  on('classic.Stop', async ($: any, e: any, next: any) => {
    await note($, 'Stop')
    return next(e)
  })
  on('turn.complete', async ($: any, e: any, next: any) => {
    await note($, `turn.complete ${e.reason}`)
    return next(e)
  })
}
TS
bun "$dir/api.ts" "$dir" & server=$!
for _ in $(seq 50); do [ -s "$dir/port" ] && break; sleep 0.1; done
run() {
  mkdir -p "$dir/$1"
  (cd "$dir/$1" && env -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN HOME="$dir/$1" CLAUDE_CONFIG_DIR="$dir/$1/config" \
    ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$dir/port")/$1" ANTHROPIC_API_KEY=fake \
    timeout 60 claude -p --plugin-dir "$dir/mod" --model claude-sonnet-5-6 'reply with ok' < /dev/null > "$dir/$1.out" 2>&1)
}
run 402 & a=$!
run 200 & b=$!
wait "$a" "$b"
for c in 402 200; do echo "-- $c"; cat "$dir/$c/events" 2>/dev/null || tail -5 "$dir/$c.out"; done
grep -q '^StopFailure ' "$dir/402/events" && grep -qx 'turn.complete error' "$dir/402/events" && ! grep -qE 'StopFailure|error' "$dir/200/events" && grep -qx 'turn.complete answer' "$dir/200/events" || { echo FAIL; exit 1; }
echo ok
