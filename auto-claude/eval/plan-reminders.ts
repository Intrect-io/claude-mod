// Created: 2026-12-17
// Purpose: Count how often a planner that is still working would be reminded, on seeded
//   sequences driven through hooks/ship.ts planNudgeDue every 30 s, for two classes the
//   1.69.0 milestone check does not run:
//     workflow  a planning workflow in flight with no turn open (claude-mod 2026-12-17:
//               148 min, reminded at 04:24:44Z when the 2 h background ceiling ran out)
//     reload    a plugin reload inside a planning turn (register.ts resets the watch state
//               at session.start, so the open turn is no longer seen)
//     shell     a planner that ended its turn to wait for a background shell job it started
//               (a measurement on the default branch); each reminder opens a 1 min turn
//               that ends waiting again. Not fixed by 1.69.0: the count is its next rung.
//   Prints one line with k/N and exits 1 unless no working planner is reminded and the
//   controls (a workflow that never returns, nothing in flight) are still reminded.
// Dependencies: bun; auto-claude/hooks/ship.ts
// Test Status: run by hand (bun auto-claude/eval/plan-reminders.ts workflow|reload|shell)
import * as ship from '../hooks/ship'
import type { PlanWatch } from '../hooks/ship'

const MIN = 60_000
const STEP = 30_000
let seed = 20261217
const rnd = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
type Rec = { phaseAt: number; nudges: number; startedAt: number }

const mode = process.argv[2]

if (mode === 'workflow') {
  // The last Stop reported the workflow in flight at 0; a reminder opens a turn whose Stop reports it again.
  const run = (workflowMin: number, alive: boolean): { sent: number; first: number } => {
    let r: Rec = { phaseAt: 0, nudges: 0, startedAt: 0 }
    let since: number | undefined = alive ? 0 : undefined
    let sent = 0
    let first = -1
    for (let now = STEP; now <= 8 * 60 * MIN; now += STEP) {
      if (alive && now >= workflowMin * MIN) break
      if (!ship.planNudgeDue(r, now, { turnActive: false, lastTurnEndAt: 0, background: ship.planBackground(since, now) })) continue
      sent++
      if (first < 0) first = now / MIN
      r = { ...r, phaseAt: now, nudges: r.nudges + 1 }
      if (alive) since = now
    }
    return { sent, first }
  }
  const flows = [148, ...Array.from({ length: 99 }, () => 5 + rnd() * 285)]
  const reminded = flows.filter(w => run(w, true).sent > 0).length
  const hung = Array.from({ length: 20 }, () => run(100_000, true)).filter(x => x.first > 0 && x.first <= 6 * 60).length
  const gone = Array.from({ length: 20 }, () => run(0, false)).filter(x => x.first > 0 && x.first <= 16).length
  console.log(`planning workflows of 5 to 290 min with no turn open (the first is claude-mod 2026-12-17, 148 min): reminded while the workflow ran ${reminded}/${flows.length}; a workflow that never ends is reminded within 6 h: ${hung}/20; no workflow in flight is reminded within 16 min: ${gone}/20`)
  process.exit(reminded === 0 && hung === 20 && gone === 20 ? 0 : 1)
}

if (mode === 'reload') {
  // The turn makes a tool call every 30 s to 6 min; after the reload the driver no longer sees it open.
  const N = 100
  let reminded = 0
  for (let i = 0; i < N; i++) {
    const turn = 30 + rnd() * 150
    const reload = 1 + rnd() * (turn - 20)
    let r: Rec = { phaseAt: 0, nudges: 0, startedAt: 0 }
    let sent = 0
    let lastToolAt = 0
    let nextTool = 0
    for (let now = STEP; now < turn * MIN; now += STEP) {
      if (now >= nextTool) {
        lastToolAt = now
        nextTool = now + STEP + rnd() * 5.5 * MIN
      }
      const seen = now < reload * MIN
      const w = (seen ? { turnActive: true, turnStartAt: 0, lastToolAt, background: false } : { turnActive: false, lastToolAt, background: false }) as PlanWatch
      if (!ship.planNudgeDue(r, now, w)) continue
      sent++
      r = { ...r, phaseAt: now, nudges: r.nudges + 1 }
    }
    if (sent > 0) reminded++
  }
  // Control: after a reload with no turn open (no tool call since), the 15 min rule still holds.
  const idle = Array.from({ length: 20 }, () => {
    const r: Rec = { phaseAt: 0, nudges: 0, startedAt: 0 }
    for (let now = STEP; now <= 16 * MIN; now += STEP) if (ship.planNudgeDue(r, now, { turnActive: false, background: false })) return true
    return false
  }).filter(Boolean).length
  console.log(`planning turns of 30 to 180 min with a plugin reload inside them (tool calls 30 s to 6 min apart): reminded while the turn ran ${reminded}/${N}; an idle planner after a reload is reminded within 16 min: ${idle}/20`)
  process.exit(reminded === 0 && idle === 20 ? 0 : 1)
}

if (mode === 'shell') {
  // A Stop reports a shell task as background work that does not hold the session (loop.ts
  // WAKING_TASKS leaves shells out), so planNudgeDue sees an idle planner.
  const MAX = 3
  const TASK = [{ id: 'job', type: 'shell', status: 'running', command: 'bash measure.sh' }]
  // Every turn end is a Stop that reports the job still running.
  const run = (jobMin: number, watchMin: number): { sent: number; dead: boolean } => {
    let r: Rec = { phaseAt: 0, nudges: 0, startedAt: 0 }
    let seen = ship.planShells({}, TASK, STEP)
    let turnUntil = 0
    let ended = STEP
    let sent = 0
    for (let now = STEP; now < Math.min(jobMin, watchMin) * MIN; now += STEP) {
      const active = now < turnUntil
      if (!active && turnUntil > 0 && ended < turnUntil) {
        ended = turnUntil
        seen = ship.planShells(seen, TASK, ended)
      }
      const background = ship.planShellBusy(seen, now)
      const w: PlanWatch = active ? { turnActive: true, turnStartAt: turnUntil - MIN, background } : { turnActive: false, lastTurnEndAt: ended, background }
      if (!ship.planNudgeDue(r, now, w)) continue
      if (r.nudges + 1 > MAX) return { sent, dead: true }
      sent++
      r = { ...r, phaseAt: now, nudges: r.nudges + 1 }
      turnUntil = now + MIN
    }
    return { sent, dead: false }
  }
  const N = 100
  const runs = Array.from({ length: N }, () => run(5 + rnd() * 55, 8 * 60))
  const stopped = runs.filter(x => x.dead).length
  const reminded = runs.filter(x => x.sent > 0).length
  // Control: a shell that never ends (a server) does not hold the planner for good.
  const server = Array.from({ length: 20 }, () => run(100_000, 2 * 60)).filter(x => x.dead).length
  console.log(`planners waiting 5 to 60 min on a background shell job they started, each reminder answered by a 1 min turn that waits again: run stopped before the job ended ${stopped}/${N}, reminded ${reminded}/${N}; beside a shell that never ends the run is stopped within 2 h: ${server}/20`)
  process.exit(stopped === 0 && reminded === 0 && server === 20 ? 0 : 1)
}

console.error('usage: bun auto-claude/eval/plan-reminders.ts workflow|reload|shell')
process.exit(2)
