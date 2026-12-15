#!/usr/bin/env bash
# Created: 2026-12-15
# Purpose: Start `claude plugin test auto-claude` twice, the second D seconds after the first, in one
#   checkout and in a separate copy, and print whether each run ended with its pass/fail summary.
# Dependencies: claude, perl, rsync
# Test Status: run 2026-12-15, 32 runs, none cut short
set -uo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
copy=$(mktemp -d)
out=$(mktemp -d)
rsync -a --exclude .git "$here/" "$copy/"
summary() { perl -pe 's/\e\[[0-9;]*[A-Za-z]//g' "$1" | grep -cE '^ *[0-9]+ (pass|fail)$'; }
run() { (cd "$1" && claude plugin test auto-claude > "$2" 2>&1; echo "rc=$?" >> "$2"); }
for delay in ${DELAYS:-15 30 45 60}; do
  for mode in same copy; do
    second=$here; [ "$mode" = copy ] && second=$copy
    tag="$mode-d$delay"
    run "$here" "$out/$tag-A.log" & a=$!
    sleep "$delay"
    run "$second" "$out/$tag-B.log" & b=$!
    wait "$a" "$b"
    for r in A B; do echo "$tag $r summary_lines=$(summary "$out/$tag-$r.log") $(tail -1 "$out/$tag-$r.log")"; done
  done
done
