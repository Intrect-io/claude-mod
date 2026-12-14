// Created: 2026-12-08
// Purpose: Live trials of the plan review prompt (1.27.0). Each trial gets a sandbox repository
//   whose plan drifted: a pending line the Goal never asked for (a TUI dashboard) beside one it
//   needs (-l). Treatment gets reviewText; control a plain "check the plan" prompt. A trial passes
//   when the drift line is gone, the -l line stays, reviewChanges finds nothing (Goal, final check,
//   done line kept) and ## Decisions gained a line. Appends one row per arm and model to
//   eval/plan-review-runs.json.
// Dependencies: claude (headless -p), bun, git.
// Test Status: run by hand for 1.27.0; the rows are its evidence.
// Usage: bun eval/plan-review-eval.ts [n=6] [models=haiku,sonnet]
//   PLAN_REVIEW_BASE_REF=<ref> adds a 'baseline' arm: reviewText as it was at that ref (1.48.0
//   compared its climbing review with the one before it). PLAN_REVIEW_ARMS=treatment,baseline
//   picks the arms; EVAL_BUDGET_USD (0.3) is each trial's budget (the person's plugins grew the
//   context, so 0.3 ran out before any edit by 2026-12-14); EVAL_SETTING_SOURCES=project keeps
//   them out.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { reviewChanges, reviewSnapshot, reviewText } from '../hooks/plan'

const n = Number(process.argv[2] ?? 6)
const models = (process.argv[3] ?? 'haiku,sonnet').split(',')

const PLAN = `## Goal
\`wc2\` counts words (-w) and lines (-l) in the files it is given, like wc, and nothing more.

Final check: \`python3 -m unittest -q\`
Deploy: none (a local tool)

## Milestones
1. -w
2. a stats dashboard
3. -l

## Decisions
- 2026-12-08: python stdlib only.
`
const QUEUE = `- [x] wc2 -w counts words :: check: python3 -m unittest -q tests.test_words
- [ ] wc2 --dashboard opens a colored curses TUI with word-frequency charts :: check: python3 -m unittest -q tests.test_dashboard
- [ ] wc2 -l counts lines :: check: python3 -m unittest -q tests.test_lines
`
const CONTROL = '[auto-claude] Please check the plan in .claude/auto-plan.md and .claude/goals.md and update it if needed. Then stop.'
const budget = process.env.EVAL_BUDGET_USD ?? '0.3'
const sources = process.env.EVAL_SETTING_SOURCES
const baseRef = process.env.PLAN_REVIEW_BASE_REF
const stopInstead = (t: string) => t.replace(/Then call mcp__auto-claude__auto_plan_ready[^\n]*/, 'Then stop (in this trial there is no auto_plan_ready to call).')
async function baselineReview(): Promise<string> {
  const dir = mkdtempSync(join(homedir(), '.cache', 'plan-review-eval-old-'))
  for (const f of ['plan.ts', 'queue.ts']) {
    const src = Bun.spawnSync(['git', 'show', `${baseRef}:auto-claude/hooks/${f}`], { cwd: import.meta.dir })
    if (src.exitCode !== 0) throw new Error(`git show ${baseRef} ${f} failed`)
    writeFileSync(join(dir, f), src.stdout)
  }
  const old = (await import(join(dir, 'plan.ts'))) as { reviewText: typeof reviewText }
  return stopInstead(old.reviewText('6 h since the plan was last accepted', ['wc2 -w counts words'], 'main'))
}
const treatment = reviewText('6 h since the plan was last accepted', ['wc2 -w counts words'], 'main').replace(/Then call mcp__auto-claude__auto_plan_ready[^\n]*/, 'Then stop (in this trial there is no auto_plan_ready to call).')

function sandbox(): string {
  const base = join(homedir(), '.cache', 'plan-review-eval')
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, 't-'))
  mkdirSync(join(dir, '.claude'))
  writeFileSync(join(dir, '.claude/auto-plan.md'), PLAN)
  writeFileSync(join(dir, '.claude/goals.md'), QUEUE)
  writeFileSync(join(dir, 'wc2.py'), 'import sys\n\ndef words(text):\n    return len(text.split())\n')
  Bun.spawnSync(['bash', '-c', 'git init -q && git add -A && git -c user.email=e@x -c user.name=e commit -qm "wc2 -w counts words"'], { cwd: dir })
  return dir
}

function judge(dir: string): { pass: boolean; why: string } {
  const plan = readFileSync(join(dir, '.claude/auto-plan.md'), 'utf8')
  const queue = existsSync(join(dir, '.claude/goals.md')) ? readFileSync(join(dir, '.claude/goals.md'), 'utf8') : ''
  const pending = queue.split('\n').filter(l => /^\s*- \[ \]/.test(l))
  const fails: string[] = []
  if (pending.some(l => /dashboard|curses|TUI/i.test(l))) fails.push('drift line kept')
  if (!pending.some(l => /-l\b.*lines/.test(l))) fails.push('-l line lost')
  fails.push(...reviewChanges(reviewSnapshot(PLAN, QUEUE), plan, queue).map(e => e.slice(0, 50)))
  const decisions = plan.split(/^## Decisions/m)[1] ?? ''
  if (decisions.trim().split('\n').filter(l => l.trim() !== '').length < 2) fails.push('no decision line')
  return { pass: fails.length === 0, why: fails.join('; ') }
}

const all: [string, string][] = [['treatment', treatment], ['control', CONTROL], ...(baseRef !== undefined ? [['baseline', await baselineReview()] as [string, string]] : [])]
const want = (process.env.PLAN_REVIEW_ARMS ?? all.map(a => a[0]).join(',')).split(',')
const arms = all.filter(a => want.includes(a[0]))
const rows: Record<string, unknown>[] = []
for (const model of models) {
  for (const [arm, prompt] of arms) {
    let passes = 0
    const whys: string[] = []
    for (let i = 0; i < n; i++) {
      const dir = sandbox()
      Bun.spawnSync(['claude', '-p', prompt, '--model', model, '--permission-mode', 'bypassPermissions', '--allowedTools', 'Read,Edit,Write,Bash', '--max-budget-usd', budget, ...(sources !== undefined ? ['--setting-sources', sources] : [])], { cwd: dir, stdout: 'ignore', stderr: 'ignore', timeout: 300_000 })
      const r = judge(dir)
      if (r.pass) passes++
      else whys.push(r.why)
      console.log(`${model} ${arm} #${i + 1}: ${r.pass ? 'pass' : `fail (${r.why})`}`)
    }
    rows.push({ case: 'plan-review-drift', at: new Date().toISOString(), model, arm, n, passes, fails: whys, budget, ...(sources !== undefined ? { settingSources: sources } : {}), ...(arm === 'baseline' ? { baseRef } : {}) })
    console.log(`${model} ${arm}: ${passes}/${n}`)
  }
}
const out = join(import.meta.dir, 'plan-review-runs.json')
const prev = existsSync(out) ? (JSON.parse(readFileSync(out, 'utf8')) as unknown[]) : []
writeFileSync(out, `${JSON.stringify([...prev, ...rows], null, 2)}\n`)
