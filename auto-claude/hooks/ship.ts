import type { AutoRecord, ShipItem, ShipState } from '../types'
import type { QueueItem } from './queue'

// The loop's JSONL log as events, from after the last line already read.
// The loop keeps only its last 2000 lines (loop.ts LOG_MAX_LINES), so once the
// log is full its line count stops growing: a line offset alone then reads
// nothing new, ever. The cursor is the last line read (each carries a ts),
// looked for backwards from where it was; `offset` alone is the fallback for
// a record from before `last`.
export type LogEntry = { event: string; goal?: string; branch?: string; worktree?: string; reason?: string; repointed?: boolean; after?: string }

// The loop events that end a started milestone: the line is closed (met,
// blocked, deferred) or back in the queue waiting on its command.
export const END_EVENTS: ReadonlySet<string> = new Set(['met', 'blocked', 'deferred', 'waiting'])

export const endsStart = (e: LogEntry): boolean => END_EVENTS.has(e.event) && e.repointed !== true

// Starts no end will ever follow (1.22.1). Two Claude Code processes on one
// session (WAVE, 2026-11-29, before 1.20.4) both started a milestone: the
// second overwrote the loop's open milestone with its own, so the first was
// logged as started and never ended, and `started` stayed one above
// `finished` for good; nextOrFinish never ran the final check and startWanted
// never started another line. A started branch is lost when, with nothing
// being built (`current` read before the log: the loop logs a milestone's end
// before it clears it, loop.ts finishGoal):
// - its start is still in the log (the log keeps its last 2000 lines, and an
//   end always comes after its start, so a start in the log has its end there
//   too when there is one);
// - no end event for its branch is anywhere in the log, read or not: one not
//   read yet is readEvents' to count on the next tick;
// - it is not the milestone being built, nor counted lost already;
// - no pending queue line has its condition: its line was closed.
// `started`: the branches this run started (the record's worktrees).
export function lostStarts(logText: string, started: readonly string[], current: string | undefined, pending: ReadonlySet<string>, lost: readonly string[] = []): string[] {
  const starts = new Map<string, string | undefined>()
  const ended = new Set<string>()
  for (const line of logText.split('\n')) {
    if (line.trim() === '') continue
    let e: LogEntry
    try {
      e = JSON.parse(line) as LogEntry
    } catch {
      continue
    }
    if (typeof e.branch !== 'string') continue
    if (e.event === 'start') starts.set(e.branch, e.goal)
    else if (endsStart(e)) ended.add(e.branch)
  }
  return started.filter(branch => {
    if (branch === current || lost.includes(branch) || ended.has(branch) || !starts.has(branch)) return false
    const goal = starts.get(branch)
    return goal !== undefined && !pending.has(goal)
  })
}

export function readLog(text: string, offset: number, last?: string): { entries: LogEntry[]; offset: number; last?: string; held?: true } {
  const lines = text.split('\n').filter(line => line.trim() !== '')
  let from: number
  if (last !== undefined) {
    // The line moves only towards the start when the log is trimmed.
    const at = lines.lastIndexOf(last, Math.min(offset, lines.length) - 1)
    // Not found in a log shorter than what was read: the loop rewrites the
    // whole file on each append, so this is a read in the middle of that
    // write. Nothing is read and the cursor stays; the next tick sees it whole.
    // (A log cleared by hand reads the same way, until the caller decides it
    // was replaced: see `held`.)
    if (at < 0 && lines.length < offset) return { entries: [], offset, last, held: true }
    // Not found otherwise: trimmed past it, so every line in the window is new.
    from = at >= 0 ? at + 1 : 0
  } else {
    // A shorter file than we read means it was trimmed.
    from = offset > lines.length ? Math.max(lines.length - 50, 0) : offset
  }
  const entries: LogEntry[] = []
  // The cursor only ever rests on a line that parsed: a torn last line is read
  // again, whole, next time.
  let cursor = from
  let cursorLine = from > 0 ? lines[from - 1] : last
  for (let i = from; i < lines.length; i++) {
    try {
      const value = JSON.parse(lines[i]!) as LogEntry
      if (typeof value.event === 'string') entries.push(value)
      cursor = i + 1
      cursorLine = lines[i]
    } catch {
      // A torn last line waits for the next read; one in the middle is skipped.
      if (i < lines.length - 1) {
        cursor = i + 1
        cursorLine = lines[i]
      }
    }
  }

  return { entries, offset: cursor, last: cursorLine }
}

export type Checks = 'pending' | 'green' | 'red' | 'none'

// `gh pr checks <n> --required --json bucket`: an array of { bucket: pass|fail|pending|skipping|cancel }.
// Only required checks decide (measured in vega-agent: a failing check that was
// not required read as a red CI 6679 ticks in a row, for 16 h); a repository
// with no required checks makes gh fail, and every check counts then.
export function parseChecks(json: string): Checks {
  let rows: Array<{ bucket?: string }>
  try {
    rows = JSON.parse(json) as Array<{ bucket?: string }>
  } catch {
    return 'none'
  }
  if (!Array.isArray(rows) || rows.length === 0) return 'none'
  if (rows.some(r => r.bucket === 'fail' || r.bucket === 'cancel')) return 'red'
  if (rows.some(r => r.bucket === 'pending')) return 'pending'

  return 'green'
}

// `gh pr view <n> --json state,mergeable`: may it be merged now.
export function mergeable(json: string): { open: boolean; merged: boolean; conflict: boolean; unknown: boolean } {
  try {
    const v = JSON.parse(json) as { state?: string; mergeable?: string }
    // GitHub reports mergeable UNKNOWN for a merged PR, so merged is read first.
    const merged = v.state === 'MERGED'
    return { open: v.state === 'OPEN', merged, conflict: v.mergeable === 'CONFLICTING', unknown: !merged && v.mergeable === 'UNKNOWN' }
  } catch {
    return { open: false, merged: false, conflict: false, unknown: true }
  }
}

export function headOidOf(json: string): string | undefined {
  try {
    const oid = (JSON.parse(json) as { headRefOid?: unknown }).headRefOid
    return typeof oid === 'string' && oid !== '' ? oid : undefined
  } catch {
    return undefined
  }
}

export type WorkflowRun = { databaseId?: number; status?: string; workflowName?: string }
export function parseRuns(json: string): WorkflowRun[] | undefined {
  try {
    const runs = JSON.parse(json) as unknown
    return Array.isArray(runs) ? (runs as WorkflowRun[]) : undefined
  } catch {
    return undefined
  }
}

type RollupRow = { name?: string; context?: string; status?: string; state?: string; conclusion?: string; startedAt?: string | null; completedAt?: string | null; detailsUrl?: string }
function rollupOf(json: string): RollupRow[] | undefined {
  try {
    const v = JSON.parse(json) as { statusCheckRollup?: RollupRow[] }
    return Array.isArray(v.statusCheckRollup) ? v.statusCheckRollup : undefined
  } catch {
    return undefined
  }
}
const rowName = (c: RollupRow) => c.name ?? c.context ?? '?'
const rowUnfinished = (c: RollupRow) => (c.status !== undefined && c.status !== '' ? c.status !== 'COMPLETED' : c.state === 'PENDING' || c.state === 'EXPECTED')

export function unfinishedChecks(json: string): string[] | undefined {
  return rollupOf(json)?.filter(rowUnfinished).map(rowName)
}

export function requiredOf(rulesJson: string, protectionJson: string): string[] {
  const names = new Set<string>()
  try {
    const rules = JSON.parse(rulesJson) as Array<{ type?: string; parameters?: { required_status_checks?: Array<{ context?: string }> } }>
    if (Array.isArray(rules)) for (const rule of rules) if (rule.type === 'required_status_checks') for (const c of rule.parameters?.required_status_checks ?? []) if (c.context) names.add(c.context)
  } catch {}
  try {
    const p = JSON.parse(protectionJson) as { contexts?: string[]; checks?: Array<{ context?: string }> }
    for (const c of p.contexts ?? []) names.add(c)
    for (const c of p.checks ?? []) if (c.context) names.add(c.context)
  } catch {}
  return [...names]
}

// `gh pr checks --required` lists only the required checks already created on the head, so it reads
// green while later required jobs have not started (de-artifact #648, measured 2026-12-16).
export function requiredPending(viewJson: string, required: readonly string[]): string[] | undefined {
  const rows = rollupOf(viewJson)
  if (rows === undefined) return undefined
  const byName = new Map(rows.map(c => [rowName(c), c]))
  return required.filter(n => { const c = byName.get(n); return c === undefined || rowUnfinished(c) })
}

// Checks that are red only because they were cancelled (the driver's own
// re-run cancels what was queued): pending, while the re-run takes over.
export function onlyCancelled(json: string): boolean {
  try {
    const rows = JSON.parse(json) as Array<{ bucket?: string }>
    return Array.isArray(rows) && rows.some(r => r.bucket === 'cancel') && !rows.some(r => r.bucket === 'fail')
  } catch {
    return false
  }
}

// gh's answer to --required on a repository without required checks.
export function noRequired(r: { exitCode: number; stdout: string; stderr: string }): boolean {
  return r.exitCode !== 0 && /no required checks/i.test(`${r.stdout}\n${r.stderr}`)
}

export function prNumber(output: string): number | undefined {
  const m = output.match(/\/pull\/(\d+)/)
  return m === null ? undefined : Number(m[1])
}

export const MAX_RED = 3

// The one item auto-claude works on now: the oldest not yet merged or held.
// Milestones ship one at a time, so each builds on the merged one before it.
// An adopted PR (1.25.0) ships beside them: it is never in flight here.
export function inFlight(ships: readonly ShipItem[]): ShipItem | undefined {
  return ships.find(s => s.adopted === undefined && (s.state === 'push' || s.state === 'ci' || s.state === 'fixing'))
}

// Adopted PRs (a queue line's `:: pr:`, or one the person asked to merge) still
// waiting on their CI: each is advanced on every tick, apart from the milestones.
export function adoptedOpen(ships: readonly ShipItem[]): ShipItem[] {
  return ships.filter(s => s.adopted !== undefined && s.state === 'ci')
}

// What a stop of the run (a cap, the kill switch) or its end reports.
export function summary(r: Pick<AutoRecord, 'merges' | 'held' | 'blocked' | 'ships'>): string {
  const prs = r.ships.filter(s => s.pr !== undefined).map(s => `#${s.pr}`)
  const blocked = r.blocked ?? 0
  return `${r.merges} merged, ${r.held} held${blocked > 0 ? `, ${blocked} blocked` : ''}${prs.length > 0 ? ` (PRs ${prs.join(' ')})` : ''}`
}

export type Caps = { maxRounds: number; maxMerges: number; maxHours: number; maxWaitHours?: number }

// The time cap counts the run's working time: time spent with nothing to do
// but wait on a line's `:: after:` (a training run) is left out, up to
// maxWaitHours of it, so a run waiting on a day-long job is not cut off.
// Waiting on a job whose `progress` still moves (movingWaitedMs) is left out
// with no limit: a 20-day run of 7 h trainings is not cut off at 72 h.
// An always-on run counts both caps per cycle: a wake restarts startedAt and
// records the merges so far in cycleBase.
type Clocked = { startedAt: number; waitedMs?: number; movingWaitedMs?: number }

function waitedOf(r: Clocked, caps: Pick<Caps, 'maxWaitHours'>): number {
  const moving = Math.min(r.movingWaitedMs ?? 0, r.waitedMs ?? 0)
  return moving + Math.min((r.waitedMs ?? 0) - moving, (caps.maxWaitHours ?? 0) * 3600_000)
}

// The working time the time cap counts (1.51.0: the builder is told it too).
export const workedMs = (r: Clocked, caps: Pick<Caps, 'maxWaitHours'>, now: number): number => Math.max(0, now - r.startedAt - waitedOf(r, caps))

export function capReached(r: Clocked & { merges: number; cycleBase?: { merges: number } }, caps: Caps, now: number): string | undefined {
  if (r.merges - (r.cycleBase?.merges ?? 0) >= caps.maxMerges) return `the merge cap (${caps.maxMerges}) was reached`
  const waited = waitedOf(r, caps)
  if (workedMs(r, caps, now) >= caps.maxHours * 3600_000) {
    return `the time cap (${caps.maxHours} h${waited > 0 ? `, not counting ${Math.round(waited / 3600_000)} h of waiting` : ''}) was reached`
  }
  return undefined
}

// Only waits are left: nothing is being built or shipped, and at least one
// pending line waits on its `:: after:`. The run is waiting, not idle.
export function onlyWaiting(r: Pick<AutoRecord, 'started' | 'finished' | 'ships' | 'waitCount' | 'finalCiSince'>): boolean {
  return ((r.waitCount ?? 0) > 0 || r.finalCiSince !== undefined || awaitingHuman(r.ships).length > 0 || adoptedOpen(r.ships).length > 0) && r.started <= r.finished && unfinished(r.ships).length === 0
}

// PRs that touch protected files, waiting for a person to land or close them (1.15.0).
export function awaitingHuman(ships: readonly ShipItem[]): ShipItem[] {
  return ships.filter(s => s.state === 'awaiting-human')
}

// The first stacked milestone that may go next. One built on a branch behind a
// PR awaiting a person depends on that PR, so it waits with it; a milestone
// started later from the default branch does not.
export function nextStacked(ships: readonly ShipItem[]): ShipItem | undefined {
  return ships.find((s, i) => s.state === 'stacked' && !(s.onto !== undefined && ships.slice(0, i).some(p => p.state === 'awaiting-human')))
}

// Why a run that is on is not moving, with its evidence; undefined when it
// moves or nothing points to a stall. Worst first: an orphaned owner moves
// nothing at all.
export type StallFacts = {
  now: number
  // The session asking (/auto-claude status), and whether the record's owner may be stale.
  sessionId?: string
  staleMs: number
  // How long the session has had no turn while a milestone is being built (undefined: a turn runs, or none is open).
  quietMs?: number
  // What the plan files lack, while planning.
  planErrors: readonly string[]
  maxNudges: number
  // Planning this long is no longer just planning (the first reminder's wait).
  planWaitMs: number
  // A planning turn is open and within PLAN_TURN_MAX_MS, or a planning workflow runs: the planner works.
  planWorking?: boolean
  // How long nothing has moved (now - movedAt), when known.
  idleMs?: number
  // Ticks of the owner failed in a row, and the last error, once that is a streak.
  tickFails?: number
  tickError?: string
  outage?: { since: number; text: string }
}

// A run still planning is reminded PLAN_QUIET_MS after a turn of the model ended
// without accepting a plan, else PLAN_NUDGE_MS after planning began or was last
// reminded. A turn that is open is the planner at work and is left alone, up to
// PLAN_TURN_MAX_MS: past that it counts as hung, and the reminders are counted
// (not sent) until the run stops.
export const PLAN_QUIET_MS = 60_000
export const PLAN_NUDGE_MS = 15 * 60_000
export const PLAN_TURN_MAX_MS = 5 * 60 * 60_000

// What the driver knows of the session while a run plans.
export type PlanWatch = {
  turnActive: boolean
  // When the open turn began; undefined when none is open or the driver did not see it begin.
  turnStartAt?: number
  lastTurnEndAt?: number
  // The last tool call of any loop in the session (a subagent's too).
  lastToolAt?: number
  // A planning workflow still runs and will open the next turn itself.
  background: boolean
}

// Work in flight that will open the planner's next turn when it ends, as the Stop of a
// turn reports it (`background_tasks`): a workflow or agent (the kinds loop.ts counts as
// waking work), or a shell job the planner started, such as a measurement on the default
// branch. Each task counts as the planner at work from the FIRST Stop that reported it:
// PLAN_TURN_MAX_MS for a workflow or agent (a planning sweep runs past the 2 h after which
// a milestone stops waiting on one), PLAN_SHELL_MAX_MS for a shell. A task reported again
// by a later Stop keeps its first time, so one that never ends (a hung workflow, a server)
// stops counting and the planner is reminded, then stopped.
export const PLAN_SHELL_MAX_MS = 60 * 60_000
const PLAN_WAKING: ReadonlySet<string> = new Set(['workflow', 'subagent', 'remote_agent', 'teammate'])
export type PlanTasks = Record<string, { at: number; shell: boolean }>

export function planTasks(seen: Readonly<PlanTasks>, tasks: unknown, now: number): PlanTasks {
  const next: PlanTasks = {}
  if (!Array.isArray(tasks)) return next
  for (const t of tasks) {
    const task = t as { id?: unknown; type?: unknown; status?: unknown; command?: unknown; name?: unknown; description?: unknown }
    const type = String(task.type)
    if ((type !== 'shell' && !PLAN_WAKING.has(type)) || (task.status !== 'running' && task.status !== 'pending')) continue
    const key = type + ':' + String(task.id ?? task.command ?? task.name ?? task.description ?? '')
    next[key] = seen[key] ?? { at: now, shell: type === 'shell' }
  }
  return next
}

export function planTasksBusy(seen: Readonly<PlanTasks>, now: number): boolean {
  return Object.values(seen).some(t => now - t.at < (t.shell ? PLAN_SHELL_MAX_MS : PLAN_TURN_MAX_MS))
}

// A turn is open: the driver saw it begin, or (after a reload, which forgets the turns
// before it) a tool was called within PLAN_NUDGE_MS and no turn has ended since.
export function planTurnOpen(now: number, w: PlanWatch): boolean {
  if (w.turnActive) return true
  const tool = w.lastToolAt
  return tool !== undefined && now - tool < PLAN_NUDGE_MS && (w.lastTurnEndAt === undefined || tool > w.lastTurnEndAt)
}

// When an open planning turn stops counting as work; undefined when none is open.
function planTurnOverAt(r: Pick<AutoRecord, 'phaseAt' | 'startedAt'>, now: number, w: PlanWatch): number | undefined {
  return planTurnOpen(now, w) ? (w.turnStartAt ?? r.phaseAt ?? r.startedAt) + PLAN_TURN_MAX_MS : undefined
}

// The planner is at work: its workflow runs, or its turn is open and not yet taken for hung.
export function planWorking(r: Pick<AutoRecord, 'phaseAt' | 'startedAt'>, now: number, w: PlanWatch): boolean {
  if (w.background) return true
  const over = planTurnOverAt(r, now, w)
  return over !== undefined && now < over
}

const LANDING = /\bgit\b[^\n]*\b(?:cat-file|show|ls-tree|merge-base|log|grep)\b|\.claude\/(?:goals|auto-plan)\.md/

export const waitsOnLanding = (item: Pick<QueueItem, 'after' | 'alive'>): boolean => item.alive === undefined && item.after !== undefined && LANDING.test(item.after)

export function bringsLanding(items: readonly QueueItem[], building: string | undefined, shipping: boolean): boolean {
  return shipping || building !== undefined || items.some(i => i.mark === ' ' && !waitsOnLanding(i))
}

// Whether a reminder is due (planTick counts it, and stops the run past the limit).
export function planNudgeDue(r: Pick<AutoRecord, 'phaseAt' | 'startedAt'>, now: number, w: PlanWatch): boolean {
  if (r.phaseAt === undefined) return true
  if (w.background) return false
  const over = planTurnOverAt(r, now, w)
  // An open turn: nothing until it is taken for hung, then every PLAN_NUDGE_MS from that moment.
  if (over !== undefined) return now >= over && now - Math.max(r.phaseAt, over - PLAN_NUDGE_MS) >= PLAN_NUDGE_MS
  // A turn ended since planning began or was last reminded: soon after it, not at once and not 15 min later.
  const ended = w.lastTurnEndAt
  if (ended !== undefined && ended > r.phaseAt) return now - ended >= PLAN_QUIET_MS
  return now - r.phaseAt >= PLAN_NUDGE_MS
}

const ago = (now: number, at: number) => `${Math.max(0, Math.round((now - at) / 60_000))} min ago`

// What keeps a run from moving, by kind, for the status line's short label
// (live.ts) as well as the sentence in /auto-claude status and the idle tell.
export type StallKind = 'orphaned' | 'tick-fails' | 'api-down' | 'plan-overdue' | 'ship-stuck' | 'session-quiet' | 'ci-stuck' | 'idle'
export type Stall = { kind: StallKind; text: string; ms?: number; pr?: number }

export function diagnose(r: AutoRecord, f: StallFacts): string | undefined {
  return stallOf(r, f)?.text
}

export function stallOf(r: AutoRecord, f: StallFacts): Stall | undefined {
  if (!r.on) return undefined
  const beat = r.beatAt ?? r.startedAt
  if (r.sessionId !== undefined && r.sessionId !== f.sessionId && f.now - beat >= f.staleMs) {
    return { kind: 'orphaned', ms: f.now - beat, text: `orphaned: the session running it (${r.sessionId.slice(0, 8)}) last ticked ${ago(f.now, beat)}, so nothing moves; /auto-claude resume here to go on` }
  }
  if (f.tickFails !== undefined) return { kind: 'tick-fails', text: `every tick fails (${f.tickFails} in a row), so nothing moves: ${(f.tickError ?? '').slice(0, 200)}` }
  if (f.outage !== undefined) return { kind: 'api-down', ms: f.now - f.outage.since, text: f.outage.text }
  // phaseAt is when planning began or was last reminded: a reminder already
  // sent, or the first one's wait run out, means the plan is overdue.
  const since = r.phaseAt ?? r.startedAt
  if (r.phase === 'plan' && f.planWorking !== true && ((r.nudges ?? 0) >= 1 || f.now - since >= f.planWaitMs)) {
    const lack = f.planErrors.length > 0 ? `the plan files lack: ${f.planErrors.join('; ').slice(0, 300)}` : 'the plan files look ready: call auto_plan_ready'
    return { kind: 'plan-overdue', ms: f.now - r.startedAt, text: `planning still waiting (reminder ${r.nudges ?? 0}/${f.maxNudges}, the last ${ago(f.now, since)}); ${lack}` }
  }
  const item = inFlight(r.ships)
  if (item !== undefined && item.note !== undefined && (item.repeats ?? 0) >= 1) {
    return { kind: 'ship-stuck', pr: item.pr, ms: f.now - (item.noteSince ?? item.since), text: `shipping stuck at ${item.state}${item.pr !== undefined ? ` (PR #${item.pr})` : ''}: the same error ${(item.repeats ?? 0) + 1} checks in a row: ${item.note.slice(0, 200)}` }
  }
  if (r.phase === 'run' && r.started > r.finished && f.quietMs !== undefined && f.quietMs >= LOOP_QUIET_MS) {
    return { kind: 'session-quiet', ms: f.quietMs, text: `the session has done nothing for ${Math.round(f.quietMs / 60_000)} min while a milestone is open; the watchdog prompts it again` }
  }
  const stuck = r.phase === 'run' ? ciStuck(r, f.now) : undefined
  if (stuck !== undefined) {
    return { kind: 'ci-stuck', pr: stuck.pr, ms: stuck.minutes * 60_000, text: `PR #${stuck.pr ?? '?'} has waited ${stuck.minutes} min for CI to finish or GitHub to decide it can merge (a queued check with no runner?)` }
  }
  if (r.phase === 'run' && f.idleMs !== undefined && f.idleMs >= IDLE_NUDGE_MS && !isWaiting(r, f.now)) {
    return { kind: 'idle', ms: f.idleMs, text: `idle ${Math.round(f.idleMs / 60_000)} min: nothing was started, shipped or merged` }
  }

  return undefined
}

// "owner/name" of a GitHub remote URL (https or ssh form), else undefined.
// gh picks its target repository itself: in a fork that also has an `upstream`
// remote it can choose the parent, where the run's branch does not exist
// ("Head sha can't be blank ... Head ref must be a branch"; measured on a fork
// with no `gh repo set-default`). Every gh call names the pushed remote's repo.
export function repoSlug(url: string): string | undefined {
  const m = url.trim().match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/)
  return m === null ? undefined : `${m[1]}/${m[2]}`
}

// Idle: the run is on and nothing has been started, shipped or merged for this
// long. The first nudge comes after IDLE_NUDGE_MS, the next ones IDLE_REPEAT_MS
// apart, MAX_IDLE_NUDGES in all; any progress starts the count again.
export const IDLE_NUDGE_MS = 15 * 60_000
export const IDLE_REPEAT_MS = 30 * 60_000
export const MAX_IDLE_NUDGES = 3

// What the run has done, so far: it changes when a goal starts or ends, a PR
// moves on or a milestone is merged or held. A repeating error note is not progress.
export function progressSig(r: Pick<AutoRecord, 'started' | 'finished' | 'merges' | 'held' | 'blocked' | 'ships'>): string {
  return [r.started, r.finished, r.merges, r.held, r.blocked ?? 0, ...r.ships.map(s => `${s.headRef}:${s.state}:${s.pr ?? ''}`)].join('|')
}

// A PR waits this long for its CI to finish (or for GitHub to decide whether it
// can be merged) before the wait itself counts as a stall: a check queued for
// a self-hosted runner that is offline stays pending for good.
export const CI_STUCK_MS = 90 * 60_000

export const FINAL_JOB_MS = 30 * 60_000

// Every run of the PR still queued (none started) this long means no runner
// will take it: no need to wait the whole CI_STUCK_MS.
export const CI_QUEUED_MS = 30 * 60_000

// A CI is moving while one of its checks started or finished this recently,
// however long the PR has waited. On 2026-12-16 the longest silence of a CI
// that then went green was 103 min (de-leak-rt #197, its last job running
// alone); this leaves half as much again.
export const CI_QUIET_MS = 160 * 60_000

// A CI still not done this long after its PR entered CI is held though its
// checks keep moving (a check that retries itself for good).
export const CI_MAX_MS = 24 * 60 * 60_000

// How often GitHub is asked again for a PR's checks while it cannot show them.
export const CI_ASK_MS = 5 * 60_000

const CHECK_NOT_TAKEN: ReadonlySet<string> = new Set(['QUEUED', 'WAITING', 'PENDING', 'REQUESTED'])
// gh prints the zero time (year 1) for a check that has not finished.
function checkTime(iso: string | null | undefined): number | undefined {
  const t = typeof iso === 'string' ? Date.parse(iso) : Number.NaN
  return Number.isFinite(t) && t > 0 ? t : undefined
}

// When a check of the PR last started or finished, as gh pr view --json
// statusCheckRollup shows it: 0 when none has, undefined when the text is not
// that JSON. A check no runner has taken has not started, whatever time it
// carries, and a cancelled one did not finish (the driver's own re-run cancels).
export function ciActivity(view: string): number | undefined {
  const rows = rollupOf(view)
  if (rows === undefined) return undefined
  let last = 0
  for (const c of rows) {
    if (c.status !== undefined && c.status !== '' ? CHECK_NOT_TAKEN.has(c.status) : c.state === 'EXPECTED') continue
    if (c.conclusion === 'CANCELLED') continue
    for (const t of [checkTime(c.startedAt), checkTime(c.completedAt)]) if (t !== undefined && t > last) last = t
  }
  return last
}

// The GitHub Actions runs that JSON names with none of their jobs in progress,
// by run id: the ones a re-run may cancel. A run it does not name (one of an
// earlier commit of the branch) is not among them. undefined when the text is
// not that JSON or a check in progress names no run: any run may then be its.
export function idleRuns(view: string): Set<string> | undefined {
  const rows = rollupOf(view)
  if (rows === undefined) return undefined
  const named = new Set<string>()
  const busy = new Set<string>()
  for (const c of rows) {
    const id = /\/actions\/runs\/(\d+)(?:\/|$)/.exec(c.detailsUrl ?? '')?.[1]
    if (c.status === 'IN_PROGRESS') {
      if (id === undefined) return undefined
      busy.add(id)
    }
    if (id !== undefined) named.add(id)
  }
  return new Set([...named].filter(id => !busy.has(id)))
}

// The checks in progress in that JSON, by name.
export function checksInProgress(view: string): string[] {
  return (rollupOf(view) ?? []).filter(c => c.status === 'IN_PROGRESS').map(rowName)
}

// What the driver last saw of the PR's checks still shows a moving CI.
export function ciMoving(item: Pick<ShipItem, 'ciActiveAt'>, now: number): boolean {
  return item.ciActiveAt !== undefined && now - item.ciActiveAt < CI_QUIET_MS
}

// gh could not show the PR's checks when last asked, and the time waited does
// not decide without them yet.
function ciBlind(item: Pick<ShipItem, 'since' | 'rerunAt' | 'ciBlindAt'>, now: number): boolean {
  return item.ciBlindAt !== undefined && now - (item.rerunAt ?? item.since) < CI_STUCK_MS + CI_QUIET_MS
}

// The in-flight PR waiting past CI_STUCK_MS (since it was opened or its CI
// last re-run) with no check seen to start or finish lately and its checks
// not out of sight, or past CI_MAX_MS whatever they do, with how long, else
// undefined.
export function ciStuck(r: Pick<AutoRecord, 'ships'>, now: number): { pr?: number; minutes: number } | undefined {
  const item = inFlight(r.ships)
  if (item?.state !== 'ci' || item.note !== undefined || item.checking !== undefined) return undefined
  const from = item.rerunAt ?? item.since
  if (now - item.since < CI_MAX_MS && (now - from < CI_STUCK_MS || ciMoving(item, now) || ciBlind(item, now))) return undefined
  return { pr: item.pr, minutes: Math.round((now - item.since) / 60_000) }
}

// What to do about a PR whose CI does not finish: re-run it once (cancelling
// what no runner took), then hold it. `allQueued`: gh run list shows every
// run still queued. `view`: what gh pr view --json state,mergeable,statusCheckRollup
// prints; while it shows a check started or finished within CI_QUIET_MS the CI
// is moving and nothing is done. Without it the time waited decides alone. A
// text that is not that JSON says nothing either way: unless every run is
// queued (no job can be running), nothing is done on it for CI_QUIET_MS more,
// then the time waited decides. Past CI_MAX_MS it is held whatever its checks do.
export function ciAction(item: Pick<ShipItem, 'state' | 'since' | 'rerunAt' | 'note' | 'ciActiveAt'>, now: number, allQueued: boolean, view?: string): 'rerun' | 'hold' | undefined {
  if (item.state !== 'ci' || item.note !== undefined) return undefined
  if (now - item.since >= CI_MAX_MS) return 'hold'
  const from = item.rerunAt ?? item.since
  const waited = now - from
  if (waited < CI_STUCK_MS && !(allQueued && waited >= CI_QUEUED_MS)) return undefined
  if (ciMoving(item, now)) return undefined
  if (view !== undefined) {
    const last = ciActivity(view)
    if (last === undefined ? !allQueued && waited < CI_STUCK_MS + CI_QUIET_MS : last > 0 && now - last < CI_QUIET_MS) return undefined
  }
  return item.rerunAt === undefined ? 'rerun' : 'hold'
}

// A shipping error that keeps coming back: what is tried, in order.
// https-push: an SSH remote refused (a key not loaded in an unattended shell);
// the push goes to the https URL of the same repository once.
// diagnose: the session model gets the error and what was tried, to fix what
// it can (gh auth, a remote, a branch).
// hold: give up on the milestone and go on.
// A hold also needs HOLD_MIN_MS since the error first came: with CI looked at
// every 10 s, ten checks are under two minutes, and a short GitHub outage must
// not drop a finished milestone. Nor is anything held before the model was
// asked and had ASKED_WAIT_MS to act: the question waits while the session
// builds another milestone, up to UNASKED_HOLD_MS, then the hold goes ahead.
export const DIAGNOSE_AT = 5
export const HOLD_AT = 10
export const HOLD_MIN_MS = 15 * 60_000
export const ASKED_WAIT_MS = 10 * 60_000
export const UNASKED_HOLD_MS = 60 * 60_000

export function shipRemedy(item: Pick<ShipItem, 'note' | 'repeats' | 'tried' | 'noteSince' | 'askedAt'>, now: number): 'https-push' | 'diagnose' | 'hold' | undefined {
  if (item.note === undefined) return undefined
  const tried = item.tried ?? []
  const repeats = item.repeats ?? 0
  if (/Permission denied \(publickey\)|Host key verification failed|Could not read from remote repository/i.test(item.note) && !tried.includes('https-push')) return 'https-push'
  if (repeats < DIAGNOSE_AT) return undefined
  const since = item.noteSince ?? now
  // A record from before askedAt: the diagnosis went out with its note.
  const asked = item.askedAt ?? (tried.includes('diagnose') ? since : undefined)
  if (asked === undefined) return now - since >= UNASKED_HOLD_MS ? 'hold' : 'diagnose'
  return repeats >= HOLD_AT && now - since >= HOLD_MIN_MS && now - asked >= ASKED_WAIT_MS ? 'hold' : undefined
}

// The class of a hold's cause: two milestones in a row held for the same class
// is a problem of the whole run (no CI runner, gh not logged in), and the run
// stops instead of holding every milestone after them.
export function causeOf(note: string): string {
  if (/waited \d+ min for CI|CI did not finish/i.test(note)) return 'ci-stuck'
  if (/publickey|authenticat|auth login|HTTP 40[13]|credential/i.test(note)) return 'auth'
  if (/Head sha can't be blank|Head ref must be a branch|could not resolve to a Repository/i.test(note)) return 'gh-repo'
  if (/CI failed/i.test(note)) return 'ci-red'
  if (/conflict/i.test(note)) return 'conflict'
  if (/deploy/i.test(note)) return 'deploy'
  if (/worktree|branch .* gone/i.test(note)) return 'worktree'
  if (/push/i.test(note)) return 'push'
  return 'other'
}

// The https URL of a GitHub repository, for a push an SSH remote refused.
export function httpsOf(slug: string): string {
  return `https://github.com/${slug}.git`
}

// A session with a milestone open and no turn for this long is not building it
// (a dropped prompt, an interrupt, a turn that ended to "wait"): the watchdog
// prompts it again, backing off, LOOP_WAKES times, then blocks the milestone.
// The first wake comes soon: a run never leaves the session resting.
export const LOOP_QUIET_MS = 60_000
export const LOOP_WAKES = 3
const WAKE_AT_MS = [1, 3, 6, 12].map(min => min * 60_000)

// The wait before wake number `wakes + 1`: 1, 3, then 6 min of quiet; the
// milestone is blocked after 12.
export function wakeDue(quietMs: number, wakes: number): boolean {
  return quietMs >= WAKE_AT_MS[Math.min(wakes, WAKE_AT_MS.length - 1)]!
}

// Milestones built ahead of the PR that is shipping: while its CI runs, the
// session builds the next ones on its branch instead of sitting idle.
export const MAX_AHEAD = 2
const UNFINISHED: ReadonlySet<ShipState> = new Set<ShipState>(['stacked', 'push', 'ci', 'fixing'])

// Milestone ship items not merged or held yet, in the order they ship. Adopted
// PRs are not among them: nothing is stacked on a branch the run did not make.
export function unfinished(ships: readonly ShipItem[]): ShipItem[] {
  return ships.filter(s => s.adopted === undefined && UNFINISHED.has(s.state))
}

// Where the next milestone starts. Nothing shipping, or a line with its own
// base (a fix goal): there. Else it is stacked on the branch of the last
// milestone still shipping, at most MAX_AHEAD deep, and never while the live
// deploy is broken (its repair goes first). undefined: not yet.
export function startBase(r: Pick<AutoRecord, 'ships' | 'repair'>, next: { base?: string }, defaultRef: string): { base: string; stacked: boolean } | undefined {
  const open = unfinished(r.ships)
  if (next.base !== undefined) return { base: next.base, stacked: false }
  if (open.length === 0) return { base: defaultRef, stacked: false }
  if (r.repair !== undefined || open.length > MAX_AHEAD) return undefined
  return { base: open[open.length - 1]!.branch, stacked: true }
}

// Waiting on something that has its own clock is not idle: the loop building a
// goal (while the session works on it), a PR's CI pending with nothing
// wrong, for up to CI_STUCK_MS, or queue lines waiting on their `:: after:`
// with nothing else to do (the driver polls them; see register.ts pollWaits).
export function isWaiting(r: Pick<AutoRecord, 'started' | 'finished' | 'ships' | 'waitCount' | 'finalCiSince'> & { finalJob?: { at: number } }, now: number, quietMs?: number): boolean {
  if (r.finalJob !== undefined && now - r.finalJob.at < FINAL_JOB_MS) return true
  if (r.started > r.finished) return quietMs === undefined || quietMs < LOOP_QUIET_MS
  if (onlyWaiting(r)) return true
  const item = inFlight(r.ships)
  return item?.state === 'ci' && item.note === undefined && ciStuck(r, now) === undefined
}

// The number of the nudge due now (1..MAX_IDLE_NUDGES), or undefined.
export function idleDue(r: Pick<AutoRecord, 'on' | 'phase' | 'movedAt' | 'idleNudges' | 'idleNudgedAt'>, now: number): number | undefined {
  if (!r.on || r.phase !== 'run' || r.movedAt === undefined) return undefined
  const sent = r.idleNudges ?? 0
  if (sent >= MAX_IDLE_NUDGES) return undefined
  if (sent === 0) return now - r.movedAt >= IDLE_NUDGE_MS ? 1 : undefined
  return now - (r.idleNudgedAt ?? r.movedAt) >= IDLE_REPEAT_MS ? sent + 1 : undefined
}
