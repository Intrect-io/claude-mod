// /auto-claude stats: where a run's wall time went, read from .claude/goal-loop.log.
//
// The driver logs an `activity` event each time what the run is doing changes
// (and at least every HEARTBEAT_MS while it stays the same), so the time between
// two activity events belongs to the earlier one's state. The summarizer here is
// pure: it takes the log's lines and the time now.

import type { AutoPhase, ShipState } from '../types'
import { bucketOf, bucketTotal, countTotal, shortCount, sumBuckets, type TokenBucket } from './tokens'

export const STATES = ['building', 'waiting-ci', 'waiting-after', 'api-down', 'standby', 'idle-quiet'] as const
export type StatState = (typeof STATES)[number]
export type Activity = StatState | 'off'

// An unchanged state is logged again this often, so a gap much longer than it
// means the driver was not running (the session exited or the machine slept).
export const HEARTBEAT_MS = 30 * 60_000
// Of a gap between two activity events, at most this much is counted to the
// earlier state; the rest is unobserved.
export const MAX_GAP_MS = 2 * HEARTBEAT_MS

const WAITING_CI: ReadonlySet<ShipState> = new Set(['push', 'ci', 'fixing'])

// What the run is doing now. A turn running (or the Stop hook judging, or a
// workflow the turn started) is building, whatever else waits meanwhile.
// idle-quiet: no turn running and nothing awaited.
export function activityOf(input: {
  on: boolean
  phase: AutoPhase
  busy: boolean
  ships: readonly { state: ShipState }[]
  waitCount?: number
  finalCiSince?: number
  // The API refuses the session's turns (outage.ts).
  apiDown?: boolean
}): Activity {
  if (!input.on || input.phase === 'done' || input.phase === 'stopped') return 'off'
  if (input.phase === 'standby') return 'standby'
  if (input.busy) return 'building'
  if (input.apiDown === true) return 'api-down'
  if (input.ships.some(s => WAITING_CI.has(s.state))) return 'waiting-ci'
  // A PR awaiting a person (protected files, 1.15.0) is awaited too.
  if ((input.waitCount ?? 0) > 0 || input.finalCiSince !== undefined || input.ships.some(s => s.state === 'awaiting-human')) return 'waiting-after'

  return 'idle-quiet'
}

// Whether the driver should log the activity now: on a change, or when the
// same state has not been logged for a heartbeat.
export function activityDue(last: { state: Activity; at: number } | undefined, state: Activity, now: number): boolean {
  if (last === undefined) return state !== 'off'
  if (last.state !== state) return true

  return state !== 'off' && now - last.at >= HEARTBEAT_MS
}

export type RunStats = {
  // The run's startedAt, the key its activity events carry.
  run: number
  from: number
  to: number
  ms: Record<StatState, number>
  unobservedMs: number
  merges: number
  holds: number
  deferrals: number
  // report_problem calls (1.51.0).
  problems: number
  // Deferrals by their category (1.14.0); one logged before categories counts as 'uncategorized'.
  deferralsBy: Record<string, number>
  // Diff-judge verdicts given (1.12.0), and the milestones they held.
  judged: number
  judgeHolds: number
  open: boolean
  // Token use (1.20.0), from the run's `tokens` events: all of it, the subagents' share of the
  // total, and the costliest milestones. Undefined when the run logged none.
  tokens?: { total: TokenBucket; subShare: number; top: Array<{ goal: string; total: number }> }
}

type Entry = { ts: number; event: string; state?: string; run?: number; action?: string; verdict?: string; category?: string; goal?: string; bucket?: TokenBucket }

function parse(lines: readonly string[]): Entry[] {
  const out: Entry[] = []
  for (const line of lines) {
    if (line.trim() === '') continue
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      continue
    }
    if (raw === null || typeof raw !== 'object') continue
    const o = raw as Record<string, unknown>
    const ts = typeof o.ts === 'string' ? Date.parse(o.ts) : NaN
    if (!Number.isFinite(ts) || typeof o.event !== 'string') continue
    out.push({ ts, event: o.event, state: typeof o.state === 'string' ? o.state : undefined, run: typeof o.run === 'number' ? o.run : undefined, action: typeof o.action === 'string' ? o.action : undefined, verdict: typeof o.verdict === 'string' ? o.verdict : undefined, category: typeof o.category === 'string' ? o.category : undefined, goal: typeof o.goal === 'string' ? o.goal : undefined, bucket: o.event === 'tokens' ? bucketOf(o) : undefined })
  }

  return out.sort((a, b) => a.ts - b.ts)
}

function isState(s: string | undefined): s is StatState {
  return (STATES as readonly string[]).includes(s ?? '')
}

// One summary per run with an activity event in the log, newest last. A run is
// kept when it was active within the last `days` days.
export function summarizeStats(lines: readonly string[], now: number, days = 7): RunStats[] {
  const entries = parse(lines)
  const activity = entries.filter(e => e.event === 'activity' && e.run !== undefined)
  const runs = new Map<number, Entry[]>()
  for (const e of activity) runs.set(e.run as number, [...(runs.get(e.run as number) ?? []), e])
  const ends = entries.filter(e => e.event === 'run-done' || e.event === 'run-stopped')
  const out: RunStats[] = []
  for (const [run, evs] of runs) {
    const ms = Object.fromEntries(STATES.map(s => [s, 0])) as Record<StatState, number>
    let unobservedMs = 0
    const from = evs[0].ts
    const last = evs[evs.length - 1]
    // One run owns a repository at a time: a later run's first event ends this one.
    const successor = activity.find(e => e.ts > last.ts && e.run !== run)
    const endAt = Math.min(ends.find(e => e.ts >= last.ts)?.ts ?? Infinity, successor?.ts ?? Infinity)
    const open = last.state !== 'off' && endAt === Infinity
    const to = last.state === 'off' ? last.ts : Number.isFinite(endAt) ? endAt : now
    for (let i = 0; i < evs.length; i++) {
      const cur = evs[i]
      if (!isState(cur.state)) continue
      let next = i + 1 < evs.length ? evs[i + 1].ts : to
      // A run stopped and resumed later: the time it was stopped is not the state's.
      const stopped = ends.find(e => e.ts > cur.ts && e.ts < next)
      if (stopped !== undefined) next = stopped.ts
      const gap = Math.max(0, next - cur.ts)
      ms[cur.state] += Math.min(gap, MAX_GAP_MS)
      unobservedMs += Math.max(0, gap - MAX_GAP_MS)
    }
    const inRun = (e: Entry) => e.ts >= from && e.ts <= to && (e.run === undefined || e.run === run)
    const count = (names: readonly string[]) => entries.filter(e => names.includes(e.event) && inRun(e)).length
    const deferralsBy: Record<string, number> = {}
    for (const e of entries) if (e.event === 'deferred' && inRun(e)) deferralsBy[e.category ?? 'uncategorized'] = (deferralsBy[e.category ?? 'uncategorized'] ?? 0) + 1
    const tokenEvents = entries.filter(e => e.event === 'tokens' && e.bucket !== undefined && e.run === run)
    let tokens: RunStats['tokens']
    if (tokenEvents.length > 0) {
      const total = sumBuckets(tokenEvents.map(e => e.bucket as TokenBucket))
      const all = bucketTotal(total)
      // A milestone deferred and built again logs twice: its events add up.
      const byGoal = new Map<string, number>()
      for (const e of tokenEvents) if (e.goal !== undefined) byGoal.set(e.goal, (byGoal.get(e.goal) ?? 0) + bucketTotal(e.bucket as TokenBucket))
      const top = [...byGoal].map(([goal, t]) => ({ goal, total: t })).sort((a, b) => b.total - a.total).slice(0, 3)
      tokens = { total, subShare: all === 0 ? 0 : countTotal(total.sub) / all, top }
    }
    out.push({ ...(tokens !== undefined ? { tokens } : {}), run, from, to, deferralsBy, ms, unobservedMs, merges: count(['merged']), holds: count(['blocked', 'held']), deferrals: count(['deferred']), problems: count(['problem']), judged: entries.filter(e => e.event === 'diff-judge' && e.verdict !== 'skipped' && inRun(e)).length, judgeHolds: entries.filter(e => e.event === 'diff-judge' && e.action === 'hold' && inRun(e)).length, open })
  }

  return out.filter(r => r.to >= now - days * 86_400_000).sort((a, b) => a.from - b.from)
}

function hm(ms: number): string {
  const min = Math.round(ms / 60_000)

  return min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}m`
}

// The share of observed time with no turn running and nothing awaited.
export function idleShare(r: RunStats): number {
  const total = STATES.reduce((a, s) => a + r.ms[s], 0)

  return total === 0 ? 0 : r.ms['idle-quiet'] / total
}

export function statsText(runs: readonly RunStats[], days: number): string {
  if (runs.length === 0) return `No auto-claude run with activity in the last ${days} day(s). Activity is logged from auto-claude 1.11.0 on.`
  const lines = [`auto-claude stats, last ${days} day(s): ${runs.length} run(s)`]
  for (const r of runs) {
    const when = `${new Date(r.from).toISOString().slice(0, 16).replace('T', ' ')} → ${r.open ? 'now' : new Date(r.to).toISOString().slice(11, 16)}`
    const parts = STATES.map(s => `${s} ${hm(r.ms[s])}`).join(', ')
    const unobserved = r.unobservedMs > 0 ? `, unobserved ${hm(r.unobservedMs)}` : ''
    lines.push(`- run ${when}: ${parts}${unobserved}; idle-quiet ${(idleShare(r) * 100).toFixed(1)}%; ${r.merges} merged, ${r.holds} held, ${r.deferrals} deferred${r.deferrals > 0 ? ` (${Object.entries(r.deferralsBy).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''}${r.judged > 0 ? `; diff judge ${r.judged} judged, ${r.judgeHolds} held` : ''}${r.problems > 0 ? `; ${r.problems} problem(s) reported` : ''}`)
    if (r.tokens !== undefined) lines.push(`  ${tokensText(r.tokens)}`)
  }

  return lines.join('\n')
}

// One line of a run's token use: by kind (main loop and subagents together), the subagents'
// share, and the three costliest milestones.
export function tokensText(t: NonNullable<RunStats['tokens']>): string {
  const k = (f: 'input' | 'output' | 'cacheRead' | 'cacheWrite') => shortCount(t.total.main[f] + t.total.sub[f])
  const steps = t.total.main.steps + t.total.sub.steps
  const top = t.top.map(g => `${g.goal.slice(0, 60)} (${shortCount(g.total)})`).join('; ')
  return `tokens: ${shortCount(bucketTotal(t.total))} in ${steps} step(s): input ${k('input')}, output ${k('output')}, cache read ${k('cacheRead')}, cache write ${k('cacheWrite')}; subagents ${(t.subShare * 100).toFixed(1)}%${top !== '' ? `; costliest: ${top}` : ''}`
}

// `/auto-claude stats [days]`: the days argument, 7 when absent or not a positive number.
export function statsDays(args: readonly string[]): number {
  const n = Number(args[0])

  return Number.isFinite(n) && n > 0 ? n : 7
}
