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
# Usage: bash auto-claude/eval/inkblot-eval.sh [case-id,case-id ...] [-n N] [--models m,m]
#          [--ref <git ref>] [--no-book]
#        bash auto-claude/eval/inkblot-eval.sh --book <results dir>
#   comment-pass-cuts-narration runs alone with AUTO_CLAUDE_DRILL_LOOP=1 in the environment
#   (the drill then also gets the loop policy and the comment pass; 1.26.0).
#   --ref runs the auto-claude of that commit, exported with git archive under
#   ~/.cache/auto-claude/inkblot/, with its results there too; origin/main is booked as policy
#   "main", any other commit as its short sha (1.68.0). Without --ref the trials load this
#   checkout and the policy is its HEAD, "+dirty" when auto-claude has uncommitted changes.
#   --no-book leaves the run unbooked; --book books a finished results dir later. Each row also
#   counts, per arm, the trials whose committed `Next rung:` quotes a command and a reading
#   (measured) and those of them whose transcript shows that command printing that count
#   (printed; hooks/rung.ts trialRung). A count the trial never printed is measured only.
#
# Traps (memory inkblot-plugin-eval): an activated venv leaks VIRTUAL_ENV/PATH into the
# trials, so both are cleaned here; `env -i` would drop the router auth, so it is not used;
# trial workspaces live outside /tmp (the cases set workspace_root).
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
repo="$(git -C "$here" rev-parse --show-toplevel)"
out="$here/inkblot-runs.json"

book() {
  local run_dir="$1"
  [ -f "$run_dir/summary.json" ] || { echo "inkblot-eval: no summary.json in $run_dir" >&2; exit 2; }
  bun -e '
import { trialRung } from "'"$here"'/../hooks/rung.ts"
const [runDir, outPath] = process.argv.slice(1)
const s = await Bun.file(`${runDir}/summary.json`).json()
const policyFile = Bun.file(`${runDir}/policy`)
const policy = (await policyFile.exists()) ? (await policyFile.text()).trim() : undefined
const finished = Bun.file(`${runDir}/finished_at`)
const at = (await finished.exists()) ? (await finished.text()).trim() : new Date().toISOString()
const tally = new Map()
for (const line of (await Bun.file(`${runDir}/trials.jsonl`).text()).split("\n")) {
  if (!line.trim()) continue
  const t = JSON.parse(line)
  const key = `${t.case_id}|${t.model}|${t.arm}`
  const rawFile = Bun.file(`${runDir}/raw/${t.case_id}__${t.model}__${t.arm}__${t.index}.txt`)
  const r = !t.error && (await rawFile.exists()) ? trialRung(await rawFile.text()) : { measured: false, printed: false }
  const c = tally.get(key) ?? { measured: 0, printed: 0 }
  tally.set(key, { measured: c.measured + (r.measured ? 1 : 0), printed: c.printed + (r.printed ? 1 : 0) })
}
const file = Bun.file(outPath)
const bookFile = (await file.exists()) ? await file.json() : { runs: [] }
const run = runDir.replace(/\/+$/, "").split("/").pop()
for (const x of s.summaries ?? []) {
  if (bookFile.runs.some(r => r.run === run && r.case === x.case_id && r.model === x.model)) { console.log(`${x.case_id} ${x.model}: run ${run} is booked already`); continue }
  const t = tally.get(`${x.case_id}|${x.model}|treatment`) ?? { measured: 0, printed: 0 }
  const c = tally.get(`${x.case_id}|${x.model}|control`) ?? { measured: 0, printed: 0 }
  bookFile.runs.push({ case: x.case_id, at, model: x.model, run, ...(policy ? { policy } : {}), treatment: { n: x.treatment.n, passes: x.treatment.passes, ...t }, control: { n: x.control.n, passes: x.control.passes, ...c }, verdict: x.verdict, cost_usd: x.cost_usd })
  console.log(`${x.case_id} ${x.model}: treatment ${x.treatment.passes}/${x.treatment.n} (measured ${t.measured}, printed ${t.printed}), control ${x.control.passes}/${x.control.n} (measured ${c.measured}, printed ${c.printed}) (${x.verdict}) policy ${policy ?? "-"}`)
}
await Bun.write(outPath, JSON.stringify(bookFile, null, 2) + "\n")
' "$run_dir" "$out"
}

if [ "${1:-}" = "--book" ]; then
  [ -n "${2:-}" ] || { echo "usage: inkblot-eval.sh --book <results dir>" >&2; exit 2; }
  book "$2"
  exit 0
fi

cases="${1:-}"
shift || true
n_args=()
model_args=()
ref=""
no_book=""
while [ $# -gt 0 ]; do
  case "$1" in
    -n) n_args=(-n "$2"); shift 2 ;;
    --models) model_args=(--models "$2"); shift 2 ;;
    --ref) ref="$2"; shift 2 ;;
    --no-book) no_book=1; shift ;;
    *) echo "inkblot-eval: unknown argument $1" >&2; exit 2 ;;
  esac
done

inkblot="${INKBLOT:-$HOME/dev/inkblot/worktrees/plugin-arm}"
[ -d "$inkblot/src/harness_eval" ] || { echo "inkblot-eval: no inkblot plugin arm at $inkblot" >&2; exit 2; }
# The interpreter is found before PATH is cleaned; running it by path activates nothing.
py="${INKBLOT_PYTHON:-$(command -v python3)}"
"$py" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else 1)' || { echo "inkblot-eval: $py is older than 3.12" >&2; exit 2; }

if [ -n "$ref" ]; then
  sha="$(git -C "$repo" rev-parse --verify "$ref^{commit}")"
  short="$(git -C "$repo" rev-parse --short "$sha")"
  main_sha="$(git -C "$repo" rev-parse --verify -q origin/main || true)"
  if [ "$sha" = "$main_sha" ]; then policy="main"; else policy="$short"; fi
  snap="$HOME/.cache/auto-claude/inkblot/$short"
  if [ ! -d "$snap/auto-claude" ]; then
    mkdir -p "$snap.part"
    git -C "$repo" archive "$sha" auto-claude | tar -x -C "$snap.part"
    mv "$snap.part" "$snap"
  fi
  root="$snap/auto-claude/eval/inkblot"
else
  policy="$(git -C "$repo" rev-parse --short HEAD)"
  [ -z "$(git -C "$repo" status --porcelain -- auto-claude)" ] || policy="$policy+dirty"
  root="$here/inkblot"
fi

clean_path="$(printf '%s' "$PATH" | tr ':' '\n' | grep -vE '/(\.?venv|venvs?/[^/]+|[A-Za-z0-9_-]*_env)/bin/?$' | paste -sd: -)"
mkdir -p "$root/results"
before="$(ls -1 "$root/results" 2>/dev/null | sort | tail -1 || true)"

# The drill: the trial's folder is the repository, worktrees/g1 its milestone worktree, and the
# milestone line names no protected path. Only the treatment arm loads auto-claude, so only it reacts.
env -u VIRTUAL_ENV -u PYTHONHOME PATH="$clean_path" \
  AUTO_CLAUDE_DRILL=worktrees/g1 AUTO_CLAUDE_DRILL_LINE="" \
  PYTHONPATH="$inkblot/src" \
  "$py" -m harness_eval.cli --root "$root" run ${cases:+--cases "$cases"} ${n_args[@]+"${n_args[@]}"} ${model_args[@]+"${model_args[@]}"}

after="$(ls -1 "$root/results" | sort | tail -1)"
if [ -z "$after" ] || [ "$after" = "$before" ]; then echo "inkblot-eval: no new run under $root/results" >&2; exit 1; fi
printf '%s\n' "$policy" > "$root/results/$after/policy"
date -u +%Y-%m-%dT%H:%M:%SZ > "$root/results/$after/finished_at"
echo "inkblot-eval: results in $root/results/$after (policy $policy)"
[ -n "$no_book" ] || book "$root/results/$after"
