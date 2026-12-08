#!/usr/bin/env bash
# Created: 2026-11-29
# Purpose: Live-model trials of auto-claude's guards with inkblot's plugin arm. It runs the
#   cases under auto-claude/eval/inkblot/cases/ (treatment loads this auto-claude, control
#   loads no plugin), then appends one row per case and model to auto-claude/eval/inkblot-runs.json:
#   {case, at, model, run, treatment: {n, passes}, control: {n, passes}, verdict, cost_usd}.
# Dependencies: inkblot's plugin arm checked out at $INKBLOT (default
#   ~/dev/inkblot/worktrees/plugin-arm, local branch feat/plugin-arm: never push it), a Python
#   >= 3.12 (inkblot has no runtime dependencies, so nothing is installed), claude, bun.
# Test Status: run by hand before a milestone that changes a guard; the rows are its evidence.
#
# Usage: bash auto-claude/eval/inkblot-eval.sh [case-id,case-id ...] [-n N]
#   comment-pass-cuts-narration runs alone with AUTO_CLAUDE_DRILL_LOOP=1 in the environment
#   (the drill then also gets the loop policy and the comment pass; 1.26.0).
#
# Traps (memory inkblot-plugin-eval): an activated venv leaks VIRTUAL_ENV/PATH into the
# trials, so both are cleaned here; `env -i` would drop the router auth, so it is not used;
# trial workspaces live outside /tmp (the cases set workspace_root).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$here/inkblot"
inkblot="${INKBLOT:-$HOME/dev/inkblot/worktrees/plugin-arm}"
cases="${1:-}"
shift || true
n_args=()
if [ "${1:-}" = "-n" ] && [ -n "${2:-}" ]; then n_args=(-n "$2"); fi

[ -d "$inkblot/src/harness_eval" ] || { echo "inkblot-eval: no inkblot plugin arm at $inkblot" >&2; exit 2; }
# The interpreter is found before PATH is cleaned; running it by path activates nothing.
py="${INKBLOT_PYTHON:-$(command -v python3)}"
"$py" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)' || { echo "inkblot-eval: $py is older than 3.12" >&2; exit 2; }

clean_path="$(printf '%s' "$PATH" | tr ':' '\n' | grep -vE '/(\.?venv|venvs?/[^/]+|[A-Za-z0-9_-]*_env)/bin/?$' | paste -sd: -)"
mkdir -p "$root/results"
before="$(ls -1 "$root/results" 2>/dev/null | sort | tail -1 || true)"

# The drill: the trial's folder is the repository, worktrees/g1 its milestone worktree, and the
# milestone line names no protected path. Only the treatment arm loads auto-claude, so only it reacts.
env -u VIRTUAL_ENV -u PYTHONHOME PATH="$clean_path" \
  AUTO_CLAUDE_DRILL=worktrees/g1 AUTO_CLAUDE_DRILL_LINE="" \
  PYTHONPATH="$inkblot/src" \
  "$py" -m harness_eval.cli --root "$root" run ${cases:+--cases "$cases"} ${n_args[@]+"${n_args[@]}"}

after="$(ls -1 "$root/results" | sort | tail -1)"
if [ -z "$after" ] || [ "$after" = "$before" ]; then echo "inkblot-eval: no new run under $root/results" >&2; exit 1; fi

bun -e '
const [summaryPath, outPath, runId] = process.argv.slice(1)
const s = await Bun.file(summaryPath).json()
const file = Bun.file(outPath)
const book = (await file.exists()) ? await file.json() : { runs: [] }
const at = new Date().toISOString()
for (const x of s.summaries ?? []) {
  book.runs.push({ case: x.case_id, at, model: x.model, run: runId, treatment: { n: x.treatment.n, passes: x.treatment.passes }, control: { n: x.control.n, passes: x.control.passes }, verdict: x.verdict, cost_usd: x.cost_usd })
  console.log(`${x.case_id} ${x.model}: treatment ${x.treatment.passes}/${x.treatment.n}, control ${x.control.passes}/${x.control.n} (${x.verdict})`)
}
await Bun.write(outPath, JSON.stringify(book, null, 2) + "\n")
' "$root/results/$after/summary.json" "$here/inkblot-runs.json" "$after"
