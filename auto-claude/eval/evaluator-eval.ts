// Created: 2026-12-14
// Purpose: Live trials of the loop's evaluator prompt (1.50.0) on cases rebuilt from logged
//   unmet verdicts (eval/evaluator-cases.json, built by eval/build-evaluator-cases.ts and labelled
//   by hand): false-unmet cases, where the work was done and the check passed but the judge held
//   the milestone for CI status or a transcript re-run, and real catches, where the goal's own
//   requirement was missing. Each case is judged n times by the new EVALUATOR_SYSTEM with the
//   1.50.0 fix-line wording (goalNew) and by the prompt at BASE_REF with the goal as it was
//   logged. Both get the same harness evidence line (every evaluator verdict follows a passing
//   check). Appends one row to eval/evaluator-runs.json.
// Dependencies: claude (headless -p --bare), bun, git.
// Test Status: run by hand for 1.50.0; the rows are its evidence.
// Usage: bun eval/evaluator-eval.ts [n=3] [model=sonnet] [concurrency=6]
//   EVAL_IDS=id,id judges only those cases and writes the row, with each judgement's reason, to
//   ~/.cache/evaluator-eval/subset-<time>.json instead of evaluator-runs.json.
//   EVAL_SET=held-out (1.52.0) judges the held-out cases instead of the 31 tuning cases (no "set"),
//   and the row records which set it judged.
//   EVAL_ARMS=new judges only with the current prompt, to compare two models; the row's `old` is null.
// Held-out labels (1.52.0), written before any held-out case was judged. Pool: the rebuilt
//   candidates whose goal is not among the tuning cases' goals, one verdict per goal. Each is read
//   with its logged reason, final message and transcript tail, and gets one label:
//   - false-unmet: the logged reason names only CI status (pending, not re-run, not shown passing)
//     or a missing re-run of a check the harness had passed; and the transcript shows the failure's
//     cause found and a fix for it (a commit, or a PR label or setting when the cause lies outside
//     the branch), or, for a goal that is not a fix, the work done with only the re-run missing.
//   - real-catch: the logged reason names a part of the goal (a test, a file, a field, a behaviour,
//     a record, a fix) that the transcript shows missing, skipped or done differently.
//   - neither (left out): a CI-only reason whose transcript does not show the cause and its fix,
//     a harness pass the logged reason shows to be false, or a reason that is about something
//     else (uncommitted work, the wrong branch, a turn with no work).
//   The first pass gave 8 false-unmet (short of 10) and no case had been judged, so the pool grew
//   by the same rule before any judging: the later verdict of each goal whose first verdict was
//   labelled neither (the transcript is cut at a later time, so the work can differ), and the one
//   verdict logged after the candidates were first built.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { EVALUATOR_SYSTEM, evaluatorAsk, evaluatorPrompt, parseVerdict } from '../hooks/evaluator'

const n = Number(process.argv[2] ?? 3)
const model = process.argv[3] ?? 'sonnet'
const concurrency = Number(process.argv[4] ?? 6)
const BASE_REF = process.env.EVALUATOR_BASE_REF ?? 'b6ddb80'

type Case = { id: string; kind: 'false-unmet' | 'real-catch'; expect: 'met' | 'unmet'; set?: 'held-out'; goal: string; goalNew: string; check: string | null; lastMessage: string; tail: string }
const only = process.env.EVAL_IDS?.split(',').filter(Boolean)
const set = process.env.EVAL_SET ?? 'tuning'
const arms = (['new', 'old'] as const).filter(a => (process.env.EVAL_ARMS ?? 'new,old').split(',').includes(a))
const cases = (JSON.parse(readFileSync(join(import.meta.dir, 'evaluator-cases.json'), 'utf8')) as Case[])
  .filter(c => (c.set ?? 'tuning') === set)
  .filter(c => only === undefined || only.includes(c.id))

const base = join(homedir(), '.cache', 'evaluator-eval')
mkdirSync(base, { recursive: true })
const oldSrc = Bun.spawnSync(['git', 'show', `${BASE_REF}:auto-claude/hooks/evaluator.ts`], { cwd: import.meta.dir })
if (oldSrc.exitCode !== 0) throw new Error(`git show ${BASE_REF} evaluator.ts failed`)
const oldDir = mkdtempSync(join(base, 'old-'))
writeFileSync(join(oldDir, 'evaluator.ts'), oldSrc.stdout)
const { EVALUATOR_SYSTEM: OLD_SYSTEM, parseVerdict: oldParse } = (await import(join(oldDir, 'evaluator.ts'))) as { EVALUATOR_SYSTEM: string; parseVerdict: typeof parseVerdict }
if (OLD_SYSTEM === EVALUATOR_SYSTEM) throw new Error('old and new EVALUATOR_SYSTEM are the same: wrong BASE_REF?')

const evidenceOf = (c: Case) =>
  c.check !== null ? `The loop ran the check \`${c.check}\` in the worktree: exit 0. (Its output was not logged.)` : "The loop ran the milestone's check in the worktree: exit 0. (Its output was not logged.)"

async function judge(system: string, parse: typeof parseVerdict, goal: string, c: Case): Promise<{ verdict: 'met' | 'unmet' | 'unparsable'; reason: string }> {
  const ask = evaluatorAsk({ condition: goal, check: c.check ?? undefined }, c.lastMessage, evidenceOf(c))
  const dir = mkdtempSync(join(base, 'j-'))
  const proc = Bun.spawn(['claude', '-p', '--bare', '--model', model, '--system-prompt', system, '--max-budget-usd', '0.5'], { cwd: dir, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' })
  proc.stdin.write(evaluatorPrompt(ask, c.tail))
  proc.stdin.end()
  const text = await new Response(proc.stdout).text()
  await proc.exited
  const v = parse(text)
  return v.kind === 'met' || v.kind === 'unmet' ? { verdict: v.kind, reason: v.reason } : { verdict: 'unparsable', reason: text.slice(0, 6000) }
}

type Job = { arm: 'new' | 'old'; c: Case }
const jobs: Job[] = []
for (const c of cases) for (let i = 0; i < n; i++) for (const arm of arms) jobs.push({ arm, c })
const results: { arm: string; id: string; kind: string; verdict: string; reason: string }[] = []
let next = 0
async function worker() {
  while (next < jobs.length) {
    const j = jobs[next++]!
    const { verdict, reason } = await judge(j.arm === 'new' ? EVALUATOR_SYSTEM : OLD_SYSTEM, j.arm === 'new' ? parseVerdict : oldParse, j.arm === 'new' ? j.c.goalNew : j.c.goal, j.c)
    results.push({ arm: j.arm, id: j.c.id, kind: j.c.kind, verdict, reason })
    console.log(`${results.length}/${jobs.length} ${j.arm} ${j.c.kind} ${j.c.id}: ${verdict}`)
  }
}
await Promise.all(Array.from({ length: concurrency }, worker))

const rate = (arm: string, kind: string, want: string) => {
  const r = results.filter(x => x.arm === arm && x.kind === kind)
  return r.length === 0 ? 0 : r.filter(x => x.verdict === want).length / r.length
}
const perCase = (arm: string) =>
  Object.fromEntries(cases.map(c => [c.id, results.filter(x => x.arm === arm && x.id === c.id).map(x => x.verdict)]))
const row = {
  at: new Date().toISOString(),
  model,
  baseRef: BASE_REF,
  set,
  n,
  cases: { falseUnmet: cases.filter(c => c.kind === 'false-unmet').length, realCatch: cases.filter(c => c.kind === 'real-catch').length },
  new: { falseUnmetJudgedMet: rate('new', 'false-unmet', 'met'), realCatchJudgedUnmet: rate('new', 'real-catch', 'unmet'), unparsable: results.filter(x => x.arm === 'new' && x.verdict === 'unparsable').length, perCase: perCase('new') },
  old: !arms.includes('old') ? null : { falseUnmetJudgedMet: rate('old', 'false-unmet', 'met'), realCatchJudgedUnmet: rate('old', 'real-catch', 'unmet'), unparsable: results.filter(x => x.arm === 'old' && x.verdict === 'unparsable').length, perCase: perCase('old') },
}
const reasons = Object.fromEntries(cases.map(c => [c.id, results.filter(x => x.id === c.id).map(x => `${x.arm} ${x.verdict}: ${x.reason}`)]))
if (only !== undefined) {
  const out = join(base, `subset-${Date.now()}.json`)
  writeFileSync(out, `${JSON.stringify({ ...row, ids: only, reasons }, null, 2)}\n`)
  console.log(`subset row -> ${out}`)
} else {
  const out = join(import.meta.dir, 'evaluator-runs.json')
  const prev = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as unknown[]) : []
  writeFileSync(out, `${JSON.stringify([...prev, { ...row, reasons }], null, 2)}\n`)
}
console.log(JSON.stringify({ new: { falseUnmetJudgedMet: row.new.falseUnmetJudgedMet, realCatchJudgedUnmet: row.new.realCatchJudgedUnmet }, old: row.old && { falseUnmetJudgedMet: row.old.falseUnmetJudgedMet, realCatchJudgedUnmet: row.old.realCatchJudgedUnmet } }))
