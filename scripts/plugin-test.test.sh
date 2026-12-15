#!/usr/bin/env bash
# Created: 2026-12-15
# Purpose: Prove scripts/plugin-test.sh keeps a large `claude plugin test` run whole when its
#   reader is slow: a throwaway mod with 3000 tests (over 100 KB of output) is read through a
#   reader throttled to 512 bytes per 5 ms. Also reports, without failing, whether the bare
#   runner through the same reader lost its summary.
# Dependencies: claude (Claude Code CLI), perl
# Test Status: run 2026-12-15
set -uo pipefail

here=$(cd "$(dirname "$0")" && pwd)
mod=$(mktemp -d)
trap 'rm -rf "$mod"' EXIT
n=3000

mkdir -p "$mod/.claude-plugin" "$mod/hooks"
printf '{\n  "name": "plugin-test-probe",\n  "version": "0.0.0",\n  "description": "Throwaway mod for scripts/plugin-test.test.sh"\n}\n' > "$mod/.claude-plugin/plugin.json"
printf '{ "modules": ["./register.ts"] }\n' > "$mod/hooks/hooks.json"
printf "import type { Register } from 'claude-code'\n\nexport const register: Register = () => {}\n" > "$mod/hooks/register.ts"
cat > "$mod/hooks/many.test.ts" <<EOF
import { describe, expect, test } from 'claude-code/testing'

describe('many', () => {
  for (let i = 0; i < $n; i++) {
    test(\`case \${i} of a large run\`, () => { expect(i).toBeGreaterThan(-1) })
  }
})
EOF

slow() { perl -e '$|=1; while (sysread(STDIN, $b, 512)) { select(undef, undef, undef, 0.005); print $b }'; }
plain() { perl -pe 's/\e\[[0-9;]*[A-Za-z]//g'; }

out=$(bash "$here/plugin-test.sh" "$mod" 2>&1 | slow)
bytes=${#out}
passes=$(printf '%s\n' "$out" | grep -c '^(pass) many > case ')
summary=$(printf '%s\n' "$out" | grep -cE "^ *$n pass *\$")

bare=$(claude plugin test "$mod" 2>&1 | slow | plain)
bare_summary=$(printf '%s\n' "$bare" | grep -cE '^ *[0-9]+ pass *$')
if [ "$bare_summary" -eq 0 ]; then
  echo "plugin-test.test: the bare runner through the slow reader lost its summary (${#bare} bytes arrived): the hazard is live"
else
  echo "plugin-test.test: the bare runner through the slow reader kept its summary this time"
fi

if [ "$bytes" -lt 100000 ] || [ "$passes" -ne "$n" ] || [ "$summary" -ne 1 ]; then
  echo "plugin-test.test: FAILED: through scripts/plugin-test.sh $bytes bytes, $passes of $n pass lines, summary lines $summary" >&2
  exit 1
fi
echo "plugin-test.test: scripts/plugin-test.sh kept the run whole: $bytes bytes, $passes of $n pass lines, summary present"

printf "import { expect, test } from 'claude-code/testing'\n\ntest('fails', () => { expect(1).toBe(2) })\n" > "$mod/hooks/many.test.ts"
if bash "$here/plugin-test.sh" "$mod" > /dev/null 2>&1; then
  echo "plugin-test.test: FAILED: scripts/plugin-test.sh exited 0 on a run with a failing test" >&2
  exit 1
fi
echo "plugin-test.test: scripts/plugin-test.sh exits 1 on a failing test"
