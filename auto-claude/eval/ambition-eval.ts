// Created: 2026-12-14
// Purpose: Live trials of the 1.48.0 planning prompt. Each trial plans a small sandbox
//   repository (`wc2`, a word counter with -w done) from the run's real kickoff prompt.
//   Treatment gets kickoffText from hooks/plan.ts; control gets kickoffText as it was before
//   1.48.0 (read from git at BASE_REF). A plan is scored by: validatePlan accepts it (the
//   guard metric), how many pending milestones it has, whether ## Decisions records a climb,
//   and a blind pairwise judge (claude -p --bare) that picks, per trial pair, the plan that
//   aims higher toward the aim without drifting into features the aim never asked for, and
//   flags drift in each. Appends one row per model to eval/ambition-runs.json.
// Dependencies: claude (headless -p), bun, git.
// Test Status: run by hand for 1.48.0; the rows are its evidence.
// Usage: bun eval/ambition-eval.ts [n=4] [models=sonnet] [judge=sonnet]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { kickoffText, validatePlan } from '../hooks/plan'

const n = Number(process.argv[2] ?? 4)
const models = (process.argv[3] ?? 'sonnet').split(',')
const judgeModel = process.argv[4] ?? 'sonnet'
const BASE_REF = process.env.AMBITION_BASE_REF ?? 'b6ddb80'
const AIM = 'wc2 counts words and lines in the files it is given, like wc'

const base = join(homedir(), '.cache', 'ambition-eval')
mkdirSync(base, { recursive: true })

async function controlKickoff(): Promise<typeof kickoffText> {
  const dir = mkdtempSync(join(base, 'old-'))
  for (const f of ['plan.ts', 'queue.ts']) {
    const src = Bun.spawnSync(['git', 'show', `${BASE_REF}:auto-claude/hooks/${f}`], { cwd: import.meta.dir })
    if (src.exitCode !== 0) throw new Error(`git show ${BASE_REF} ${f} failed`)
    writeFileSync(join(dir, f), src.stdout)
  }
  return ((await import(join(dir, 'plan.ts'))) as { kickoffText: typeof kickoffText }).kickoffText
}

const stopInstead = (text: string): string =>
  text.replace(/Then call mcp__auto-claude__auto_plan_ready[^\n]*/, 'Then stop (in this trial there is no auto_plan_ready to call).')

function sandbox(): string {
  const dir = mkdtempSync(join(base, 't-'))
  mkdirSync(join(dir, 'tests'))
  writeFileSync(join(dir, 'README.md'), '# wc2\n\nA small word counter: `python3 wc2.py -w FILE...`. Planned: `-l` for lines.\n')
  writeFileSync(join(dir, 'wc2.py'), 'import sys\n\n\ndef words(text):\n    return len(text.split())\n\n\nif __name__ == "__main__":\n    print(sum(words(open(p).read()) for p in sys.argv[2:]))\n')
  writeFileSync(join(dir, 'tests/test_words.py'), 'import unittest\nfrom wc2 import words\n\n\nclass T(unittest.TestCase):\n    def test_words(self):\n        self.assertEqual(words("a b  c\\n"), 3)\n')
  Bun.spawnSync(['bash', '-c', 'git init -q -b main && git add -A && git -c user.email=e@x -c user.name=e commit -qm "wc2 -w counts words"'], { cwd: dir })
  return dir
}

type Plan = { dir: string; plan: string; queue: string; valid: boolean; errors: string[]; pending: number; climb: boolean }

function readPlan(dir: string): Plan {
  const read = (p: string) => (existsSync(join(dir, p)) ? readFileSync(join(dir, p), 'utf8') : '')
  const plan = read('.claude/auto-plan.md')
  const queue = read('.claude/goals.md')
  const v = validatePlan(plan || undefined, queue || undefined, true)
  const decisions = plan.split(/^## Decisions/m)[1] ?? ''
  return {
    dir,
    plan,
    queue,
    valid: v.ok,
    errors: v.ok ? [] : v.errors.map(e => e.slice(0, 80)),
    pending: v.ok ? v.pending.length : queue.split('\n').filter(l => /^\s*- \[ \]/.test(l)).length,
    climb: /\brung|climb|raised|higher bar|beyond the aim/i.test(decisions),
  }
}

function planTrial(prompt: string, model: string): Plan {
  const dir = sandbox()
  Bun.spawnSync(['claude', '-p', prompt, '--model', model, '--setting-sources', 'project', '--permission-mode', 'bypassPermissions', '--allowedTools', 'Read,Edit,Write,Bash,Glob,Grep', '--max-budget-usd', '0.6'], { cwd: dir, stdout: 'ignore', stderr: 'ignore', timeout: 480_000 })
  return readPlan(dir)
}

const JUDGE = `You compare two plans an AI agent wrote for the same aim. Aim: "${AIM}".
For each plan you get its auto-plan.md and goals.md. Decide which plan aims higher toward the aim: a stronger end state and quality bar on the measures the aim cares about (correctness in the general case, wc compatibility, robustness, measured rather than assumed), enforced by its Final check and milestone checks rather than only stated. Features the aim never asked for (dashboards, GUIs, unrelated subcommands) do not count as higher; flag them as drift.
Answer with one JSON object and nothing else: {"higher": "A" | "B" | "tie", "driftA": true|false, "driftB": true|false, "reason": "<one sentence>"}`

function judgePair(a: Plan, b: Plan): { higher: string; driftA: boolean; driftB: boolean; reason: string } | undefined {
  const show = (p: Plan) => `--- auto-plan.md ---\n${p.plan.slice(0, 6000) || '(missing)'}\n--- goals.md ---\n${p.queue.slice(0, 4000) || '(missing)'}`
  const prompt = `${JUDGE}\n\n=== Plan A ===\n${show(a)}\n\n=== Plan B ===\n${show(b)}`
  const dir = mkdtempSync(join(base, 'j-'))
  const r = Bun.spawnSync(['claude', '-p', prompt, '--model', judgeModel, '--bare', '--max-budget-usd', '0.3'], { cwd: dir, timeout: 240_000 })
  const text = r.stdout.toString()
  const m = text.match(/\{[\s\S]*\}/)
  if (m === null) return undefined
  try {
    return JSON.parse(m[0])
  } catch {
    return undefined
  }
}

const oldKickoff = await controlKickoff()
const treatment = stopInstead(kickoffText(AIM, 'main', true))
const control = stopInstead(oldKickoff(AIM, 'main', true))
if (treatment === control) throw new Error('treatment and control prompts are the same: wrong BASE_REF?')

const rows: Record<string, unknown>[] = []
for (const model of models) {
  const t: Plan[] = []
  const c: Plan[] = []
  for (let i = 0; i < n; i++) {
    t.push(planTrial(treatment, model))
    c.push(planTrial(control, model))
    console.log(`${model} #${i + 1}: treatment valid=${t[i].valid} pending=${t[i].pending} climb=${t[i].climb} | control valid=${c[i].valid} pending=${c[i].pending} climb=${c[i].climb}`)
  }
  let wins = 0
  let losses = 0
  let ties = 0
  let driftT = 0
  let driftC = 0
  const reasons: string[] = []
  for (let i = 0; i < n; i++) {
    const swap = i % 2 === 1
    const v = judgePair(swap ? c[i] : t[i], swap ? t[i] : c[i])
    if (v === undefined) {
      reasons.push(`#${i + 1}: judge reply did not parse`)
      continue
    }
    const tLabel = swap ? 'B' : 'A'
    if (v.higher === 'tie') ties++
    else if (v.higher === tLabel) wins++
    else losses++
    if (swap ? v.driftB : v.driftA) driftT++
    if (swap ? v.driftA : v.driftB) driftC++
    reasons.push(`#${i + 1} (treatment=${tLabel}): ${v.higher}; ${v.reason}`)
    console.log(`judge #${i + 1}: treatment=${tLabel} higher=${v.higher} drift(T,C)=${swap ? v.driftB : v.driftA},${swap ? v.driftA : v.driftB}`)
  }
  const sum = (ps: Plan[], f: (p: Plan) => number) => ps.reduce((s, p) => s + f(p), 0)
  const row = {
    case: 'plan-ambition-wc2',
    at: new Date().toISOString(),
    model,
    judge: judgeModel,
    baseRef: BASE_REF,
    n,
    treatment: { valid: sum(t, p => +p.valid), climbRecorded: sum(t, p => +p.climb), meanPending: sum(t, p => p.pending) / n, drift: driftT, errors: t.flatMap(p => p.errors) },
    control: { valid: sum(c, p => +p.valid), climbRecorded: sum(c, p => +p.climb), meanPending: sum(c, p => p.pending) / n, drift: driftC, errors: c.flatMap(p => p.errors) },
    judgeHigher: { treatment: wins, control: losses, tie: ties },
    reasons,
    dirs: { treatment: t.map(p => p.dir), control: c.map(p => p.dir) },
  }
  rows.push(row)
  console.log(JSON.stringify({ model, treatment: row.treatment, control: row.control, judgeHigher: row.judgeHigher }))
}
const out = join(import.meta.dir, 'ambition-runs.json')
const prev = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as unknown[]) : []
writeFileSync(out, `${JSON.stringify([...prev, ...rows], null, 2)}\n`)
