#!/usr/bin/env bash
# Created: 2026-12-01
# Purpose: Set the linear-agent Worker's Slack secrets (SLACK_SIGNING_SECRET,
#   SLACK_ALLOWED_USERS) by typing them at hidden prompts, so they never reach
#   argv, shell history, the clipboard or a transcript. Works over SSH.
# Dependencies: wrangler (logged in), curl
# Test Status: run by hand
#
# Usage (in a real terminal, not through Claude's `!`): bash linear-agent/scripts/slack-secrets.sh
set -euo pipefail
cd "$(dirname "$0")/.."

{ : </dev/tty; } 2>/dev/null || { echo "needs a terminal (run it in your SSH session, not through Claude's !)" >&2; exit 2; }

ask() { # ask <prompt> <var>: hidden input from the terminal
  local v
  IFS= read -rs -p "$1: " v </dev/tty
  echo >&2
  printf -v "$2" '%s' "$(printf '%s' "$v" | tr -d '[:space:]')"
}

ask "Slack Signing Secret (Basic Information > App Credentials)" secret
[[ "$secret" =~ ^[0-9a-f]{32}$ ]] || { echo "that does not look like a Signing Secret (32 lowercase hex characters)" >&2; exit 1; }

ask "Allowed Slack member IDs, comma-separated (U..., profile > ... > Copy member ID)" users
[[ "$users" =~ ^[UW][A-Z0-9]{6,}(,[UW][A-Z0-9]{6,})*$ ]] || { echo "that does not look like member IDs (U012AB3CD,U...)" >&2; exit 1; }

printf '%s' "$secret" | wrangler secret put SLACK_SIGNING_SECRET
printf '%s' "$users" | wrangler secret put SLACK_ALLOWED_USERS
unset secret users

sleep 5
echo "health: $(curl -sS https://linear-agent.intrect.io/health)"
