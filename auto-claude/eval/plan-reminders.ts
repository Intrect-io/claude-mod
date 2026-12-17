// Created: 2026-12-17
// Purpose: Count how often a planner that is still working would be reminded or stopped, on
//   seeded sequences driven through hooks/ship.ts planNudgeDue every 30 s, for classes the
//   1.69.0 milestone check does not run:
//     workflow  a planning workflow in flight with no turn open (claude-mod 2026-12-17:
//               148 min, reminded at 04:24:44Z when the 2 h background ceiling ran out)
//     shell     a planner that ended its turn to wait for a shell job it started
//     reload    a plugin reload inside a planning turn (register.ts resets the watch state
//               at session.start, so the open turn is no longer seen)
//     silent    a planning turn that is open and has stopped calling tools (hung): how soon
//               the run is stopped. Not changed by 1.69.0: its count is the next rung.
//   Every reminder opens a 1 min turn that ends waiting again, with a Stop that reports the
//   same work in flight. Prints one line with k/N and exits 1 unless no working planner is
//   reminded and the controls (work that never ends, nothing in flight) still end the wait.
// Dependencies: bun; auto-claude/hooks/ship.ts
// Test Status: run by hand (bun auto-claude/eval/plan-reminders.ts workflow|shell|reload|silent)
import * as ship from '../hooks/ship'
import type { PlanTasks, PlanWatch } from '../hooks/ship'

const MIN = 60_000
const STEP = 30_000
const MAX = 3
let seed = 20261217
const rnd = (): number => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
type Rec = { phaseAt: number; nudges: number; startedAt: number }
const fresh = (): Rec => ({ phaseAt: 0, nudges: 0, startedAt: 0 })
const many = <T>(n: number, f: () => T): T[] => Array.from({ length: n }, f)

// A planner whose first turn ended at 30 s beside `task` (none when undefined), watched until
// the work ends or `watchMin`. Returns the reminders sent and when the run was stopped.
function waiting(task: object | undefined, workMin: number, watchMin: number): { sent: number; first: number; stoppedAt?: number } {
  const tasks = task === undefined ? [] : [task]
  let r = fresh()
  let seen: PlanTasks = ship.planTasks({}, tasks, STEP)
  let turnUntil = 0
  let ended = STEP
  let sent = 0
  let first = -1
  for (let now = STEP; now < Math.min(workMin, watchMin) * MIN; now += STEP) {
    const active = now < turnUntil
    if (!active && turnUntil > 0 && ended < turnUntil) {
      ended = turnUntil
      seen = ship.planTasks(seen, tasks, ended)
    }
    const background = ship.planTasksBusy(seen, now)
    const w: PlanWatch = active ? { turnActive: true, turnStartAt: turnUntil - MIN, background } : { turnActive: false, lastTurnEndAt: ended, background }
    if (!ship.planNudgeDue(r, now, w)) continue
    if (r.nudges + 1 > MAX) return { sent, first, stoppedAt: now / MIN }
    sent++
    if (first < 0) first = now / MIN
    r = { ...r, phaseAt: now, nudges: r.nudges + 1 }
    turnUntil = now + MIN
  }
  return { sent, first }
}

const mode = process.argv[2]

if (mode === 'workflow') {
  const WF = { id: 'w1', type: 'workflow', status: 'running', name: 'sweep' }
  const flows = [148, ...many(99, () => 5 + rnd() * 285)]
  const runs = flows.map(w => waiting(WF, w, 8 * 60))
  const reminded = runs.filter(x => x.sent > 0).length
  const hung = many(20, () => waiting(WF, 100_000, 24 * 60)).filter(x => x.stoppedAt !== undefined && x.stoppedAt <= 7 * 60).length
  const gone = many(20, () => waiting(undefined, 100_000, 60)).filter(x => x.first > 0 && x.first <= 16).length
  console.log(`planning workflows of 5 to 290 min with no turn open (the first is claude-mod 2026-12-17, 148 min): reminded while the workflow ran ${reminded}/${flows.length}; beside a workflow that never returns the run is stopped within 7 h: ${hung}/20; with nothing in flight the planner is reminded within 16 min: ${gone}/20`)
  process.exit(reminded === 0 && hung === 20 && gone === 20 ? 0 : 1)
}

if (mode === 'shell') {
  const JOB = { id: 'b1', type: 'shell', status: 'running', command: 'bash measure.sh' }
  const N = 100
  const runs = many(N, () => waiting(JOB, 5 + rnd() * 55, 8 * 60))
  const stopped = runs.filter(x => x.stoppedAt !== undefined).length
  const reminded = runs.filter(x => x.sent > 0).length
  const server = many(20, () => waiting(JOB, 100_000, 24 * 60)).filter(x => x.stoppedAt !== undefined && x.stoppedAt <= 2 * 60).length
  console.log(`planners waiting 5 to 60 min on a background shell job they started: run stopped before the job ended ${stopped}/${N}, reminded ${reminded}/${N}; beside a shell that never ends the run is stopped within 2 h: ${server}/20`)
  process.exit(stopped === 0 && reminded === 0 && server === 20 ? 0 : 1)
}

// A turn that calls a tool every 30 s to 6 min until `quietFrom`; the driver sees it open until `unseenFrom`.
function turn(turnMin: number, unseenFrom: number, quietFrom: number): { sent: number; stoppedAt?: number } {
  let r = fresh()
  let sent = 0
  let lastToolAt = 0
  let nextTool = 0
  for (let now = STEP; now < turnMin * MIN; now += STEP) {
    if (now >= nextTool && now < quietFrom * MIN) {
      lastToolAt = now
      nextTool = now + STEP + rnd() * 5.5 * MIN
    }
    const w: PlanWatch = now < unseenFrom * MIN ? { turnActive: true, turnStartAt: 0, lastToolAt, background: false } : { turnActive: false, lastToolAt, background: false }
    if (!ship.planNudgeDue(r, now, w)) continue
    if (r.nudges + 1 > MAX) return { sent, stoppedAt: now / MIN }
    sent++
    r = { ...r, phaseAt: now, nudges: r.nudges + 1 }
  }
  return { sent }
}

if (mode === 'reload') {
  const N = 100
  const reminded = many(N, () => {
    const len = 30 + rnd() * 150
    return turn(len, 1 + rnd() * (len - 20), Infinity)
  }).filter(x => x.sent > 0).length
  // Control: after a reload with no turn open (no tool call since), the 15 min rule still holds.
  const idle = many(20, () => waiting(undefined, 100_000, 60)).filter(x => x.first > 0 && x.first <= 16).length
  console.log(`planning turns of 30 to 180 min with a plugin reload inside them (tool calls 30 s to 6 min apart): reminded while the turn ran ${reminded}/${N}; an idle planner after a reload is reminded within 16 min: ${idle}/20`)
  process.exit(reminded === 0 && idle === 20 ? 0 : 1)
}

if (mode === 'silent') {
  // The turn stays open (seen by the driver) and makes its last tool call 10 to 120 min in.
  const N = 100
  const hung = many(N, () => {
    const quiet = 10 + rnd() * 110
    const got = turn(24 * 60, Infinity, quiet)
    return got.stoppedAt !== undefined && got.stoppedAt - quiet <= 90
  }).filter(Boolean).length
  // Control: turns of 30 to 180 min that keep calling tools are not reminded.
  const working = many(20, () => turn(30 + rnd() * 150, Infinity, Infinity)).filter(x => x.sent > 0).length
  console.log(`planning turns that stay open after their last tool call (10 to 120 min in): run stopped within 90 min of that call ${hung}/${N}; turns that keep calling tools, reminded: ${working}/20`)
  process.exit(hung === N && working === 0 ? 0 : 1)
}

console.error('usage: bun auto-claude/eval/plan-reminders.ts workflow|shell|reload|silent')
process.exit(2)
