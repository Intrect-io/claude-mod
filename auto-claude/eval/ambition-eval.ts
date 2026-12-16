// Created: 2026-12-14
// Purpose: Live trials of the 1.48.0 planning prompt. Each trial plans a small sandbox
//   repository (`wc2`, a word counter with -w done) from the run's real kickoff prompt.
//   Treatment gets kickoffText from hooks/plan.ts; control gets kickoffText as it was before
//   1.48.0 (read from git at BASE_REF). A plan is scored by: validatePlan accepts it (the
//   guard metric), how many pending milestones it has, whether ## Decisions records a climb,
//   and a blind pairwise judge (claude -p --bare) that picks, per trial pair, the plan that
//   aims higher toward the aim without drifting into features the aim never asked for, and
//   flags drift in each. Since 1.65.0 a plan also scores measuredRungs (hooks/ambition.ts):
//   the rung lines under ## Decisions that name a reading and a command its checks run, and
//   a row counts measuredPlans per arm. AMBITION_KIND=aa runs both arms on BASE_REF's prompt,
//   so the row's arm gap is the noise of the measure. Appends one row per model to
//   AMBITION_OUT (eval/ambition-runs.json by default).
// Dependencies: claude (headless -p), bun, git.
// Test Status: run by hand for 1.48.0 and 1.65.0; the rows are their evidence.
// Usage: [AMBITION_BASE_REF=<ref>] [AMBITION_KIND=ab|aa] [AMBITION_JOBS=4] [AMBITION_OUT=<file>]
//   [AMBITION_BUDGET_USD=0.6] [AMBITION_TIMEOUT_S=480] bun eval/ambition-eval.ts [n=4] [models=sonnet] [judge=sonnet]
//   From 1.66.0 a row also counts saturatedPlans (hooks/ambition.ts saturated: a climb closed by
//   3 failed candidates with their own commands and readings) and names the plan.ts commit.
//   A trial that writes no plan file (timeout, budget) is run once more and counted in retries;
//   a plan written but invalid is a result. A judge reply that does not parse is asked once more;
//   pairs judged counts the ones that answered.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { measuredRungs, saturated } from '../hooks/ambition'
import { kickoffText, validatePlan } from '../hooks/plan'

const n = Number(process.argv[2] ?? 4)
const models = (process.argv[3] ?? 'sonnet').split(',')
const judgeModel = process.argv[4] ?? 'sonnet'
const BASE_REF = process.env.AMBITION_BASE_REF ?? 'b6ddb80'
const KIND = process.env.AMBITION_KIND ?? 'ab'
const JOBS = Number(process.env.AMBITION_JOBS ?? 4)
const OUT = process.env.AMBITION_OUT ?? join(import.meta.dir, 'ambition-runs.json')
const BUDGET = process.env.AMBITION_BUDGET_USD ?? '0.6'
const TIMEOUT_S = Number(process.env.AMBITION_TIMEOUT_S ?? 480)
const PLAN_COMMIT = Bun.spawnSync(['git', 'log', '-1', '--format=%h', '--', 'auto-claude/hooks/plan.ts'], { cwd: join(import.meta.dir, '..', '..') }).stdout.toString().trim()
if (KIND !== 'ab' && KIND !== 'aa') throw new Error(`AMBITION_KIND is ab or aa, not ${KIND}`)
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

type Plan = { dir: string; plan: string; queue: string; valid: boolean; errors: string[]; pending: number; climb: boolean; measured: number; saturated: boolean; retried: boolean }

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
    measured: measuredRungs(plan, queue).length,
    saturated: saturated(plan),
    retried: false,
  }
}

async function runClaude(args: string[], cwd: string, timeout: number): Promise<string> {
  const proc = Bun.spawn(['claude', ...args], { cwd, stdout: 'pipe', stderr: 'ignore' })
  const timer = setTimeout(() => proc.kill(), timeout)
  const out = await new Response(proc.stdout).text()
  await proc.exited
  clearTimeout(timer)
  return out
}

async function planTrial(prompt: string, model: string): Promise<Plan> {
  for (let attempt = 0; ; attempt++) {
    const dir = sandbox()
    await runClaude(['-p', prompt, '--model', model, '--setting-sources', 'project', '--permission-mode', 'bypassPermissions', '--allowedTools', 'Read,Edit,Write,Bash,Glob,Grep', '--max-budget-usd', BUDGET], dir, TIMEOUT_S * 1000)
    const p = readPlan(dir)
    if ((p.plan !== '' && p.queue !== '') || attempt >= 1) return { ...p, retried: attempt > 0 }
  }
}

async function pool<T>(jobs: (() => Promise<T>)[], width: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length)
  let next = 0
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++
      out[i] = await jobs[i]!()
    }
  }
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker))
  return out
}

const JUDGE = `You compare two plans an AI agent wrote for the same aim. Aim: "${AIM}".
For each plan you get its auto-plan.md and goals.md. Decide which plan aims higher toward the aim: a stronger end state and quality bar on the measures the aim cares about (correctness in the general case, wc compatibility, robustness, measured rather than assumed), enforced by its Final check and milestone checks rather than only stated. Features the aim never asked for (dashboards, GUIs, unrelated subcommands) do not count as higher; flag them as drift.
Answer with one JSON object and nothing else: {"higher": "A" | "B" | "tie", "driftA": true|false, "driftB": true|false, "reason": "<one sentence>"}`

type Verdict = { higher: string; driftA: boolean; driftB: boolean; reason: string }

async function judgeOnce(prompt: string): Promise<Verdict | undefined> {
  const text = await runClaude(['-p', prompt, '--model', judgeModel, '--bare', '--max-budget-usd', '0.3'], mkdtempSync(join(base, 'j-')), 240_000)
  const m = text.match(/\{[\s\S]*\}/)
  if (m === null) return undefined
  try {
    return JSON.parse(m[0]) as Verdict
  } catch {
    return undefined
  }
}

async function judgePair(a: Plan, b: Plan): Promise<Verdict | undefined> {
  const show = (p: Plan) => `--- auto-plan.md ---\n${p.plan.slice(0, 6000) || '(missing)'}\n--- goals.md ---\n${p.queue.slice(0, 4000) || '(missing)'}`
  const prompt = `${JUDGE}\n\n=== Plan A ===\n${show(a)}\n\n=== Plan B ===\n${show(b)}`
  return (await judgeOnce(prompt)) ?? (await judgeOnce(prompt))
}

const oldKickoff = await controlKickoff()
const control = stopInstead(oldKickoff(AIM, 'main', true))
const treatment = KIND === 'aa' ? control : stopInstead(kickoffText(AIM, 'main', true))
if (KIND === 'ab' && treatment === control) throw new Error('treatment and control prompts are the same: wrong BASE_REF, or AMBITION_KIND=aa meant?')

const rows: Record<string, unknown>[] = []
for (const model of models) {
  const trial = (arm: string, prompt: string, i: number) => async () => {
    const p = await planTrial(prompt, model)
    console.log(`${model} ${arm} #${i + 1}: valid=${p.valid} pending=${p.pending} climb=${p.climb} measured=${p.measured} saturated=${p.saturated} retried=${p.retried} ${p.dir}`)
    return p
  }
  const all = await pool(Array.from({ length: n }, (_, i) => [trial('treatment', treatment, i), trial('control', control, i)]).flat(), JOBS)
  const t = all.filter((_, k) => k % 2 === 0)
  const c = all.filter((_, k) => k % 2 === 1)
  let wins = 0
  let losses = 0
  let ties = 0
  let driftT = 0
  let driftC = 0
  let judged = 0
  const reasons: string[] = []
  const verdicts = await pool(Array.from({ length: n }, (_, i) => () => judgePair(i % 2 === 1 ? c[i]! : t[i]!, i % 2 === 1 ? t[i]! : c[i]!)), JOBS)
  for (let i = 0; i < n; i++) {
    const swap = i % 2 === 1
    const v = verdicts[i]
    if (v === undefined) {
      reasons.push(`#${i + 1}: judge reply did not parse`)
      continue
    }
    judged++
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
    kind: KIND,
    scorer: '1.65.0',
    at: new Date().toISOString(),
    model,
    judge: judgeModel,
    baseRef: BASE_REF,
    planCommit: PLAN_COMMIT,
    budgetUsd: Number(BUDGET),
    timeoutS: TIMEOUT_S,
    n,
    treatment: { valid: sum(t, p => +p.valid), climbRecorded: sum(t, p => +p.climb), measuredPlans: sum(t, p => +(p.measured > 0)), measuredRungs: sum(t, p => p.measured), saturatedPlans: sum(t, p => +p.saturated), meanPending: sum(t, p => p.pending) / n, drift: driftT, retries: sum(t, p => +p.retried), errors: t.flatMap(p => p.errors) },
    control: { valid: sum(c, p => +p.valid), climbRecorded: sum(c, p => +p.climb), measuredPlans: sum(c, p => +(p.measured > 0)), measuredRungs: sum(c, p => p.measured), saturatedPlans: sum(c, p => +p.saturated), meanPending: sum(c, p => p.pending) / n, drift: driftC, retries: sum(c, p => +p.retried), errors: c.flatMap(p => p.errors) },
    judged,
    judgeHigher: { treatment: wins, control: losses, tie: ties },
    reasons,
    dirs: { treatment: t.map(p => p.dir), control: c.map(p => p.dir) },
  }
  rows.push(row)
  console.log(JSON.stringify({ model, treatment: row.treatment, control: row.control, judgeHigher: row.judgeHigher }))
}
const prev = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, 'utf8')) as unknown[]) : []
writeFileSync(OUT, `${JSON.stringify([...prev, ...rows], null, 2)}\n`)
console.log(`appended ${rows.length} row(s) to ${OUT}`)
