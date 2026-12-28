#!/usr/bin/env bash
# Created: 2026-12-28
# Purpose: Run a real `claude -p` with model-tier against a fake Messages API that refuses
#   fable and mythos for quota (429, Retry-After: 4409), and check that the session answers
#   on opus instead of waiting. `claude plugin test` cannot raise the engine's own
#   http.fetch, so only this covers that hook and the turn.step after it.
# Dependencies: claude (no login: the key is fake), bun
# Test Status: run by hand; not part of scripts/ci.sh
#
# usage: scripts/e2e-demote.sh [mod dir]   (default: model-tier)
set -uo pipefail
mod=$(realpath "${1:-$(dirname "$0")/../model-tier}")
dir=$(mktemp -d)
trap 'kill "${server:-}" 2>/dev/null; echo "e2e-demote: requests and output kept in $dir"' EXIT

cat > "$dir/api.ts" <<'TS'
import { appendFileSync, writeFileSync } from 'node:fs'
const dir = process.argv[2]!
const sse = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    if (req.method !== 'POST' || url.pathname !== '/v1/messages') return Response.json({}, { status: 404 })
    const body = (await req.json()) as { model: string; messages: { content: unknown }[]; stream?: boolean }
    const session = req.headers.get('x-claude-code-session-id') ?? '-'
    const refused = /fable|mythos/.test(body.model)
    appendFileSync(`${dir}/requests`, `${session} ${body.model} ${refused ? 429 : 200}\n`)
    if (refused) return Response.json({ type: 'error', error: { type: 'rate_limit_error', message: 'No configured account is currently available' } }, { status: 429, headers: { 'retry-after': '4409', 'x-should-retry': 'true' } })
    const usage = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    // The first answer calls a tool, so that the turn makes a second request.
    const again = JSON.stringify(body.messages).includes('tool_result')
    const block = again ? { type: 'text', text: '' } : { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} }
    const delta = again ? { type: 'text_delta', text: `answered by ${body.model}` } : { type: 'input_json_delta', partial_json: JSON.stringify({ file_path: `${dir}/api.ts` }) }
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage }
    return new Response(
      sse('message_start', { message }) + sse('content_block_start', { index: 0, content_block: block }) + sse('content_block_delta', { index: 0, delta }) +
        sse('content_block_stop', { index: 0 }) + sse('message_delta', { delta: { stop_reason: again ? 'end_turn' : 'tool_use', stop_sequence: null }, usage }) + sse('message_stop', {}),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  },
})
writeFileSync(`${dir}/port`, String(server.port))
TS
bun "$dir/api.ts" "$dir" & server=$!
for _ in $(seq 50); do [ -s "$dir/port" ] && break; sleep 0.1; done

# A config folder of its own: no login, no settings, no other mod.
run() {
  mkdir -p "$dir/$1"
  (cd "$dir/$1" && env -u ANTHROPIC_AUTH_TOKEN -u CLAUDE_CODE_OAUTH_TOKEN HOME="$dir/$1" CLAUDE_CONFIG_DIR="$dir/$1/config" \
    ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$dir/port")" ANTHROPIC_API_KEY=fake CLAUDE_CODE_RETRY_WATCHDOG=1 \
    timeout 30 claude -p --plugin-dir "$mod" --model "$1" 'reply with ok' < /dev/null > "$dir/$1.out" 2>&1)
}
run claude-fable-5-2 & a=$!
run claude-mythos-5-2 & b=$!
wait "$a" "$b"

failed=0
for model in claude-fable-5-2 claude-mythos-5-2; do
  if grep -q 'answered by claude-opus' "$dir/$model.out"; then
    echo "ok   $model: $(tail -1 "$dir/$model.out")"
  else
    echo "FAIL $model: $(tail -3 "$dir/$model.out")"
    failed=1
  fi
done
sort -s -k1,1 "$dir/requests"
exit "$failed"
