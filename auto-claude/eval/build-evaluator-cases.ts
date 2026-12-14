// Created: 2026-12-14
// Purpose: Rebuild evaluator inputs from logged unmet verdicts (1.50.0). For every evaluator
//   'unmet' event in ~/dev/*/.claude/goal-loop.log (not a failed check, not uncommitted changes),
//   it finds the session transcript that held the milestone (~/.claude/projects/<repo>/*.jsonl,
//   the file whose rows mention the goal before the verdict's time), cuts it at that time, and
//   rebuilds what the evaluator saw: the goal, its check (from the repo's goals*.md), the last
//   assistant message and transcriptTail of the cut transcript. Writes candidates to
//   ~/.cache/evaluator-cases/candidates.json; a person or a builder labels the ones that go into
//   eval/evaluator-cases.json (kind false-unmet or real-catch) with the reason for the label.
// Dependencies: bun.
// Test Status: run by hand for 1.50.0.
// Usage: bun eval/build-evaluator-cases.ts [maxPerGoal=2]
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { transcriptTail } from '../hooks/evaluator'

const maxPerGoal = Number(process.argv[2] ?? 2)
const dev = join(homedir(), 'dev')
const projects = join(homedir(), '.claude', 'projects')

type Unmet = { ts: string; goal: string; reason: string; repo: string }

function unmets(): Unmet[] {
  const out: Unmet[] = []
  for (const repo of readdirSync(dev)) {
    const log = join(dev, repo, '.claude', 'goal-loop.log')
    if (!existsSync(log)) continue
    for (const line of readFileSync(log, 'utf8').split('\n')) {
      if (!line.includes('"event":"unmet"')) continue
      let r: { ts?: string; goal?: string; reason?: string }
      try {
        r = JSON.parse(line)
      } catch {
        continue
      }
      if (!r.ts || !r.goal || !r.reason) continue
      if (r.reason.startsWith('check `') || r.reason.startsWith('uncommitted changes')) continue
      out.push({ ts: r.ts, goal: r.goal, reason: r.reason, repo })
    }
  }
  return out
}

function checkOf(repo: string, goal: string): string | undefined {
  const dir = join(dev, repo, '.claude')
  for (const f of readdirSync(dir).filter(f => /^goals.*\.md$/.test(f))) {
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!line.includes(goal.slice(0, 120))) continue
      const m = line.match(/ :: check: (.*?)(?: :: (?:after|alive|within|progress|every|base|pr):|<!--|$)/)
      if (m?.[1]) return m[1].trim()
    }
  }
  return undefined
}

const encode = (p: string) => p.replace(/[/.]/g, '-')

function transcriptFor(u: Unmet): { path: string; cut: string } | undefined {
  const dir = join(projects, encode(join(dev, u.repo)))
  if (!existsSync(dir)) return undefined
  const at = Date.parse(u.ts)
  const needle = u.goal.slice(0, 80)
  const files = readdirSync(dir)
    .filter(f => f.endsWith('.jsonl'))
    .map(f => join(dir, f))
    .filter(f => statSync(f).mtimeMs >= at - 60_000)
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    if (!text.includes(needle.replace(/"/g, '\\"')) && !text.includes(needle)) continue
    const kept: string[] = []
    let seen = false
    for (const raw of text.split('\n')) {
      if (raw.trim() === '') continue
      let row: { timestamp?: string }
      try {
        row = JSON.parse(raw)
      } catch {
        continue
      }
      if (row.timestamp !== undefined && Date.parse(row.timestamp) > at) break
      if (raw.includes(needle) || raw.includes(needle.replace(/"/g, '\\"'))) seen = true
      kept.push(raw)
    }
    if (seen && kept.length > 0) return { path: f, cut: kept.join('\n') }
  }
  return undefined
}

function lastAssistant(jsonl: string): string {
  const rows = jsonl.split('\n').reverse()
  for (const raw of rows) {
    try {
      const row = JSON.parse(raw) as { type?: string; message?: { content?: unknown } }
      if (row.type !== 'assistant') continue
      const c = row.message?.content
      if (typeof c === 'string' && c.trim() !== '') return c
      if (Array.isArray(c)) {
        const t = c.filter((b: { type?: string }) => b.type === 'text').map((b: { text?: string }) => b.text ?? '').join('\n').trim()
        if (t !== '') return t
      }
    } catch {
      continue
    }
  }
  return '(none)'
}

const perGoal = new Map<string, number>()
const candidates: Record<string, unknown>[] = []
let missing = 0
for (const u of unmets()) {
  const key = `${u.repo}:${u.goal.slice(0, 120)}`
  if ((perGoal.get(key) ?? 0) >= maxPerGoal) continue
  const t = transcriptFor(u)
  if (t === undefined) {
    missing++
    continue
  }
  perGoal.set(key, (perGoal.get(key) ?? 0) + 1)
  candidates.push({
    id: `${u.repo}-${u.ts.replace(/[:TZ-]/g, '')}`,
    repo: u.repo,
    ts: u.ts,
    goal: u.goal,
    check: checkOf(u.repo, u.goal) ?? null,
    loggedReason: u.reason,
    session: basename(t.path),
    lastMessage: lastAssistant(t.cut),
    tail: transcriptTail(t.cut),
  })
}
const out = join(homedir(), '.cache', 'evaluator-cases')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'candidates.json'), `${JSON.stringify(candidates, null, 2)}\n`)
console.log(`${candidates.length} candidates with a transcript, ${missing} unmet verdicts without one -> ${join(out, 'candidates.json')}`)
