// Created: 2026-12-17
// Purpose: How long planning phases ran on this machine, from the goal-loop logs: next-run to
//   the first start after it, and plan-review to plan-reviewed. Counts those past 5 h, the
//   bound after which 1.69.0 takes an open planning turn for hung.
// Dependencies: bun
// Test Status: run by hand (bun auto-claude/eval/plan-lengths.ts); 2026-12-17: 0/70, longest 150 min
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const dev = join(homedir(), 'dev')
const cache = join(homedir(), '.cache', 'auto-claude')
const files: { repo: string; path: string }[] = []
for (const repo of readdirSync(dev)) files.push({ repo, path: join(dev, repo, '.claude', 'goal-loop.log') })
for (const snap of existsSync(cache) ? readdirSync(cache).filter(d => d.startsWith('problems-')) : [])
  for (const repo of readdirSync(join(cache, snap))) files.push({ repo, path: join(cache, snap, repo, 'goal-loop.log') })
const seen = new Set<string>()
const spans: { repo: string; kind: string; from: string; min: number }[] = []
const byRepo = new Map<string, { ts: string; event: string }[]>()
for (const f of files) {
  if (!existsSync(f.path)) continue
  for (const line of readFileSync(f.path, 'utf8').split('\n')) {
    if (line === '') continue
    let e: { ts?: string; event?: string }
    try {
      e = JSON.parse(line)
    } catch {
      continue
    }
    if (typeof e.ts !== 'string' || typeof e.event !== 'string') continue
    const key = f.repo + '|' + e.ts + '|' + e.event
    if (seen.has(key)) continue
    seen.add(key)
    byRepo.set(f.repo, [...(byRepo.get(f.repo) ?? []), { ts: e.ts, event: e.event }])
  }
}
for (const [repo, events] of byRepo) {
  events.sort((a, b) => a.ts.localeCompare(b.ts))
  let open: { kind: string; ts: string } | undefined
  for (const e of events) {
    if (e.event === 'next-run') open = { kind: 'plan', ts: e.ts }
    else if (e.event === 'plan-review') open = { kind: 'review', ts: e.ts }
    else if (open !== undefined && ((open.kind === 'plan' && e.event === 'start') || (open.kind === 'review' && e.event === 'plan-reviewed'))) {
      spans.push({ repo, kind: open.kind, from: open.ts, min: (Date.parse(e.ts) - Date.parse(open.ts)) / 60_000 })
      open = undefined
    } else if (e.event === 'run-stopped' || e.event === 'run-done') open = undefined
  }
}
const long = spans.filter(s => s.min >= 300)
const max = spans.reduce((a, b) => (b.min > a.min ? b : a), spans[0])
console.log(`planning phases in the logs of this machine that ended in an accepted plan: ${spans.length}; 5 h or longer: ${long.length}/${spans.length}; longest ${Math.round(max.min)} min (${max.repo} ${max.kind} ${max.from})`)
for (const s of long) console.log(`  ${s.repo} ${s.kind} ${s.from} ${Math.round(s.min)} min`)
