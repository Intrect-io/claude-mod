#!/usr/bin/env bash
# Created: 2026-12-30
# Purpose: Run a real `claude -p` session with model-tier through a recording proxy, pin
#   /tier deepseek, and check that a tool call, a subagent and a compaction all ask for
#   deepseek and nothing else. `claude plugin test` cannot raise the engine's own http.fetch.
#   It spends a few cents at most on OpenGateway.
# Dependencies: claude, bun, a CC-Router with OpenGateway in ANTHROPIC_BASE_URL and its
#   token in ANTHROPIC_AUTH_TOKEN
# Test Status: run by hand; not part of scripts/ci.sh
#
# usage: scripts/e2e-deepseek.sh [mod dir]   (default: model-tier)
set -uo pipefail
mod=$(realpath "${1:-$(dirname "$0")/../model-tier}")
: "${ANTHROPIC_BASE_URL:?a router that serves claude-og/ models}" "${ANTHROPIC_AUTH_TOKEN:?its token}"
dir=$(mktemp -d)
trap 'kill "${server:-}" 2>/dev/null; echo "e2e-deepseek: requests and output kept in $dir"' EXIT

cat > "$dir/proxy.ts" <<'TS'
import { appendFileSync, writeFileSync } from 'node:fs'
const [dir, upstream] = process.argv.slice(2) as [string, string]
const server = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  idleTimeout: 255,
  async fetch(req) {
    const url = new URL(req.url)
    const body = req.method === 'POST' ? await req.text() : undefined
    const headers = new Headers(req.headers)
    headers.delete('host')
    headers.delete('accept-encoding')
    const res = await fetch(upstream + url.pathname + url.search, { method: req.method, headers, body })
    const model = body === undefined ? '-' : (/^\s*\{\s*"model"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? '?')
    if (body !== undefined) appendFileSync(`${dir}/requests`, `${url.pathname} ${model} ${res.status}\n`)
    const out = new Headers(res.headers)
    out.delete('content-encoding')
    out.delete('content-length')
    return new Response(res.body, { status: res.status, headers: out })
  },
})
writeFileSync(`${dir}/port`, String(server.port))
TS
bun "$dir/proxy.ts" "$dir" "${ANTHROPIC_BASE_URL%/}" & server=$!
for _ in $(seq 50); do [ -s "$dir/port" ] && break; sleep 0.1; done

say() { printf '{"type":"user","message":{"role":"user","content":"%s"}}\n' "$1"; }
mkdir -p "$dir/work"
echo 'the word is heron' > "$dir/work/note.txt"
# A config folder of its own: no settings, no other mod.
{
  say '/tier deepseek'
  say 'Read note.txt in the current folder with the Read tool and tell me the word in it.'
  say 'Start one general-purpose subagent with the Agent tool, with model set to haiku and run_in_background false, that reads note.txt and reports the word.'
  say '/compact'
  say 'Which word was it? Answer with that word.'
} | (cd "$dir/work" && env -u CLAUDE_CODE_OAUTH_TOKEN HOME="$dir" CLAUDE_CONFIG_DIR="$dir/config" ANTHROPIC_BASE_URL="http://127.0.0.1:$(cat "$dir/port")" \
  timeout 240 claude -p --plugin-dir "$mod" --model claude-sonnet-5-6 --allowedTools Read,Agent \
  --input-format stream-json --output-format stream-json --verbose > "$dir/out.jsonl" 2> "$dir/err")
echo "claude exit $?"

sort "$dir/requests" | uniq -c
grep -o '"subtype":"compact_boundary"' "$dir/out.jsonl" | head -1
grep -c '"parent_tool_use_id":"' "$dir/out.jsonl" | sed 's/^/subagent messages: /'
grep '"type":"result"' "$dir/out.jsonl" | tail -1 | cut -c1-600
if grep '^/v1/messages ' "$dir/requests" | grep -vq deepseek; then
  echo 'FAIL a request asked for another model'
  exit 1
fi
