#!/usr/bin/env bash
# Created: 2026-12-15
# Purpose: Run `claude plugin test <mod>` with its output in a temp file, print that output
#   without ANSI codes, and exit 1 when the run has no "N pass"/"M fail" summary, no pass,
#   or a failure.
# Dependencies: claude (Claude Code CLI), perl
# Test Status: scripts/plugin-test.test.sh
#
# `claude plugin test` (2.1.347) loses what it wrote past about 64 KB, and still exits 0, when its
# stdout is a pipe drained slower than it writes. A check that pipes it into grep under load
# then counts fewer tests than ran. A file has no such limit.
set -uo pipefail

if [ $# -ne 1 ]; then
  echo "usage: scripts/plugin-test.sh <mod dir>" >&2
  exit 2
fi

log=$(mktemp)
trap 'rm -f "$log"' EXIT
claude plugin test "$1" > "$log" 2>&1
rc=$?
perl -pe 's/\e\[[0-9;]*[A-Za-z]//g' "$log" > "$log.plain"
mv "$log.plain" "$log"
cat "$log"

passes=$(sed -n 's/^ *\([0-9][0-9]*\) pass *$/\1/p' "$log" | tail -1)
fails=$(sed -n 's/^ *\([0-9][0-9]*\) fail *$/\1/p' "$log" | tail -1)
if [ -z "$passes" ] || [ -z "$fails" ]; then
  echo "plugin-test: $1 ended without its pass/fail summary (runner exit $rc)" >&2
  exit 1
fi
if [ "$passes" -lt 1 ] || [ "$fails" -ne 0 ]; then
  echo "plugin-test: $1: $passes pass, $fails fail" >&2
  exit 1
fi
