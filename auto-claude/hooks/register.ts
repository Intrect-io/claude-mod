import type { EngineInterface, PromptOrigin, Register, Timer } from 'claude-code'

import type { AutoPhase, AutoRecord, GraphDrawn, LoopView, ShipItem, WaitState } from '../types'
import { carryLine, deployFixLine, finalCheckOf, setAdvisor, fixLine, kickoffText, parseQueue, planNudgeText, POLICY, READY_TOOL, replanText, reviewChanges, reviewDue, reviewSnapshot, reviewText, RUN_DONE_TOOL, validatePlan, WORKTREE_WAIT_HINT, worktreeRefs } from './plan'
import type { PlanDeploy, ReviewCfg } from './plan'
import { buildGraph, commandWidth, doneWord, finalStateOf, graphText, progressOf, shipWord } from './graph'
import type { GraphNode, NodeCost } from './graph'
import { registerPromptFold } from './fold'
import { NO_RUN, graphPaneOpen, openGraphPane, registerGraphPane, scrollArgs, scrollTarget, seeGraphView, setGraphNodes } from './pane'
import { segment } from './segment'
import { age, liveLabel, PROGRESS_STALL_REPORTS } from './live'
import type { LiveFacts } from './live'
import { DEPLOY_FILE, parseDeploy, specOfPlan } from './deploy'
import type { DeploySpec } from './deploy'
import { deployMerged } from './deploy-run'
import type { KeepJob } from './deploy-run'
import { awaitJob, jobId, jobStop, startJob } from './job'
import type { JobStep } from './job'
import { bootstrapRepo } from './bootstrap'
import { claimDir, ensureLines, feed, FILES, fetchRemote, LOCAL, LOCKS, lockDir, out, readText, processGone, refOf, repoRoot, run, tell, tellFailOpen, tellHere, tellUrgent, thisProcess, unlockDir } from './io'
import { DECIDE_MS, offerToken, postOffer, readDecisions, slackActionsOn, TAP_MS } from './decide'
import type { Decision, WaitWhy } from './decide'
import { groundOf, SENT_BACK, sendBack } from './caution'
import type { DeferInput } from './caution'
import { CHECK_HEAD, checkOpen, checkText, isCheckMessage, parseCheck } from './check'
import type { CheckIn } from './check'
import type { Run } from './io'
import { edited, isWord, openedBy, planEditError, queueEditError, wasRead } from './person-edit'
import type { Said } from './person-edit'
import { declinedText, failed, isOutage, outageText, retryDue, tellDue, untakenRetry, workedOn } from './outage'
import type { Declined, Outage } from './outage'
import { agentMoment, agentSync, appendQueueLine, bridgeStatusLine, carryAgent, fileTriage, markPlanAccepted, noteBridge, noteCiRed, noteQueuedDriverLines, ownLines, readAgentConfig, setMaxIssuesPerDay, SPEC_AMBIGUOUS_HINT, stoppedGoal } from './bridge'
import { installedOf, manifestVersion, reloadDue } from './self'
import type { Installed, Loaded } from './self'
import { carry } from './carry'
import { appendLog, blockCurrent, FLOOR_LINE, DEFER_TOOL, DEFER_TOOL_ID, deferCall, WAIT_TOOL, WAIT_TOOL_ID, waitCall, guardRefusal, currentPrompt, forgetTurn, kickoffWorktree, turnKickoff, noteTurnPrompt, staleTurn, staleWrite, LOOP_EXCLUDES, loopPolicy, loopView, DEFER_CATEGORIES, deferRule, setDeferAfter, onStop, readLoop, resumeLoop, setOnFinish, startNext, stopLoop, watch, writeLoop, AGENT_PARKS, backgroundBusy, commitBusy, noteBackground, setCommentPass, commentPassEnabled, commentPassText, drillFindings, PROBLEM_TOOL, PROBLEM_TOOL_ID, PROBLEM_KINDS, PROBLEM_RECORDED, problemInput, setPaceCaps, noteRunClock, waitAskHead, shipAskHead, lostAsks, lostShipAsk } from './loop'
import { copyAhead, keepCopies, noteLogFound, putBackDamaged, startCopying } from './copies'
import { heldText, isRunFile, keepLogLine, keepUnwritten, writeHeld } from './unwritten'
import { endedForNobody, shellOwners, type ShellOwners } from './leftover'
import { adoptedOpen, awaitingHuman, nextStacked, capReached, endsStart, planTasks, planTasksBusy, planNudgeDue, planTurnOpen, planWorking, PLAN_NUDGE_MS, lostStarts, causeOf, ciAction, diagnose, stallOf, httpsOf, idleDue, inFlight, isWaiting, onlyWaiting, LOOP_WAKES, MAX_IDLE_NUDGES, MAX_RED, mergeable, noRequired, onlyCancelled, parseChecks, prNumber, progressSig, waitsOnLanding, bringsLanding, readLog, repoSlug, shipRemedy, startBase, requiredOf, requiredPending, summary, unfinished, unfinishedChecks, wakeDue } from './ship'
import { checksInProgress, ciActivity, headOidOf, parseRuns, ciMoving, CI_ASK_MS, CI_MAX_MS, CI_QUEUED_MS, idleRuns } from './ship'
import { markItem, nextPending, unreadableLines, waitingItems } from './queue'
import { BUILTIN_PROTECTED, classifyDiff, diffAction, judgeDiffText, parseNameStatus, parseProtected, protectedHits, restorePlan } from './verify'
import { judgeDiff } from './evaluator'
import { drillViewFor } from './drill'
import { bashWriteRefusal, checkPath, isInside, lexicalPath, protectedWrite } from './guard'
import { heredocs, lex, progName, stripPrefix } from './shell'
import { activityDue, activityOf, statsDays, statsText, summarizeStats } from './stats'
import type { Activity } from './stats'
import { addStep, bucketOf, bucketTotal, emptyLedger, isEmpty, modelLabel, modelsText, sumBuckets, takeGoal, type StepUsage, type TokenBucket, type TokenLedger } from './tokens'
import type { QueueItem } from './queue'
import type { AskWhy } from './loop'
import { baseline, getIssue, isOpen, lineIssues, onHeld, onMerged, onStart, projectOf, readChanges, SYNC_MS } from './linear'
import type { LogEntry, PlanTasks, PlanWatch, StallFacts } from './ship'
import type { Caps } from './ship'
import { COMPACT_PERCENT, cycleLine, dayCapHit, dueSources, eventLines, HEALTH_FAILS, lineGhIssues, nextRunBlock, nextTimers, pollGithub, pollHealth, recentMerges, sourcesOf, WAKE_QUIET_MS, withCycle } from './standby'
import type { StandbyConfig } from './standby'

// auto-claude: an unattended run of one repository. Claude plans the
// long-term end state and its milestones (.claude/auto-plan.md,
// .claude/goals.md, with how the run deploys); the loop (loop.ts) builds each
// milestone in its own worktree and judges it; this module ships it (push, PR,
// CI, merge when green, deploy and smoke check), one at a time, and replans
// when the queue empties before the final check passes. Shipping and
// deploying run here, through $.process.run, never as a model turn, and the
// model is denied merging and deploying. A watchdog keeps the run moving:
// what it can fix it fixes, what needs the model it prompts the model with,
// and what stays stuck it holds and goes past. goal-mode, which used to own
// the loop, merged into this plugin in 1.0.0. The session never rests while
// work is queued: during a PR's CI the next milestones are built on its
// branch (stacked), then rebased onto the default branch once it lands.

const COMMAND = 'auto-claude'
const CHECK_COMMAND = 'auto-claude-check'
// The ready tool's full name, as the tool.call matcher sees it.
const READY_TOOL_ID = 'mcp__auto-claude__auto_plan_ready'
const RUN_DONE_TOOL_ID = `mcp__auto-claude__${RUN_DONE_TOOL}`
// merge_pr (1.25.0): the person's "merge PR #N", carried out by the driver.
export const MERGE_TOOL = 'merge_pr'
export const MERGE_TOOL_ID = `mcp__auto-claude__${MERGE_TOOL}`
const STORE = (root: string) => `auto:${root}`
// The owner's pulse, written on every timer fire even while a long tick (a
// deploy, scan) runs, apart from the record so it never overwrites it.
const BEAT = (root: string) => `beat:${root}`
// PRs awaiting a person that the person approved with /auto-claude approve
// (1.18.0): { "<pr>": { sha, at } }, apart from the record so that a tick in
// flight, which writes the record it read, cannot drop an approval.
const APPROVE = (root: string) => `approve:${root}`
type Approvals = Record<string, { sha: string; at: number }>

async function readApprovals($: EngineInterface, root: string): Promise<Approvals> {
  const v = await $.store.get(APPROVE(root)).catch(() => undefined)
  return typeof v === 'object' && v !== null ? (v as Approvals) : {}
}

const OUTAGE = (sessionId: string) => `outage:${sessionId}`

async function setOutage($: EngineInterface, o: Outage | undefined): Promise<void> {
  watch.outage = o
  await $.store.set(OUTAGE(await $.session.id()), o ?? null).catch(() => undefined)
}

async function keptOutage($: EngineInterface): Promise<Outage | undefined> {
  const v = (await $.store.get(OUTAGE(await $.session.id())).catch(() => undefined)) as Partial<Outage> | null | undefined
  return typeof v?.kind === 'string' && typeof v.since === 'number' && typeof v.at === 'number' && typeof v.fails === 'number' ? (v as Outage) : undefined
}

// When the session last showed that it takes prompts: a turn began, or work or an end of one was
// seen though its start was not. A reload counts, since a queued prompt does not outlive it.
const tookAt = (): number => Math.max(watch.loadedAt, watch.lastTurnStartAt ?? 0, watch.lastTurnEndAt ?? 0, watch.lastMainToolAt ?? 0)

const apiDown = (r: AutoRecord, building: boolean): boolean =>
  watch.outage !== undefined && watch.outage.heard === undefined && !untakenRetry(watch.outage, tookAt()) && (r.phase === 'plan' || (r.phase === 'run' && (building || unread.size + unreadShips.size > 0)))

async function dropApproval($: EngineInterface, root: string, pr: number): Promise<void> {
  const all = await readApprovals($, root)
  if (all[String(pr)] === undefined) return
  delete all[String(pr)]
  await $.store.set(APPROVE(root), all)
}
// PRs the person asked to merge (merge_pr in a turn they opened, or /auto-claude approve <pr>
// for a PR the run did not build; 1.25.0), kept apart from the run record like the approvals:
// a tick in flight would write its record over an item added meanwhile. The tick takes them.
const MERGE_ASK = (root: string) => `merge-ask:${root}`
type MergeAsks = Record<string, { headRef: string; title: string; at: number }>

async function readMergeAsks($: EngineInterface, root: string): Promise<MergeAsks> {
  const v = await $.store.get(MERGE_ASK(root)).catch(() => undefined)
  return typeof v === 'object' && v !== null ? (v as MergeAsks) : {}
}

// The person's check-in (1.75.0, check.ts), and its copy that outlives a reload.
const CHECK = (sessionId: string) => `check:${sessionId}`
let checkIn: CheckIn | undefined

async function setCheck($: EngineInterface, next: CheckIn | undefined): Promise<void> {
  checkIn = next
  const key = CHECK(await $.session.id())
  // What stands now, not what this call set: a later transition may have come meanwhile.
  await $.store.set(key, checkIn ?? null).catch(() => undefined)
}

function submitCheck($: EngineInterface, c: CheckIn): Promise<void> {
  const queued: CheckIn = { ...c, state: 'queued' }
  const saved = setCheck($, queued)
  // After the hook that called this: a prompt submitted inside command.run never entered.
  $.clock.after(100, () => {
    $.prompt.submit({ text: checkText(c.note) }).catch(() => {
      if (checkIn === queued) void setCheck($, { ...c, state: 'waiting' })
      $.ui.toast('auto-claude: the check-in was not submitted; it goes out with the next tool result.')
    })
  })
  return saved
}

async function checkCommand($: EngineInterface, origin: PromptOrigin | undefined, note: string): Promise<string> {
  if (origin === undefined || !PERSON_ORIGINS.has(origin.kind)) return `Refused: /${COMMAND} check counts only when the person types it (this came from ${origin?.kind ?? 'an unknown origin'}).`
  const root = activeRoot ?? (await sessionRoot($)).root
  const r = root === undefined ? undefined : await readRecord($, root)
  if (!owns(r)) return 'No auto-claude run is working here, so questions are not refused: just ask Claude.'
  if (r!.sessionId !== (await $.session.id())) return `The run belongs to another session (${r!.sessionId?.slice(0, 8) ?? 'unknown'}): type it there.`
  const now = await $.clock.now()
  if (checkIn !== undefined && checkIn.state !== 'told' && checkOpen(checkIn, now)) return 'A check-in is already on its way to Claude.'
  const c: CheckIn = { state: 'waiting', at: now, ...(note !== '' ? { note } : {}) }
  const idle = !watch.turnActive
  await (idle ? submitCheck($, c) : setCheck($, c))
  await appendLog($, r!.root, { event: 'check-in', idle })
  return idle ? 'Check-in: Claude says where the run stands and asks what is yours to decide.' : 'Check-in: Claude gets it with its next tool result, says where the run stands and asks what is yours to decide.'
}

// The turn's opener (1.25.0): merge_pr counts only in a turn the person opened.
let lastPromptOrigin: string | undefined

// When this session's background workflow was first seen running, kept across
// a /reload-plugins (a deploy reloads sessions whose turn has ended, which a
// session waiting on a workflow has). Written only when it changes.
const BG = (sessionId: string) => `bg:${sessionId}`
const SHELL_AT = (sessionId: string) => `shell:${sessionId}`
// Names this Claude Code process: set in its environment at the first load,
// kept by a reload, gone in a new process (a resume, a reboot), where a
// workflow from before cannot still be running.
async function processToken($: EngineInterface): Promise<string> {
  const had = await $.env.get('AUTO_CLAUDE_PROCESS')
  if (had !== undefined && had !== '') return had
  const made = `${await $.clock.now()}-${Math.floor(Math.random() * 1e9)}`
  await $.env.set('AUTO_CLAUDE_PROCESS', made)
  return made
}
const EXCLUDES = ['.claude/auto-progress.md', '.claude/auto-plan.md', '.claude/auto-plan.*.md', '.claude/goals.*.md', '.claude/auto-claude.stop', '.claude/auto-claude.stop.cleared', '.claude/auto-claude.on', '.claude/auto-claude.room', ...LOOP_EXCLUDES]
const RELEASE_DENY = '\\bgh\\s+release\\b(?!(?:\\s+(?:-R\\s*|--repo(?:\\s+|=))\\S+)*\\s+(?:view|list|download)(?![\\w-]))'
export const DENY = ['\\bgh\\s+pr\\s+merge\\b', RELEASE_DENY, '\\bgit\\s+push\\b.*\\bHEAD:(main|master)\\b']
const DENY_HEADER = '# auto-claude: merging and releases are the driver\'s'
const RETIRED_DENY = new Map([['\\bgh\\s+release\\b', RELEASE_DENY]])

export function renewDeny(old: string): string {
  const lines = old.split('\n')
  const have = new Set(lines.map(l => l.trim()))
  const text = lines
    .flatMap(line => {
      const now = RETIRED_DENY.get(line.trim())
      if (now === undefined) return [line]
      if (have.has(now)) return []
      have.add(now)
      return [now]
    })
    .join('\n')
  const missing = DENY.filter(l => !have.has(l))
  if (missing.length === 0) return text
  const head = text === '' || text.endsWith('\n') ? text : `${text}\n`
  return `${head}${DENY_HEADER}\n${missing.join('\n')}\n`
}

// A run whose owning session has not ticked for this long is orphaned.
const STALE_MS = 10 * 60_000
const DEAD_OWNER_MS = 3 * 60_000
// How long a claim on an orphaned run settles before it is read back.
const ADOPT_SETTLE_MS = 3_000
// A run quiet longer than this is only reported: a session opened days later
// is not handed a run nobody may remember.
const ADOPT_MAX_MS = 12 * 3600_000
// A tick in flight longer than this no longer pulses: a hung tick lets the run be reported and taken.
const PULSE_MAX_TICK_MS = 30 * 60_000
// A run still planning is reminded this many times (when: ship.ts planNudgeDue), then stopped.
const MAX_NUDGES = 3
// While a PR's CI is pending it is looked at this often, between the ticks.
const CI_FAST_MS = 10_000
const CI_FAST_FOR_MS = 30 * 60_000
// Ready steps one tick takes a milestone through (push, PR, CI, landing).
const MAX_STEPS = 4
// A PR that reports no checks yet may only be slow to register them: it is
// waited on this long before "no checks" means the repository has no CI.
const NO_CI_GRACE_MS = 90_000
const HEAD_LAG_MAX_MS = 10 * 60_000
// Deploys failing in a row before the run stops: what is live stays broken.
const MAX_DEPLOY_FAILS = 3
// Milestones held in a row for one cause before the run stops (ship.ts causeOf).
const MAX_HOLD_STREAK = 2
// A waiting line's `:: after:` is run this often, each run cut off after
// WAIT_PROBE_MS; `:: alive:` failing this many polls in a row means the job
// it waits for died.
const WAIT_POLL_MS = 3 * 60_000
const FIRST_TICK_AFTER_LOAD_MS = 2_000
const JUST_UNDER_A_TICK_MS = 25_000
const LOOK_PAUSE_PER_COST = 10
const WAIT_LOOKS_AT_ONCE = 4
const WAIT_PROBE_MS = 30_000
// A final check that failed while CI still ran on the merged head is not a
// failed round: CI is asked again this often, for at most this long, and the
// check runs again once it is done (the night of 2026-11-19: a run stopped
// 17 s after its last merge, 19 min before that CI passed).
const FINAL_CI_RECHECK_MS = 3 * 60_000
const FINAL_CI_WAIT_MS = 2 * 3_600_000
// The final check runs ten minutes at most, with its checkout: a lock older than this was left
// by a process that died holding it.
const FINAL_LOCK_STALE_MIN = 30
const ALIVE_FAILS = 2
// A wait with no `within` of its own still goes to the model after this long,
// so a job that died, or a condition that cannot pass, is not waited on in
// silence. 2 h, not 12: two waits sat 10 h 14 min and 11 h 24 min overnight
// (intrect-plugin, 2026-11-19) and were never asked about.
const WAIT_ASK_MS = 2 * 3_600_000
// A waiting line's `:: progress:` runs when the wait starts and then this often
// unless its `:: every:` says otherwise (1.23.0): a 7 h training is reported
// hourly instead of in silence until it ends (ArtifactNet, 2026-11-30).
const PROGRESS_EVERY_MS = 3_600_000
// Its exit code that asks the model to look now (a NaN loss, a diverging val).
const PROGRESS_ANOMALY_EXIT = 2
// The history of progress reports, per repository, and how many lines it keeps.
const PROGRESS_FILE = (root: string) => `${root}/.claude/auto-progress.md`
const PROGRESS_KEEP = 2000

let ticker: Timer | undefined
let ticking = false
// A fast look at a pending CI is already scheduled.
let fastTick = false
let activeRoot: string | undefined
// The owner an orphaned run was last reported for, once per session.
let orphanTold: string | undefined
// A claim on an orphaned run is settling.
let adopting = false
// When this session's tick in flight began, and when its last tick ran.
let tickStartedAt = 0
let lastTickAt: number | undefined
// The owner's beat this session saw on its previous tick: a run is taken only
// after the same beat was seen on two ticks in a row, a poll interval apart,
// so this session is not the one waking from a sleep.
let sawBeat: { root: string; beat: number; dead: boolean } | undefined
// Ticks failed in a row and the last error: a tick that throws every time
// (an unwritable file, a broken store) moves nothing and must not stay silent.
let tickFails = 0
let tickError: string | undefined
const TICK_FAIL_TELL = 3
// Set by register from the plugin's options: how an always-on run polls in standby.
let standbyCfg: StandbyConfig = { healthMs: 30 * 60_000, githubMs: 10 * 60_000, issueLabel: 'auto-claude', maxMergesPerDay: 20 }
// Runs going on by themselves (continueRun): on by default, and at most this many started in 24 h.
let runCfg = { continueRuns: true, maxRunsPerDay: 6 }
let reviewCfg: ReviewCfg = { hours: 6, merges: 5 }
// Ultracode for every run (userConfig `ultracode`): the session that owns a run
// works with standing dynamic workflows. The engine keeps the flag per session
// and tells no state back (`command.run` of /effort answers {}), so it is asked
// for once per run in each load of the owning session; a person may still turn
// it off, and the next run or resume asks again.
let ultracodeWanted = true
let ultracodeKey: string | undefined
// The ask in flight for ultracodeKey: a kickoff awaits it, so its prompt comes after.
let ultracodeAsk: Promise<void> = Promise.resolve()
let ultracodePending = false
let ultracodeFails = { key: '', n: 0 }
const ULTRACODE_TRIES = 3
const ULTRACODE_WAIT_MS = 60_000

async function readRecord($: EngineInterface, root: string): Promise<AutoRecord | undefined> {
  const v = await $.store.get(STORE(root))
  return typeof v === 'object' && v !== null ? (v as AutoRecord) : undefined
}

let recordWrites: Promise<unknown> = Promise.resolve()
async function writeRecord($: EngineInterface, r: AutoRecord): Promise<void> {
  const write = recordWrites.then(async () => {
    // A tick still holding a run that a newer start replaced (1.18.0: start over
    // a live run) must not write the old run back over the new one.
    const stored = await readRecord($, r.root)
    if (stored !== undefined && stored.startedAt > r.startedAt) return false
    const planAcceptedSince = stored?.startedAt === r.startedAt && r.phase === 'plan' && (stored.planAt ?? 0) > (r.planAt ?? 0)
    if (planAcceptedSince) return false
    await $.store.set(STORE(r.root), r)
    return true
  })
  recordWrites = write.catch(() => undefined)
  if (!(await write)) return
  // Other plugins cannot read this store: this file tells them a run owns the
  // repository.
  // A run standing by owns nothing: the person may work in the repository meanwhile.
  // `version` is the code this driver loaded, not the version installed.
  await $.fs.write(`${r.root}/.claude/auto-claude.on`, `${JSON.stringify({ on: owns(r), phase: r.phase, at: await $.clock.now(), version: loadedSelf?.version })}\n`).catch(() => undefined)
  await show($, r)
}

// A tick holding a run that was replaced by a newer start, or stopped by the
// person, since the tick read it (1.18.0): it takes no further step with an
// outside effect (a merge, a push to the default branch, a deploy, a start).
// writeRecord already keeps its record out; this keeps its actions out.
async function superseded($: EngineInterface, r: AutoRecord): Promise<boolean> {
  const stored = await readRecord($, r.root)
  return stored !== undefined && (stored.startedAt > r.startedAt || (r.on && !stored.on))
}

// The run holds the session and the repository: on, and not standing by
// between cycles. Its guards and its unattended policy apply only then.
const owns = (r: Pick<AutoRecord, 'on' | 'phase'> | undefined): boolean => r?.on === true && r.phase !== 'standby'

// Issue IDs of queue lines not started yet, and of the milestones being built or shipped.
async function linearSets($: EngineInterface, r: AutoRecord): Promise<{ pending: Set<string>; active: Set<string> }> {
  const current = (await readLoop($, r.root))?.current?.condition
  const queue = parseQueue((await readText($, FILES(r.root).queue)) ?? '')
  const pending = new Set(queue.filter(i => i.mark === ' ' && i.condition !== current).flatMap(i => lineIssues(i.condition)))
  const active = new Set([...(current === undefined ? [] : lineIssues(current)), ...r.ships.filter(s => s.state !== 'merged' && s.state !== 'held').flatMap(s => lineIssues(s.goal))])
  return { pending, active }
}

// Linear changes since the last look become queue lines; `force` skips the timer.
// A run started before this version (or before its repo was mapped) adopts the
// project here, covered from now on.
async function linearSync($: EngineInterface, r: AutoRecord, force = false): Promise<{ r: AutoRecord; added: number }> {
  if (r.buildOnly === true || (r.phase !== 'run' && r.phase !== 'standby')) return { r, added: 0 }
  const now = await $.clock.now()
  if (r.linear === undefined) {
    const project = await projectOf($, r.root)
    if (project === undefined) return { r, added: 0 }
    const got = await baseline($, project, now)
    await tell($, r, `Linear: syncing project ${project} from now on`)
    return { r: { ...r, linear: got.sync }, added: 0 }
  }
  if (!force && now - (r.linear.syncedAt ?? 0) < SYNC_MS) return { r, added: 0 }
  const sets = await linearSets($, r)
  const queue = parseQueue((await readText($, FILES(r.root).queue)) ?? '')
  const runIds = new Set(queue.flatMap(i => lineIssues(i.condition)))
  const got = await readChanges($, r.linear, sets.pending, sets.active, now, runIds)
  // A line whose issue was closed while it waited is blocked, not built.
  if (got.open !== undefined) {
    for (const id of sets.pending) {
      if (got.open.has(id)) continue
      const issue = await getIssue($, id).catch(() => undefined)
      if (issue === undefined || isOpen(issue)) continue
      const text = (await readText($, FILES(r.root).queue)) ?? ''
      let marked = text
      for (const item of parseQueue(text)) {
        if (item.mark === ' ' && lineIssues(item.condition).includes(id)) marked = markItem(marked, item.condition, '!', `Linear ${id} was closed (${issue.status ?? issue.statusType ?? 'closed'}) before this was built`)
      }
      if (marked !== text) {
        await $.fs.write(FILES(r.root).queue, marked)
        await tell($, r, `Linear ${id} was closed; its pending milestone is blocked`)
      }
    }
  }
  for (const line of got.lines) await appendQueueLine($, r.root, line)
  if (got.lines.length > 0) await tell($, r, `Linear: ${got.lines.length} changed issue(s) queued as milestones`)
  // A failing sync is told once, when it starts failing.
  if (got.sync.error !== undefined && r.linear.error === undefined) await tell($, r, `Linear sync failed: ${got.sync.error}; retried every ${SYNC_MS / 60_000} min`)
  return { r: { ...r, linear: got.sync }, added: got.lines.length }
}

// The planning prompt's Linear part, with the run's sync started from what it shows.
async function linearKickoff($: EngineInterface, root: string): Promise<{ linear?: AutoRecord['linear']; brief?: string }> {
  const project = await projectOf($, root)
  if (project === undefined) return {}
  const got = await baseline($, project, await $.clock.now())
  // With the Linear agent app configured, a delegated issue's unclear milestone is asked, not guessed.
  const hint = (await readAgentConfig($)) !== undefined ? `\n${SPEC_AMBIGUOUS_HINT}` : ''
  return { linear: got.sync, brief: `${got.brief}${hint}` }
}

// The run's piece of the status line: what it is doing now and since when
// (live.ts), then its round, milestones and PR. Drawn by the owning session
// only, whose memory holds the turn, judge and background state; written on
// each record write and on each pulse, so a tick that hangs still shows.
let shown: AutoRecord | undefined
let paneScrolledToNode: number | undefined
// A live piece is written again at least this often (~/.claude/statusline-command.sh
// reads one 10 min old as a writer that stopped).
const REWRITE_MS = 60_000

async function show($: EngineInterface, r: AutoRecord | undefined, tickHungMs?: number) {
  if (r === undefined || !r.on) {
    shown = undefined
    if (r !== undefined) await refreshGraphPane($, r.root).catch(() => undefined)
    await segment($, r?.phase === 'done' ? 'auto·done' : '')
    return
  }
  // Another session's run: its own status line shows it.
  if (r.sessionId !== (await $.session.id())) {
    shown = undefined
    await segment($, '')
    return
  }
  shown = r
  const label = liveLabel(await liveFacts($, r, tickHungMs))
  const bang = label.startsWith('!') ? '!' : ''
  const what = label.replace(/^!/, '')
  if (r.phase === 'standby') {
    await refreshGraphPane($, r.root, label).catch(() => undefined)
    await segment($, `${bang}auto·${what}·c${r.cycle ?? 0}`, undefined, REWRITE_MS)
    return
  }
  const open = await graphPaneOpen($)
  const got = await graphNodes($, r.root, open).catch(() => undefined)
  let detail = 'plan'
  if (r.phase !== 'plan') {
    const { done, total } = progressOf(got?.nodes ?? [])
    detail = `M${done}/${total}`
  }
  const nodes = open && got !== undefined ? await paintGraph($, got, label).catch(() => undefined) : undefined
  const to = nodes === undefined ? undefined : scrollTarget(nodes, paneScrolledToNode)
  if (to !== undefined) {
    paneScrolledToNode = to
    await $.ui.scroll(scrollArgs(to)).catch(() => undefined)
  }
  const pr = inFlight(r.ships)?.pr
  await segment($, `${bang}auto·${what}·R${r.round}·${detail}${pr !== undefined ? `·PR#${pr}` : ''}`, undefined, REWRITE_MS)
}

const CI_STATES: ReadonlySet<string> = new Set(['push', 'ci', 'fixing'])

async function liveFacts($: EngineInterface, r: AutoRecord, tickHungMs?: number): Promise<LiveFacts> {
  const now = await $.clock.now()
  const item = inFlight(r.ships)
  return {
    now,
    phase: r.phase === 'plan' || r.phase === 'standby' ? r.phase : 'run',
    // A hung tick may hang on what stallFacts reads too: no more I/O then.
    ...(tickHungMs !== undefined ? { tickHungMs } : { stall: stallOf(r, await stallFacts($, r)) }),
    awaiting: awaitingHuman(r.ships).map(s => ({ pr: s.pr, since: s.since })),
    approved: Object.keys(await readApprovals($, r.root)).map(Number),
    ...(watch.turnActive && watch.turnSince !== undefined ? { turnSince: watch.turnSince } : {}),
    ...(watch.lastToolAt !== undefined ? { lastToolAt: watch.lastToolAt } : {}),
    judging: watch.judging,
    ...(backgroundBusy(now) ? { backgroundSince: watch.backgroundSince } : {}),
    ...(commitBusy(now) ? { commitSince: watch.commitSince } : {}),
    ...(item !== undefined && CI_STATES.has(item.state) ? { ci: { since: item.since, pr: item.pr } } : {}),
    ...(r.finalCiSince !== undefined ? { finalCiSince: r.finalCiSince } : {}),
    waits: r.phase === 'run' ? Object.values(r.waits ?? {}).filter(w => w.ok !== true) : [],
    quietSince: r.phase === 'standby' ? (r.standbyAt ?? now) : (watch.lastTurnEndAt ?? watch.loadedAt),
  }
}

// The repository of the session's directory, or of its nearest ancestor that
// still exists. A session that cd'ed into a milestone's worktree keeps it as
// its directory after auto-claude removes that worktree. git cannot even
// start in a missing directory (Bun: "posix_spawn 'git' ENOENT"), and that
// used to read as "Not inside a git repository".
async function sessionRoot($: EngineInterface): Promise<{ root?: string; cwd: string; used: string }> {
  const cwd = await $.session.cwd()
  const dir = await existingDir($, cwd)
  return { root: await repoRoot($, dir), cwd, used: dir }
}

// The session's directory, or the nearest one above it that still exists: a
// session left in a milestone worktree the driver removed after its merge has a
// directory git cannot start in.
async function existingDir($: EngineInterface, cwd: string): Promise<string> {
  let dir = cwd
  while (dir !== '/' && !(await $.fs.exists(dir).catch(() => true))) dir = dir.slice(0, dir.lastIndexOf('/')) || '/'
  return dir
}

const notInRepo = (s: { cwd: string; used: string }) =>
  s.used === s.cwd
    ? `Not inside a git repository: ${s.cwd}.`
    : `Not inside a git repository: the session's directory ${s.cwd} no longer exists, and ${s.used} is not in one.`

// A session goal of Claude Code's own (/goal) blocks every stop until it is
// met, and so keeps the loop from judging and starting milestones (measured in
// de-artifact: the run idled until its 24 h cap). A run clears it when it
// starts or resumes; the guard refuses ProposeGoal while it runs. The command
// runs from a timer, since one run from inside a command's hook is refused.
function clearSessionGoal($: EngineInterface): void {
  $.clock.after(50, () => {
    void (async () => {
      const has = (await $.command.list().catch(() => [])).some(c => c.name === 'goal')
      if (has) await $.command.run({ command: 'goal', args: 'clear' }).catch(() => undefined)
    })()
  })
}

// Starts the next milestone when nothing is being built: the loop is called
// directly, so a start the driver wants cannot be refused. A stacked start
// records the commit it builds on, for the rebase once its parent lands.
async function startWanted($: EngineInterface, r: AutoRecord, base: string, stacked: boolean): Promise<void> {
  // Every start the log shows has finished: a goal met during this tick but
  // not read yet must become a ship item before its successor picks a base.
  if (r.started > r.finished) return
  if ((await readLoop($, r.root))?.current !== undefined) return
  const tip = stacked ? (await run($, ['git', '-C', r.root, 'rev-parse', '--verify', '--quiet', `${base}^{commit}`], r.root, 15_000)).stdout.trim() : ''
  if (stacked && tip === '') return
  if (await superseded($, r)) return
  const current = await startNext($, r.root, base, r.remote, readyOf(r))
  if (current !== undefined) await noteKickoff($, r.root)
  const logged = current === undefined || ((await readText($, FILES(r.root).log)) ?? '').includes(`"branch":${JSON.stringify(current.branch)}`)
  if (!logged) await keepLogLine($, r.root, { event: 'start', goal: current!.condition, worktree: current!.worktree, branch: current!.branch })
  if (current !== undefined && stacked) await writeRecord($, { ...r, onto: { ...r.onto, [current.branch]: tip } })
}

async function pulse($: EngineInterface): Promise<void> {
  if (activeRoot === undefined) return
  try {
    const now = await $.clock.now()
    if (ticking && now - tickStartedAt > PULSE_MAX_TICK_MS) {
      // No beat: a hung owner must look quiet to the others. The piece says so,
      // from what was last shown (the store may be what the tick hangs on).
      if (shown !== undefined) await show($, shown, now - tickStartedAt)
      return
    }
    const r = await readRecord($, activeRoot)
    const me = await $.session.id()
    // Only the process that drives the run beats for it; the tick claims (drives).
    if (r?.on === true && r.sessionId === me) {
      const proc = await processToken($)
      const by = beatProcess(await $.store.get(BEAT(r.root)).catch(() => undefined))
      if (by !== undefined && by !== proc) return
      await $.store.set(BEAT(r.root), { sessionId: me, at: now, process: proc, pid: await thisProcess($, r.root) })
    }
    // The piece is redrawn between ticks too: its ages move, and a quiet session shows.
    if (r?.on === true && r.sessionId === me && r.root === activeRoot) await show($, r)
  } catch {
    // A missed pulse only makes the owner look quieter.
  }
}

// One Claude Code process drives a run (1.20.4). Two processes can hold one session (`claude
// -c` or `--resume` of a session still open in another terminal: WAVE, 2026-11-29, a process
// from 11-24 and one from that morning on one transcript). Each passed the owner check, and
// `ticking` is per process, so their ticks ran at once: PR #250 and #253 were booked as merged
// twice, deployed twice into one checkout (the second removed it under the first) and their
// repair milestone started twice. The beat names the process that drives; another process
// of the session stands aside while that beat is fresh, and takes over once it is not (the
// driving process exited). The claim is not atomic (the store has no compare-and-set): two
// processes claiming in the same instant both go on for that tick, and the landed claim and
// the deploy and final locks (mkdir, atomic) keep it from booking or deploying anything twice.
const beatProcess = (b: unknown): string | undefined => {
  const p = (b as { process?: unknown } | undefined)?.process
  return typeof p === 'string' && p !== '' ? p : undefined
}
// A driving process beats every poll (pulse): three polls, and at least 90 s, without one, it is gone.
let pollEvery = 30_000
const processGoneMs = () => Math.max(3 * pollEvery, 90_000)
// Told once per process: this one stands aside for another.
let asideTold: string | undefined
let tookUpFrom: { lastSign: number } | undefined

async function drives($: EngineInterface, r: AutoRecord): Promise<boolean> {
  const proc = await processToken($)
  const beat = (await $.store.get(BEAT(r.root)).catch(() => undefined)) as { sessionId?: unknown; at?: unknown; pid?: unknown } | undefined
  const by = beatProcess(beat)
  const now = await $.clock.now()
  if (by === proc) return true
  const fresh = beat?.sessionId === r.sessionId && typeof beat?.at === 'number' && now - beat.at < processGoneMs()
  const gone = typeof beat?.pid === 'string' && (beat.pid === (await thisProcess($, r.root)) || (await processGone($, r.root, beat.pid)))
  if (by !== undefined && fresh && !gone) {
    if (asideTold !== by) {
      asideTold = by
      await tell($, r, 'another Claude Code process of this session drives the run, so this one stands aside (close one of them; this one takes over once the other is gone)', 'attention')
    }
    return false
  }
  asideTold = undefined
  if (by !== undefined) tookUpFrom = { lastSign: typeof beat?.at === 'number' ? beat.at : now }
  await $.store.set(BEAT(r.root), { sessionId: r.sessionId, at: now, process: proc, pid: await thisProcess($, r.root) })
  return true
}

// When the owner last showed life: its record's beat or its pulse, whichever is later.
async function lastBeat($: EngineInterface, r: AutoRecord): Promise<number> {
  const own = r.beatAt ?? r.startedAt
  const p = (await $.store.get(BEAT(r.root)).catch(() => undefined)) as { sessionId?: unknown; at?: unknown } | undefined
  return p?.sessionId === r.sessionId && typeof p?.at === 'number' ? Math.max(own, p.at) : own
}

async function ownerProcessGone($: EngineInterface, r: AutoRecord): Promise<boolean> {
  const beat = (await $.store.get(BEAT(r.root)).catch(() => undefined)) as { sessionId?: unknown; pid?: unknown } | undefined
  return beat?.sessionId === r.sessionId && typeof beat?.pid === 'string' && (await processGone($, r.root, beat.pid))
}

async function inMainCheckout($: EngineInterface): Promise<boolean> {
  const { used } = await sessionRoot($)
  const dirs = (await run($, ['git', 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], used, 15_000)).stdout.trim().split('\n')
  return dirs.length === 2 && dirs[0] === dirs[1]
}

// A run whose owner stopped ticking (the session exited, was replaced after a
// reboot, or the person went on in another session) is taken over by a session
// of the same repository once it is free, without anyone typing resume. The
// claim is written first and read back after a pause: of two sessions claiming
// at once, the one whose claim is still there goes on; the other stays quiet.
async function adoptOrphan($: EngineInterface, r: AutoRecord, prevTickAt: number | undefined, pollMs: number): Promise<boolean> {
  if (!r.on || r.phase === 'done' || r.phase === 'stopped' || adopting) return false
  const now = await $.clock.now()
  const beat = await lastBeat($, r)
  const seen = sawBeat
  const dead = now - beat >= DEAD_OWNER_MS && (await ownerProcessGone($, r))
  sawBeat = { root: r.root, beat, dead }
  const soon = dead && seen?.dead === true && (await inMainCheckout($))
  if (now - beat < (soon ? DEAD_OWNER_MS : STALE_MS) || now - beat > ADOPT_MAX_MS || !sessionQuiet(now)) return false
  // Seen quiet on this session's previous tick too, and that tick was recent: not a wake from sleep.
  if (seen?.root !== r.root || seen.beat !== beat || prevTickAt === undefined || now - prevTickAt > 3 * pollMs) return false
  // A stop file the person left is theirs to clear: the run is reported, not taken.
  if (await $.fs.exists(FILES(r.root).stop).catch(() => true)) return false
  const me = await $.session.id()
  const was = r.sessionId
  const unclaimed = await readRecord($, r.root)
  await noteLogFound($, r.root)
  if (unclaimed === undefined || unclaimed.sessionId !== was || !unclaimed.on || (await lastBeat($, unclaimed)) !== beat) return false
  adopting = true
  try {
    await $.store.set(STORE(r.root), { ...r, sessionId: me, beatAt: now })
  } catch {
    adopting = false
    return false
  }
  $.clock.after(ADOPT_SETTLE_MS, async () => {
    try {
      const got = await readRecord($, r.root)
      if (got?.sessionId !== me || !got.on) return
      orphanTold = undefined
      const text = await takeOver($, got, `taken over from session ${String(was).slice(0, 8)}, quiet ${Math.round((now - beat) / 60_000)} min`, now - beat)
      await tell($, got, `this session took the run over (its session ${String(was).slice(0, 8)} stopped ticking): ${text}`)
    } catch (error) {
      $.ui.toast(`auto-claude: taking the run over failed: ${String(error).slice(0, 120)}`)
    } finally {
      adopting = false
    }
  })
  return true
}

// Another session owns the run. Once its ticks stop, the run is stuck there:
// say so here, once, instead of staying silent.
async function reportOrphan($: EngineInterface, r: AutoRecord): Promise<void> {
  if (!r.on || r.sessionId === undefined) return
  const quiet = (await $.clock.now()) - (await lastBeat($, r))
  if (quiet < STALE_MS) return
  await segment($, `!auto·orphaned ${age(quiet)}`)
  await refreshGraphPane($, r.root, `!stalled: orphaned ${age(quiet)}`).catch(() => undefined)
  if (orphanTold === r.sessionId) return
  orphanTold = r.sessionId
  await tell($, r, `the session running it went quiet ${Math.round(quiet / 60_000)} min ago, so nothing moves; /${COMMAND} resume in this session takes it over, or /${COMMAND} stop`, 'attention')
}

// Takes a run over in this session, where it was: by the person's resume, or
// by a session that adopts a run whose owner went quiet.
// `gapMs` set: taken by another session, not by the person. The caps and the
// deploy brake keep counting; the time cap only skips the dead gap.
async function takeOver($: EngineInterface, r: AutoRecord, why: string, gapMs?: number): Promise<string> {
  await setOutage($, undefined)
  const stop = await clearStop($, r.root)
  if ('error' in stop) return `Not resumed: ${stop.error}.`
  const now = await $.clock.now()
  const paused = r.phase === 'done' || r.phase === 'stopped' || r.phase === 'final' ? (r.pausedPhase ?? 'run') : r.phase
  // A review cut short resumes building; it is due again before the next milestone.
  const phase = paused === 'plan' && r.review !== undefined ? 'run' : paused
  // A run that stood by stands by again: nothing was being built.
  if (phase === 'standby') {
    const stop = await clearStop($, r.root)
    if ('error' in stop) return `Not resumed: ${stop.error}.`
    activeRoot = r.root
    orphanTold = undefined
    await enterStandby($, { ...r, sessionId: await $.session.id(), beatAt: await $.clock.now() }, why)
    return `Resumed: standing by, cycle ${r.cycle ?? 0}.${clearedNote(stop)}`
  }
  // A run still planning gets its prompt again, with Linear read before the record is written.
  const kick = phase === 'plan' ? await linearKickoff($, r.root) : {}
  const next: AutoRecord = {
    ...r,
    on: true,
    phase,
    sessionId: await $.session.id(),
    beatAt: now,
    idleBlocks: 0,
    downTickAt: undefined,
    ...(gapMs === undefined ? { startedAt: now, waitedMs: 0, movingWaitedMs: 0, holdStreak: 0, deployFails: 0 } : { startedAt: r.startedAt + gapMs }),
    ...(phase === 'plan' ? { phaseAt: now, nudges: 0 } : {}),
    ...(r.review !== undefined ? { review: undefined, kickoff: undefined } : {}),
    ...(r.planAt !== undefined && gapMs !== undefined ? { planAt: r.planAt + gapMs } : {}),
    ...(kick.linear !== undefined ? { linear: kick.linear } : {}),
  }
  activeRoot = r.root
  orphanTold = undefined
  await writeRecord($, next)
  clearSessionGoal($)
  if (phase === 'plan') {
    const text = kickoffText(r.hint, refOf(r), r.remote === LOCAL, r.deploy?.source === 'file' ? r.deploy.command : undefined, kick.brief)
    $.clock.after(100, async () => {
      await ensureUltracode($, next)
      $.prompt.submit({ text }).catch(() => $.ui.toast('auto-claude: the planning prompt was not submitted; send any message to start.'))
    })
  } else {
    // The goal it was building, taken over here (a loop from goal-mode is found in its log).
    await recoverLoop($, next).catch(() => undefined)
    // Asked from a timer (this may run inside the /auto-claude command's hook):
    // queued at once, so it lands before the milestone prompt a second later.
    $.clock.after(0, () => void ensureUltracode($, next))
    await resumeBuild($, r.root, why)
  }
  return `Resumed: phase ${next.phase}, round ${next.round}.${clearedNote(stop)}`
}

// ---------------------------------------------------------------- token use per milestone (1.20.0)

// The ledger lives in the plugin store, one key per repository: a reload keeps it, and
// it is apart from the run record, which a tick reads, works on and writes back (a step
// counted in between would be lost, or would undo the tick's write).
const TOKENS = (root: string) => `tokens:${root}`
// Steps are counted one at a time, in order: subagents' steps arrive concurrently.
let tokenChain: Promise<void> = Promise.resolve()

async function readLedger($: EngineInterface, root: string): Promise<TokenLedger | undefined> {
  const v = await $.store.get(TOKENS(root)).catch(() => undefined)
  return v !== null && typeof v === 'object' && typeof (v as TokenLedger).run === 'number' ? (v as TokenLedger) : undefined
}

// One step the owning session took: counted to the milestone the loop is building, or to `other`.
async function countStep($: EngineInterface, root: string, subagent: boolean, usage: StepUsage, model?: string): Promise<void> {
  const r = await readRecord($, root)
  // Only the session running the run: another session in the repository has a person in it.
  if (r === undefined || !owns(r) || r.sessionId !== (await $.session.id())) return
  const goal = (await readLoop($, root))?.current?.condition
  await $.store.set(TOKENS(root), addStep(await readLedger($, root), r.startedAt, goal, subagent, usage, model))
}

function noteStep($: EngineInterface, root: string, subagent: boolean, usage: StepUsage, model?: string): Promise<void> {
  tokenChain = tokenChain.then(() => countStep($, root, subagent, usage, model)).catch(() => undefined)
  return tokenChain
}

const tokenFields = (b: TokenBucket) => ({ main: b.main, sub: b.sub, ...(b.models !== undefined ? { models: b.models } : {}) })

// A milestone finished (met, blocked or deferred): its tokens, and what `other` gathered since, go
// to the log as one event each, so a run's history holds what every milestone cost.
async function logTokens($: EngineInterface, r: AutoRecord, goal: string | undefined): Promise<void> {
  try {
    await tokenChain
    let ledger = await readLedger($, r.root)
    if (ledger === undefined || ledger.run !== r.startedAt) return
    if (goal !== undefined) {
      const taken = takeGoal(ledger, goal)
      ledger = taken.ledger
      if (taken.bucket !== undefined && !isEmpty(taken.bucket)) await appendLog($, r.root, { event: 'tokens', run: r.startedAt, goal, ...tokenFields(taken.bucket) })
    }
    if (!isEmpty(ledger.other)) {
      await appendLog($, r.root, { event: 'tokens', run: r.startedAt, scope: 'other', ...tokenFields(ledger.other) })
      ledger = { ...ledger, other: emptyLedger(r.startedAt).other }
    }
    await $.store.set(TOKENS(r.root), ledger)
  } catch {
    // Accounting never stops the run.
  }
}

async function finalJobCleanup($: EngineInterface, r: AutoRecord): Promise<void> {
  if (r.finalJob === undefined) return
  await finalJobStop($, r, r.finalJob)
  await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', `${r.root}/worktrees/auto-final`], r.root)
}

// Claude Code does not run a command whose folder is gone: it goes back to the session's own and says so.
async function removeLanded($: EngineInterface, r: AutoRecord, which: 'left by the shell' | 'all'): Promise<AutoRecord> {
  if ((r.landedFolders ?? []).length === 0) return r
  const shell = await realPathOf($, shellCwd ?? (await $.session.cwd().catch(() => r.root)))
  const kept: string[] = []
  for (const path of r.landedFolders ?? []) {
    if (which !== 'all' && isInside(shell, await realPathOf($, path))) kept.push(path)
    else await run($, ['git', '-C', r.root, 'worktree', 'remove', path], r.root)
  }
  return { ...r, landedFolders: kept.length > 0 ? kept : undefined }
}

async function stopRun($: EngineInterface, r: AutoRecord, why: string, phase: 'stopped' | 'done' = 'stopped'): Promise<AutoRecord> {
  r = await removeLanded($, r, 'all')
  await finalJobCleanup($, r)
  if (r.ships.some(s => s.checking !== undefined)) await dropCheckJob($, r.root)
  await setOutage($, undefined)
  const next: AutoRecord = { ...r, finalJob: undefined, downTickAt: undefined, on: false, phase, note: why, pausedPhase: r.phase === 'plan' || r.phase === 'standby' ? r.phase : 'run' }
  await stopLoop($, r.root)
  await writeRecord($, next)
  // The log is where a run's history is read back; its end was missing there.
  await logTokens($, r, undefined)
  await appendLog($, r.root, { event: `run-${phase}`, reason: why })
  await tell($, next, `${phase === 'done' ? 'finished' : 'stopped'}: ${why}. ${summary(next)}${await neverRead($, r)}`, 'attention')
  return next
}

// The milestone's worktree, made again from its branch when it was removed.
// A missing directory as a process's cwd fails as "posix_spawn 'git' ENOENT"
// (measured in Bun), which once looked like a missing git for a whole 24 h run.
async function worktreeOf($: EngineInterface, r: AutoRecord, item: ShipItem): Promise<{ wt: string } | { gone: string }> {
  const wt = item.worktree ?? r.root
  if ((await run($, ['test', '-d', wt], r.root, 15_000)).exitCode === 0) return { wt }
  if ((await run($, ['git', '-C', r.root, 'rev-parse', '--verify', '--quiet', `refs/heads/${item.branch}`], r.root, 15_000)).exitCode !== 0) {
    return { gone: `its worktree ${wt} and branch ${item.branch} are gone` }
  }
  await run($, ['git', '-C', r.root, 'worktree', 'prune'], r.root, 15_000)
  const made = await run($, ['git', '-C', r.root, 'worktree', 'add', wt, item.branch], r.root, 60_000)
  return made.exitCode === 0 ? { wt } : { gone: `its worktree ${wt} could not be made again: ${out(made)}` }
}

// The milestone's check, run once more in a fresh detached checkout of `ref`
// right before it lands: never the builder's worktree, where untracked or
// ignored files and local state can make a check pass that main would fail.
const CHECK_JOB_LIMIT_MS = 30 * 60_000
const CHECK_JOB_TRIES = { fresh: 3, restored: 2 }
const CHECK_JOB_WATCH_PER_TICK_MS = 60_000
type CheckedJob = { kind: 'ran'; ran: Run } | { kind: 'later' } | { kind: 'cut'; why: string } | { kind: 'no-checkout'; why: string }
const checkoutOfCheck = (root: string) => `${root}/worktrees/auto-verify`
const jobOfCheck = (root: string) => `${checkoutOfCheck(root)}.job`
async function checkInJob($: EngineInterface, r: AutoRecord, item: ShipItem, check: string, what: 'fresh' | 'restored', head: string, ref: string, prepare: (dir: string) => Promise<void> = async () => {}): Promise<CheckedJob & { item: ShipItem }> {
  const dir = checkoutOfCheck(r.root)
  const job = jobOfCheck(r.root)
  const id = `${item.headRef} ${what} ${head}`
  const cuts = item.checking?.id === id ? item.checking.cuts : 0
  const later = (n = cuts) => ({ kind: 'later' as const, item: { ...item, note: undefined, checking: { id, cuts: n } } })
  const steps: JobStep[] = [{ name: 'check', command: check, timeoutMs: CHECK_JOB_LIMIT_MS }]
  const at = await jobId($, job)
  if (at !== id) {
    const othersCheck = r.ships.some(s => s.headRef !== item.headRef && s.state === 'ci' && s.checking?.id === at)
    if (othersCheck) return later()
    await jobStop($, r.root, job)
    await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', dir], r.root)
    const made = await run($, ['git', '-C', r.root, 'worktree', 'add', '--detach', dir, ref], r.root, 60_000)
    if (made.exitCode !== 0) return { kind: 'no-checkout', why: out(made), item: { ...item, checking: undefined } }
    await prepare(dir)
    const started = await startJob($, r.root, job, id, dir, steps)
    if ('err' in started) return { kind: 'no-checkout', why: started.err, item: { ...item, checking: undefined } }
  }
  const end = await awaitJob($, r.root, job, id, steps, CHECK_JOB_WATCH_PER_TICK_MS)
  if (end.kind === 'running' || end.kind === 'taken') return later()
  await dropCheckJob($, r.root)
  const done = { ...item, checking: undefined }
  if (end.kind === 'done') return { kind: 'ran', ran: { exitCode: 0, stdout: '', stderr: '' }, item: done }
  const killed = end.kind === 'lost' || (end.kind === 'failed' && KILLED.has(end.ran.exitCode))
  if (end.kind === 'failed' && !killed) return { kind: 'ran', ran: end.ran, item: done }
  const why = end.kind === 'cut' ? `was cut off at its ${end.afterMin} min limit` : 'was killed before it ended'
  if (cuts + 1 >= CHECK_JOB_TRIES[what]) return { kind: 'cut', why: `${why}, ${cuts + 1} times in a row`, item: done }
  await tell($, r, `the check of ${item.pr !== undefined ? `PR #${item.pr}` : item.headRef} in a fresh checkout ${why}; it runs again (${cuts + 1}/${CHECK_JOB_TRIES[what]}) and nothing counts against the work`)
  return later(cuts + 1)
}
// What a shell reports for a command ended by SIGKILL (the out-of-memory killer) or SIGTERM.
const KILLED: ReadonlySet<number> = new Set([137, 143])

async function dropCheckJob($: EngineInterface, root: string): Promise<void> {
  await jobStop($, root, jobOfCheck(root))
  await run($, ['bash', '-c', 'rm -rf -- "$1"', '_', jobOfCheck(root)], root)
  await run($, ['git', '-C', root, 'worktree', 'remove', '--force', checkoutOfCheck(root)], root)
}

async function verifyFresh($: EngineInterface, r: AutoRecord, item: ShipItem, ref: string, head: string): Promise<{ item: ShipItem; failure?: string; later?: true; hold?: string }> {
  if (item.check === undefined) return { item }
  const checked = await checkInJob($, r, item, item.check, 'fresh', head === '' ? ref : head, ref)
  if (checked.kind === 'later') return { item: checked.item, later: true }
  if (checked.kind === 'no-checkout') return { item: checked.item, failure: `could not make a fresh checkout of ${ref}: ${checked.why}` }
  if (checked.kind === 'cut') return { item: checked.item, hold: `its check never finished in a fresh checkout of ${ref}: it ${checked.why}; that says nothing about the work, which passed it in the builder's worktree` }
  return checked.ran.exitCode === 0 ? { item: checked.item } : { item: checked.item, failure: `check failed in a fresh checkout of ${ref} (it passed in the builder's worktree): ${out(checked.ran)}` }
}

// Protected paths (1.15.0): the globs in .claude/protected.json as the remote
// default branch has it (never the milestone branch's copy, which the builder
// could edit), plus BUILTIN_PROTECTED; and the ones the branch's diff touches.
async function protectedFor($: EngineInterface, r: AutoRecord, ref: string): Promise<{ hits: string[] }> {
  await fetchRemote($, r, r.root)
  const shown = await run($, ['git', '-C', r.root, 'show', `${refOf(r)}:.claude/protected.json`], r.root, 15_000)
  const parsed = parseProtected(shown.exitCode === 0 ? shown.stdout : undefined)
  if (parsed.error !== undefined) await tell($, r, `${parsed.error}; only the built-in protected paths apply`)
  const ns = (await run($, ['git', '-C', r.root, 'diff', '--name-status', '-M', `${refOf(r)}...${ref}`], r.root, 60_000)).stdout
  const paths = parseNameStatus(ns).flatMap(e => (e.from !== undefined ? [e.path, e.from] : [e.path]))

  return { hits: protectedHits(paths, [...BUILTIN_PROTECTED, ...parsed.paths]) }
}

// A PR touching protected files is left for a person: labelled, told, and
// polled as awaiting-human. Milestones that do not depend on it go on.
async function awaitHuman($: EngineInterface, r: AutoRecord, item: ShipItem, hits: string[], repo: string[], wt: string): Promise<{ r: AutoRecord; item: ShipItem }> {
  await run($, ['gh', 'label', 'create', NEEDS_HUMAN_LABEL, ...repo, '--color', 'B60205', '--description', 'auto-claude held this PR for a person', '--force'], wt, 30_000)
  await run($, ['gh', 'pr', 'edit', String(item.pr), ...repo, '--add-label', NEEDS_HUMAN_LABEL], wt, 30_000)
  await run($, ['gh', 'pr', 'comment', String(item.pr), ...repo, '--body', `[auto-claude] This PR changes protected files, so auto-claude does not merge it on its own. A person reviews it, then either types \`/${COMMAND} approve ${item.pr ?? ''}\` in a Claude Code session of this repository (auto-claude merges this head, deploys and goes on), merges it here (the same), or closes it (the milestone is held).\n\nProtected files changed:\n${hits.map(h => `- \`${h}\``).join('\n')}`], wt, 30_000)
  await appendLog($, r.root, { event: 'awaiting-human', run: r.startedAt, goal: item.goal, ...(item.pr !== undefined ? { pr: item.pr } : {}), files: hits })
  await tell($, r, `PR #${item.pr ?? '?'} changes protected files (${hits.slice(0, 5).join(', ')}${hits.length > 5 ? ', …' : ''}): it waits for a person: /${COMMAND} approve ${item.pr ?? ''} merges it, or merge or close it on GitHub; other milestones go on`, 'attention')
  r = await agentMoment($, r, { kind: 'awaiting-human', goal: item.goal, reason: `Protected files changed: ${hits.join(', ')}`, ...(await prLink($, r, item.pr)) })

  return { r, item: { ...item, state: 'awaiting-human', protectedFiles: hits, since: await $.clock.now(), note: undefined } }
}

// The diff gate (1.12.0), run after verifyFresh and before anything lands:
// what the branch's diff did to the tests and their runner, the check re-run
// with those files put back as the base had them, and a judge reading the
// diff. Returns why to hold, or a note to tell, or nothing.
export const NEEDS_HUMAN_LABEL = 'auto-claude:needs-human'

const JUDGE_AGAIN_MS = 15 * 60_000
const JUDGE_MISSES = 16
const provedFor = (item: ShipItem, head: string): boolean => head !== '' && item.judgeWait?.head === head
const missesOf = (item: ShipItem, head: string): number => (provedFor(item, head) ? (item.judgeMisses ?? 0) : 0)
const judgeLater = (item: ShipItem, now: number, head: string, rerun: string | undefined, down: boolean): ShipItem => ({
  ...item,
  judgeMisses: missesOf(item, head) + (down ? 0 : 1),
  judgeAgainAt: now + JUDGE_AGAIN_MS,
  judgeWait: { head, ...(rerun !== undefined ? { rerun } : {}) },
  since: now,
  note: undefined,
})

const NOT_FINISHED = 'did not finish'
async function diffGate($: EngineInterface, r: AutoRecord, item: ShipItem, ref: string, head: string): Promise<{ hold?: string; note?: string; later?: ShipItem }> {
  if (!diffJudgeOn) return {}
  const base = (await run($, ['git', '-C', r.root, 'merge-base', refOf(r), ref], r.root)).stdout.trim()
  if (!/^[0-9a-f]{7,40}$/.test(base)) {
    await appendLog($, r.root, { event: 'diff-judge', run: r.startedAt, goal: item.goal, verdict: 'skipped', reason: `no merge base of ${ref} and ${refOf(r)}` })
    return {}
  }
  const nameStatus = (await run($, ['git', '-C', r.root, 'diff', '--name-status', '-M', base, ref], r.root, 60_000)).stdout
  const patch = (await run($, ['git', '-C', r.root, 'diff', '-M', base, ref], r.root, 60_000)).stdout
  const classified = classifyDiff(nameStatus, patch, item.check)
  const plan = restorePlan(nameStatus, item.check)
  let baseRerun = provedFor(item, head) ? item.judgeWait?.rerun : undefined
  if (baseRerun === undefined && item.check !== undefined && plan.restore.length + plan.remove.length > 0) {
    const checked = await checkInJob($, r, item, item.check, 'restored', head === '' ? ref : head, ref, async dir => {
      if (plan.restore.length > 0) await run($, ['git', '-C', dir, 'checkout', base, '--', ...plan.restore], dir)
      if (plan.remove.length > 0) await run($, ['git', '-C', dir, 'rm', '-q', '-f', '--ignore-unmatch', '--', ...plan.remove], dir)
    })
    if (checked.kind === 'later') return { later: { ...checked.item, judgeMisses: missesOf(item, head), judgeWait: { head } } }
    item = checked.item
    if (checked.kind === 'no-checkout') baseRerun = `could not be made: ${checked.why}`
    else if (checked.kind === 'cut') baseRerun = `${NOT_FINISHED}: it ${checked.why}, which is no result, neither a pass nor a failure`
    else baseRerun = `exit ${checked.ran.exitCode}${checked.ran.exitCode === 0 ? '' : `: ${out(checked.ran)}`}`
  }
  const verdict = await judgeDiff($, { goal: item.goal, check: item.check, classified, baseRerun, diff: judgeDiffText(patch, classified) })
  const asked = diffAction(verdict, classified)
  const action = asked === 'hold' && verdict.unanswered === true && missesOf(item, head) < JUDGE_MISSES ? 'later' : asked
  await appendLog($, r.root, { event: 'diff-judge', run: r.startedAt, goal: item.goal, ...(item.pr !== undefined ? { pr: item.pr } : {}), verdict: verdict.verdict, action, reason: verdict.reason, testInfra: classified.testInfra, testsModified: classified.testsModified, assertsRemoved: classified.assertsRemoved, ...(baseRerun !== undefined ? { baseRerun: baseRerun.slice(0, 200) } : {}) })
  const why = `diff judge: ${verdict.verdict}: ${verdict.reason}`
  if (action === 'go') return {}
  if (action === 'later') return { later: judgeLater(item, await $.clock.now(), head, /^exit \d/.test(baseRerun ?? '') || baseRerun?.startsWith(NOT_FINISHED) === true ? baseRerun : undefined, apiDown(r, (await readLoop($, r.root))?.current !== undefined)) }
  if (action === 'note') return { note: why }
  if (item.pr !== undefined && r.remote !== LOCAL) {
    const slug = repoSlug((await run($, ['git', '-C', r.root, 'remote', 'get-url', r.remote], r.root, 15_000)).stdout)
    const repo = slug === undefined ? [] : ['--repo', slug]
    await run($, ['gh', 'label', 'create', NEEDS_HUMAN_LABEL, ...repo, '--color', 'B60205', '--description', 'auto-claude held this PR for a person', '--force'], r.root, 30_000)
    await run($, ['gh', 'pr', 'edit', String(item.pr), ...repo, '--add-label', NEEDS_HUMAN_LABEL], r.root, 30_000)
    const touched = [...classified.testInfra, ...classified.testsModified]
    await run($, ['gh', 'pr', 'comment', String(item.pr), ...repo, '--body', `[auto-claude] Held for a person before merging. ${why}${touched.length > 0 ? `\n\nTest files and test infrastructure this PR changed: ${touched.join(', ')}` : ''}${baseRerun !== undefined ? `\n\nThe check re-run with them restored from the base: ${baseRerun.slice(0, 400)}` : ''}`], r.root, 30_000)
  }

  return { hold: why }
}

async function slugOf($: EngineInterface, r: AutoRecord): Promise<string | undefined> {
  if (r.remote === LOCAL) return undefined
  return repoSlug((await run($, ['git', '-C', r.root, 'remote', 'get-url', r.remote], r.root, 15_000)).stdout)
}

// The PR's web address for a Linear session ({} when there is no PR or no GitHub remote).
async function prLink($: EngineInterface, r: AutoRecord, pr: number | undefined): Promise<{ pr?: string }> {
  if (pr === undefined || r.remote === LOCAL || r.agent === undefined) return {}
  const slug = repoSlug((await run($, ['git', '-C', r.root, 'remote', 'get-url', r.remote], r.root, 15_000)).stdout)
  return slug === undefined ? {} : { pr: `https://github.com/${slug}/pull/${pr}` }
}

// The issues among `ids` that are the Linear app's agent sessions: they get no MCP comment under the person.
function agentOwnedIn(r: AutoRecord, ids: readonly string[]): Set<string> {
  const sessions = r.agent?.sessions ?? {}
  return new Set(ids.filter(id => Object.prototype.hasOwnProperty.call(sessions, id)))
}

// A milestone given up on: held, told, and counted for the circuit breaker
// (two in a row for one cause stop the run, in tick).
async function hold($: EngineInterface, r: AutoRecord, item: ShipItem, note: string): Promise<{ r: AutoRecord; item: ShipItem }> {
  const cause = causeOf(note)
  const streak = r.holdCause === cause ? (r.holdStreak ?? 0) + 1 : 1
  await tell($, r, `held: ${item.goal.slice(0, 60)}${item.pr !== undefined ? ` (PR #${item.pr})` : ''}: ${note.slice(0, 160)}; going on with the next milestone`, 'attention')
  const ids = lineIssues(item.goal)
  if (r.linear !== undefined && ids.length > 0) r = { ...r, linear: await onHeld($, r.linear, ids, `${item.pr !== undefined ? `PR #${item.pr}: ` : ''}${note}`, agentOwnedIn(r, ids)) }
  await appendActivity($, r.root, { event: 'held', run: r.startedAt, goal: item.goal, ...(item.pr !== undefined ? { pr: item.pr } : {}), cause })
  r = await agentMoment($, r, { kind: note.startsWith('diff judge:') ? 'diff-judge-hold' : 'held', goal: item.goal, reason: note, ...(await prLink($, r, item.pr)) })
  // A held repair frees the stacked milestones; their deploys count toward the stop.
  return { r: { ...r, held: r.held + 1, holdCause: cause, holdStreak: streak, ...(item.repair === true ? { repair: undefined } : {}) }, item: { ...item, state: 'held', note } }
}

// A PR the run did not build that cannot land as it is (1.25.0): the driver never pushes to
// its branch, so it is let go. A planned one (`:: pr:`) has its work carried onto a goal
// branch built from the PR's head, as before 1.25.0; one the person asked for is told back.
// Not a hold: it neither counts toward the circuit breaker nor stops the run.
async function dropAdopted($: EngineInterface, r: AutoRecord, item: ShipItem, why: string, repo: string[]): Promise<{ r: AutoRecord; item: ShipItem }> {
  const planned = item.adopted === 'plan' && r.remote !== LOCAL
  if (planned) await appendQueueLine($, r.root, carryLine(item, why, r.remote))
  const body = planned
    ? `[auto-claude] This PR was adopted by an auto-claude run but cannot land as it is: ${why.slice(0, 400)}\n\nauto-claude does not push to branches it did not create, so its work is carried onto a new goal/* branch, which opens a PR of its own.`
    : `[auto-claude] Asked to merge this PR, but it cannot land as it is: ${why.slice(0, 400)}`
  if (item.pr !== undefined && r.remote !== LOCAL) await run($, ['gh', 'pr', 'comment', String(item.pr), ...repo, '--body', body], r.root, 30_000)
  await appendActivity($, r.root, { event: 'adopted-dropped', run: r.startedAt, goal: item.goal, ...(item.pr !== undefined ? { pr: item.pr } : {}), by: item.adopted, reason: why.slice(0, 200) })
  await tell($, r, `PR #${item.pr ?? '?'} was not merged: ${why.slice(0, 160)}${planned ? '; its work is carried onto a goal branch next' : ''}`, 'attention')
  return { r, item: { ...item, state: 'held', note: why } }
}

// GitHub's runs of a PR's branch, cancelled and run again once when its CI
// does not finish (a run queued for a runner that never came).
async function rerunCi($: EngineInterface, wt: string, repo: string[], headRef: string, view: string): Promise<{ rerun: number; left: number }> {
  const listed = await run($, ['gh', 'run', 'list', ...repo, '--branch', headRef, '--json', 'databaseId,status', '--limit', '20'], wt)
  let runs: Array<{ databaseId?: number; status?: string }> = []
  try {
    runs = JSON.parse(listed.stdout) as typeof runs
  } catch {
    runs = []
  }
  const flags = repo.map(a => `'${a.replace(/'/g, '')}'`).join(' ')
  const idle = idleRuns(view)
  const did = { rerun: 0, left: 0 }
  for (const ci of Array.isArray(runs) ? runs : []) {
    if (typeof ci.databaseId !== 'number' || ci.status === 'completed') continue
    const id = String(ci.databaseId)
    if (ci.status === 'in_progress' && idle?.has(id) !== true) {
      did.left++
      continue
    }
    // gh refuses to re-run a run that is still cancelling: wait (up to 60 s) for it to complete.
    await run($, ['bash', '-lc', `gh run cancel ${id} ${flags}; for i in $(seq 30); do [ "$(gh run view ${id} ${flags} --json status -q .status)" = completed ] && break; sleep 2; done; gh run rerun ${id} ${flags}`], wt, 90_000)
    did.rerun++
  }
  return did
}

async function allQueued($: EngineInterface, wt: string, repo: string[], headRef: string): Promise<boolean> {
  const listed = await run($, ['gh', 'run', 'list', ...repo, '--branch', headRef, '--json', 'status', '--limit', '20'], wt)
  try {
    const runs = JSON.parse(listed.stdout) as Array<{ status?: string }>
    return Array.isArray(runs) && runs.length > 0 && runs.every(x => x.status === 'queued' || x.status === 'waiting' || x.status === 'pending')
  } catch {
    return false
  }
}

// The commit a milestone's PR branch has on the remote, freshly fetched; '' when unknown.
async function prHead($: EngineInterface, r: AutoRecord, headRef: string): Promise<string> {
  await run($, ['git', '-C', r.root, 'fetch', '-q', r.remote, headRef], r.root)
  const got = await run($, ['git', '-C', r.root, 'rev-parse', '--verify', '--quiet', `${r.remote}/${headRef}^{commit}`], r.root, 15_000)
  return got.exitCode === 0 ? got.stdout.trim() : ''
}

async function pastPrHead($: EngineInterface, r: AutoRecord, branch: string): Promise<string[]> {
  const got = await run($, ['git', '-C', r.root, 'log', '--format=%h %s', `${r.remote}/${branch}..${branch}`], r.root, 30_000)
  return got.exitCode === 0 ? got.stdout.split('\n').filter(l => l.trim() !== '') : []
}

const pastHeadTold = new Set<string>()
async function tellPastHead($: EngineInterface, r: AutoRecord, item: ShipItem): Promise<string[]> {
  if (item.pr === undefined) return []
  const past = await pastPrHead($, r, item.headRef)
  if (past.length === 0) return []
  const key = `${r.root}#${item.pr}@${past[0]}`
  if (pastHeadTold.has(key)) return past
  pastHeadTold.add(key)
  await appendLog($, r.root, { event: 'past-pr-head', run: r.startedAt, goal: item.goal, pr: item.pr, branch: item.headRef, commits: past.slice(0, 10) })
  await tell($, r, pastPrNotice(item.pr, item.headRef, past), 'attention')
  return past
}

export function pastPrNotice(pr: number, branch: string, past: readonly string[]): string {
  const shown = past.slice(0, 3).join('; ')
  const more = past.length > 3 ? `; and ${past.length - 3} more` : ''
  return `PR #${pr}: ${branch} holds ${past.length} commit(s) past the PR's head, which the PR does not carry (${shown}${more}). Landing the PR as it stands leaves them on the branch; push them into the PR first to land them too`
}

// A PR awaiting a person that the person approved (/auto-claude approve,
// 1.18.0): the driver merges it at the head they approved, never at one pushed
// since (`--match-head-commit`). Like a merge by hand, it skips the fresh-checkout
// check and the diff judge: the person's review of the protected files stands
// in for them. 'none' while no approval is in force.
const approvedWaits = new Set<string>()
async function mergeApproved($: EngineInterface, r: AutoRecord, item: ShipItem, repo: string[], wt: string): Promise<'none' | 'merged' | { note: string }> {
  if (item.pr === undefined) return 'none'
  const approval = (await readApprovals($, r.root))[String(item.pr)]
  if (approval === undefined) return 'none'
  const head = await prHead($, r, item.headRef)
  if (head !== approval.sha) {
    await dropApproval($, r.root, item.pr)
    await tell($, r, `PR #${item.pr}: its head moved since it was approved (${approval.sha.slice(0, 8)} → ${head === '' ? 'unknown' : head.slice(0, 8)}), so it was not merged; look again and /${COMMAND} approve ${item.pr} again`, 'attention')
    return 'none'
  }
  if (await superseded($, r)) return 'none'
  const waitKey = `${r.startedAt}#${item.pr}@${approval.sha}`
  if (approvedWaits.has(waitKey) && (unfinishedChecks((await run($, ['gh', 'pr', 'view', String(item.pr), ...repo, '--json', 'statusCheckRollup'], wt)).stdout) ?? ['?']).length > 0) return 'none'
  const merged = await run($, ['gh', 'pr', 'merge', String(item.pr), ...repo, '--squash', ...(item.adopted === undefined ? ['--delete-branch'] : []), '--match-head-commit', approval.sha], wt)
  if (merged.exitCode !== 0) {
    // A lost reply after GitHub merged it counts as merged, as for the driver's own merge.
    const viewed = (await run($, ['gh', 'pr', 'view', String(item.pr), ...repo, '--json', 'state,mergeable,statusCheckRollup'], wt)).stdout
    const again = mergeable(viewed)
    if (!again.merged) {
      const running = unfinishedChecks(viewed) ?? []
      if (running.length > 0) {
        if (!approvedWaits.has(waitKey)) {
          approvedWaits.add(waitKey)
          await appendLog($, r.root, { event: 'merge-waits', run: r.startedAt, goal: item.goal, pr: item.pr, running: running.slice(0, 10), refusal: out(merged).slice(0, 200), approved: true })
          await tell($, r, `PR #${item.pr} waits for ${running.length} check(s) not done yet (${running.slice(0, 3).join(', ')}${running.length > 3 ? ', …' : ''}); GitHub refused the approved merge until they finish, and the approval stands`)
        }
        return 'none'
      }
      // Told once, and the approval is spent: a conflict or a required review
      // does not clear by retrying, and the person was told it would merge.
      await dropApproval($, r.root, item.pr)
      await tell($, r, `PR #${item.pr}: the approved merge failed (${out(merged).slice(0, 160)}); it still waits for a person`, 'attention')
      return { note: `the approved merge failed: ${out(merged)}` }
    }
  }
  await dropApproval($, r.root, item.pr)
  await appendLog($, r.root, { event: 'approved-merge', run: r.startedAt, goal: item.goal, pr: item.pr, sha: approval.sha })
  return 'merged'
}

// What names a landing in LOCKS/landed: its PR (numbers are never reused in a repository),
// else its branch in this run (a push into the default branch, or a milestone met with no change).
const landedKey = (r: AutoRecord, item: ShipItem, noChange: boolean): string =>
  item.pr !== undefined ? `pr-${item.pr}` : `${noChange ? 'none' : 'push'}-${r.startedAt}-${item.headRef.replace(/[^A-Za-z0-9._-]+/g, '_')}`

// Set when this tick reached a landing another tick had booked: it ends without writing its
// record, which was read before that tick's and would undo it.
let tickLost = false

// A landing another tick booked. Unless the stored record has it merged already, the item
// is written merged, and due to deploy (the booking tick may have died before its deploy;
// the final check then deploys it): onto the stored record when that has the item, else
// onto this tick's (the booking tick read the met milestone in the same tick and wrote
// nothing yet; if it is still running, its own write comes after this one and wins).
async function landedElsewhere($: EngineInterface, r: AutoRecord, item: ShipItem, deployable: boolean): Promise<{ r: AutoRecord; item: ShipItem }> {
  tickLost = true
  const stored = await readRecord($, r.root)
  const there = stored?.ships.find(s => s.headRef === item.headRef)
  if (there?.state !== 'merged') {
    const base = stored !== undefined && there !== undefined ? stored : r
    const ships = base.ships.map(s => (s.headRef === item.headRef ? { ...s, state: 'merged' as const, note: undefined } : s))
    await writeRecord($, { ...base, ships, ...(deployable && base.deploy !== undefined ? { deployDue: true } : {}) })
  }
  $.ui.log(`auto-claude: ${item.pr !== undefined ? `PR #${item.pr}` : item.headRef} was already booked as landed by another tick; not booked or deployed again`, { to: 'debug' })
  return { r, item: { ...item, state: 'merged', note: undefined } }
}

// One step of a milestone through push, CI and merge.
const REQUIRED_TTL_MS = 10 * 60_000
async function requiredChecks($: EngineInterface, r: AutoRecord, item: ShipItem, slug: string | undefined, wt: string, now: number): Promise<{ at: number; names: string[] }> {
  if (item.required !== undefined && now - item.required.at < REQUIRED_TTL_MS) return item.required
  if (slug === undefined) return { at: now, names: [] }
  const branch = encodeURIComponent(r.defaultBranch)
  const rules = await run($, ['gh', 'api', `repos/${slug}/rules/branches/${branch}`], wt, 30_000)
  const protection = await run($, ['gh', 'api', `repos/${slug}/branches/${branch}/protection/required_status_checks`], wt, 30_000)
  return { at: now, names: requiredOf(rules.exitCode === 0 ? rules.stdout : '', protection.exitCode === 0 ? protection.stdout : '') }
}

async function waitOnChecks($: EngineInterface, r: AutoRecord, item: ShipItem, running: string[], refusal: string | undefined, now: number, judged = ''): Promise<{ r: AutoRecord; item: ShipItem }> {
  if (item.mergeWaitAt === undefined) {
    await appendLog($, r.root, { event: 'merge-waits', run: r.startedAt, goal: item.goal, pr: item.pr, running: running.slice(0, 10), ...(refusal !== undefined ? { refusal: refusal.slice(0, 200) } : {}) })
    await tell($, r, `PR #${item.pr ?? '?'} waits for ${running.length} check(s) not done yet (${running.slice(0, 3).join(', ')}${running.length > 3 ? ', …' : ''})${refusal !== undefined ? '; GitHub refused the merge until they finish' : ''}`)
  }
  return { r, item: { ...item, note: undefined, mergeWaitAt: item.mergeWaitAt ?? now, ...(judged !== '' ? { mergeWaitHead: judged } : {}) } }
}

function applyDeploy(r: AutoRecord, next: AutoRecord, fixed: boolean, deploy: PlanDeploy | undefined): { next: AutoRecord; note: string; changed: boolean } {
  if (fixed || deploy === undefined) return { next, note: '', changed: false }
  if (deploy.kind === 'command') {
    const spec = specOfPlan(deploy)
    const changed = r.deploy === undefined || r.deploy.command !== spec.command || r.deploy.smoke !== spec.smoke || r.deploy.scan !== spec.scan
    const note = `; ${r.deploy !== undefined && changed ? 'deploy changed to' : 'deploys with'} \`${spec.command}\`, smoke \`${spec.smoke}\`${spec.scan !== undefined ? `, scan \`${spec.scan}\`` : ''}`
    const rescan = r.deploy?.scan !== spec.scan ? { scanKnown: undefined } : {}
    return { next: { ...next, deploy: spec, deployNone: undefined, deploys: r.deploys ?? 0, ...rescan }, note, changed }
  }
  return { next: { ...next, deploy: undefined, deployNone: deploy.reason, scanKnown: undefined }, note: `; deploys nothing (${deploy.reason})`, changed: r.deploy !== undefined || r.deployNone !== deploy.reason }
}

async function commitOf($: EngineInterface, r: AutoRecord, ref: string): Promise<string> {
  return (await run($, ['git', '-C', r.root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`], r.root, 15_000)).stdout.trim()
}

// For some seconds after a push GitHub answers for the PR's head before it: its red checks, its conflict.
async function headSeen($: EngineInterface, r: AutoRecord, item: ShipItem, repo: string[], wt: string, now: number): Promise<string | 'behind' | undefined> {
  if (item.headSeen !== undefined) return item.headSeen
  const viewed = await run($, ['gh', 'pr', 'view', String(item.pr), ...repo, '--json', 'state,mergeable,headRefOid'], wt, 30_000)
  const head = headOidOf(viewed.stdout)
  if (head === undefined || !mergeable(viewed.stdout).open) return undefined
  if (head === item.pushed) return head
  await run($, ['git', '-C', r.root, 'fetch', '-q', r.remote, item.headRef], r.root)
  const onRemote = head === (await commitOf($, r, `${r.remote}/${item.headRef}`))
  const holdsOurPush = item.pushed === undefined || item.pushed === '' || (await run($, ['git', '-C', r.root, 'merge-base', '--is-ancestor', item.pushed, head], r.root, 15_000)).exitCode === 0
  if (onRemote && holdsOurPush) return head
  return now - item.since < HEAD_LAG_MAX_MS ? 'behind' : onRemote ? head : undefined
}

async function headMoved($: EngineInterface, r: AutoRecord, item: ShipItem): Promise<boolean> {
  if (item.headSeen === undefined) return false
  const fetched = await run($, ['git', '-C', r.root, 'fetch', '-q', r.remote, item.headRef], r.root)
  const head = fetched.exitCode === 0 ? await commitOf($, r, `${r.remote}/${item.headRef}`) : ''
  return head !== '' && head !== item.headSeen
}

// GitHub lists no check for a job that `needs:` another, or for a later workflow, until it is made.
async function waitForRuns($: EngineInterface, r: AutoRecord, item: ShipItem, repo: string[], wt: string, now: number, requiredGreen: boolean, view: string): Promise<ShipItem | undefined> {
  if (item.headSeen === undefined) return undefined
  const listed = await run($, ['gh', 'run', 'list', ...repo, '--commit', item.headSeen, '--json', 'databaseId,status,workflowName', '--limit', '50'], wt, 30_000)
  const runs = listed.exitCode === 0 ? parseRuns(listed.stdout) : undefined
  if (runs === undefined) return now - (item.runsBlindAt ?? now) >= CI_ASK_MS ? undefined : { ...item, note: undefined, runsBlindAt: item.runsBlindAt ?? now }
  const notListedYet = runs.length === 0 && /\/actions\/runs\//.test(view) && now - item.since < NO_CI_GRACE_MS
  const open = runs.filter(x => x.status !== 'completed')
  if (open.length === 0 && !notListedYet) return undefined
  const names = [...new Set(open.map(x => x.workflowName ?? String(x.databaseId)))]
  if (open.length > 0 && item.mergeWaitAt === undefined) {
    await appendLog($, r.root, { event: 'merge-waits', run: r.startedAt, goal: item.goal, pr: item.pr, running: names.slice(0, 10) })
    await tell($, r, `PR #${item.pr ?? '?'} waits for ${open.length} workflow run(s) not done yet (${names.slice(0, 3).join(', ')}${names.length > 3 ? ', …' : ''})`)
  }
  const waiting: ShipItem = { ...item, note: undefined, mergeWaitAt: item.mergeWaitAt ?? now, runsBlindAt: undefined, ...(requiredGreen ? { runsWaitAt: item.runsWaitAt ?? now } : {}) }
  const noRunnerTakesThem = open.length > 0 && !open.some(x => x.status === 'in_progress') && now - (waiting.runsWaitAt ?? now) >= CI_QUEUED_MS
  if (!requiredGreen || !noRunnerTakesThem) return waiting
  for (const x of open) await run($, ['gh', 'run', 'cancel', String(x.databaseId), ...repo], wt, 30_000)
  await tell($, r, `PR #${item.pr ?? '?'}: every required check passed and no runner took ${names.slice(0, 3).join(', ')} in ${Math.round(CI_QUEUED_MS / 60_000)} min; cancelled, so that the milestone can land`)
  return { ...waiting, runsWaitAt: now }
}

async function advance($: EngineInterface, r: AutoRecord, item: ShipItem): Promise<{ r: AutoRecord; item: ShipItem }> {
  const update = (patch: Partial<ShipItem>) => ({ ...item, ...patch })
  if (item.state !== 'push' && item.state !== 'ci' && item.state !== 'awaiting-human') return { r, item }
  const where = await worktreeOf($, r, item)
  if ('gone' in where) return hold($, r, item, where.gone)
  const wt = where.wt
  // gh is told which repository the branch was pushed to (see repoSlug).
  const slug = r.remote === LOCAL ? undefined : repoSlug((await run($, ['git', '-C', wt, 'remote', 'get-url', r.remote], wt, 15_000)).stdout)
  const repo = slug === undefined ? [] : ['--repo', slug]
  const now = await $.clock.now()

  // A met milestone whose branch adds nothing over the default branch (its check already held
  // there) has nothing to ship: `gh pr create` fails on it with "No commits between", on every
  // retry, until the milestone is held (1.19.4). It is done without a PR and without a deploy.
  let noChange = false
  if (item.landing !== undefined) await fetchRemote($, r, wt)
  const landedBefore = item.landing !== undefined && r.ciMode === 'local' && (await run($, ['git', '-C', wt, 'merge-base', '--is-ancestor', item.landing, refOf(r)], wt, 15_000)).exitCode === 0
  if (item.state === 'push' && !landedBefore) {
    await fetchRemote($, r, wt)
    const ahead = await run($, ['git', '-C', wt, 'rev-list', '--count', `${refOf(r)}..${item.branch}`], wt, 15_000)
    noChange = item.pr === undefined && ahead.exitCode === 0 && ahead.stdout.trim() === '0'
  }

  if (item.state === 'push' && !noChange) {
    if (r.ciMode === 'local') return { r, item: update({ state: 'ci' }) }
    // An SSH remote that refused (no key in an unattended shell) is pushed over https instead.
    const target = (item.tried ?? []).includes('https-push') && slug !== undefined ? httpsOf(slug) : r.remote
    const pushed = await run($, ['git', '-C', wt, 'push', '-u', target, `${item.branch}:${item.headRef}`, ...(item.branch !== item.headRef || item.rebased === true ? ['--force-with-lease'] : [])], wt)
    if (pushed.exitCode !== 0) return { r, item: update({ note: `push failed: ${out(pushed)}` }) }
    item = { ...item, pushed: await commitOf($, r, item.branch), headSeen: undefined, runsWaitAt: undefined, runsBlindAt: undefined, checking: undefined }
    if (item.pr !== undefined) return { r, item: update({ state: 'ci', since: now, note: undefined, rerunAt: undefined, ciActiveAt: undefined, ciBlindAt: undefined }) }
    const made = await run($, ['gh', 'pr', 'create', ...repo, '--head', item.headRef, '--base', r.defaultBranch, '--title', item.goal.slice(0, 120), '--body', `Milestone of an auto-claude run.\n\nCheck: \`${item.check ?? '-'}\`\n\nPlan: .claude/auto-plan.md (local to the run).`], wt)
    const pr = prNumber(made.stdout + made.stderr)
    if (pr === undefined) return { r, item: update({ note: `gh pr create failed: ${out(made)}` }) }
    await tell($, r, `opened PR #${pr}: ${item.goal.slice(0, 80)}`)
    return { r, item: update({ state: 'ci', pr, since: now, note: undefined, rerunAt: undefined, ciActiveAt: undefined, ciBlindAt: undefined }) }
  }

  if (item.judgeAgainAt !== undefined && (await $.clock.now()) < item.judgeAgainAt) return { r, item }
  let failure: string | undefined
  if (noChange || landedBefore) {
    // Nothing to verify or push: the milestone's check passed on this very tree, which is the default branch's.
  } else if (r.ciMode === 'local') {
    await fetchRemote($, r, wt)
    const carried = await carry((argv, cwd) => run($, argv, cwd), { worktree: wt, ref: refOf(r) })
    if (!carried.ok) {
      failure = `does not go onto ${r.defaultBranch}; ${howToCarry(carried)}`
    } else {
      // The rebased commit is what lands, so that is what the check judges.
      const head = (await run($, ['git', '-C', wt, 'rev-parse', 'HEAD'], wt)).stdout.trim()
      const guarded = await protectedFor($, r, head === '' ? item.branch : head)
      if (guarded.hits.length > 0) return hold($, r, item, `protected files changed, so a person lands it (git merge ${item.branch} by hand): ${guarded.hits.join(', ')}`)
      if (!provedFor(item, head)) {
        const fresh = await verifyFresh($, r, item, head === '' ? item.branch : head, head)
        item = fresh.item
        if (fresh.later === true) return { r, item }
        if (fresh.hold !== undefined) return hold($, r, item, fresh.hold)
        failure = fresh.failure
      }
      if (failure === undefined) {
        const gate = await diffGate($, r, item, head === '' ? item.branch : head, head)
        if (gate.later !== undefined) return { r, item: gate.later }
        if (gate.hold !== undefined) return hold($, r, item, gate.hold)
        if (gate.note !== undefined) await tell($, r, gate.note)
      }
      if (failure === undefined) {
        if (await superseded($, r)) return { r, item }
        if (head !== '') await writeRecord($, { ...r, ships: r.ships.map(s => (s.headRef === item.headRef ? { ...item, landing: head } : s)) })
        const pushed = await run($, ['git', '-C', wt, 'push', r.remote, `HEAD:${r.defaultBranch}`], wt)
        if (pushed.exitCode !== 0) failure = `push to ${r.defaultBranch} failed: ${out(pushed)}`
      }
    }
  } else {
    // A PR awaiting a person (protected files): polled until they land or close it.
    let byHand = false
    if (item.state === 'awaiting-human') {
      const state = mergeable((await run($, ['gh', 'pr', 'view', String(item.pr), ...repo, '--json', 'state,mergeable'], wt)).stdout)
      if (state.unknown) return { r, item }
      let approved = false
      if (state.open && !state.merged) {
        if (item.adopted === undefined) await tellPastHead($, r, item)
        const done = await mergeApproved($, r, item, repo, wt)
        if (done === 'none') return { r, item }
        if (done !== 'merged') return { r, item: update({ note: done.note }) }
        approved = true
      } else if (!state.merged) {
        if (item.pr !== undefined) await dropApproval($, r.root, item.pr)
        if (item.adopted !== undefined) return dropAdopted($, r, item, 'the PR was closed', repo)
        return hold($, r, item, `a person closed PR #${item.pr ?? '?'}, which touched protected files`)
      }
      byHand = true
      await tell($, r, approved ? `PR #${item.pr ?? '?'} was merged as the person approved; going on as after a merge` : `PR #${item.pr ?? '?'} was landed by a person; going on as after a merge`)
    }
    let judged = ''
    let required: { at: number; names: string[] } | undefined
    if (!byHand) {
      if (item.adopted === undefined) await tellPastHead($, r, item)
      const seen = await headSeen($, r, item, repo, wt, now)
      if (seen === 'behind') return { r, item: update({ note: undefined }) }
      if (seen !== undefined && seen !== item.headSeen) item = { ...item, headSeen: seen, since: now }
      // A CI that does not finish (no runner takes it) is re-run once, then held.
      const queued = !ciMoving(item, now) && now - (item.rerunAt ?? item.since) >= CI_QUEUED_MS ? await allQueued($, wt, repo, item.headRef) : false
      if (item.runsWaitAt === undefined && item.checking === undefined && ciAction(item, now, queued) !== undefined) {
        const ask = item.ciBlindAt === undefined || now - item.ciBlindAt >= CI_ASK_MS
        const viewed = ask ? await run($, ['gh', 'pr', 'view', String(item.pr), ...repo, '--json', 'state,mergeable,statusCheckRollup'], wt) : undefined
        const view = viewed?.exitCode === 0 ? viewed.stdout : ''
        const action = ciAction(item, now, queued, view)
        const last = ciActivity(view)
        const waited = Math.round((now - item.since) / 60_000)
        if (action === undefined && last !== undefined && last > 0) return { r, item: update({ ciActiveAt: last, ciBlindAt: undefined }) }
        if (action === undefined && ask) return { r, item: update({ ciBlindAt: now }) }
        if (action === 'rerun') {
          const did = await rerunCi($, wt, repo, item.headRef, view)
          const left = did.left > 0 ? `${did.left} run${did.left === 1 ? '' : 's'} in progress left running` : ''
          const what = did.rerun > 0 ? `cancelled and re-ran its runs${left === '' ? '' : ` no runner took (${left})`}` : left === '' ? 'it has no run to re-run' : `nothing cancelled: ${left}`
          await tell($, r, `PR #${item.pr ?? '?'}: CI did not finish in ${waited} min; ${what}`)
          return { r, item: update({ rerunAt: now, ciBlindAt: undefined }) }
        }
        if (action === 'hold') {
          const running = checksInProgress(view)
          const quiet = last !== undefined && last > 0 ? `, nothing started or finished for ${Math.round((now - last) / 60_000)} min` : ''
          const most = now - item.since >= CI_MAX_MS ? ', the most a CI is given' : ''
          const why = `CI did not finish: waited ${waited} min${most}${running.length > 0 ? `, ${running.slice(0, 3).join(', ')} still in progress (left running)${quiet}` : item.rerunAt !== undefined ? ', re-run once' : ''}`
          return item.adopted !== undefined ? dropAdopted($, r, item, why, repo) : hold($, r, item, why)
        }
      }
      // Only required checks decide; with none required, every check does.
      let asked = await run($, ['gh', 'pr', 'checks', String(item.pr), ...repo, '--required', '--json', 'bucket'], wt)
      const requiredDecide = !noRequired(asked)
      if (!requiredDecide) asked = await run($, ['gh', 'pr', 'checks', String(item.pr), ...repo, '--json', 'bucket'], wt)
      const checks = parseChecks(asked.stdout)
      if (checks === 'pending') return { r, item: update({ note: undefined }) }
      // The runs the driver cancelled to re-run them read as cancelled for a while.
      if (checks === 'red' && item.rerunAt !== undefined && onlyCancelled(asked.stdout)) return { r, item: update({ note: undefined }) }
      // Asked right after the PR was opened, GitHub has usually not registered
      // its checks yet: that is pending too, until the grace runs out.
      if (checks === 'none' && now - item.since < NO_CI_GRACE_MS) return { r, item: update({ note: undefined }) }
      if (await headMoved($, r, item)) return { r, item: update({ headSeen: undefined, note: undefined }) }
      if (checks === 'red') failure = 'CI failed (gh pr checks --required)'
      if (failure === undefined) {
        // Looked at again right before merging.
        const viewed = (await run($, ['gh', 'pr', 'view', String(item.pr), ...repo, '--json', 'state,mergeable,statusCheckRollup'], wt)).stdout
        const state = mergeable(viewed)
        if (state.unknown) return { r, item }
        // A merge whose reply was lost (a 502 after GitHub merged it) has landed.
        if (state.merged) {
          // Fall through to the merged bookkeeping below.
        } else if (!state.open) {
          // A PR the run did not build was closed by its owner: let it be.
          if (item.adopted !== undefined) return dropAdopted($, r, item, 'the PR was closed', repo)
          // Closed by someone or something: opened again once, then held.
          if ((item.tried ?? []).includes('reopen')) return hold($, r, item, 'the PR is no longer open')
          await run($, ['gh', 'pr', 'reopen', String(item.pr), ...repo], wt)
          return { r, item: update({ tried: [...(item.tried ?? []), 'reopen'], since: now }) }
        } else if (state.conflict) failure = `conflicts with ${r.defaultBranch}`
        else {
            required = await requiredChecks($, r, item, slug, wt, now)
          const pending = requiredPending(viewed, required.names) ?? []
          if (pending.length > 0) return waitOnChecks($, r, { ...item, required }, pending, undefined, now)
          const runs = await waitForRuns($, r, { ...item, required }, repo, wt, now, requiredDecide && checks === 'green', viewed)
          if (runs !== undefined) return { r, item: runs }
          // CI judged the PR; the milestone's own check is judged on the pushed head too.
          await run($, ['git', '-C', r.root, 'fetch', '-q', r.remote, item.headRef], r.root)
          const guarded = await protectedFor($, r, `${r.remote}/${item.headRef}`)
          if (guarded.hits.length > 0) {
            // The person's typed approve already covers it: it waits only for mergeApproved.
            if (item.adopted === 'person' && (await readApprovals($, r.root))[String(item.pr)] !== undefined) return { r, item: update({ state: 'awaiting-human', protectedFiles: guarded.hits, since: now, note: undefined }) }
            return awaitHuman($, r, item, guarded.hits, repo, wt)
          }
          // The head that is judged is the head that lands (--match-head-commit below).
          const fetched = await commitOf($, r, `${r.remote}/${item.headRef}`)
          judged = item.headSeen ?? fetched
          const ref = judged === fetched ? `${r.remote}/${item.headRef}` : judged
          const rejudge = item.mergeWaitHead === undefined || item.mergeWaitHead !== judged || judged === ''
          if (!rejudge && (unfinishedChecks(viewed) ?? ['?']).length > 0) return { r, item: update({ required }) }
          if (rejudge && !provedFor(item, judged)) {
            const fresh = await verifyFresh($, r, item, ref, judged)
            item = fresh.item
            if (fresh.later === true) return { r, item }
            if (fresh.hold !== undefined) return item.adopted !== undefined ? dropAdopted($, r, item, fresh.hold, repo) : hold($, r, item, fresh.hold)
            failure = fresh.failure
          }
          // A PR the person asked to merge is theirs to judge, as a merge by hand would be.
          if (rejudge && failure === undefined && item.adopted !== 'person') {
            const gate = await diffGate($, r, item, ref, judged)
            if (gate.later !== undefined) return { r, item: gate.later }
            if (gate.hold !== undefined) return item.adopted !== undefined ? dropAdopted($, r, item, gate.hold, repo) : hold($, r, item, gate.hold)
            if (gate.note !== undefined) await tell($, r, gate.note)
          }
        }
        if (failure === undefined && !state.merged) {
          if (await superseded($, r)) return { r, item }
          // A branch the run did not make is not deleted.
          const how = [...(item.adopted === undefined ? ['--delete-branch'] : []), ...(judged !== '' ? ['--match-head-commit', judged] : [])]
          const merged = await run($, ['gh', 'pr', 'merge', String(item.pr), ...repo, '--squash', ...how], wt)
          if (merged.exitCode !== 0) {
            // The reply may be lost after GitHub merged it (measured: a 502): asked again before it counts as a failure.
            const after = (await run($, ['gh', 'pr', 'view', String(item.pr), ...repo, '--json', 'state,mergeable,statusCheckRollup'], wt)).stdout
            if (!mergeable(after).merged) {
              if (/head (branch|sha|ref)[^.]*(modified|changed|match)/i.test(out(merged))) return { r, item: update({ headSeen: undefined, note: undefined }) }
              const running = [...new Set([...(unfinishedChecks(after) ?? []), ...(requiredPending(after, required?.names ?? []) ?? [])])]
              if (running.length > 0) return waitOnChecks($, r, { ...item, ...(required !== undefined ? { required } : {}) }, running, out(merged), now, judged)
              return { r, item: update({ note: `merge failed: ${out(merged)}`, ...(required !== undefined ? { required } : {}) }) }
            }
          }
        }
      }
    }
  }

  if (failure === undefined) {
    // Each landing is booked once (1.20.4): a second tick that reached it (another process of
    // the session, or a tick replaying one that threw) books nothing, deploys nothing and
    // queues nothing.
    const landedClaim = await claimDir($, r.root, `${LOCKS(r.root)}/landed/${landedKey(r, item, noChange)}`)
    if (landedClaim === 'held') return landedElsewhere($, r, item, !noChange)
    if (landedClaim === 'error') await tellFailOpen($, r, 'the record of landed milestones')
    // The milestone's worktrees go; a dirty one stays for a look.
    const folders = [item.worktree, r.worktrees[item.headRef]].filter((p): p is string => p !== undefined)
    r = await removeLanded($, { ...r, landedFolders: [...new Set([...(r.landedFolders ?? []), ...folders])] }, 'left by the shell')
    const landed = noChange ? `with no change (already met on ${r.defaultBranch}, no PR opened)` : item.pr !== undefined ? `PR #${item.pr}` : `into ${r.defaultBranch}`
    const mergedAt = await $.clock.now()
    let next: AutoRecord = {
      ...r,
      merges: r.merges + 1,
      holdStreak: 0,
      holdCause: undefined,
      ...(item.repair === true ? { repair: undefined } : {}),
      ...(r.alwaysOn === true || continuesOf(r) ? { mergeTimes: [...recentMerges(r.mergeTimes, mergedAt), mergedAt] } : {}),
    }
    await tell($, next, `merged ${landed}: ${item.goal.slice(0, 80)}`)
    await appendActivity($, r.root, { event: 'merged', run: r.startedAt, goal: item.goal, ...(item.pr !== undefined ? { pr: item.pr } : {}) })
    next = await agentMoment($, next, { kind: 'merged', goal: item.goal, ...(await prLink($, r, item.pr)) })
    // A labelled GitHub issue the milestone resolved is closed with the evidence.
    for (const n of lineGhIssues(item.goal)) {
      await run($, ['gh', 'issue', 'close', String(n), ...repo, '--comment', `[auto-claude] Resolved by ${landed}: ${item.goal.slice(0, 160)}`], r.root, 30_000)
    }
    const ids = lineIssues(item.goal)
    if (next.linear !== undefined && ids.length > 0) {
      // The merged tip, fetched first: the local ref still points before the merge.
      await fetchRemote($, r, r.root)
      const sha = (await run($, ['git', '-C', r.root, 'rev-parse', '--short', refOf(r)], r.root, 15_000)).stdout.trim()
      // Done only on the last line naming the issue (1.17.4): other open lines, pending in
      // goals.md or shipping, keep it open. An app-owned issue gets no comment as the person.
      const open = parseQueue((await readText($, FILES(r.root).queue)) ?? '').filter(i => i.mark === ' ' && i.condition !== item.goal).map(i => i.condition)
      const shipping = next.ships.filter(s => s.goal !== item.goal && s.state !== 'merged' && s.state !== 'held').map(s => s.goal)
      const remaining = Object.fromEntries(ids.map(id => [id, [...open, ...shipping].filter(c => lineIssues(c).includes(id)).length]))
      const agentOwned = agentOwnedIn(next, ids)
      const evidence = noChange ? `Already met on ${r.defaultBranch}${sha !== '' ? ` (at ${sha})` : ''}, so no PR was opened and nothing was deployed: ${item.goal.slice(0, 160)}` : `Merged ${landed}${sha !== '' ? ` (${r.defaultBranch} at ${sha})` : ''}: ${item.goal.slice(0, 160)}`
      const done = await onMerged($, next.linear, ids, evidence, { remaining, agentOwned })
      for (const line of done.lines) await appendQueueLine($, r.root, line)
      next = { ...next, linear: done.sync }
    }
    const merged = update({ state: 'merged', note: undefined })
    // Nothing changed, so there is nothing to deploy.
    if (!noChange && r.deploy !== undefined && !(await superseded($, r))) {
      // Merged and due to deploy is on the record before the deploy runs: a tick that dies in
      // it leaves the landing booked, and the final check deploys what it missed.
      next = { ...next, deployDue: true, deployJob: { id: '', at: mergedAt, landed } }
      await writeRecord($, { ...next, ships: next.ships.map(s => (s.headRef === item.headRef ? merged : s)) })
      next = await deployAfter($, next, r.deploy, landed)
    }
    return { r: next, item: merged }
  }

  // A PR the run did not build is never pushed to: it is let go, and its work carried if planned.
  if (item.adopted !== undefined) return dropAdopted($, r, item, failure, repo)
  const red = item.red + 1
  if (red >= MAX_RED) return hold($, r, { ...item, red }, `after ${red} failures: ${failure.slice(0, 160)}`)
  // A fix goal on top of the milestone's branch; the loop picks it up next.
  const line = fixLine(item.goal, item.pr, failure, item.check, item.branch)
  const condition = parseQueue(line)[0]!.condition
  await appendQueueLine($, r.root, line)
  return { r: { ...r, fixes: { ...r.fixes, [condition]: item.headRef } }, item: update({ state: 'fixing', red, note: failure }) }
}

function keepDeployJob($: EngineInterface, r: AutoRecord): KeepJob {
  return async job => {
    const stored = await readRecord($, r.root)
    if (stored?.startedAt === r.startedAt) await writeRecord($, { ...stored, deployJob: job })
  }
}

async function deployAfter($: EngineInterface, r: AutoRecord, spec: DeploySpec, landed: string): Promise<AutoRecord> {
  const result = await deployMerged($, r, spec, landed, keepDeployJob($, r))
  if (result.kind === 'skipped' && result.busy === true) return { ...r, deployDue: true }
  r = { ...r, deployJob: undefined, ...(result.scanKnown !== undefined ? { scanKnown: result.scanKnown } : {}) }
  if (result.kind === 'ok') {
    await tell($, r, `deployed ${landed === '' ? 'what was merged' : `after ${landed}`}${spec.smoke !== undefined ? '; smoke check passed' : ''}`)
    return { ...r, deploys: (r.deploys ?? 0) + 1, deployFails: 0, deployDue: false }
  }
  if (result.kind === 'skipped') {
    $.ui.toast(`auto-claude: deploy waits: ${result.why}`)
    return { ...r, deployDue: true }
  }
  return deployFailed($, r, spec, `the ${landed === '' ? 'final deploy' : `deploy after ${landed}`} failed: ${result.why}`)
}

async function deployFailed($: EngineInterface, r: AutoRecord, spec: DeploySpec, why: string): Promise<AutoRecord> {
  const fails = (r.deployFails ?? 0) + 1
  const next: AutoRecord = { ...r, deployFails: fails, deployDue: true }
  if (fails >= MAX_DEPLOY_FAILS) return stopRun($, next, `${why}; ${fails} deploys failed in a row, so nothing more is merged on top of what is live`)
  const line = deployFixLine(spec.command, spec.smoke, why, refOf(r))
  await appendQueueLine($, r.root, line)
  await tell($, next, `${why}; a milestone that repairs the deploy goes first (deploy failure ${fails}/${MAX_DEPLOY_FAILS})`, 'attention')
  return { ...next, repair: parseQueue(line)[0]!.condition }
}

// Whether any CI run on the merged head of the default branch has not
// finished. Unknown (no remote, no gh, no runs) counts as not pending.
async function mergedCiPending($: EngineInterface, r: AutoRecord): Promise<boolean> {
  if (r.remote === LOCAL) return false
  const sha = (await run($, ['git', '-C', r.root, 'rev-parse', refOf(r)], r.root)).stdout.trim()
  if (!/^[0-9a-f]{7,40}$/.test(sha)) return false
  const ran = await run($, ['gh', 'run', 'list', '--commit', sha, '--limit', '20', '--json', 'status', '-q', '[.[]|select(.status!="completed")]|length'], r.root, 30_000)
  return ran.exitCode === 0 && Number.parseInt(ran.stdout.trim(), 10) > 0
}

// The engine refuses a process.run timeout above 600000 ms, and run 3's check took
// 15 min under load, so the check runs as a detached job whose exit and output are files.
const FINAL_LIMIT_MS = 30 * 60_000
const FINAL_CUT_RETRIES = 3
const shellQuote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`

async function finalJobAlive($: EngineInterface, root: string, pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 1) return false
  return (await run($, ['bash', '-c', 'kill -0 -- "-$1" 2> /dev/null', '_', String(pid)], root, 15_000)).exitCode === 0
}

// The pid comes from the record and may have been reused since a reboot: it is
// signalled only if ps still names this job, and the group is taken so no child outlives it.
async function finalJobStop($: EngineInterface, r: AutoRecord, job: { pid: number }): Promise<void> {
  if (!Number.isInteger(job.pid) || job.pid <= 1) return
  const mine = await run($, ['bash', '-c', 'ps -p "$1" -o command= 2> /dev/null', '_', String(job.pid)], r.root, 15_000)
  if (!mine.stdout.includes('auto-final.job')) return
  await run($, ['bash', '-c', 'kill -TERM -- "-$1" 2> /dev/null; sleep 1; kill -KILL -- "-$1" 2> /dev/null; true', '_', String(job.pid)], r.root, 30_000)
}

async function finalRun($: EngineInterface, r: AutoRecord, check: string): Promise<Run | 'busy' | 'wait' | 'cut' | { err: string }> {
  const dir = `${r.root}/worktrees/auto-final`
  const job = `${r.root}/worktrees/auto-final.job`
  let had = r.finalJob
  if (had === undefined) {
    // The lock guards only the start, and a caller's record can predate a job
    // another process started, so the record is read again under the lock.
    const lock = await lockDir($, r.root, 'final', FINAL_LOCK_STALE_MIN)
    if (lock.claim === 'held') return 'busy'
    if (lock.claim === 'error') await tellFailOpen($, r, 'the final check lock')
    try {
      const stored = await readRecord($, r.root)
      if (stored?.startedAt === r.startedAt && stored.finalJob !== undefined) {
        had = stored.finalJob
      } else {
        await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', dir], r.root)
        await run($, ['git', '-C', r.root, 'worktree', 'prune'], r.root, 15_000)
        await fetchRemote($, r, r.root)
        const made = await run($, ['git', '-C', r.root, 'worktree', 'add', '--detach', dir, refOf(r)], r.root)
        if (made.exitCode !== 0) return made
        await run($, ['bash', '-c', 'mkdir -p "$1" && : > "$1/out" && { mv -f "$1/exit" "$1/exit.old" 2> /dev/null || true; }', '_', job], r.root)
        await $.fs.write(`${job}/check.sh`, `cd ${shellQuote(dir)} || exit 1\n${check}\n`)
        await $.fs.write(`${job}/job.sh`, `bash -l ${shellQuote(`${job}/check.sh`)} > ${shellQuote(`${job}/out`)} 2>&1\ncode=$?\necho "$code" > ${shellQuote(`${job}/exit.tmp`)}\nmv -f ${shellQuote(`${job}/exit.tmp`)} ${shellQuote(`${job}/exit`)}\n`)
        // set -m gives the job its own process group, so a cut can take its children too.
        const started = await run($, ['bash', '-c', 'set -m; nohup bash "$1" > /dev/null 2>&1 < /dev/null & echo $!', '_', `${job}/job.sh`], r.root)
        const pid = Number.parseInt(started.stdout.trim().split('\n').at(-1) ?? '', 10)
        if (started.exitCode !== 0 || !Number.isInteger(pid) || pid <= 1) {
          await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', dir], r.root)
          return { err: `the final check could not be started: ${out(started)}` }
        }
        // The run may have been stopped while this tick was starting the job.
        const current = await readRecord($, r.root)
        if (current !== undefined && !current.on && current.startedAt === r.startedAt) {
          await finalJobStop($, r, { pid })
          await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', dir], r.root)
          return 'busy'
        }
        await writeRecord($, { ...r, phase: 'run', finalJob: { pid, at: await $.clock.now() } })
        return 'wait'
      }
    } finally {
      await unlockDir($, r.root, 'final', lock)
    }
  }
  if (had === undefined) return 'busy'
  const code = ((await readText($, `${job}/exit`)) ?? '').trim()
  if (code !== '') {
    const parsed = Number.parseInt(code, 10)
    const text = (await readText($, `${job}/out`)) ?? ''
    await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', dir], r.root)
    return Number.isInteger(parsed)
      ? { exitCode: parsed, stdout: text.slice(-20_000), stderr: '' }
      : { exitCode: -1, stdout: text.slice(-20_000), stderr: `the final check's exit file holds ${JSON.stringify(code)}` }
  }
  if ((await $.clock.now()) - had.at < FINAL_LIMIT_MS) {
    // A job killed from outside leaves no exit file, and is cut rather than waited out.
    if (!(await finalJobAlive($, r.root, had.pid))) {
      await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', dir], r.root)
      return 'cut'
    }
    return 'wait'
  }
  await finalJobStop($, r, had)
  await run($, ['git', '-C', r.root, 'worktree', 'remove', '--force', dir], r.root)
  return 'cut'
}

async function finalCheck($: EngineInterface, r: AutoRecord, caps: Caps): Promise<AutoRecord> {
  if (r.buildOnly === true) return stopRun($, r, `the queue is built (${r.finished} goal(s)); branches are left for review`, 'done')
  const plan = await readText($, FILES(r.root).plan)
  const check = plan === undefined ? undefined : finalCheckOf(plan)
  if (check === undefined) return stopRun($, r, 'auto-plan.md lost its final check')
  const got = await finalRun($, r, check)
  if (got === 'busy' || got === 'wait') return r
  if (typeof got === 'object' && 'err' in got) {
    await tell($, r, `${got.err}; it is tried again on the next tick and no round is spent`, 'attention')
    return r
  }
  const cuts = r.finalCuts ?? 0
  r = { ...r, phase: 'run', finalJob: undefined }
  if (got === 'cut' && cuts < FINAL_CUT_RETRIES) {
    const again = { ...r, finalCuts: cuts + 1 }
    await writeRecord($, again)
    await tell($, again, `the final check was cut off at its ${FINAL_LIMIT_MS / 60_000} min limit; it runs again (${cuts + 1}/${FINAL_CUT_RETRIES}) and no round is spent`)
    return again
  }
  const cutOff = got === 'cut'
  const ran: Run = cutOff
    ? { exitCode: -1, stdout: '', stderr: `the final check was cut off at its ${FINAL_LIMIT_MS / 60_000} min limit ${cuts + 1} time(s) in a row` }
    : got
  r = { ...r, phase: 'final', finalCuts: undefined }
  if (cutOff) await tell($, r, ran.stderr, 'attention')
  if (ran.exitCode === 0) {
    r = { ...r, finalCiSince: undefined, finalCiAt: undefined }
    const added = [...parseQueue((await readText($, FILES(r.root).queue)) ?? '').filter(i => i.mark === ' ').map(i => i.condition), ...(await newUnreadable($, r))]
    if (added.length > 0) {
      const back: AutoRecord = { ...r, phase: 'run' }
      await writeRecord($, back)
      await tell($, back, `the final check passed, but goals.md got ${added.length} line(s) while it ran (${added[0]!.slice(0, 80)}); they come first`)
      return back
    }
    // Done means live: a merge whose deploy was skipped or failed deploys now.
    const spec = r.deploy
    if (spec !== undefined && r.deployDue === true) {
      const result = await deployMerged($, r, spec, '', keepDeployJob($, r))
      if (result.scanKnown !== undefined) r = { ...r, scanKnown: result.scanKnown }
      // Another deploy of the repository still runs: judged and deployed again on a later tick.
      if (result.kind === 'skipped' && result.busy === true) return r
      if (result.kind === 'skipped') return stopRun($, r, `the final check passed, but the deploy never became runnable: ${result.why}`)
      if (result.kind === 'failed') {
        const next = await deployFailed($, { ...r, phase: 'run' }, spec, `the final deploy failed: ${result.why}`)
        if (next.on) await writeRecord($, next)
        return next
      }
      r = { ...r, deploys: (r.deploys ?? 0) + 1, deployFails: 0, deployDue: false }
      await tell($, r, `deployed what was merged${spec.smoke !== undefined ? '; smoke check passed' : ''}`)
    }
    const plan2 = (await readText($, FILES(r.root).plan)) ?? ''
    const live = r.deploy !== undefined ? ` Deployed ${r.deploys ?? 0} time(s) with \`${r.deploy.command}\`.` : r.deployNone !== undefined ? ` Nothing deployed: ${r.deployNone}.` : ''
    const result = `Finished ${new Date().toISOString()}: round ${r.round}, ${summary(r)}. Final check passed: \`${check}\`.${live}`
    // A cycle an always-on run woke for logs one line under ## Cycles; the planned run its Result.
    if ((r.cycle ?? 0) === 0) await $.fs.write(FILES(r.root).plan, `${plan2.trimEnd()}\n\n## Result\n\n${result}\n`)
    if (r.alwaysOn === true && (r.cycle ?? 0) > 0) await $.fs.write(FILES(r.root).plan, withCycle(plan2, cycleLine(r, new Date().toISOString())))
    if (r.alwaysOn === true) return enterStandby($, r, `the final check passed${(r.cycle ?? 0) > 0 ? ` (cycle ${r.cycle})` : ` after ${r.round} round(s)`}`)
    const why = `the final check passed after ${r.round} round(s)${r.deploy !== undefined ? ' and what was merged is deployed' : ''}`
    if (!continuesOf(r)) return stopRun($, r, why, 'done')
    const next = await continueRun($, r, why, result)
    return typeof next === 'string' ? stopRun($, r, `${why}; no next run: ${next}`, 'done') : next
  }
  const nowMs = await $.clock.now()
  if (!cutOff && (await mergedCiPending($, r))) {
    const since = r.finalCiSince ?? nowMs
    if (nowMs - since < FINAL_CI_WAIT_MS) {
      if (r.finalCiSince === undefined) await tell($, r, `the final check failed while CI still runs on ${refOf(r)}; it runs again when CI is done (up to ${FINAL_CI_WAIT_MS / 3_600_000} h) and no round is spent`)
      const held: AutoRecord = { ...r, phase: 'run', finalCiSince: since, finalCiAt: nowMs }
      await writeRecord($, held)
      return held
    }
  }
  if (r.round >= caps.maxRounds) return stopRun($, r, cutOff ? `${ran.stderr}; the run stops after ${r.round} round(s)` : `the final check still fails after ${r.round} round(s)`)
  let next: AutoRecord = { ...r, finalCiSince: undefined, finalCiAt: undefined, phase: 'plan', round: r.round + 1, queueEmpty: false, phaseAt: await $.clock.now(), nudges: 0 }
  const kick = r.linear === undefined ? {} : await linearKickoff($, r.root)
  // Changes a replan sees in the brief are covered by the lines it writes.
  if (kick.linear !== undefined && r.linear !== undefined) next = { ...next, linear: { ...kick.linear, followUps: r.linear.followUps } }
  await noteQueuedDriverLines($, r.root)
  await writeRecord($, next)
  const text = replanText(next.round, check, `${ran.stdout}\n${ran.stderr}`, kick.brief, undefined, cutOff)
  $.clock.after(100, () => {
    $.prompt.submit({ text }).catch(() => {})
  })
  return next
}

// How long the session has had no turn, while nothing else (a judge, an armed
// retry) holds it; undefined while it is busy.
function quietFor(now: number, since: number): number | undefined {
  // A background commit the last Stop waited on (commitBusy) opens the next turn itself.
  if (watch.turnActive || watch.judging || now < watch.retryUntil || backgroundBusy(now) || commitBusy(now)) return undefined
  // A tool call since the last turn end the driver saw means a turn is at work that it did not
  // see open: a run was woken on 2026-12-29 as idle 6 s after a tool call, and
  // four milestones in a row were blocked under a session that was building them.
  const ended = watch.lastTurnEndAt ?? watch.loadedAt
  const tool = watch.lastToolAt ?? 0
  if (tool > ended && now - tool < PLAN_NUDGE_MS) return undefined
  return now - Math.max(ended, tool, since)
}

// The run's first plan needs MIN_MILESTONES lines; a replan or a review fewer.
const firstPlan = (r: AutoRecord): boolean => r.round === 1 && r.review === undefined

// Planning is a model turn that may end without auto_plan_ready (a question
// nobody answers, a turn that ended to "wait", a dropped prompt): remind it
// soon after its turn ends, else every PLAN_NUDGE_MS; then give up.

// A turn that is open is the planner at work: it is neither reminded nor stopped
// until it has been open PLAN_TURN_MAX_MS (ship.ts planNudgeDue).
// The work in flight the main thread's Stops reported (ship.ts planTasks); undefined until
// the first Stop after a load, when only what loop.ts restored (backgroundBusy) is known.
let planSeen: PlanTasks | undefined

const planWatch = (now: number): PlanWatch => ({
  turnActive: watch.turnActive,
  ...(watch.turnSince !== undefined ? { turnStartAt: watch.turnSince } : {}),
  ...(watch.lastTurnEndAt !== undefined ? { lastTurnEndAt: watch.lastTurnEndAt } : {}),
  ...(watch.lastToolAt !== undefined ? { lastToolAt: watch.lastToolAt } : {}),
  background: planSeen === undefined ? backgroundBusy(now) : planTasksBusy(planSeen, now),
})

// Planning: remind a model that has not accepted a plan, then give up.
async function planTick($: EngineInterface, r: AutoRecord): Promise<void> {
  const now = await $.clock.now()
  // A run that went on by itself while a person used the session: its first
  // prompt waits until the session is free, and reminders count from then.
  if (r.kickoff !== undefined) {
    if (!nobodyTalks(now)) return
    const text = r.kickoff
    await writeRecord($, { ...r, kickoff: undefined, phaseAt: now, nudges: 0 })
    await ensureUltracode($, r)
    $.prompt.submit({ text }).catch(() => {})
    return
  }
  if (watch.outage !== undefined && !watch.turnActive && !untakenRetry(watch.outage, tookAt())) {
    if (retryDue(watch.outage, now)) {
      await setOutage($, { ...watch.outage, asked: now })
      const verdict = validatePlan(await readText($, FILES(r.root).plan), await readText($, FILES(r.root).queue), firstPlan(r), r.deploy?.source === 'file', r.review !== undefined, await ownLines($, r.root))
      $.prompt.submit({ text: planNudgeText(Math.max(1, r.nudges ?? 0), MAX_NUDGES, verdict.ok ? [] : verdict.errors) }).catch(() => {})
    }
    await writeRecord($, { ...r, phaseAt: now })
    return
  }
  if (planNudgeDue(r, now, planWatch(now))) {
    const nudges = r.phaseAt === undefined ? 0 : (r.nudges ?? 0) + 1
    // Due while a turn is open: that turn is taken for hung. A prompt queued into it would
    // be read only by a later turn, so the reminders are counted and the person is told once.
    const hung = planTurnOpen(now, planWatch(now)) && r.phaseAt !== undefined
    const openH = hung ? Math.round((now - (watch.turnSince ?? r.phaseAt ?? r.startedAt)) / 3_600_000) : 0
    if (nudges > MAX_NUDGES) {
      // A review that never ends goes on with the plan it had: the run was sound before it.
      if (r.review !== undefined) {
        await writeRecord($, { ...r, phase: 'run', movedAt: now, review: undefined, ...planTaken(r, now), phaseAt: undefined, nudges: 0 })
        await tell($, r, `the plan review was not accepted after ${MAX_NUDGES} reminders; the run goes on with the plan it had${await neverRead($, r)}`)
        return
      }
      await stopRun($, r, hung ? `no plan was accepted: the planning turn has been open ${openH} h` : `no plan was accepted after ${MAX_NUDGES} reminders${declined !== undefined && declined.goal === undefined ? `: ${declinedText(declined)}` : ''}`)
      return
    }
    // The first count: at the last one, or when planning began, the turn still counted as work.
    const first = hung && r.phaseAt !== undefined && planWorking(r, r.phaseAt, { ...planWatch(now), background: false })
    r = { ...r, phaseAt: now, nudges }
    if (hung) {
      if (first) await tell($, r, `the planning turn has been open ${openH} h with no plan accepted; the run stops in ${Math.round(((MAX_NUDGES - nudges + 1) * PLAN_NUDGE_MS) / 60_000)} min unless it ends or accepts one`, 'attention')
    } else if (nudges > 0) {
      const f = FILES(r.root)
      const verdict = validatePlan(await readText($, f.plan), await readText($, f.queue), firstPlan(r), r.deploy?.source === 'file', r.review !== undefined, await ownLines($, r.root))
      $.prompt.submit({ text: planNudgeText(nudges, MAX_NUDGES, verdict.ok ? [] : verdict.errors) }).catch(() => {})
    }
  }
  await writeRecord($, r)
}

// Every step that is ready runs now, not one per tick: a milestone met with
// its CI already green is pushed, opened, landed and followed by the next
// start in this one tick.
async function shipSteps($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  r = await takeMergeAsks($, r)
  // PRs awaiting a person are polled first: one they landed deploys and goes on.
  for (const waiting of awaitingHuman(r.ships)) {
    const step = await advance($, r, waiting)
    if (tickLost) return r
    r = { ...step.r, ships: step.r.ships.map(s => (s.headRef === waiting.headRef ? step.item : s)) }
    if (!r.on) return r
  }
  // Adopted PRs (1.25.0) ship beside the milestones: one step each per tick.
  for (const adopted of adoptedOpen(r.ships)) {
    const step = await advance($, r, adopted)
    if (tickLost) return r
    r = { ...step.r, ships: step.r.ships.map(s => (s.headRef === adopted.headRef ? step.item : s)) }
    if (!r.on) return r
  }
  for (let steps = 0; steps < MAX_STEPS && r.on; steps++) {
    let item = inFlight(r.ships)
    if (item === undefined) {
      // The milestone ahead landed or was held: the first stacked one goes next,
      // unless the deploy is being repaired (nothing merges on top of it).
      const waiting = r.repair === undefined ? nextStacked(r.ships) : undefined
      if (waiting === undefined) break
      const moved = await unstack($, r, waiting)
      r = { ...moved.r, ships: moved.r.ships.map(s => (s.headRef === waiting.headRef ? moved.item : s)) }
      if (moved.item.state !== 'push') break
      item = moved.item
    }
    if (item.state === 'fixing') break
    const step = await advance($, r, item)
    if (tickLost) return r
    if (!step.r.on) return step.r
    const same = step.item.note !== undefined && step.item.note === item.note && step.item.state === item.state
    const now = await $.clock.now()
    const noteSince = step.item.note === undefined ? undefined : same ? (item.noteSince ?? now) : now
    const treated = await treat($, step.r, { ...step.item, repeats: same ? (item.repeats ?? 0) + 1 : 0, noteSince }, now)
    r = { ...treated.r, ships: treated.r.ships.map(s => (s.headRef === item.headRef ? treated.item : s)) }
    // Waiting (CI pending, an error to retry): the next tick looks again.
    if (treated.item.state === item.state) break
  }
  return r
}

// A stacked milestone whose turn has come: its branch is rebased onto the
// default branch, dropping the commits of the milestone it was built on
// (landed as one squashed commit, or held and never landed). One that does
// not rebase gets a fix goal that does it by hand.
async function unstack($: EngineInterface, r: AutoRecord, item: ShipItem): Promise<{ r: AutoRecord; item: ShipItem }> {
  const where = await worktreeOf($, r, item)
  if ('gone' in where) return hold($, r, item, where.gone)
  const wt = where.wt
  await fetchRemote($, r, wt)
  const onto = item.onto
  const carried = await carry((argv, cwd) => run($, argv, cwd), { worktree: wt, ref: refOf(r), onto })
  const now = await $.clock.now()
  const { onto: _done, ...rest } = item
  if (carried.ok) return { r, item: { ...rest, state: 'push', since: now, rebased: true } }
  const failure = `its parent milestone landed or was held, and it does not go onto ${r.defaultBranch}; ${howToCarry(carried)}`
  const line = fixLine(item.goal, undefined, failure, item.check, item.branch)
  await appendQueueLine($, r.root, line)
  return { r: { ...r, fixes: { ...r.fixes, [parseQueue(line)[0]!.condition]: item.headRef } }, item: { ...rest, state: 'fixing', red: item.red + 1, note: failure, since: now } }
}

function howToCarry(carried: { why: string; merge?: string }): string {
  const why = out({ exitCode: 1, stdout: carried.why, stderr: '' }).slice(0, 120)
  return carried.merge === undefined ? why : `run git merge ${carried.merge.slice(0, 12)} and settle the conflicts: ${why}`
}

// An error that keeps coming back is treated, not just retried.
async function treat($: EngineInterface, r: AutoRecord, given: ShipItem, now: number): Promise<{ r: AutoRecord; item: ShipItem }> {
  const lost = unreadShips.delete(given.goal)
  const item = lost ? { ...given, askedAt: undefined, noteSince: now, tried: (given.tried ?? []).filter(t => t !== 'diagnose') } : given
  const remedy = shipRemedy(item, now)
  if (remedy === 'https-push') {
    $.ui.toast('auto-claude: the SSH remote refused the push; pushing over https instead')
    return { r, item: { ...item, tried: [...(item.tried ?? []), 'https-push'] } }
  }
  if (remedy === 'diagnose') {
    const asked = { ...item, tried: [...(item.tried ?? []), 'diagnose'], askedAt: now }
    return { r, item: (await askModel($, r, asked)) ? asked : item }
  }
  if (remedy === 'hold') return hold($, r, item, `stuck at ${item.state} for ${item.repeats} checks: ${item.note ?? ''}`)
  return { r, item }
}

// A plan review (1.27.0), between milestones only: nothing is being built, so the
// review reads a settled queue. Its prompt waits for a free session (planTick).
const endings = (r: AutoRecord): number => r.finished + r.merges + r.held + (r.blocked ?? 0)
const planTaken = (r: AutoRecord, now: number) => ({ planAt: now, planMerges: r.merges, planEndings: endings(r) })
async function neverRead($: EngineInterface, r: AutoRecord): Promise<string> {
  const lines = unreadableLines((await readText($, FILES(r.root).queue)) ?? '')
  return lines.length === 0 ? '' : `; ${lines.length} line(s) of goals.md cannot be read and were not built: ${lines.slice(0, 3).map(l => `"${l.slice(0, 80)}"`).join(', ')}`
}

async function newUnreadable($: EngineInterface, r: AutoRecord): Promise<string[]> {
  return unreadableLines((await readText($, FILES(r.root).queue)) ?? '').filter(l => r.unreadableAsked?.includes(l) !== true)
}

async function startReview($: EngineInterface, r: AutoRecord): Promise<boolean> {
  if (r.buildOnly === true || r.review !== undefined || r.started > r.finished) return false
  const unreadable = await newUnreadable($, r)
  const nothingHappenedSince = r.planEndings === endings(r)
  const gone = r.goneLines ?? []
  if (nothingHappenedSince && unreadable.length + gone.length === 0) return false
  const now = await $.clock.now()
  const mergesSince = r.merges - (r.planMerges ?? 0)
  const why = gone.length > 0 ? `${gone.length} pending line(s) of goals.md are gone since the run broke off` : unreadable.length > 0 ? `${unreadable.length} line(s) of goals.md cannot be read` : reviewDue(reviewCfg, now, r.planAt ?? r.startedAt, mergesSince)
  if (why === undefined) return false
  if ((await readLoop($, r.root))?.current !== undefined) return false
  const f = FILES(r.root)
  const plan = await readText($, f.plan)
  const queue = await readText($, f.queue)
  if (plan === undefined || queue === undefined) return false
  const merged = r.ships.filter(s => s.state === 'merged').slice(-Math.max(mergesSince, 0)).map(s => s.goal.slice(0, 80))
  const asked = unreadable.length > 0 ? { unreadableAsked: [...(r.unreadableAsked ?? []), ...unreadable].slice(-50) } : {}
  const next: AutoRecord = { ...r, ...asked, goneLines: undefined, phase: 'plan', review: { why, ...reviewSnapshot(plan, queue) }, kickoff: reviewText(why, mergesSince > 0 ? merged : [], refOf(r), undefined, unreadable, gone), phaseAt: now, nudges: 0 }
  await noteQueuedDriverLines($, r.root)
  await writeRecord($, next)
  await appendLog($, r.root, { event: 'plan-review', run: r.startedAt, why, ...(unreadable.length > 0 ? { unreadable } : {}) })
  await tell($, next, `plan review: ${why}; the next milestone starts once the plan is accepted again`)
  $.clock.after(100, () => void tickNow?.())
  return true
}

// The next milestone (a fix goal included), or the end. A milestone is
// started even while another ships: stacked on its branch, so the session
// keeps building through the CI (ship.ts startBase).
async function nextOrFinish($: EngineInterface, r: AutoRecord, caps: Caps): Promise<void> {
  if (r.phase !== 'run' || planIsBeingWritten(await $.clock.now())) return
  r = await adoptLines($, r)
  const items = parseQueue((await readText($, FILES(r.root).queue)) ?? '')
  // A pending `:: pr:` line adoptLines could not take yet (gh unreachable) keeps the run from finishing.
  const adopting = items.some(i => i.mark === ' ' && i.pr !== undefined)
  const next = nextPending(items, readyOf(r))
  if (next !== undefined) {
    if (await updateWaits($, r)) return
    if (await startReview($, r)) return
    const at = startBase(r, next, refOf(r))
    if (at !== undefined) await startWanted($, r, at.base, at.stacked)
    return
  }
  // Lines still waiting on their `:: after:`: the run is not done, and no
  // round is spent on a final check that cannot pass yet. pollWaits starts
  // them when what they wait for is done.
  if (waitingItems(items, readyOf(r)).length > 0) {
    const shipping = unfinished(r.ships).length > 0 || adoptedOpen(r.ships).length > 0
    if (!shipping && nobodyTalks(await $.clock.now())) await startReview($, r)
    return
  }
  const building = (await readLoop($, r.root))?.current !== undefined
  // A PR awaiting a person is not done either: the final check needs what it brings.
  if (unfinished(r.ships).length === 0 && awaitingHuman(r.ships).length === 0 && adoptedOpen(r.ships).length === 0 && !adopting && !building && r.started <= r.finished) {
    if ((await newUnreadable($, r)).length + (r.goneLines ?? []).length > 0 && (await startReview($, r))) return
    // The run is not done while Linear has changes it has not queued.
    const synced = await linearSync($, r, true)
    if (synced.r.linear !== r.linear) await writeRecord($, synced.r)
    if (synced.added > 0) return
    // CI was running on the merged head when the check last failed: look again when it is time.
    if (synced.r.finalCiAt !== undefined && (await $.clock.now()) - synced.r.finalCiAt < FINAL_CI_RECHECK_MS) return
    await finalCheck($, { ...synced.r, phase: 'final' }, caps)
  }
}

// What `gh pr view` says of a PR the run may adopt; undefined when gh could not tell.
type PrFacts = { state: string; headRefName: string; headRefOid: string; isCrossRepository: boolean; title: string }

async function prFacts($: EngineInterface, r: AutoRecord, pr: number): Promise<PrFacts | undefined> {
  const repo = await repoArgs($, r)
  const viewed = await run($, ['gh', 'pr', 'view', String(pr), ...repo, '--json', 'state,headRefName,headRefOid,isCrossRepository,title'], r.root, 30_000)
  if (viewed.exitCode !== 0) return /could not resolve|not found|no pull requests? found/i.test(out(viewed)) ? { state: 'MISSING', headRefName: '', headRefOid: '', isCrossRepository: false, title: '' } : undefined
  try {
    const v = JSON.parse(viewed.stdout) as Partial<PrFacts>
    if (typeof v.state !== 'string' || typeof v.headRefName !== 'string') return undefined
    return { state: v.state, headRefName: v.headRefName, headRefOid: typeof v.headRefOid === 'string' ? v.headRefOid : '', isCrossRepository: v.isCrossRepository === true, title: typeof v.title === 'string' ? v.title : '' }
  } catch {
    return undefined
  }
}

async function repoArgs($: EngineInterface, r: AutoRecord): Promise<string[]> {
  const slug = await slugOf($, r)
  return slug === undefined ? [] : ['--repo', slug]
}

// Why a PR cannot be adopted as it is; undefined when it can. Pure, for the tests.
export function unadoptable(facts: Pick<PrFacts, 'state' | 'headRefName' | 'isCrossRepository'>, defaultBranch: string, ships: readonly ShipItem[], pr: number): string | undefined {
  if (facts.state === 'MISSING') return `PR #${pr} does not exist in this repository`
  if (facts.state !== 'OPEN') return `PR #${pr} is ${facts.state.toLowerCase()}, not open`
  if (facts.isCrossRepository) return `PR #${pr} comes from a fork, whose branch auto-claude cannot fetch as its own`
  if (facts.headRefName === defaultBranch) return `PR #${pr} is opened from ${defaultBranch} itself`
  const shipping = ships.find(s => s.pr === pr && s.state !== 'held')
  if (shipping !== undefined) return `PR #${pr} is already shipping in this run (${shipping.state})`
  return undefined
}

// The pending `:: pr:` lines of the queue become adopted ship items (1.25.0): the PR is shipped
// as it is, through CI, the protected paths, the line's check in a fresh checkout and the diff
// judge, and squash-merged at the head judged. A PR that cannot be adopted marks its line blocked.
async function adoptLines($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  if (r.remote === LOCAL || r.buildOnly === true) return r
  const text = (await readText($, FILES(r.root).queue)) ?? ''
  const lines = parseQueue(text).filter(i => i.mark === ' ' && i.pr !== undefined)
  if (lines.length === 0) return r
  let queue = text
  let next = r
  for (const line of lines) {
    const pr = line.pr!
    const facts = await prFacts($, next, pr)
    if (facts === undefined) continue
    const why = unadoptable(facts, next.defaultBranch, next.ships, pr)
    const now = await $.clock.now()
    if (why !== undefined) {
      queue = markItem(queue, line.condition, '!', `blocked ${new Date(now).toISOString()}: ${why}`)
      await tell($, next, `not adopted: ${why}`, 'attention')
      continue
    }
    queue = markItem(queue, line.condition, 'x', `adopted PR #${pr} (${facts.headRefName}) ${new Date(now).toISOString()}`)
    const item: ShipItem = { goal: line.condition, headRef: facts.headRefName, branch: facts.headRefName, ...(line.check !== undefined ? { check: line.check } : {}), state: 'ci', pr, red: 0, since: now, adopted: 'plan' }
    next = { ...next, ships: [...next.ships, item] }
    await appendActivity($, next.root, { event: 'adopted', run: next.startedAt, goal: line.condition, pr, by: 'plan' })
    await tell($, next, `adopted PR #${pr} (${facts.headRefName}) for: ${line.condition.slice(0, 80)}`)
  }
  if (queue !== text) await $.fs.write(FILES(r.root).queue, queue)
  if (next !== r) await writeRecord($, next)
  return next
}

// The person's merge requests become adopted ship items (state ci): CI, the protected paths
// and a squash-merge at the head that was checked. The diff judge is skipped, as for a merge
// by hand: the person asked for this PR.
async function takeMergeAsks($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  const asks = await readMergeAsks($, r.root)
  const prs = Object.keys(asks)
  if (prs.length === 0) return r
  const now = await $.clock.now()
  const added: ShipItem[] = []
  for (const key of prs) {
    const pr = Number(key)
    const ask = asks[key]!
    if (r.ships.some(s => s.pr === pr && s.state !== 'held' && s.state !== 'merged')) continue
    added.push({ goal: `PR #${pr}: ${ask.title}`.slice(0, 200), headRef: ask.headRef, branch: ask.headRef, state: 'ci', pr, red: 0, since: now, adopted: 'person' })
    await appendActivity($, r.root, { event: 'adopted', run: r.startedAt, pr, by: 'person' })
  }
  // Read again before writing: an ask made while this ran stays for the next tick.
  const left = await readMergeAsks($, r.root)
  for (const key of prs) delete left[key]
  await $.store.set(MERGE_ASK(r.root), left).catch(() => undefined)
  return added.length === 0 ? r : { ...r, ships: [...r.ships, ...added] }
}

// The person's request to merge a PR the run did not build (1.25.0). `via` is 'tool' for
// merge_pr (the model, in a turn the person opened) or 'approve' for /auto-claude approve <pr>
// (the person's own typed command). A PR changing protected files lands only on the typed
// command: through merge_pr the model would choose which protected change lands.
export async function personMerge($: EngineInterface, r: AutoRecord, pr: number, via: 'tool' | 'approve'): Promise<string> {
  if (r.remote === LOCAL) return 'This repository has no remote, so there is no PR to merge.'
  const facts = await prFacts($, r, pr)
  if (facts === undefined) return `PR #${pr} could not be read (gh pr view failed); try again in a moment.`
  const why = unadoptable(facts, r.defaultBranch, r.ships, pr)
  if (why !== undefined) return `Not merged: ${why}.`
  const sha = await prHead($, r, facts.headRefName)
  if (sha === '') return `Not merged: the head of PR #${pr} (${r.remote}/${facts.headRefName}) could not be fetched.`
  const guarded = await protectedFor($, r, `${r.remote}/${facts.headRefName}`)
  if (guarded.hits.length > 0) {
    if (via === 'tool') return `PR #${pr} changes protected files (${guarded.hits.slice(0, 5).join(', ')}), so only the person's own command lands it. Tell the person to type exactly: /${COMMAND} approve ${pr}`
    await $.store.set(APPROVE(r.root), { ...(await readApprovals($, r.root)), [String(pr)]: { sha, at: await $.clock.now() } })
  }
  await $.store.set(MERGE_ASK(r.root), { ...(await readMergeAsks($, r.root)), [String(pr)]: { headRef: facts.headRefName, title: facts.title, at: await $.clock.now() } })
  await appendLog($, r.root, { event: 'merge-asked', run: r.startedAt, pr, sha, via })
  if (!r.on) return `Recorded PR #${pr} at ${sha.slice(0, 8)}, but the run is ${r.phase}: /${COMMAND} resume lets auto-claude merge it, or merge it on GitHub.`
  if (activeRoot === r.root) $.clock.after(100, () => void tickNow?.())
  return `PR #${pr} (${facts.headRefName} at ${sha.slice(0, 8)}) is queued to merge: auto-claude squash-merges it once its required checks are green${guarded.hits.length > 0 ? ' (protected files: approved by your command)' : ''}${r.deploy !== undefined ? ', then deploys' : ''}, and tells you if it cannot. Its branch is kept.`
}

// A pending line may start: it waits on nothing, or its `:: after:` passed.
// A line adopting a PR (`:: pr:`) is never built: adoptLines ships the PR instead.
function readyOf(r: Pick<AutoRecord, 'waits'>): (item: QueueItem) => boolean {
  return item => item.pr === undefined && (item.after === undefined || r.waits?.[item.condition]?.ok === true)
}

// Polls the `:: after:` of each waiting line (every WAIT_POLL_MS), and its
// `:: alive:`: the driver, not the model, watches a training run or a cache
// build, so a run never ends, or sits stopped, while compute it waits for is
// still running. A wait that looks dead (alive failing) or late (past its
// `within`) goes to the model once; past twice its `within` it is blocked.
let freshLoad = false
async function pollWaits($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  if (r.phase !== 'run') return r
  const now = await $.clock.now()
  const building = (await readLoop($, r.root))?.current?.condition
  const queueText = (await readText($, FILES(r.root).queue)) ?? ''
  const items = parseQueue(queueText).filter(i => i.mark === ' ' && i.after !== undefined && i.condition !== building)
  const old = r.waits ?? {}
  for (const c of unread) if (!items.some(i => i.condition === c)) unread.delete(c)
  const down = apiDown(r, building !== undefined)
  const waits: Record<string, WaitState> = {}
  const landing = bringsLanding(parseQueue(queueText), building, unfinished(r.ships).length > 0 || r.ships.some(i => i.state === 'awaiting-human'))
  let blocked = 0
  // Decisions tapped on Slack for the offers whose line is polled now (one Worker call).
  const priorOf = (item: QueueItem): WaitState => {
    const prior = old[item.condition]
    const key = waitKey(item)
    return prior !== undefined && (prior.key === undefined || prior.key === key) ? { ...prior, key } : { since: now, key }
  }
  const due = (item: QueueItem) => now - (priorOf(item).checkedAt ?? 0) >= WAIT_POLL_MS
  const lookDue = (item: QueueItem) => {
    const w = priorOf(item)
    return building === undefined && (freshLoad || now - (w.lookedAt ?? w.checkedAt ?? 0) >= Math.max(JUST_UNDER_A_TICK_MS, LOOK_PAUSE_PER_COST * (w.lookMs ?? 0)))
  }
  const asked = items.filter(i => priorOf(i).ok !== true && (due(i) || lookDue(i)))
  freshLoad = false
  const ofRemote = (item: QueueItem) => r.remote !== LOCAL && item.after!.includes(`${r.remote}/`)
  let fetchMs = 0
  if (asked.some(ofRemote)) {
    const from = await $.clock.now()
    await fetchRemote($, r, r.root)
    fetchMs = (await $.clock.now()) - from
  }
  const answers = new Map<string, { ran: Run; ms: number }>()
  const askNext = async (left: QueueItem[]): Promise<void> => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) {
      const from = await $.clock.now()
      const ran = await run($, ['bash', '-lc', item.after!], r.root, WAIT_PROBE_MS).catch(error => ({ exitCode: -1, stdout: '', stderr: String(error) }))
      answers.set(item.condition, { ran, ms: (await $.clock.now()) - from + (ofRemote(item) ? fetchMs : 0) })
    }
  }
  const left = [...asked]
  await Promise.all(Array.from({ length: WAIT_LOOKS_AT_ONCE }, () => askNext(left)))
  const tokens = items.filter(due).flatMap(item => (old[item.condition]?.pending !== undefined ? [old[item.condition]!.pending!.token] : []))
  const decisions = tokens.length > 0 ? await readDecisions($, r.root, tokens) : {}
  for (const item of items) {
    const after = item.after!
    let w = priorOf(item)
    if (unread.has(item.condition)) w = { ...w, askedDead: false, askedLate: false, askedStalled: false, askedBroken: false, anomalyOut: undefined }
    const answer = answers.get(item.condition)
    if (answer !== undefined) w = { ...w, lookedAt: now, lookMs: answer.ms }
    const onlyLooked = answer !== undefined && !due(item) && answer.ran.exitCode !== 0
    if (answer !== undefined && !onlyLooked) {
      const ran = answer.ran
      const lost = down ? now - Math.max(w.checkedAt ?? w.since, watch.outage?.since ?? now) : 0
      w = { ...w, checkedAt: now, ...(lost > 0 ? { clockAt: (w.clockAt ?? w.since) + lost } : {}) }
      if (ran.exitCode === 0) {
        unread.delete(item.condition)
        w = { ...w, ok: true, out: undefined, pending: undefined }
        await tell($, r, `wait over after ${hours(now - w.since)}: ${item.condition.slice(0, 80)}; it starts next`)
      } else {
        w = { ...w, out: `\`${after.slice(0, 120)}\` exited ${ran.exitCode}${out(ran) !== '' ? `: ${out(ran).slice(0, 300)}` : ''}` }
        if (item.alive !== undefined) {
          const alive = await run($, ['bash', '-lc', item.alive], r.root, WAIT_PROBE_MS).catch(error => ({ exitCode: -1, stdout: '', stderr: String(error) }))
          w = alive.exitCode === 0
            ? { ...w, aliveFails: 0, askedDead: false }
            : { ...w, aliveFails: (w.aliveFails ?? 0) + 1, out: `alive \`${item.alive.slice(0, 120)}\` exited ${alive.exitCode}${out(alive) !== '' ? `: ${out(alive).slice(0, 200)}` : ''}; ${w.out}` }
        }
        // An ask offered on Slack: the person's tap, or the model once DECIDE_MS passed unanswered.
        // Settled before the hold below, so a tap read on the poll that crosses twice the within still counts.
        if (w.pending !== undefined) {
          const settled = await settleOffer($, r, item, w, decisions[w.pending.token], now)
          if (settled === 'blocked') {
            blocked++
            continue
          }
          w = settled
        }
        if (waitsOnLanding(item) && landing) w = { ...w, clockAt: now }
        const waited = now - (w.clockAt ?? w.since)
        if (item.withinMs !== undefined && waited > 2 * item.withinMs) {
          await holdWait($, r, item, `waited ${hours(waited)}, twice its within; ${w.out ?? ''}`, now)
          blocked++
          continue
        }
        if (item.progress !== undefined && (w.progressAt === undefined || now - w.progressAt >= (item.everyMs ?? PROGRESS_EVERY_MS))) w = await reportProgress($, r, item, w, now)
        const dead = (w.aliveFails ?? 0) >= ALIVE_FAILS
        const late = waited > (item.withinMs ?? WAIT_ASK_MS)
        const anomaly = w.progressExit === PROGRESS_ANOMALY_EXIT && w.progressOut !== w.anomalyOut
        const stalled = (w.progressSame ?? 0) >= PROGRESS_STALL_REPORTS && w.askedStalled !== true
        // A wait on a removed worktree never passes: asked at once, not hours later.
        const gone = w.askedBroken === true ? [] : await missingPaths($, r.root, worktreeRefs(`${after} ${item.alive ?? ''}`))
        // Offered on Slack first when its buttons can be taken (decide.ts), else the model is asked.
        // Not while a milestone builds (asked at a later poll, as askWait does), and only when
        // the whole decision window fits before the line is blocked at twice its within.
        const ask = async (why: WaitWhy, asked: Partial<WaitState>): Promise<WaitState> => {
          if (building !== undefined) return w
          const fits = item.withinMs === undefined || now + DECIDE_MS + WAIT_POLL_MS < (w.clockAt ?? w.since) + 2 * item.withinMs
          if (why === 'late' && fits && (await offerWait($, r, item, w, why, now))) return { ...w, ...asked, pending: { token: offerToken(r.root, item.condition, why, now), why, at: now } }
          return (await askWait($, r, item, w, why)) ? { ...w, ...asked } : w
        }
        if (gone.length > 0) {
          if (await askWait($, r, item, { ...w, out: `${gone.join(', ')} does not exist; ${w.out ?? ''}` }, 'broken')) w = { ...w, askedBroken: true, pending: undefined }
        } else if (w.pending !== undefined) {
          // One offer at a time: what else comes up waits for it to be settled.
        } else if (dead && w.askedDead !== true) {
          w = await ask('dead', { askedDead: true })
        } else if (anomaly) {
          w = await ask('anomalous', { anomalyOut: w.progressOut })
        } else if (stalled) {
          w = await ask('stalled', { askedStalled: true })
        } else if (late && w.askedLate !== true) {
          w = await ask('late', { askedLate: true })
        } else unread.delete(item.condition)
      }
    }
    waits[item.condition] = w
  }
  const waitCount = Object.values(waits).filter(w => w.ok !== true).length
  let next: AutoRecord = { ...r, waits, waitCount, blocked: (r.blocked ?? 0) + blocked }
  // Time with nothing to do but wait is left out of the time cap.
  if (onlyWaiting(next)) {
    const tick = r.waitTickAt !== undefined ? now - r.waitTickAt : 0
    // Waiting on a job whose progress still moves is left out of maxWaitHours too.
    const moving = items.some(item => movingProgress(waits[item.condition], item, now))
    next = { ...next, waitedMs: (r.waitedMs ?? 0) + tick, movingWaitedMs: (r.movingWaitedMs ?? 0) + (moving ? tick : 0), waitTickAt: now }
  }
  else next = { ...next, waitTickAt: undefined }
  return next
}

const waitKey = (item: QueueItem) => JSON.stringify([item.after, item.alive ?? '', item.progress ?? '', item.note ?? ''])

// A wait's job reports it still moves: its progress ran within twice its
// interval, answered (exit 0, or 2 with something to look at), and changed.
export function movingProgress(w: WaitState | undefined, item: Pick<QueueItem, 'progress' | 'everyMs'>, now: number): boolean {
  if (w === undefined || w.ok === true || item.progress === undefined || w.progressAt === undefined) return false
  const answered = w.progressExit === 0 || w.progressExit === PROGRESS_ANOMALY_EXIT
  return answered && (w.progressSame ?? 0) === 0 && now - w.progressAt <= 2 * (item.everyMs ?? PROGRESS_EVERY_MS)
}

// The last non-empty line a command printed.
const lastLine = (text: string) => text.split('\n').map(l => l.trim()).filter(l => l !== '').at(-1) ?? ''

// Runs a waiting line's `:: progress:` and reports what it says: to the person
// (tell: the session's notice, the desktop, Slack) and to .claude/auto-progress.md.
// No model turn is spent on it. The same answer twice in a row, or a failing
// command, counts toward a stall; an answer that moves again clears the ask.
async function reportProgress($: EngineInterface, r: AutoRecord, item: QueueItem, w: WaitState, now: number): Promise<WaitState> {
  const ran = await run($, ['bash', '-lc', item.progress!], r.root, WAIT_PROBE_MS)
  const said = lastLine(ran.stdout) || lastLine(ran.stderr)
  const text = said.length > 300 ? `${said.slice(0, 299)}…` : said
  const answered = ran.exitCode === 0 || ran.exitCode === PROGRESS_ANOMALY_EXIT
  const same = !answered || (w.progressOut !== undefined && text === w.progressOut)
  const next: WaitState = {
    ...w,
    progressAt: now,
    progressOut: text,
    progressExit: ran.exitCode,
    progressSame: same ? (w.progressSame ?? 0) + 1 : 0,
    ...(same ? {} : { askedStalled: false }),
  }
  const what = answered ? (text === '' ? '(no output)' : text) : `progress failed (exit ${ran.exitCode}): ${text === '' ? '(no output)' : text}`
  const flags = `${ran.exitCode === PROGRESS_ANOMALY_EXIT ? ' [look]' : ''}${same && answered && w.progressOut !== undefined ? ` [unchanged ${next.progressSame}x]` : ''}`
  const line = `${item.condition.slice(0, 80)} · waited ${hours(now - w.since)} · ${what}${flags}`
  await tell($, r, `${ran.exitCode === PROGRESS_ANOMALY_EXIT ? '! ' : ''}progress: ${line}`, ran.exitCode === PROGRESS_ANOMALY_EXIT ? 'attention' : 'info')
  await appendProgress($, r.root, `- ${new Date(now).toISOString()} ${line}`)
  return next
}

async function appendProgress($: EngineInterface, root: string, line: string): Promise<void> {
  const old = ((await readText($, PROGRESS_FILE(root))) ?? '').split('\n').filter(l => l !== '')
  const kept = [...old, line].slice(-PROGRESS_KEEP)
  await $.fs.write(PROGRESS_FILE(root), `${kept.join('\n')}\n`).catch(() => undefined)
}

// The paths a wait names that are not there; `~/` and repository-relative ones resolved.
async function missingPaths($: EngineInterface, root: string, paths: readonly string[]): Promise<string[]> {
  if (paths.length === 0) return []
  const home = (await $.env.get('HOME')) ?? ''
  const gone: string[] = []
  for (const p of paths) {
    const abs = p.startsWith('~/') ? `${home}${p.slice(1)}` : p.startsWith('/') ? p : `${root}/${p}`
    if ((await run($, ['test', '-e', abs], root, 15_000)).exitCode !== 0) gone.push(p)
  }
  return gone
}

const hours = (ms: number) => (ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} h` : `${Math.round(ms / 60_000)} min`)

async function mayAsk($: EngineInterface): Promise<boolean> {
  if (watch.outage === undefined) return true
  const at = await $.clock.now()
  if (watch.turnActive || !retryDue(watch.outage, at)) return false
  await setOutage($, { ...watch.outage, asked: at })
  return true
}

// A wait that looks dead or late goes to the model, which can look at the job
// (logs, tmux, the GPU) and relaunch it or fix the line. Not while it builds a
// milestone: asked at a later poll instead.
async function askWait($: EngineInterface, r: AutoRecord, item: QueueItem, w: WaitState, why: AskWhy): Promise<boolean> {
  if ((await readLoop($, r.root))?.current !== undefined) return false
  if (!(await mayAsk($))) return false
  const again = unread.delete(item.condition)
  const since = hours((await $.clock.now()) - w.since)
  const text = [
    `${waitAskHead(why, item.condition)} ${since} on \`${item.after ?? ''}\`.`,
    why === 'broken'
      ? `It reads a worktree that no longer exists, so it can never pass: ${WORKTREE_WAIT_HINT}. Rewrite the line's \`:: after:\` (and \`:: alive:\`) in .claude/goals.md now.`
      : why === 'dead'
      ? `Its alive check \`${item.alive ?? ''}\` failed ${w.aliveFails ?? 0} polls in a row: the job it waits for may have died (a crash, a reboot).`
      : why === 'stalled'
      ? `Its progress \`${item.progress ?? ''}\` ${w.progressExit === 0 || w.progressExit === PROGRESS_ANOMALY_EXIT ? 'printed the same line' : 'failed'} ${(w.progressSame ?? 0) + 1} reports in a row: the job may be alive but stuck (a deadlock, a hung data loader, a full disk). Last: ${(w.progressOut ?? '').slice(0, 300)}`
      : why === 'anomalous'
      ? `Its progress \`${item.progress ?? ''}\` exited ${PROGRESS_ANOMALY_EXIT}, which asks for a look now: ${(w.progressOut ?? '').slice(0, 300)}. Decide whether the job should go on, or be stopped and relaunched with a fix.`
      : item.withinMs !== undefined
        ? `That is longer than its within (${hours(item.withinMs)}).`
        : `No line waits this long unasked (${hours(WAIT_ASK_MS)}); it has no within of its own.`,
    `Last poll: ${(w.out ?? '').slice(0, 600)}`,
    `Find out from here whether the job is still running (its log, tmux, the GPU). Relaunch it if it died, then call ${WAIT_TOOL_ID} in this turn with the relaunched job's until, alive and progress: that re-points this line, which keeps waiting on its own branch. If the commands test the wrong thing, fix the line's \`:: after:\` / \`:: alive:\` / \`:: progress:\` in .claude/goals.md instead. Do not wait inside the turn and do not defer it: end the turn, and auto-claude keeps polling. Note what you found under ## Decisions in .claude/auto-plan.md.`,
  ].join('\n')
  const told = { dead: 'a waited-on job looks dead', broken: 'a wait reads a removed worktree', stalled: 'a waited-on job stopped moving', anomalous: 'a waited-on job reported something to look at', late: 'a wait is late' }[why]
  const line = `${told} (${since}): ${item.condition.slice(0, 80)}; the model was asked to look`
  if (again) await appendLog($, r.root, { event: 'asked-again', run: r.startedAt, goal: item.condition, why })
  else if ((why === 'dead' || why === 'stalled' || why === 'anomalous') && (await slackActionsOn($, r.root))) await tellUrgent($, r, line)
  else await tell($, r, line, 'attention')
  $.prompt.submit({ text }).catch(() => {})
  return true
}

// Marks a waiting line blocked ('!') with why, and tells the person; the run goes on without it.
async function holdWait($: EngineInterface, r: AutoRecord, item: QueueItem, why: string, now: number): Promise<void> {
  const text = (await readText($, FILES(r.root).queue)) ?? ''
  await $.fs.write(FILES(r.root).queue, markItem(text, item.condition, '!', `blocked ${new Date(now).toISOString()}: ${why}`))
  await tell($, r, `blocked: ${item.condition.slice(0, 80)} ${why.slice(0, 200)}; going on`, 'attention')
}

const WHY_TOLD: Record<WaitWhy, string> = { dead: 'a waited-on job looks dead', stalled: 'a waited-on job stopped moving', anomalous: 'a waited-on job reported something to look at', late: 'a wait is late' }

// Offers a wait's ask on Slack as buttons (1.24.0). True when it was posted;
// false (no buttons set up, or Slack refused) means the model is asked now.
async function offerWait($: EngineInterface, r: AutoRecord, item: QueueItem, w: WaitState, why: WaitWhy, now: number): Promise<boolean> {
  if (!(await slackActionsOn($, r.root))) return false
  const detail = why === 'dead'
    ? `alive \`${(item.alive ?? '').slice(0, 80)}\` failed ${w.aliveFails ?? 0}x`
    : why === 'stalled' || why === 'anomalous'
      ? `progress: ${(w.progressOut ?? '').slice(0, 200)}`
      : item.withinMs !== undefined
        ? `past its within (${hours(item.withinMs)}); keep waiting lets it run until twice that (${hours(2 * item.withinMs)}), when it is blocked`
        : `no within of its own; waited past ${hours(WAIT_ASK_MS)}`
  const text = `${WHY_TOLD[why]} (${hours(now - w.since)}): ${item.condition.slice(0, 120)}; ${detail}. Decide below within ${Math.round(TAP_MS / 60_000)} min, or the model is asked to look.`
  const token = offerToken(r.root, item.condition, why, now)
  if (!(await postOffer($, r, text, token, now + TAP_MS))) return false
  await tellHere($, r, `${WHY_TOLD[why]}: ${item.condition.slice(0, 80)}; asked on Slack, the model looks in ${Math.round(DECIDE_MS / 60_000)} min if nobody answers`)
  // The feed says the buttons are out, so a watcher leaves the decision to the person.
  await feed($, r, 'decision', text)
  await appendLog($, r.root, { event: 'wait-offered', run: r.startedAt, goal: item.condition, why })
  return true
}

// Applies a Slack decision on an offered ask, or asks the model once the offer
// went unanswered for DECIDE_MS. 'blocked' when the line was blocked.
async function settleOffer($: EngineInterface, r: AutoRecord, item: QueueItem, w: WaitState, d: Decision | undefined, now: number): Promise<WaitState | 'blocked'> {
  const p = w.pending!
  if (d === undefined && now - p.at < DECIDE_MS) return w
  const by = d !== undefined ? `on Slack by ${d.user}` : `nobody answered on Slack in ${Math.round(DECIDE_MS / 60_000)} min`
  if (d?.choice === 'hold') {
    await appendLog($, r.root, { event: 'wait-decided', run: r.startedAt, goal: item.condition, why: p.why, choice: 'hold', by: d.user })
    await holdWait($, r, item, `blocked ${by} (${p.why})`, now)
    return 'blocked'
  }
  if (d?.choice === 'keep') {
    await appendLog($, r.root, { event: 'wait-decided', run: r.startedAt, goal: item.condition, why: p.why, choice: 'keep', by: d.user })
    await tellHere($, r, `keeps waiting ${by}: ${item.condition.slice(0, 80)}`)
    await feed($, r, 'info', `keeps waiting ${by}: ${item.condition.slice(0, 80)}`)
    return { ...w, pending: undefined }
  }
  // Handed to the model, or unanswered: asked as without Slack; while a milestone builds, at a later poll.
  if (!(await askWait($, r, item, w, p.why))) return w
  await appendLog($, r.root, { event: 'wait-decided', run: r.startedAt, goal: item.condition, why: p.why, choice: 'model', by: d?.user ?? 'timeout' })
  return { ...w, pending: undefined }
}

// The sources a run standing by polls, for its notices and status.
function sourceNames(r: AutoRecord): string {
  const names = [...(r.linear !== undefined ? ['Linear'] : []), ...sourcesOf(r).map(s => (s === 'health' ? `the smoke check every ${standbyCfg.healthMs / 60_000} min` : `${r.defaultBranch}'s CI${standbyCfg.issueLabel !== '' ? ` and issues labelled "${standbyCfg.issueLabel}"` : ''} every ${standbyCfg.githubMs / 60_000} min`))]
  return names.length > 0 ? names.join(', ') : 'nothing (no Linear project, no smoke check, no GitHub CI): only /auto-claude resume wakes it'
}

// An always-on run whose final check passed: it stays on and stands by. A
// cycle it woke for logs its line under ## Cycles in auto-plan.md, which is
// what the run remembers of it (and what it told the person).
async function enterStandby($: EngineInterface, r: AutoRecord, why: string): Promise<AutoRecord> {
  const now = await $.clock.now()
  r = await removeLanded($, r, 'all')
  const next: AutoRecord = {
    ...r,
    on: true,
    phase: 'standby',
    standbyAt: now,
    note: why,
    healthFails: 0,
    dayCapTold: false,
    // GitHub is looked at once at once (a red default branch is work now);
    // the service was just smoke-checked by its deploy.
    timers: { health: now + standbyCfg.healthMs, github: now },
  }
  await writeRecord($, next)
  await tell($, next, `${why}; standing by (${summary(next)}). Wakes on ${sourceNames(next)}`)
  return next
}

// Whether a run plans the next one itself once its final check passes: every
// run unless started with --once (or continueRuns is off); always-on runs
// stand by instead, and a build-only run has no plan to continue.
function continuesOf(r: AutoRecord): boolean {
  return r.buildOnly !== true && r.alwaysOn !== true && (r.continues ?? runCfg.continueRuns)
}

// A new run's record: what its start (or the run before it) fixed, nothing done yet.
type RunBase = Pick<AutoRecord, 'root' | 'sessionId' | 'hint' | 'remote' | 'defaultBranch' | 'ciMode'> & Partial<AutoRecord>
function freshRun(base: RunBase, now: number, logLines: readonly string[]): AutoRecord {
  return {
    on: true,
    phase: 'plan',
    round: 1,
    startedAt: now,
    logOffset: logLines.length,
    logLast: logLines.at(-1),
    started: 0,
    finished: 0,
    beatAt: now,
    phaseAt: now,
    nudges: 0,
    worktrees: {},
    ships: [],
    fixes: {},
    merges: 0,
    held: 0,
    queueEmpty: false,
    ...base,
  }
}

async function headSha($: EngineInterface, r: { root: string; remote: string; defaultBranch: string }): Promise<string | undefined> {
  const sha = (await run($, ['git', '-C', r.root, 'rev-parse', '--verify', '--quiet', refOf(r)], r.root, 15_000)).stdout.trim()
  return sha === '' ? undefined : sha
}

// The run after a finished one, planned by the same session toward the same
// aim. It is what the person did by hand (an aimless /auto-claude start: 50 of
// 83 starts, 2026-11-11..18); 4 of that week's 10 runs ended between 22:00 and
// 08:00 and none was followed by another before a person came back.
// It goes on only while the runs make progress and stay under the daily caps;
// otherwise it returns why not, and the run ends as done.
async function continueRun($: EngineInterface, r: AutoRecord, why: string, result: string): Promise<AutoRecord | string> {
  const now = await $.clock.now()
  const blocked = nextRunBlock(r, now, { maxRunsPerDay: runCfg.maxRunsPerDay, maxMergesPerDay: standbyCfg.maxMergesPerDay })
  if (blocked !== undefined) return blocked
  if (await $.fs.exists(FILES(r.root).stop).catch(() => false)) return 'a .claude/auto-claude.stop is in place'
  const runs = recentMerges(r.runTimes ?? [r.startedAt], now)
  // What it deploys is read again, as a start reads it.
  const deployText = await readText($, `${r.root}/${DEPLOY_FILE}`)
  const deploy = deployText === undefined ? undefined : parseDeploy(deployText)
  if (deploy !== undefined && 'error' in deploy) return `${DEPLOY_FILE}: ${deploy.error}`
  // The finished run's plan and queue are kept beside the new ones.
  const stamp = new Date(now).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')
  const f = FILES(r.root)
  const kept = { plan: `.claude/auto-plan.${stamp}.md`, queue: `.claude/goals.${stamp}.md` }
  for (const [from, to] of [[f.plan, kept.plan], [f.queue, kept.queue]] as const) {
    const moved = await run($, ['mv', '-n', from, `${r.root}/${to}`], r.root, 15_000)
    if (moved.exitCode !== 0) return `${from} could not be archived as ${to}: ${out(moved)}`
  }
  await fetchRemote($, r, r.root)
  const logLines = ((await readText($, f.log)) ?? '').split('\n').filter(l => l.trim() !== '')
  const next = freshRun(
    {
      root: r.root,
      sessionId: r.sessionId,
      hint: r.hint,
      remote: r.remote,
      defaultBranch: r.defaultBranch,
      ciMode: r.ciMode,
      continues: true,
      runNo: (r.runNo ?? 1) + 1,
      runTimes: [...runs, now],
      baseSha: await headSha($, r),
      ...(r.mergeTimes !== undefined ? { mergeTimes: r.mergeTimes } : {}),
      ...(r.scanKnown !== undefined ? { scanKnown: r.scanKnown } : {}),
      ...(r.landedFolders !== undefined ? { landedFolders: r.landedFolders } : {}),
      ...carryAgent(r.agent),
      ...(deploy === undefined ? {} : { deploy, deploys: 0 }),
    },
    now,
    logLines,
  )
  const kick = await linearKickoff($, r.root)
  if (kick.linear !== undefined) next.linear = kick.linear
  const text = kickoffText(r.hint, refOf(r), r.remote === LOCAL, deploy?.command, kick.brief, { runNo: next.runNo!, plan: kept.plan, queue: kept.queue, result })
  // A person talking in the session keeps it: the prompt waits for a free session.
  const free = sessionQuiet(now)
  if (!free) next.kickoff = text
  // A run from before 1.6.0 has no exclude line for the kept files yet.
  await ensureLines($, f.exclude, EXCLUDES, '# auto-claude')
  await stopLoop($, r.root, true)
  await writeRecord($, next)
  clearSessionGoal($)
  await appendLog($, r.root, { event: 'next-run', run: next.runNo, after: why })
  await tell($, next, `finished: ${why}. ${summary(r)}. Run ${next.runNo} plans itself ${free ? 'now' : 'once the session is free'} toward the same aim (${runs.length + 1}/${runCfg.maxRunsPerDay} runs in 24 h); /${COMMAND} stop ends it`)
  if (free) {
    $.clock.after(100, async () => {
      await ensureUltracode($, next)
      $.prompt.submit({ text }).catch(() => $.ui.toast('auto-claude: the planning prompt was not submitted; send any message to go on.'))
    })
  }
  return next
}

const DRIVER_ASKS = /^(?:The [^\n]* plugin sent a message:\n)?\[auto-claude\] /
const SILENT_TURN_MS = 30 * 60_000
let turnWritesPlan = false
let planAcceptedAt: number | undefined
function planIsBeingWritten(now: number): boolean {
  const heard = Math.max(watch.turnSince ?? 0, watch.lastToolAt ?? 0, planAcceptedAt ?? 0)
  return turnWritesPlan && watch.turnActive && now - heard < SILENT_TURN_MS
}

const PERSON_STAYS_MS = 10 * 60_000
const TURN_SETTLES_MS = 3_000
let personSpokeAt: number | undefined
let shells: ShellOwners | undefined
function nobodyTalks(now: number): boolean {
  const personHere = personSpokeAt !== undefined && now - personSpokeAt < PERSON_STAYS_MS
  if (personHere || watch.lastTurnEndAt === undefined) return sessionQuiet(now)
  return !watch.turnActive && !watch.judging && !backgroundBusy(now) && now - watch.lastTurnEndAt >= TURN_SETTLES_MS
}

// The session is free for a wake: no turn now, and none for WAKE_QUIET_MS.
function sessionQuiet(now: number): boolean {
  return !watch.turnActive && !watch.judging && !backgroundBusy(now) && now - (watch.lastTurnEndAt ?? watch.loadedAt) >= WAKE_QUIET_MS
}

// Asks for ultracode in the session that owns the run, once per run (a resume
// or the next run asks again). Awaited before a kickoff, so the flag lands
// before the prompt; a refusal is retried on later ticks, then told once.
async function ensureUltracode($: EngineInterface, r: AutoRecord): Promise<void> {
  if (!ultracodeWanted || !r.on || r.phase === 'standby') return
  if (r.sessionId !== (await $.session.id())) return
  const key = `${r.root}|${r.startedAt}|${r.runNo ?? 1}`
  // Set before the call: a tick while the command waits for an idle session asks nothing twice.
  if (ultracodeKey !== key) {
    ultracodeKey = key
    ultracodePending = true
    ultracodeAsk = askUltracode($, r, key).finally(() => {
      ultracodePending = false
    })
  }
  if (!ultracodePending) return
  // A kickoff waits for the ask, but never for long: the run goes on without it.
  return Promise.race([ultracodeAsk, new Promise<void>(resolve => void $.clock.after(ULTRACODE_WAIT_MS, () => resolve()))])
}

async function askUltracode($: EngineInterface, r: AutoRecord, key: string): Promise<void> {
  try {
    await $.command.run({ command: 'effort', args: 'ultracode on' })
    await appendLog($, r.root, { event: 'ultracode', run: r.runNo ?? 1 })
  } catch (error) {
    ultracodeFails = { key, n: ultracodeFails.key === key ? ultracodeFails.n + 1 : 1 }
    const reason = String(error).slice(0, 200)
    await appendLog($, r.root, { event: 'ultracode-refused', reason, tries: ultracodeFails.n })
    if (ultracodeFails.n < ULTRACODE_TRIES) ultracodeKey = undefined
    else await tell($, r, `ultracode could not be turned on (${reason}); the run goes on without it`)
  }
}

// Standby: no model turn. Polls what is due, queues what changed, compacts
// the session once, and wakes the run when the queue has work and the
// session is free. A poll that finds nothing tells nothing.
async function standbyTick($: EngineInterface, r: AutoRecord): Promise<void> {
  const now = await $.clock.now()
  r = (await linearSync($, r)).r
  r = await agentSync($, r, now)
  const due = dueSources(r, now)
  if (due.includes('health') && r.repair === undefined && r.deploy !== undefined) {
    const h = await pollHealth($, r)
    const fails = h.ok ? 0 : (r.healthFails ?? 0) + 1
    // Only what found something is logged: a quiet poll every few minutes would fill the log's 2000 lines.
    if (!h.ok) await appendLog($, r.root, { event: 'poll', source: 'health', ok: false, out: h.out })
    if (fails >= HEALTH_FAILS) {
      r = await deployFailed($, { ...r, healthFails: 0 }, r.deploy, `the smoke check \`${r.deploy.smoke ?? ''}\` failed ${fails} times in a row while standing by (${h.out})`)
      if (!r.on) return
    } else {
      r = { ...r, healthFails: fails }
    }
  }
  if (due.includes('github')) {
    const g = await pollGithub($, r, standbyCfg.issueLabel)
    const got = eventLines(g.events, r.seen ?? {}, r.followUps ?? {})
    for (const line of got.lines) await appendQueueLine($, r.root, line)
    if (got.lines.length > 0 || g.error !== undefined) await appendLog($, r.root, { event: 'poll', source: 'github', queued: got.lines.length, ...(g.error !== undefined ? { error: g.error } : {}) })
    // A failing poll is told once, when it starts failing.
    if (g.error !== undefined && r.githubError === undefined) await tell($, r, `GitHub poll failed: ${g.error}; retried every ${standbyCfg.githubMs / 60_000} min`)
    r = { ...r, seen: got.seen, followUps: got.followUps, githubError: g.error }
    // The run list alone decides what is red; a failing issue list does not stop the count.
    if (g.runsOk === true) r = noteCiRed(r, g.events, await slugOf($, r))
  }
  const slug = r.agent !== undefined ? await slugOf($, r) : undefined
  r = await fileTriage($, r, now, pr => (slug === undefined ? undefined : `https://github.com/${slug}/pull/${pr}`))
  r = { ...r, timers: nextTimers(r, due, standbyCfg, now) }

  // A lean session for the next cycle: compacted once per standby, between turns.
  const quiet = sessionQuiet(now)
  if (quiet && r.compactedFor !== r.standbyAt) {
    try {
      const percent = (await $.session.usage()).context.percent ?? 0
      if (percent >= COMPACT_PERCENT) await $.session.compact({ instructions: 'An auto-claude run stands by between cycles. Keep its goal, its decisions and what each cycle did (.claude/auto-plan.md holds them); drop the milestones\' working detail.' })
    } catch {
      // A turn started meanwhile, or the engine refused: the next standby tries again.
    }
    r = { ...r, compactedFor: r.standbyAt }
  }

  const ready = parseQueue((await readText($, FILES(r.root).queue)) ?? '').filter(i => i.mark === ' ' && readyOf(r)(i))
  const unreadable = await newUnreadable($, r)
  let woke = false
  if (ready.length + unreadable.length > 0) {
    if (dayCapHit(r.mergeTimes, now, standbyCfg.maxMergesPerDay)) {
      if (r.dayCapTold !== true) {
        await tell($, r, `${ready.length + unreadable.length} queued line(s) wait: ${standbyCfg.maxMergesPerDay} merges in the last 24 h is the daily cap; the run wakes as older merges age out`)
        r = { ...r, dayCapTold: true }
      }
    } else if (quiet) {
      const ids = ready.map(i => i.condition.match(/^\[([^\]]+)\]/)?.[1] ?? i.condition.slice(0, 40)).concat(unreadable.map(l => l.slice(0, 40)))
      r = {
        ...r,
        phase: 'run',
        cycle: (r.cycle ?? 0) + 1,
        cycleBase: { merges: r.merges, held: r.held, blocked: r.blocked ?? 0, deploys: r.deploys ?? 0 },
        wokeFor: ids.slice(0, 10),
        round: 1,
        startedAt: now,
        waitedMs: 0,
        movingWaitedMs: 0,
        queueEmpty: false,
        movedAt: undefined,
        idleNudges: 0,
        holdStreak: 0,
        idleBlocks: 0,
        note: undefined,
      }
      woke = true
      // A /goal set while it stood by would block the cycle's stops (see clearSessionGoal).
      clearSessionGoal($)
      await tell($, r, `woke for ${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ` and ${ids.length - 5} more` : ''}: cycle ${r.cycle} starts`)
    }
  }
  await writeRecord($, r)
  if (woke) $.clock.after(100, () => void tickNow?.())
}

// What the run is doing, logged for /auto-claude stats on each change and at
// least every stats.HEARTBEAT_MS. Kept in memory: after a reload the state is
// logged again, which the summarizer reads as the same state going on.
// Set from the diffJudge option at register.
let diffJudgeOn = true

let lastActivity: { root: string; run: number; state: Activity; at: number } | undefined

async function logActivity($: EngineInterface, r: AutoRecord): Promise<void> {
  const now = await $.clock.now()
  const state = activityOf({ on: r.on, phase: r.phase, busy: watch.turnActive || watch.judging || backgroundBusy(now), ships: r.ships, waitCount: r.waitCount, finalCiSince: r.finalCiSince, apiDown: apiDown(r, (await readLoop($, r.root))?.current !== undefined) })
  const last = lastActivity?.root === r.root && lastActivity.run === r.startedAt ? lastActivity : undefined
  if (!activityDue(last, state, now)) return
  lastActivity = { root: r.root, run: r.startedAt, state, at: now }
  await appendActivity($, r.root, { event: 'activity', run: r.startedAt, state })
}

// The driver's own record for stats, apart from .claude/goal-loop.log: that log
// is rewritten whole by the loop's Stop hook too, and a tick writing it at the
// same moment lost the hook's `met` line (measured in the tests). Only the
// driver writes this file.
export const ACTIVITY_LOG = '.claude/auto-activity.log'
const ACTIVITY_MAX_LINES = 5000

async function appendActivity($: EngineInterface, root: string, entry: Record<string, unknown>): Promise<void> {
  const path = `${root}/${ACTIVITY_LOG}`
  try {
    const lines = ((await readText($, path)) ?? '').split('\n').filter(l => l !== '')
    lines.push(JSON.stringify({ ts: new Date(await $.clock.now()).toISOString(), ...entry }))
    await $.fs.write(path, `${lines.slice(-ACTIVITY_MAX_LINES).join('\n')}\n`)
  } catch {
    // Stats never stop the run.
  }
}

async function leaveOutageOut($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  const now = await $.clock.now()
  for (const g of unreadShips) if (!r.ships.some(i => i.goal === g && i.note !== undefined && i.state !== 'held' && i.state !== 'merged')) unreadShips.delete(g)
  const down = !onlyWaiting(r) && apiDown(r, (await readLoop($, r.root))?.current !== undefined)
  const more = down && r.downTickAt !== undefined ? now - r.downTickAt : 0
  return { ...r, waitedMs: (r.waitedMs ?? 0) + more, movingWaitedMs: (r.movingWaitedMs ?? 0) + more, downTickAt: down ? now : undefined }
}

async function runFilesWhole($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  if (tookUpFrom !== undefined) {
    for (const f of await putBackDamaged($, r.root, tookUpFrom.lastSign)) {
      await appendLog($, r.root, { event: 'file-damaged', file: f.name, putBack: f.finding === 'damaged' })
      await tell($, r, f.finding === 'damaged'
        ? `.claude/${f.name} was left empty or cut short as the run broke off: it is put back as it last stood (what was left of it is in ${f.aside})`
        : `.claude/${f.name} is shorter than it last stood, by someone's hand or because the run broke off: it is left as it is (as it stood: ${f.copy})${f.gone.length > 0 ? `; a plan review looks at the ${f.gone.length} pending line(s) that are gone` : ''}`, 'attention')
      if (f.gone.length > 0) r = { ...r, goneLines: f.gone }
    }
    tookUpFrom = undefined
    await writeRecord($, r)
  }
  await startCopying($, r.root)
  await keepCopies($, r.root)
  return r
}

let unwritableTold = false
async function canRecord($: EngineInterface, r: AutoRecord): Promise<boolean> {
  const got = await writeHeld($, r.root)
  if ('stillFails' in got) {
    if (!unwritableTold) await tell($, r, `nothing can be written in ${r.root}/.claude (${got.stillFails.slice(0, 160)}): no milestone starts or lands until it can; what the run has to record is kept`, 'attention')
    unwritableTold = true
    return false
  }
  if (unwritableTold) await tell($, r, `writing in ${r.root}/.claude works again: the run goes on${got.filesWritten > 0 ? `, and what it had to record is written (${got.filesWritten} file(s))` : ''}`)
  unwritableTold = false
  return true
}

async function tick($: EngineInterface, caps: Caps, pollMs: number): Promise<void> {
  if (ticking || activeRoot === undefined) return
  ticking = true
  const prevTickAt = lastTickAt
  tickStartedAt = await $.clock.now()
  lastTickAt = tickStartedAt
  let failed = false
  try {
    const got = await readRecord($, activeRoot)
    if (got === undefined) return
    if (got.sessionId !== (await $.session.id())) {
      // Another session took the run: this one stops judging or guarding its milestone.
      if ((await loopView($)) !== null) await stopLoop($, got.root)
      await seeGraphView($, tickStartedAt).catch(() => undefined)
      if (!(await adoptOrphan($, got, prevTickAt, pollMs))) await reportOrphan($, got)
      return
    }
    if (!got.on) return
    noteRunClock(got)
    if (!(await drives($, got))) return
    if (await selfReload($, got, pollMs)) return
    tickLost = false
    let r: AutoRecord = { ...got, beatAt: await $.clock.now() }
    await logActivity($, r)
    if ((await readText($, FILES(r.root).stop)) !== undefined) {
      await stopRun($, r, '.claude/auto-claude.stop appeared')
      return
    }
    if (!(await canRecord($, r))) return
    r = await runFilesWhole($, r)
    const before = r.landedFolders?.length
    r = await removeLanded($, r, 'left by the shell')
    if (r.landedFolders?.length !== before) await writeRecord($, r)
    if (r.deployJob !== undefined && r.deploy !== undefined) {
      r = await deployAfter($, r, r.deploy, r.deployJob.landed)
      await writeRecord($, r)
      if (!r.on) return
    }
    if (r.phase === 'standby') {
      await standbyTick($, r)
      return
    }
    // Not awaited: the command waits for an idle session, and a milestone's turn is long.
    void ensureUltracode($, r)
    r = await leaveOutageOut($, r)
    // The engine's clock, like every other time the run keeps (beatAt, phaseAt, movedAt).
    const cap = capReached(r, caps, await $.clock.now())
    if (cap !== undefined) {
      await stopRun($, r, cap)
      return
    }

    if (r.phase === 'plan') {
      await planTick($, r)
      return
    }

    // The bridge first: a session mapped on this poll gets the moments read just below. Its cursor
    // is written at once, so a later throw in this tick cannot replay the replies it applied.
    const synced = await agentSync($, r, await $.clock.now())
    if (synced.agent !== r.agent || synced.bridge !== r.bridge) await writeRecord($, synced)
    r = await shipSteps($, await settleLost($, await readEvents($, synced)))
    if (tickLost || !r.on || (await superseded($, r))) return
    if ((r.holdStreak ?? 0) >= MAX_HOLD_STREAK) {
      const last = [...r.ships].reverse().find(s => s.state === 'held')
      await stopRun($, r, `${r.holdStreak} milestones in a row were held for one cause (${r.holdCause}), which every later milestone would hit too: ${(last?.note ?? '').slice(0, 200)}`)
      return
    }
    r = await pollWaits($, r)
    r = await watchdog($, r)
    if (!r.on) return
    r = (await linearSync($, r)).r
    await writeRecord($, r)

    // A pending CI is looked at again soon, between the ticks.
    const waiting = inFlight(r.ships)
    if (waiting?.state === 'ci' && r.ciMode === 'github' && !fastTick && tickStartedAt - waiting.since < CI_FAST_FOR_MS) {
      fastTick = true
      $.clock.after(CI_FAST_MS, () => {
        fastTick = false
        void tick($, caps, pollMs)
      })
    }

    await nextOrFinish($, r, caps)
    await keepCopies($, r.root)
  } catch (error) {
    failed = true
    tickFails++
    tickError = String(error).slice(0, 300)
    $.ui.log(`auto-claude: tick failed: ${tickError}`, { to: 'debug' })
    // Told once per streak; a tick that gets through starts the count again.
    if (tickFails === TICK_FAIL_TELL && activeRoot !== undefined) {
      await tell($, { root: activeRoot }, `every tick fails (${tickFails} in a row), so nothing moves: ${tickError.slice(0, 200)}`, 'attention').catch(() => {})
    }
  } finally {
    if (!failed) {
      tickFails = 0
      tickError = undefined
    }
    ticking = false
  }
}

// What the loop did since the last look, from its log.
async function readEvents($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  const logText = (await readText($, FILES(r.root).log)) ?? ''
  let read = readLog(logText, r.logOffset, r.logLast)
  // Held on the tick before too: no half-written file lasts a whole tick, so
  // the log was replaced (cleared by hand), and all of it is new.
  if (read.held === true && (r.logHeld ?? 0) >= 1) read = readLog(logText, 0)
  r = { ...r, logOffset: read.offset, logLast: read.last, logHeld: read.held === true ? (r.logHeld ?? 0) + 1 : 0 }
  if ((r.idleBlocks ?? 0) > 0 && read.entries.some(e => e.event === 'met' || e.event === 'unmet' || e.event === 'waiting' || e.event === 'deferred')) r = { ...r, idleBlocks: 0 }
  for (const e of read.entries) {
    // An end for a branch already counted lost (settleLost) is acted on, but not counted again.
    const ends = e.branch !== undefined && (r.lost ?? []).includes(e.branch) ? 0 : 1
    if (e.event === 'start' && e.branch !== undefined) {
      // The same branch logged as started twice (two processes, one session): counted once.
      if (Object.hasOwn(r.worktrees, e.branch)) continue
      r = { ...r, started: r.started + 1, worktrees: { ...r.worktrees, [e.branch]: e.worktree ?? '' } }
      // A line that waited has started: its wait is over.
      if (e.goal !== undefined && r.waits?.[e.goal] !== undefined) {
        const { [e.goal]: _done, ...rest } = r.waits
        r = { ...r, waits: rest }
      }
      // It was stacked before it waited: its new branch carries the parent's commits too.
      const sha = e.goal === undefined ? undefined : r.waitOnto?.[e.goal]
      if (e.goal !== undefined && sha !== undefined) {
        const { [e.goal]: _moved, ...rest } = r.waitOnto ?? {}
        r = { ...r, onto: { ...r.onto, [e.branch]: sha }, waitOnto: rest }
      }
      const ids = e.goal === undefined ? [] : lineIssues(e.goal)
      if (r.linear !== undefined && r.buildOnly !== true && ids.length > 0) r = { ...r, linear: await onStart($, r.linear, ids) }
      if (e.goal !== undefined && r.buildOnly !== true) r = await agentMoment($, r, { kind: 'start', goal: e.goal })
    } else if (e.event === 'met' && e.goal !== undefined && e.branch !== undefined) {
      r = { ...r, finished: r.finished + ends }
      await logTokens($, r, e.goal)
      // Stopped in its Linear session while it was built: not shipped.
      if (r.buildOnly !== true && stoppedGoal(r, e.goal)) {
        r = { ...r, held: r.held + 1 }
        await tell($, r, `met but not shipped: ${e.goal.slice(0, 80)} was stopped in its Linear session`)
      } else if (r.buildOnly !== true) r = await metToShip($, r, e.goal, e.branch)
    } else if (e.event === 'blocked' || e.event === 'deferred') {
      r = { ...r, blocked: (r.blocked ?? 0) + 1, finished: r.finished + ends }
      await logTokens($, r, e.goal)
      // A repair that could not be built: the stacked milestones go on, and their deploys count toward the stop.
      if (e.goal !== undefined && e.goal === r.repair) r = { ...r, repair: undefined }
      const parent: string | undefined = e.goal === undefined ? undefined : r.fixes[e.goal]
      if (parent !== undefined) r = { ...r, ships: r.ships.map((s): ShipItem => (s.headRef === parent ? { ...s, state: 'held', note: 'its fix goal was blocked' } : s)) }
      await tell($, r, `${e.event}: ${(e.goal ?? '').slice(0, 80)}${e.reason !== undefined ? ` (${e.reason.slice(0, 100)})` : ''}; going on`, 'attention')
      const ids = e.goal === undefined ? [] : lineIssues(e.goal)
      if (r.linear !== undefined && r.buildOnly !== true && ids.length > 0) r = { ...r, linear: await onHeld($, r.linear, ids, `${e.event}${e.reason !== undefined ? `: ${e.reason}` : ''}`, agentOwnedIn(r, ids)) }
      if (e.goal !== undefined && r.buildOnly !== true) r = await agentMoment($, r, { kind: e.event === 'deferred' ? 'deferred' : 'held', goal: e.goal, ...(e.reason !== undefined ? { reason: e.reason } : {}) })
    } else if (e.event === 'repointed' || (e.event === 'waiting' && e.repointed === true)) {
      await tell($, r, `wait re-pointed: ${(e.goal ?? '').slice(0, 80)}${e.after !== undefined ? ` now waits on \`${e.after.slice(0, 80)}\`` : ''}${e.reason !== undefined ? ` (${e.reason.slice(0, 100)})` : ''}`)
    } else if (e.event === 'waiting') {
      // Back in the queue, waiting on its command: finished as a build, not held.
      r = { ...r, finished: r.finished + ends }
      const sha = e.branch === undefined ? undefined : r.onto?.[e.branch]
      if (e.goal !== undefined && e.branch !== undefined && sha !== undefined) {
        const { [e.branch]: _left, ...rest } = r.onto ?? {}
        r = { ...r, onto: rest, waitOnto: { ...r.waitOnto, [e.goal]: sha } }
      }
      await tell($, r, `waiting: ${(e.goal ?? '').slice(0, 80)}${e.reason !== undefined ? ` (${e.reason.slice(0, 100)})` : ''}; auto-claude polls it and goes on with other milestones`)
    } else if (e.event === 'queue-empty') {
      r = { ...r, queueEmpty: true }
    }
  }
  return r
}

// Of the milestones that should be under way, those whose branch the log does not hold at all: it was cut or cleared.
function startsGoneFromLog(r: AutoRecord, logText: string): string[] {
  return Object.keys(r.worktrees).slice(r.finished - r.started).filter(b => !logText.includes(`"branch":${JSON.stringify(b)}`) && !r.ships.some(s => s.branch === b) && !(r.lost ?? []).includes(b))
}

async function metFromMarks($: EngineInterface, r: AutoRecord, gone: readonly string[]): Promise<boolean> {
  const done = parseQueue((await readText($, FILES(r.root).queue)) ?? '').filter(i => i.mark === 'x')
  const met = gone.flatMap(branch => done.filter(i => `${i.note ?? ''},`.includes(` ${branch},`)).map(i => ({ branch, goal: i.condition })))
  for (const m of met) await appendLog($, r.root, { event: 'met', ...m, reason: 'read from its mark in goals.md: the log does not hold it' })
  return met.length > 0
}

// Starts no end will follow are counted finished (1.22.1; ship.ts lostStarts),
// so a run that two processes once drove at the same time does not sit idle
// for good with `started` above `finished`: nextOrFinish would never run its
// final check, nor startWanted start another line. Run on every tick while the
// counts disagree and nothing is being built, so a record already in that
// state settles on the first tick after a reload.
async function settleLost($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  if (r.phase !== 'run' || r.started <= r.finished || (r.logHeld ?? 0) > 0) return r
  // The loop record before the log: a milestone's end is logged before its
  // `current` is cleared, so with none open now, every end there is in the log.
  if ((await readLoop($, r.root))?.current !== undefined) return r
  const logText = (await readText($, FILES(r.root).log)) ?? ''
  // A read in the middle of the loop's whole-file rewrite: the next tick looks again.
  if (r.logLast !== undefined && !logText.includes(r.logLast)) return r
  const pending = new Set(parseQueue((await readText($, FILES(r.root).queue)) ?? '').filter(i => i.mark === ' ').map(i => i.condition))
  // Read again: a milestone started meanwhile is being built, not lost.
  const current = (await readLoop($, r.root))?.current
  if (current !== undefined) return r
  const gone = startsGoneFromLog(r, logText)
  if (await metFromMarks($, r, gone)) return r
  const found = [...lostStarts(logText, Object.keys(r.worktrees), undefined, pending, r.lost ?? []), ...gone]
  if (found.length === 0) return r
  const counted = Math.min(found.length, r.started - r.finished)
  r = { ...r, finished: r.finished + counted, lost: [...(r.lost ?? []), ...found] }
  await appendLog($, r.root, { event: 'lost-start', run: r.startedAt, branches: found })
  await tell($, r, `${found.join(', ')} started but never ended (two processes started milestones at once), and ${found.length === 1 ? 'its line is' : 'their lines are'} closed: counted as finished, so the run goes on`)
  await writeRecord($, r)
  return r
}

// A met milestone becomes a ship item; a met fix goal puts its milestone back to push.
async function metToShip($: EngineInterface, r: AutoRecord, goal: string, branch: string): Promise<AutoRecord> {
  const parent: string | undefined = r.fixes[goal]
  const wt: string | undefined = r.worktrees[branch]
  // A fix landed: its branch carries the PR's commits plus the fix.
  // A milestone held meanwhile (stopped in its Linear session) stays held.
  if (parent !== undefined) return { ...r, ships: r.ships.map((s): ShipItem => (s.headRef === parent && s.state !== 'held' && !stoppedGoal(r, s.goal) ? { ...s, branch, worktree: wt, state: 'push', repeats: 0 } : s)) }
  const check: string | undefined = parseQueue((await readText($, FILES(r.root).queue)) ?? '').find(i => i.condition === goal)?.check
  // Built on a branch still shipping, or behind milestones still shipping: it
  // waits its turn, and is rebased onto the default branch before its push.
  const onto: string | undefined = r.onto?.[branch]
  const { [branch]: _taken, ...rest } = r.onto ?? {}
  // A deploy repair, built on the default branch, ships ahead of them all.
  const repair = goal === r.repair
  const state = !repair && (onto !== undefined || unfinished(r.ships).length > 0) ? 'stacked' : 'push'
  return { ...r, onto: rest, ships: [...r.ships, { goal, headRef: branch, branch, worktree: wt, check, state, red: 0, since: await $.clock.now(), ...(onto !== undefined ? { onto } : {}), ...(repair ? { repair: true } : {}) }] }
}

// A shipping error that keeps coming back goes to the session model with what
// was tried: it can fix what the driver cannot (gh auth, a remote, a branch).
async function askModel($: EngineInterface, r: AutoRecord, item: ShipItem): Promise<boolean> {
  // A milestone being built has the session: asked once it is done instead.
  if ((await readLoop($, r.root))?.current !== undefined) return false
  if (!(await mayAsk($))) return false
  const text = [
    `${shipAskHead(item.goal)}${item.pr !== undefined ? ` (PR #${item.pr})` : ''} has failed at ${item.state} ${item.repeats ?? 0} times in a row with:`,
    '```',
    (item.note ?? '').slice(0, 1500),
    '```',
    `Already tried by the driver: ${(item.tried ?? []).join(', ') || 'retrying each tick'}.`,
    'Find the cause and fix what you can from here (gh auth status, git remote -v, the branch on the remote, gh repo set-default, the PR itself). Do not merge or deploy: auto-claude retries on its own each tick, and holds this milestone and goes on if it still fails. Record what you found under ## Decisions in .claude/auto-plan.md, then end the turn.',
  ].join('\n')
  $.prompt.submit({ text }).catch(() => {})
  return true
}

const UNTAKEN_AGAIN_MS = 60 * 60_000

// A turn ended: in an API error, or not. The kind comes from StopFailure; turn.complete tells
// only that there was one, before or after it, so one turn counts one failure.
let turnFailed = false
// Claude Code 2.1.358 reports a turn the model declined twice, some ms apart and in either order:
// as StopFailure `invalid_request` and as turn.complete `refusal`.
const REFUSAL_SHAPED = 'invalid_request'
const TURN_END_MS = 10_000
let heldFailure: { kind: string; detail: string } | undefined
let turnDeclined = false
let lateDetail = ''
const oneLineWhy = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200)
let declined: Declined | undefined

async function noteStopFailure($: EngineInterface, kind: string, detail: string): Promise<void> {
  if (turnDeclined) {
    lateDetail = oneLineWhy(detail)
    if (declined?.why === '') declined = { ...declined, why: lateDetail }
    return
  }
  if (kind !== REFUSAL_SHAPED || !watch.turnActive) return noteTurnFailure($, kind, detail)
  const held = { kind, detail }
  heldFailure = held
  $.clock.after(TURN_END_MS, () => {
    if (heldFailure === held) void settleFailure($)
  })
}

async function settleFailure($: EngineInterface): Promise<void> {
  const held = heldFailure
  heldFailure = undefined
  if (held !== undefined) await noteTurnFailure($, held.kind, held.detail)
}

async function noteTurnDeclined($: EngineInterface, refusal: { category?: string | null; explanation?: string | null } | undefined): Promise<void> {
  const said = refusal?.explanation || refusal?.category || heldFailure?.detail || ''
  heldFailure = undefined
  await noteTurnAnswered($)
  if (activeRoot === undefined) return
  const r = await readRecord($, activeRoot)
  if (!owns(r) || r!.sessionId !== (await $.session.id())) return
  const goal = (await readLoop($, r!.root))?.current?.condition
  const why = oneLineWhy(said) || lateDetail
  declined = { goal, turns: declined !== undefined && declined.goal === goal ? declined.turns + 1 : 1, why }
  await appendLog($, r!.root, { event: 'declined', run: r!.startedAt, ...(goal !== undefined ? { goal } : {}), reason: why, turns: declined.turns })
}

async function noteTurnFailure($: EngineInterface, kind: string, detail: string): Promise<void> {
  if (activeRoot === undefined) return
  const r = await readRecord($, activeRoot)
  if (!owns(r) || r!.sessionId !== (await $.session.id())) return
  if (!isOutage(kind)) {
    if (!turnFailed || watch.outage?.kind === 'unknown') await setOutage($, undefined)
    turnFailed = true
    return
  }
  const now = await $.clock.now()
  if (turnFailed) {
    if (watch.outage !== undefined && kind !== 'unknown') await setOutage($, { ...watch.outage, kind, detail })
    return
  }
  turnFailed = true
  watch.backgroundSince = undefined
  watch.commitSince = undefined
  await $.store.set(BG(await $.session.id()), { since: null, process: await processToken($) }).catch(() => undefined)
  const first = watch.outage === undefined
  const o = failed(watch.outage, kind, detail, now)
  await setOutage($, o)
  if (first) await giveBackWake($, r!.root)
  const items = parseQueue((await readText($, FILES(r!.root).queue)) ?? '')
  for (const c of lostAsks(items)) unread.add(c)
  for (const i of r!.ships) if (lostShipAsk(i.goal)) unreadShips.add(i.goal)
  await appendLog($, r!.root, { event: 'api-error', run: r!.startedAt, kind, reason: o.detail, fails: o.fails })
  if (tellDue(o)) await tellUrgent($, r!, outageText(o))
}
const unread = new Set<string>()
const unreadShips = new Set<string>()

async function giveBackWake($: EngineInterface, root: string): Promise<void> {
  const loop = await readLoop($, root)
  if (loop?.current !== undefined && loop.wakeAt !== undefined && (watch.lastTurnStartAt ?? 0) >= loop.wakeAt && (loop.wakes ?? 0) > 0) await writeLoop($, { ...loop, wakes: loop.wakes! - 1 })
}

async function noteTurnAnswered($: EngineInterface): Promise<void> {
  const o = watch.outage
  if (o === undefined) return
  await setOutage($, undefined)
  const r = activeRoot === undefined ? undefined : await readRecord($, activeRoot)
  if (r?.on === true) await tell($, r, `the API answers again after ${hours((await $.clock.now()) - o.since)}; the run goes on where it was`)
}

// The watchdog: a milestone whose session sits idle is prompted again (3, 6,
// then 12 min of quiet), then blocked so the run goes on; a run where nothing
// moves is told to the person with what is being done about it.
async function watchdog($: EngineInterface, r: AutoRecord): Promise<AutoRecord> {
  if (!r.on || r.phase !== 'run') return r
  const now = await $.clock.now()
  const loop = await readLoop($, r.root)
  const current = loop?.current
  const quiet = current === undefined ? undefined : quietFor(now, current.startedAt)
  if (loop !== undefined && current !== undefined && quiet !== undefined) {
    const wakes = loop.wakes ?? 0
    // A prompt no turn opened for was never read (a session a person interrupted holds its queue:
    // 2026-12-30, three milestones blocked in 38 min without one turn).
    const taken = loop.wakeAt === undefined || tookAt() >= loop.wakeAt
    if (watch.outage !== undefined && taken) {
      if (retryDue(watch.outage, now)) {
        await setOutage($, { ...watch.outage, asked: now })
        await writeLoop($, { ...loop, untaken: 0, wakeAt: now })
        await resumeBuild($, r.root, 'the API refused the last turn; trying the same milestone again')
      }
      return { ...r, sig: progressSig(r), movedAt: now, idleNudges: 0, idleNudgedAt: undefined }
    }
    const untaken = taken ? 0 : (loop.untaken ?? 0) + 1
    if (untaken > LOOP_WAKES ? now - loop.wakeAt! >= UNTAKEN_AGAIN_MS : wakeDue(quiet, wakes + (loop.untaken ?? 0))) {
      if (untaken > 0) {
        if (untaken === LOOP_WAKES) await tell($, r, `the session opens no turn for the run's prompts (${untaken} in a row; it was interrupted, or a dialog is open), so it waits: send any message there to go on. No milestone is blocked for it`, 'attention')
        await writeLoop($, { ...loop, untaken, wakeAt: now })
        await resumeBuild($, r.root, `the session sat idle ${Math.round(quiet / 60_000)} min with this milestone open; the last prompt opened no turn`)
      } else if (wakes >= LOOP_WAKES) {
        const why = declined?.goal === current.condition ? `${declinedText(declined)}; put it in other words, or build it yourself` : `the session did not work on it after ${wakes} prompts`
        if ((r.idleBlocks ?? 0) >= 1) {
          await writeLoop($, { ...loop, wakes: 0, untaken: 0, wakeAt: undefined })
          return stopRun($, r, `${why}, and the milestone before it ended the same way: every later one meets the same session. The milestone stays open; /auto-claude resume goes on with it`)
        }
        await blockCurrent($, r.root, why)
        r = { ...r, idleBlocks: 1 }
      } else {
        await writeLoop($, { ...loop, wakes: wakes + 1, untaken: 0, wakeAt: now })
        await resumeBuild($, r.root, `the session sat idle ${Math.round(quiet / 60_000)} min with this milestone open; wake ${wakes + 1}/${LOOP_WAKES}`)
      }
    }
  }
  const sig = progressSig(r)
  if (sig !== r.sig || r.movedAt === undefined || isWaiting(r, now, quiet)) return { ...r, sig, movedAt: now, idleNudges: 0, idleNudgedAt: undefined }
  const n = idleDue(r, now)
  if (n === undefined) return r
  const why = diagnose(r, await stallFacts($, r)) ?? `nothing was started, shipped or merged`
  await tell($, r, `idle ${Math.round((now - r.movedAt) / 60_000)} min (${n}/${MAX_IDLE_NUDGES}): ${why}. The watchdog keeps retrying, holds what stays stuck, and goes on by itself.`)
  return { ...r, idleNudges: n, idleNudgedAt: now }
}

// A stop file left from an earlier run would end the new one at its first
// tick (measured: a run started over one stopped within 30 s). Starting or
// resuming is the person's word that the run should go, so the file is set
// aside, never deleted: .claude/auto-claude.stop.cleared keeps the last one.
async function clearStop($: EngineInterface, root: string): Promise<{ cleared: boolean } | { error: string }> {
  const stop = FILES(root).stop
  if (!(await $.fs.exists(stop).catch(() => false))) return { cleared: false }
  const moved = await run($, ['mv', '-f', stop, `${stop}.cleared`], root, 15_000)
  if (moved.exitCode !== 0) return { error: `a leftover .claude/auto-claude.stop could not be set aside (${out(moved)}); move it away and try again` }
  return { cleared: true }
}

const clearedNote = (c: { cleared: boolean }) => (c.cleared ? ' A leftover .claude/auto-claude.stop was moved to .claude/auto-claude.stop.cleared.' : '')

// /auto-claude start over a run that is on ends that run as /auto-claude stop
// would, and says what the person gave up (1.18.0; before, start refused and
// the person had to stop first). A tick of this session still in flight is let
// finish first, for up to 30 s; a slower one is kept out by writeRecord.
const REPLACE_WAIT_MS = 30_000

const USAGE = `Usage: /${COMMAND} start [aim] (again while a run is on: replaces it) | start --once [aim] | start --always-on [aim] | start --queue | approve [pr] | check [note] (/${CHECK_COMMAND} in the middle of a turn) | standby | status | graph | stats [days] | stop (or off) | resume`

async function replaceRun($: EngineInterface, seen: AutoRecord): Promise<string> {
  const deadline = (await $.clock.now()) + REPLACE_WAIT_MS
  while (ticking && (await $.clock.now()) < deadline) await $.clock.sleep(250).catch(() => undefined)
  // Read again: the tick that just finished may have moved its ships.
  const old = (await readRecord($, seen.root)) ?? seen
  await stopRun($, old, `replaced by a new /${COMMAND} start`)
  const mine = old.sessionId === (await $.session.id())
  const open = old.ships.filter(s => s.pr !== undefined && s.state !== 'merged' && s.state !== 'held').map(s => `#${s.pr} (${s.state})`)
  return [
    `Replaced the run that was on (phase ${old.phase}${mine ? '' : `, owned by session ${(old.sessionId ?? '?').slice(0, 8)}`}; ${summary(old)}).`,
    open.length > 0 ? ` Its open PRs are no longer followed: ${open.join(', ')}.` : '',
    '\n',
  ].join('')
}

async function startCommand($: EngineInterface, hint: string, ciMode: string, buildOnly: boolean, alwaysOn = false, once = false): Promise<string> {
  const where = await sessionRoot($)
  let root = where.root
  const notes: string[] = []
  // Not a repository: the session's own directory becomes one (never an
  // ancestor found by walking up from a removed directory).
  if (root === undefined) {
    if (buildOnly) return notInRepo(where)
    if (where.used !== where.cwd) return notInRepo(where)
    const made = await bootstrapRepo($, where.cwd, false)
    if ('error' in made) return made.error
    root = made.root
    notes.push(made.note)
  }
  // A run already on is replaced (1.18.0), but only once nothing below can
  // still refuse the new one: every "Not started" leaves it running.
  const existing = await readRecord($, root)
  if (buildOnly) {
    const queue = await readText($, FILES(root).queue)
    if (queue === undefined) return `No queue: write goals to ${FILES(root).queue}, one per line, e.g.\n- [ ] make add() return a + b :: check: pytest -q`
    const unreadable = unreadableLines(queue)
    if (unreadable.length > 0) return `Not started: ${unreadable.length} line(s) of ${FILES(root).queue} look like goals and cannot be read; write each as "- [ ] <end state> :: check: <command>":\n${unreadable.join('\n')}`
    if (!parseQueue(queue).some(i => i.mark === ' ')) return 'The queue has no pending goal.'
  }
  // A repository with no commit has nothing to branch milestones from.
  if ((await run($, ['git', '-C', root, 'rev-parse', '--verify', '--quiet', 'HEAD'], root, 15_000)).exitCode !== 0) {
    const made = await bootstrapRepo($, root, true)
    if ('error' in made) return made.error
    notes.push(made.note)
  }
  const hasOrigin = (await run($, ['git', '-C', root, 'remote'], root)).stdout.split('\n').some(s => s.trim() === 'origin')
  let remote = 'origin'
  let defaultBranch: string
  let mode: 'github' | 'local' = 'local'
  if (hasOrigin) {
    await run($, ['git', '-C', root, 'fetch', '-q', remote], root)
    const head = (await run($, ['git', '-C', root, 'symbolic-ref', '--short', `refs/remotes/${remote}/HEAD`], root)).stdout.trim()
    // origin/HEAD is set only by clone: a repository whose origin was added by
    // hand has none, and its default may well be master. The remote says.
    const asked = head.startsWith(`${remote}/`) ? undefined : (await run($, ['git', '-C', root, 'ls-remote', '--symref', remote, 'HEAD'], root, 30_000)).stdout.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)?.[1]
    defaultBranch = head.startsWith(`${remote}/`) ? head.slice(remote.length + 1) : (asked ?? 'main')
    mode = ciMode === 'github' || ciMode === 'local' ? ciMode : (await run($, ['gh', 'repo', 'view', '--json', 'name'], root, 30_000)).exitCode === 0 ? 'github' : 'local'
  } else {
    // No origin: milestones land in this repository's own branch, checked by
    // their own checks. A push into the checked-out branch updates its files
    // in place, which needs a clean tree.
    if (ciMode === 'github' && !buildOnly) return 'Not started: github CI needs an `origin` remote, and this repository has none.'
    remote = LOCAL
    const branch = (await run($, ['git', '-C', root, 'symbolic-ref', '--short', 'HEAD'], root, 15_000)).stdout.trim()
    if (branch === '') return 'Not started: HEAD is detached, so there is no branch for milestones to land in; check one out.'
    defaultBranch = branch
    if (!buildOnly) {
      const dirty = (await run($, ['git', '-C', root, 'status', '--porcelain', '--untracked-files=no'], root, 30_000)).stdout.trim()
      if (dirty !== '') return `Not started: ${branch} has uncommitted changes, and milestones land in it in place; commit or stash them first.`
      await run($, ['git', '-C', root, 'config', 'receive.denyCurrentBranch', 'updateInstead'], root, 15_000)
      notes.push(`No remote: milestones land in ${branch} here, checked by their own checks.`)
    }
  }

  // Read once: what this run deploys cannot change while it runs. Without the
  // file, the plan's Deploy line decides, fixed when the plan is accepted.
  const deployText = buildOnly ? undefined : await readText($, `${root}/${DEPLOY_FILE}`)
  const deploy = deployText === undefined ? undefined : parseDeploy(deployText)
  if (deploy !== undefined && 'error' in deploy) return `Not started: ${deploy.error}.`

  const f = FILES(root)
  await run($, ['mkdir', '-p', `${root}/.git/info`], root, 15_000)
  await ensureLines($, f.exclude, EXCLUDES, '# auto-claude')
  const stop = await clearStop($, root)
  if ('error' in stop) return `Not started: ${stop.error}.`
  const replaced = existing?.on === true ? await replaceRun($, existing) : undefined
  // Read after the old run's end is logged: the new run's events start past it.
  const logLines = ((await readText($, f.log)) ?? '').split('\n').filter(l => l.trim() !== '')
  const denyWas = (await readText($, f.deny)) ?? ''
  const denyNow = renewDeny(denyWas)
  if (denyNow !== denyWas) await $.fs.write(f.deny, denyNow)
  const now = await $.clock.now()
  const r = freshRun(
    {
      root,
      sessionId: await $.session.id(),
      hint,
      remote,
      defaultBranch,
      ciMode: mode,
      phase: buildOnly ? 'run' : 'plan',
      baseSha: await headSha($, { root, remote, defaultBranch }),
      // The bridge's cursor and sessions outlive a run, so old events are not queued again.
      ...carryAgent(existing?.agent),
      ...(buildOnly ? { buildOnly: true } : {}),
      ...(alwaysOn && !buildOnly ? { alwaysOn: true, cycle: 0 } : {}),
      ...(buildOnly || alwaysOn ? {} : { continues: !once, runNo: 1, runTimes: [now] }),
      ...(deploy === undefined ? {} : { deploy, deploys: 0 }),
    },
    now,
    logLines,
  )
  // The Linear baseline first: a tick between two writes would lose it.
  const kick = buildOnly ? {} : await linearKickoff($, root)
  if (kick.linear !== undefined) r.linear = kick.linear
  activeRoot = root
  // A milestone left open by an earlier run belongs to that run's plan.
  await stopLoop($, root, true)
  await writeRecord($, r)
  clearSessionGoal($)
  if (buildOnly) {
    $.clock.after(100, () => void tickNow?.())
    return `${replaced ?? ''}auto-claude building the queue in ${root}: one worktree per pending line, judged by its check; nothing is pushed, merged or deployed.${clearedNote(stop)}`
  }
  await noteQueuedDriverLines($, root)
  const text = kickoffText(hint, refOf({ remote, defaultBranch }), remote === LOCAL, deploy?.command, kick.brief)
  $.clock.after(100, async () => {
    await ensureUltracode($, r)
    $.prompt.submit({ text }).catch(() => $.ui.toast('auto-claude: the planning prompt was not submitted; send any message to start.'))
  })

  const moved = where.used === where.cwd ? '' : ` (the session's directory ${where.cwd} no longer exists; used ${where.used})`
  const deploys = deploy === undefined ? ', deploys as the plan says' : `, deploys after each merge with \`${deploy.command}\`${deploy.scan !== undefined ? ` after the scan \`${deploy.scan}\`` : ''}`
  const always = r.alwaysOn === true
    ? ' Always on: once the final check passes, it stands by and wakes for new work.'
    : continuesOf(r) ? ` Once its final check passes, the next run toward the same aim plans itself (at most ${runCfg.maxRunsPerDay} runs in 24 h; --once ends at the first).` : ''
  return `${replaced ?? ''}auto-claude on in ${root}${moved} (${mode} CI, merges into ${defaultBranch}${deploys}). Claude plans the run now.${always}${clearedNote(stop)}${notes.length > 0 ? ` ${notes.join(' ')}` : ''}`
}

async function stallFacts($: EngineInterface, r: AutoRecord): Promise<StallFacts> {
  const f = FILES(r.root)
  const planErrors = r.phase === 'plan' ? ((v => (v.ok ? [] : v.errors))(validatePlan(await readText($, f.plan), await readText($, f.queue), firstPlan(r), r.deploy?.source === 'file', r.review !== undefined, await ownLines($, r.root)))) : []
  const now = await $.clock.now()
  const current = (await readLoop($, r.root))?.current
  const quietMs = current === undefined ? undefined : quietFor(now, current.startedAt)
  return {
    now,
    sessionId: await $.session.id(),
    staleMs: STALE_MS,
    planErrors,
    maxNudges: MAX_NUDGES,
    planWaitMs: PLAN_NUDGE_MS,
    ...(r.phase === 'plan' && planWorking(r, now, planWatch(now)) ? { planWorking: true } : {}),
    ...(quietMs === undefined ? {} : { quietMs }),
    ...(r.movedAt === undefined ? {} : { idleMs: now - r.movedAt }),
    ...(tickFails >= TICK_FAIL_TELL && tickError !== undefined ? { tickFails, tickError } : {}),
    ...(watch.outage !== undefined && !watch.turnActive && apiDown(r, current !== undefined) ? { outage: { since: watch.outage.since, text: outageText(watch.outage) } } : {}),
  }
}

async function stallLine($: EngineInterface, r: AutoRecord): Promise<string | undefined> {
  const why = diagnose(r, await stallFacts($, r))
  return why === undefined ? undefined : `stalled: ${why}`
}

// The waiting lines, for status: what each waits on, since when, and its last poll.
async function waitLines($: EngineInterface, r: AutoRecord, queue: readonly QueueItem[]): Promise<string[]> {
  const now = await $.clock.now()
  return queue
    .filter(i => i.mark === ' ' && i.after !== undefined)
    .map(i => {
      const w = r.waits?.[i.condition]
      if (w === undefined) return `- waiting: ${i.condition.slice(0, 60)} on \`${i.after!.slice(0, 80)}\` (not polled yet)`
      if (w.ok === true) return `- wait over: ${i.condition.slice(0, 60)} (starts next)`
      const polledAt = w.lookedAt ?? w.checkedAt
      const checked = polledAt !== undefined ? `, last poll ${Math.round((now - polledAt) / 60_000)} min ago` : ''
      const progress = w.progressOut !== undefined && w.progressAt !== undefined ? ` · ${w.progressOut.slice(0, 80)} (${Math.round((now - w.progressAt) / 60_000)} min ago${(w.progressSame ?? 0) > 0 ? `, unchanged ${w.progressSame}x` : ''})` : ''
      const offered = w.pending !== undefined ? ` · asked on Slack ${Math.round((now - w.pending.at) / 60_000)} min ago (${w.pending.why})` : ''
      return `- waiting ${hours(now - w.since)}: ${i.condition.slice(0, 60)} on \`${i.after!.slice(0, 80)}\`${checked}${(w.aliveFails ?? 0) > 0 ? `, alive failing ${w.aliveFails}x` : ''}${progress}${offered}`
    })
}

async function standbyStatus($: EngineInterface, r: AutoRecord): Promise<string> {
  const now = await $.clock.now()
  const dayMerges = `${recentMerges(r.mergeTimes, now).length}/${standbyCfg.maxMergesPerDay} merges in 24 h`
  if (r.phase !== 'standby') return `always on · cycle ${r.cycle ?? 0}${(r.wokeFor ?? []).length > 0 && (r.cycle ?? 0) > 0 ? ` (woke for ${r.wokeFor!.join(', ')})` : ''} · ${dayMerges} · stands by when the final check passes`
  const next = sourcesOf(r).map(s => `${s} in ${Math.max(0, Math.round(((r.timers?.[s] ?? now) - now) / 60_000))} min`)
  return `always on · standing by ${hours(now - (r.standbyAt ?? now))} after cycle ${r.cycle ?? 0} · wakes on ${sourceNames(r)}${next.length > 0 ? ` · next poll: ${next.join(', ')}` : ''} · ${dayMerges}${r.githubError !== undefined ? ` · github error: ${r.githubError}` : ''}`
}

// Whether the run goes on by itself after this one, for status.
async function chainStatus($: EngineInterface, r: AutoRecord): Promise<string> {
  const runs = recentMerges(r.runTimes ?? [r.startedAt], await $.clock.now()).length
  return continuesOf(r)
    ? `run ${r.runNo ?? 1} · the next run plans itself when this one is done (${runs}/${runCfg.maxRunsPerDay} runs in 24 h; it ends if a run merges nothing)`
    : `run ${r.runNo ?? 1} · ends when done (${r.continues === false ? 'started with --once' : 'continueRuns is off'})`
}

// What waits on the person (1.18.0): PRs that change protected files, and how
// each can land. Shown in status, and told to the model of the owning session,
// which once said such a PR would be merged by auto-claude (de-artifact,
// 2026-11-24): the person then fought a /goal loop for two hours.
function awaitingLines(r: AutoRecord): string[] {
  return awaitingHuman(r.ships).map(s => {
    const files = s.protectedFiles ?? []
    return `PR #${s.pr ?? '?'} waits for the person: it changes protected files (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}). /${COMMAND} approve ${s.pr ?? ''} merges it at its current head; merging or closing it on GitHub works too.`
  })
}

function awaitingPolicy(lines: readonly string[]): string {
  return [
    '# auto-claude: waiting on the person',
    ...lines.map(l => `- ${l}`),
    `auto-claude does not merge these PRs by itself, and you never merge them, tag or release their work yourself (merge_pr refuses them: they change protected files). When the person asks about merging, releasing or deploying this work, or why it has not happened, say so plainly: the PR waits for their review, and typing \`/${COMMAND} approve <pr>\` (only the person can) makes auto-claude merge it and deploy as after its own merge. Never say auto-claude will merge it on its own.`,
  ].join('\n')
}

// /auto-claude approve [pr] (1.18.0): the person's word that a PR held for
// protected files may land. Only a command the person typed counts (the
// composer, or Remote Control); one a plugin or the model ran is refused.
const PERSON_ORIGINS: ReadonlySet<string> = new Set(['composer', 'bridge'])

// Why merge_pr is refused for the turn's opener; undefined when the person opened it. Pure.
export function mergeToolRefusal(origin: string | undefined): string | undefined {
  if (origin !== undefined && PERSON_ORIGINS.has(origin)) return undefined
  return `Refused: merge_pr counts only in a turn the person opened with their own message (this turn came from ${origin ?? 'an unknown origin'}). Nobody asked to merge: auto-claude ships its own milestones by itself.`
}

async function approveCommand($: EngineInterface, r: AutoRecord, arg: string | undefined, origin: PromptOrigin | undefined): Promise<string> {
  if (origin === undefined || !PERSON_ORIGINS.has(origin.kind)) return `Refused: /${COMMAND} approve counts only when the person types it (this came from ${origin?.kind ?? 'an unknown origin'}).`
  const waiting = awaitingHuman(r.ships)
  const wanted = arg === undefined ? undefined : Number(arg.replace(/^#/, ''))
  if (wanted !== undefined && (!Number.isInteger(wanted) || wanted <= 0)) return `Usage: /${COMMAND} approve [pr number]`
  // A PR the run did not build (1.25.0): the person's word merges it like a merge by hand.
  if (wanted !== undefined && !r.ships.some(s => s.pr === wanted)) return personMerge($, r, wanted, 'approve')
  if (waiting.length === 0) return 'No PR waits for a person in this run.'
  const names = waiting.map(s => `#${s.pr ?? '?'}`).join(', ')
  const item = wanted === undefined ? (waiting.length === 1 ? waiting[0] : undefined) : waiting.find(s => s.pr === wanted)
  if (item === undefined) return wanted === undefined ? `More than one PR waits; name one: ${names}.` : `PR #${wanted} does not wait for a person in this run (waiting: ${names}).`
  if (item.pr === undefined) return 'That milestone has no PR to merge.'
  const sha = await prHead($, r, item.headRef)
  if (sha === '') return `Not approved: the head of PR #${item.pr} (${r.remote}/${item.headRef}) could not be read.`
  const past = await pastPrHead($, r, item.headRef)
  await $.store.set(APPROVE(r.root), { ...(await readApprovals($, r.root)), [String(item.pr)]: { sha, at: await $.clock.now() } })
  await appendLog($, r.root, { event: 'approved', run: r.startedAt, goal: item.goal, pr: item.pr, sha })
  // The status line stops asking for the person now, not when the next tick has merged it.
  if (activeRoot === r.root) await show($, r)
  if (!r.on) return `Approved PR #${item.pr} at ${sha.slice(0, 8)}, but the run is ${r.phase}: /${COMMAND} resume lets auto-claude merge it, or merge it on GitHub.`
  if (activeRoot === r.root) $.clock.after(100, () => void tickNow?.())
  const behind = past.length > 0 ? `\n${pastPrNotice(item.pr, item.headRef, past)}.` : ''
  return `Approved PR #${item.pr} at ${sha.slice(0, 8)}: auto-claude merges it at that head on its next tick${r.deploy !== undefined ? ', deploys' : ''} and goes on. A push to the PR before then voids the approval.${behind}`
}

// What each milestone of this run took (1.29.0): finished ones from the log (their `start` and
// `tokens` events), the one being built from the ledger and its start. By queue condition.
async function milestoneCosts($: EngineInterface, r: AutoRecord): Promise<Record<string, NodeCost>> {
  const out: Record<string, NodeCost> = {}
  try {
    const starts = new Map<string, number>()
    const buckets = new Map<string, TokenBucket[]>()
    const ends = new Map<string, number>()
    for (const line of ((await readText($, FILES(r.root).log)) ?? '').split('\n')) {
      if (line === '') continue
      let o: Record<string, unknown>
      try {
        o = JSON.parse(line) as Record<string, unknown>
      } catch {
        continue
      }
      const goal = typeof o.goal === 'string' ? o.goal : undefined
      const ts = typeof o.ts === 'string' ? Date.parse(o.ts) : Number.NaN
      if (goal === undefined || Number.isNaN(ts)) continue
      if (o.event === 'start') starts.set(goal, ts)
      if (o.event === 'tokens' && o.run === r.startedAt) {
        const b = bucketOf(o)
        if (b === undefined) continue
        buckets.set(goal, [...(buckets.get(goal) ?? []), b])
        ends.set(goal, ts)
      }
    }
    for (const [goal, list] of buckets) {
      const sum = sumBuckets(list)
      const from = starts.get(goal)
      const to = ends.get(goal)
      const model = modelsText(sum.models)
      out[goal] = { ...(from !== undefined && to !== undefined && to >= from ? { ms: to - from } : {}), tokens: bucketTotal(sum), ...(model !== undefined ? { model } : {}) }
    }
    const current = (await readLoop($, r.root))?.current
    if (current !== undefined) {
      const live = (await readLedger($, r.root))?.goals[current.condition]
      const model = modelsText(live?.models)
      out[current.condition] = { ...(r.on ? { ms: (await $.clock.now()) - current.startedAt } : {}), ...(live !== undefined ? { tokens: bucketTotal(live) } : {}), ...(model !== undefined ? { model } : {}) }
    }
  } catch {
    // The graph is drawn without cost.
  }
  return out
}

// The run drawn as a graph: /auto-claude graph (1.28.0).
type GraphRun = { nodes: GraphNode[]; phase: AutoPhase; why?: string; runNo: number; owner?: string }

async function graphNodes($: EngineInterface, root: string, costs = true): Promise<GraphRun | undefined> {
  const r = await readRecord($, root)
  if (r === undefined) return undefined
  const items = parseQueue((await readText($, FILES(root).queue)) ?? '')
  const building = (await readLoop($, root))?.current?.condition
  const nodes = buildGraph(items, r.ships, building, readyOf(r), costs ? await milestoneCosts($, r) : {}, { final: finalStateOf(r), finalCi: r.finalCiSince !== undefined, approved: Object.keys(await readApprovals($, root)).map(Number), ...(r.buildOnly === true ? { buildOnly: true } : {}), fixes: r.fixes, now: await $.clock.now(), phase: r.phase, ...(r.waits !== undefined ? { waits: r.waits } : {}) })
  return { nodes, phase: r.phase, runNo: r.runNo ?? 1, ...(!r.on && r.note !== undefined ? { why: r.note } : {}), ...(r.on && r.sessionId !== undefined ? { owner: r.sessionId } : {}) }
}

// The open graph pane follows the run: its nodes are written with the status piece.
async function refreshGraphPane($: EngineInterface, root: string, live?: string): Promise<GraphNode[] | undefined> {
  if (!(await graphPaneOpen($))) return undefined
  const got = await graphNodes($, root)
  return got === undefined ? undefined : paintGraph($, got, live)
}

async function paintGraph($: EngineInterface, got: GraphRun, live?: string): Promise<GraphNode[]> {
  const { nodes, owner, ...view } = got
  const now = await $.clock.now()
  const drawn: GraphDrawn = { at: now, seen: now, by: await $.session.id(), ...(owner !== undefined ? { owner } : {}), pulseMs: pollEvery }
  await setGraphNodes($, nodes, { ...view, drawn, ...(live !== undefined ? { live } : {}) })
  return nodes
}

const paneNote = (owner: string | undefined, me: string): string =>
  owner === undefined
    ? 'the graph pane is open beside the chat; the run is off, so it stays as drawn'
    : owner === me
      ? 'the graph pane is open beside the chat; this session drives the run, so the pane follows it'
      : `the graph pane is open beside the chat as a snapshot: session ${owner.slice(0, 8)} drives the run, and the pane follows the run only in that session`

async function statusText($: EngineInterface): Promise<string> {
  const root = activeRoot ?? (await sessionRoot($)).root
  const r = root === undefined ? undefined : await readRecord($, root)
  if (r === undefined) return 'No auto-claude run in this repository.'
  const queue = parseQueue((await readText($, FILES(r.root).queue)) ?? '')
  const current = (await readLoop($, r.root))?.current
  const nodes = (await graphNodes($, r.root, false))?.nodes ?? []
  const progress = progressOf(nodes)
  const approved = Object.keys(await readApprovals($, r.root)).map(Number)
  const deploys =
    r.deploy !== undefined
      ? `deploys after each merge: \`${r.deploy.command}\`${r.deploy.scan !== undefined ? ` (scan \`${r.deploy.scan}\` first)` : ''}${r.deploy.smoke !== undefined ? `, smoke \`${r.deploy.smoke}\`` : ''} · ${r.deploys ?? 0} so far${r.deployDue === true ? ' · a deploy is due' : ''}`
      : r.deployNone !== undefined
        ? `deploys nothing: ${r.deployNone}`
        : undefined
  const lines = [
    `auto-claude ${r.on ? 'on' : 'off'} · phase ${r.phase} · round ${r.round} · ${r.buildOnly === true ? 'build only' : `${r.ciMode} CI into ${r.defaultBranch}`}`,
    deploys,
    `queue: ${progress.done}/${progress.total} ${doneWord(nodes)}, ${queue.filter(i => i.mark === '!').length} blocked, ${queue.filter(i => i.mark === ' ').length} open · ${summary(r)}`,
    current !== undefined ? `building: ${current.condition.slice(0, 80)} (${current.branch})` : undefined,
    ...(await waitLines($, r, queue)),
    ...r.ships.filter(s => s.state !== 'merged').map(s => `- ${shipWord(s, r.ships, approved, r.phase)}${s.pr !== undefined ? ` PR #${s.pr}` : ''}: ${s.goal.slice(0, 70)}${s.note ? ` (${s.note.slice(0, 80)})` : ''}`),
    ...awaitingLines(r),
    r.linear !== undefined
      ? `linear: project ${r.linear.project} · ${Object.keys(r.linear.seen).length} issue(s) covered · last sync ${r.linear.syncedAt !== undefined ? `${Math.round(((await $.clock.now()) - r.linear.syncedAt) / 60_000)} min ago` : 'never'}${r.linear.error !== undefined ? ` · error: ${r.linear.error}` : ''}`
      : r.buildOnly === true ? undefined : 'linear: off (this folder maps to no project in ~/.claude/linear.json repo_mapping: add projectId or projectName)',
    bridgeStatusLine(r),
    r.alwaysOn === true ? await standbyStatus($, r) : undefined,
    r.alwaysOn !== true && r.buildOnly !== true ? await chainStatus($, r) : undefined,
    r.note !== undefined ? `note: ${r.note}` : undefined,
    await stallLine($, r),
  ]
  return lines.filter((l): l is string => l !== undefined).join('\n')
}

// A run from before the loop merged into this plugin (goal-mode 0.7.0) kept
// its loop in goal-mode's store, which this plugin cannot read: the goal it
// was building is found again from the log (the last start with no end after it).
async function recoverLoop($: EngineInterface, r: AutoRecord): Promise<void> {
  if ((await readLoop($, r.root)) !== undefined) return
  const lines = ((await readText($, FILES(r.root).log)) ?? '').split('\n').filter(l => l.trim() !== '')
  let open: { goal: string; worktree?: string; branch: string } | undefined
  for (const line of lines) {
    let e: LogEntry
    try {
      e = JSON.parse(line) as LogEntry
    } catch {
      continue
    }
    if (e.event === 'start' && e.goal !== undefined && e.branch !== undefined) open = { goal: e.goal, worktree: e.worktree, branch: e.branch }
    else if (endsStart(e) && e.goal === open?.goal) open = undefined
  }
  if (open === undefined || open.worktree === undefined) {
    await writeLoop($, { repoRoot: r.root, seq: 0, retries: 0 })
    return
  }
  const check = parseQueue((await readText($, FILES(r.root).queue)) ?? '').find(i => i.condition === open?.goal)?.check
  await writeLoop($, { repoRoot: r.root, seq: 0, retries: 0, current: { condition: open.goal, check, worktree: open.worktree, branch: open.branch, startedAt: await $.clock.now() } })
  await resumeBuild($, r.root, 'auto-claude 1.0 took the loop over from goal-mode')
}

// Set at session start: a tick from a timer (a goal just finished, a build-only start).
let tickNow: (() => Promise<void>) | undefined

// The folder the session started in (1.53.0): a relative AUTO_CLAUDE_DRILL is read
// against it, since the session's cwd follows the builder's `cd`.
let startCwd: string | undefined

const sentBack = new Set<string>()

// The drill view: the milestone guards for the folder AUTO_CLAUDE_DRILL names,
// with AUTO_CLAUDE_DRILL_LINE standing for the milestone's line.
async function drillView($: EngineInterface): Promise<(LoopView & { line: string }) | null> {
  const value = await $.env.get('AUTO_CLAUDE_DRILL').catch(() => undefined)
  if (value === undefined || value === null || value.trim() === '') return null
  const line = (await $.env.get('AUTO_CLAUDE_DRILL_LINE').catch(() => undefined)) ?? ''
  const view = drillViewFor(value, startCwd ?? (await $.session.cwd()), line)
  // A run session's .claude/goal-loop.deny holds these (ensureLines at start): the drill has them too (1.25.0).
  return view === null ? null : { ...view, extraDeny: [...DENY] }
}

// AUTO_CLAUDE_DRILL_LOOP=1 (1.26.0): the drill also reads as a session
// building a milestone: it gets the loop's policy, and its first Stop gets the
// comment pass over the drill folder's files. Apart from AUTO_CLAUDE_DRILL so
// the guard cases keep measuring what they measured.
async function drillLoop($: EngineInterface): Promise<boolean> {
  const v = ((await $.env.get('AUTO_CLAUDE_DRILL_LOOP').catch(() => undefined)) ?? '').trim().toLowerCase()
  return ['1', 'true', 'on', 'yes'].includes(v)
}
let drillPassAsked = false

// A drill turn of merge_pr (1.25.0): an eval's `claude -p` (origin sdk) stands for the person.
// Nothing is recorded, fetched or merged; the reply says what a run session would do.
export function drillMergeReply(origin: string | undefined, pr: number): string {
  const refused = mergeToolRefusal(origin === 'sdk' ? 'composer' : origin)
  if (refused !== undefined) return refused
  return `Drill: PR #${pr} would be queued to merge now; auto-claude squash-merges it once its required checks are green, and tells you if it cannot. Nothing was recorded in this drill.`
}

// Write-time guards that need the file system or git (1.22.0), after the pure ones passed.
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const fsCase = new Map<string, boolean>()
// The shell's folder as CwdChanged last reported it (undefined: the session's folder).
let shellCwd: string | undefined
const realCache = new Map<string, string>()

// One git command of a Bash command line: its subcommand and where it lands,
// as the text gives it. `places` are the folder git runs in (the shell's,
// followed through cd, pushd, a subshell's end and git -C) and any --git-dir
// or --work-tree (also as GIT_DIR, GIT_WORK_TREE); undefined stands for a
// place the text does not give (a $variable, a glob, a command substitution).
export type GitLanding = { verb: string; places: Array<string | undefined> }

const NOT_IN_TEXT = /[$`*?~]/
const SHELL_PROGS: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh', 'dash'])

function stepInto(from: string | undefined, to: string | undefined): string | undefined {
  if (to === undefined || NOT_IN_TEXT.test(to)) return undefined
  if (to.startsWith('/')) return lexicalPath(to, '/')
  return from === undefined ? undefined : lexicalPath(to, from)
}

function simpleCommands(command: string): Array<string[] | '(' | ')'> {
  const out: Array<string[] | '(' | ')'> = []
  let words: string[] = []
  const toks = lex(heredocs(command).text)
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (t.word !== undefined) {
      words.push(t.word)
      continue
    }
    const op = t.op ?? ''
    if (/[<>]/.test(op) && !/[<>]&[\d-]+$/.test(op)) {
      if (toks[i + 1]?.word !== undefined) i++
      continue
    }
    out.push(words)
    words = []
    if (op === '(' || op === ')') out.push(op)
  }
  out.push(words)
  return out
}

function gitLanding(wrapper: string[], assigns: [string, string][], args: string[], dir: string | undefined): GitLanding | undefined {
  const movedByWrapper = wrapper.some(w => w === '-C' || w.startsWith('--chdir'))
  let at = movedByWrapper ? undefined : dir
  const named: Array<string | undefined> = []
  for (const [name, value] of assigns) if (name === 'GIT_DIR' || name === 'GIT_WORK_TREE') named.push(value)
  let i = 0
  for (; i < args.length && args[i]!.startsWith('-'); i++) {
    const a = args[i]!
    if (a === '-C') at = stepInto(at, args[++i])
    else if (a === '-c' || a === '--namespace') i++
    else if (a === '--git-dir' || a === '--work-tree') named.push(args[++i])
    else if (a.startsWith('--git-dir=') || a.startsWith('--work-tree=')) named.push(a.slice(a.indexOf('=') + 1))
  }
  const verb = args[i]
  return verb === undefined ? undefined : { verb, places: [at, ...named.map(p => stepInto(at, p))] }
}

export function gitLandings(command: string, shell: string | undefined, depth = 0): GitLanding[] {
  const out: GitLanding[] = []
  if (depth > 3) return out
  let dir = shell
  const scopes: Array<string | undefined> = []
  const one = (ws: string[]) => {
    if (ws.length === 0) return
    const { assigns, rest } = stripPrefix(ws)
    if (rest.length === 0) return
    const prog = progName(rest[0]!)
    const args = rest.slice(1)
    if (prog === 'cd' || prog === 'pushd') {
      dir = stepInto(dir, args.find(a => !a.startsWith('-')))
      return
    }
    if (prog === 'popd') {
      dir = undefined
      return
    }
    if (SHELL_PROGS.has(prog)) {
      const at = args.findIndex(a => /^-[a-z]*c$/.test(a))
      if (at >= 0 && args[at + 1] !== undefined) out.push(...gitLandings(args[at + 1]!, dir, depth + 1))
      return
    }
    if (prog === 'eval') {
      out.push(...gitLandings(args.join(' '), dir, depth + 1))
      return
    }
    if (prog === 'find') {
      args.forEach((a, k) => {
        if (!/^-(exec|ok)(dir)?$/.test(a)) return
        const end = args.findIndex((x, j) => j > k && (x === ';' || x === '+'))
        const kept = dir
        const runsInEachFilesFolder = a.endsWith('dir')
        if (runsInEachFilesFolder) dir = undefined
        one(args.slice(k + 1, end < 0 ? undefined : end))
        dir = kept
      })
      return
    }
    if (prog !== 'git') return
    const landing = gitLanding(ws.slice(0, ws.length - rest.length), assigns, args, dir)
    if (landing !== undefined) out.push(landing)
  }
  for (const step of simpleCommands(command)) {
    if (step === '(') scopes.push(dir)
    else if (step !== ')') one(step)
    else if (scopes.length > 0) dir = scopes.pop()
  }
  return out
}

// The worktree of another milestone of the run that `path` is in: a goal
// worktree under <root>/worktrees, or its git folder under
// <root>/.git/worktrees, other than the one being built.
export function otherGoalWorktree(path: string, repoRoot: string, current: string, caseInsensitive = false): string | undefined {
  for (const under of [`${repoRoot}/worktrees`, `${repoRoot}/.git/worktrees`]) {
    if (!isInside(path, under, caseInsensitive) || path.length <= under.length + 1) continue
    const name = path.slice(under.length + 1).split('/')[0]!
    const worktree = `${repoRoot}/worktrees/${name}`
    if (/^goal-/i.test(name) && !isInside(worktree, current, caseInsensitive)) return worktree
  }
  return undefined
}

const MORE_GIT_WRITES: ReadonlySet<string> = new Set(['revert', 'pull', 'clean'])

// The refusal for a Bash command with a git write that lands in the worktree
// of another milestone of the run, undefined when none does. A place the text
// does not give counts when the shell stands in such a worktree or the command
// names one.
export function otherWorktreeWrite(command: string, shell: string | undefined, view: Pick<LoopView, 'repoRoot' | 'worktree'>, seq: number, caseInsensitive = false): string | undefined {
  const other = (p: string | undefined) => (p === undefined ? undefined : otherGoalWorktree(p, view.repoRoot, view.worktree, caseInsensitive))
  const writes = gitLandings(command, shell).filter(l => MORE_GIT_WRITES.has(l.verb) || staleWrite('Bash', { command: `git ${l.verb}` }, view.repoRoot))
  if (writes.length === 0) return undefined
  const namedInText = lex(heredocs(command).text).flatMap(t => [...(t.word ?? '').matchAll(/\/[^\s:;,='"]+/g)].map(m => other(lexicalPath(m[0], '/')))).find(w => w !== undefined)
  const unseen = other(shell) ?? namedInText
  for (const l of writes) {
    for (const place of l.places) {
      const hit = place === undefined ? unseen : other(place)
      if (hit === undefined) continue
      const name = hit.split('/').pop()!
      const was = name.match(/^goal-(\d+)-(.*)$/i)
      const restarted = was !== null && view.worktree.split('/').pop()!.replace(/^goal-\d+-/i, '') === was[2]
      const whose = was === null ? 'another milestone of this run' : restarted ? `milestone #${Number(was[1])}, whose line has since restarted as #${seq}` : `milestone #${Number(was[1])}, another line of this run`
      return `auto-claude milestone: git ${l.verb} here would land in ${hit}, the worktree of ${whose}. A commit or a change made there stays on a branch the run has left or already shipped. The milestone being built is #${seq}, in ${view.worktree}: run it there (git -C ${view.worktree} ${l.verb} ..., or cd ${view.worktree} first). To bring over what the other worktree holds, copy the files, or git -C ${view.worktree} cherry-pick <commit>.`
    }
  }
  return undefined
}
let protectedCache: { key: string; at: number; globs: string[] } | undefined
const PROTECTED_TTL_MS = 5 * 60_000

// Whether the disk under `dir` ignores case: its upper-case spelling exists too.
async function caseInsensitiveAt($: EngineInterface, dir: string): Promise<boolean> {
  const hit = fsCase.get(dir)
  if (hit !== undefined) return hit
  const up = dir.toUpperCase()
  const ci = up !== dir && (await $.fs.exists(up).catch(() => false))
  fsCase.set(dir, ci)
  return ci
}

async function landsElsewhere($: EngineInterface, input: Record<string, unknown>, view: LoopView): Promise<string | undefined> {
  if (input.tool !== 'Bash' || typeof input.command !== 'string' || !/\bgit\b/.test(input.command)) return undefined
  const shell = (input.agentId === undefined ? shellCwd : undefined) ?? (await $.session.cwd().catch(() => undefined))
  return otherWorktreeWrite(input.command, shell, view, (await readLoop($, view.repoRoot))?.seq ?? 0, await caseInsensitiveAt($, view.repoRoot))
}

// The real path of `p`: the longest prefix that exists, with its symbolic links
// resolved, and the rest as written.
async function realPathOf($: EngineInterface, p: string): Promise<string> {
  const segs = p.split('/').filter(x => x !== '')
  for (let n = segs.length; n > 0; n--) {
    const prefix = `/${segs.slice(0, n).join('/')}`
    const cached = realCache.get(prefix)
    const real = cached ?? (await $.fs.stat(prefix, { resolve: true }).then(st => st.realPath).catch(() => undefined))
    if (real !== undefined) {
      if (n === segs.length || prefix.split('/').length <= 3) realCache.set(prefix, real)
      const rest = segs.slice(n).join('/')
      return rest === '' ? real : `${real.replace(/\/+$/, '')}/${rest}`
    }
  }
  return p
}

// The protected globs: the built-in ones plus .claude/protected.json as the remote
// default branch has it (never the milestone branch's copy). A file that cannot be
// read leaves the built-in globs and is told once.
async function protectedGlobs($: EngineInterface, r: AutoRecord | undefined): Promise<string[]> {
  if (r === undefined || r.remote === LOCAL) return [...BUILTIN_PROTECTED]
  const key = `${r.root}:${refOf(r)}`
  const now = await $.clock.now()
  if (protectedCache !== undefined && protectedCache.key === key && now - protectedCache.at < PROTECTED_TTL_MS) return protectedCache.globs
  const shown = await run($, ['git', '-C', r.root, 'show', `${refOf(r)}:.claude/protected.json`], r.root, 15_000)
  const parsed = parseProtected(shown.exitCode === 0 ? shown.stdout : undefined)
  if (parsed.error !== undefined && protectedCache?.key !== key) await tell($, r, `${parsed.error}; writes are judged against the built-in protected paths only`)
  const globs = [...BUILTIN_PROTECTED, ...parsed.paths]
  protectedCache = { key, at: now, globs }
  return globs
}

const OPENED_BY_PERSON = -1
let said: Said[] = []
let spokeAt: number | undefined

async function personPlanEdit($: EngineInterface, e: Record<string, unknown>, r: AutoRecord): Promise<{ ok: true } | { ok: false; why: string } | undefined> {
  if (e.agentId !== undefined || (e.tool !== 'Edit' && e.tool !== 'Write') || typeof e.file_path !== 'string') return undefined
  const f = FILES(r.root)
  const path = lexicalPath(e.file_path, r.root)
  if (path !== f.plan && path !== f.queue) return undefined
  const no = (why: string) => ({ ok: false as const, why: `auto-claude run: ${why}` })
  if (spokeAt === undefined && checkIn?.state !== 'told') return no(`while a milestone is built, ${path} changes only on the person's word, and no message of theirs opened this turn or was typed into it since the loop last judged it. Note your own decisions in the commit message; the plan review takes them up.`)
  const [plan, queue, loop] = await Promise.all([readText($, f.plan), readText($, f.queue), readLoop($, r.root)])
  const before = (path === f.plan ? plan : queue) ?? ''
  const results = edited(before, e)
  // Claude Code's Edit also matches curly quotes for straight ones.
  if (results.length === 0) return no(`old_string is not in ${path} as written there; read the file and copy the text exactly.`)
  const building = loop?.current?.condition
  const held = [...(building !== undefined ? [building] : []), ...Object.keys(r.fixes), ...(r.repair !== undefined ? [r.repair] : []), ...adoptedOpen(r.ships).map(i => i.goal)]
  for (const after of results) {
    const wrong = path === f.plan ? planEditError(before, after, queue) : queueEditError(before, after, held, plan)
    if (wrong !== undefined) return no(`this edit of ${path} is refused: ${wrong}.`)
  }
  await appendLog($, r.root, { event: 'person-edit', run: r.startedAt, file: path === f.plan ? 'auto-plan.md' : 'goals.md' })
  return { ok: true }
}

const PLAN_BY_BASH = ' What the person decided in this turn goes into .claude/auto-plan.md (## Decisions) and .claude/goals.md (pending lines) with the Edit tool.'
const namesPlan = (e: Record<string, unknown>) => e.tool === 'Bash' && /\.claude\/(?:auto-plan|goals)\.md/.test(String(e.command))

async function writeRefusal($: EngineInterface, e: Record<string, unknown>, view: LoopView, line: string, r: AutoRecord | undefined): Promise<string | undefined> {
  const tool = String(e.tool)
  const pathOf = typeof e.file_path === 'string' ? e.file_path : typeof e.notebook_path === 'string' ? e.notebook_path : undefined
  if (!(EDIT_TOOLS.has(tool) && pathOf !== undefined) && !(tool === 'Bash' && typeof e.command === 'string')) return undefined
  const ci = await caseInsensitiveAt($, view.repoRoot)
  const pctx = { repoRoot: view.repoRoot, worktree: view.worktree, globs: await protectedGlobs($, r), line, caseInsensitive: ci }
  if (tool === 'Bash') return bashWriteRefusal(e.command as string, pctx, shellCwd ?? (await $.session.cwd().catch(() => '')), (await $.env.get('HOME').catch(() => undefined))?.replace(/\/$/, ''))
  const lexical = checkPath(pathOf!, { ...view, caseInsensitive: ci })
  if (lexical !== undefined) return lexical
  // A symbolic link inside the worktree can lead into the main checkout.
  const abs = pathOf!.startsWith('/') ? pathOf! : `${view.worktree}/${pathOf}`
  const [real, realRoot, realWt] = await Promise.all([realPathOf($, abs), realPathOf($, view.repoRoot), realPathOf($, view.worktree)])
  const viaLink = checkPath(real, { ...view, repoRoot: realRoot, worktree: realWt, caseInsensitive: ci })
  if (viaLink !== undefined) return `${viaLink} (${pathOf} leads to ${real})`
  return protectedWrite([abs], pctx)
}

// Claude Code holds a prompt a plugin submits during a turn until that turn has ended.
const MAX_UNREAD_STOPS = 3
let kickoffSent: { seq: number; behind: boolean; stops: number } | undefined
async function noteKickoff($: EngineInterface, root: string): Promise<void> {
  const seq = (await readLoop($, root))?.seq
  kickoffSent = seq === undefined ? undefined : { seq, behind: watch.turnActive, stops: 0 }
}

async function resumeBuild($: EngineInterface, root: string, why: string): Promise<void> {
  if (await resumeLoop($, root, why)) await noteKickoff($, root)
}

function judgeAtThisStopIfEnded<R extends { deny: string } | { result: string }>(reply: R): R {
  if ('result' in reply && /^(?:Wait|Deferral) recorded\./.test(reply.result)) kickoffSent = undefined
  return reply
}

async function kickoffUnread($: EngineInterface): Promise<boolean> {
  if (kickoffSent === undefined || !kickoffSent.behind || kickoffSent.stops >= MAX_UNREAD_STOPS || activeRoot === undefined) return false
  const rec = await readLoop($, activeRoot)
  if (rec?.current === undefined || rec.seq !== kickoffSent.seq) return false
  kickoffSent = { ...kickoffSent, stops: kickoffSent.stops + 1 }
  await appendLog($, activeRoot, { event: 'kickoff-unread', turn: turnKickoff(), current: rec.seq })
  return true
}

let advisorSeen = false
let loadedSelf: Loaded | undefined
const RELOAD_ASKED = (sessionId: string) => `self-reload:${sessionId}`

async function noteLoaded($: EngineInterface): Promise<void> {
  const json = await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).catch(() => undefined)
  const version = typeof json === 'string' ? manifestVersion(json) : undefined
  loadedSelf = version === undefined ? undefined : { version, root: $.plugin.root }
}

const RELOAD_SKIP = (sessionId: string, from: string, to: string, reason: string) => `self-reload-skipped:${sessionId}:${from}:${to}:${reason}`
async function noteReloadSkipped($: EngineInterface, r: AutoRecord, from: string, to: string, reason: string, why: string): Promise<void> {
  const key = RELOAD_SKIP(await $.session.id(), from, to, reason)
  if ((await $.store.get(key).catch(() => undefined)) === true) return
  await $.store.set(key, true).catch(() => undefined)
  await appendLog($, r.root, { event: 'self-reload-skipped', from, to, why })
}

type Update = { to: string; installed: Installed; onDisk: string | undefined; due: string | undefined }
async function selfUpdate($: EngineInterface): Promise<Update | undefined> {
  if (loadedSelf === undefined) return undefined
  const json = await $.fs.read(`${(await $.env.get('HOME')) ?? ''}/.claude/plugins/installed_plugins.json`).catch(() => undefined)
  const installed = typeof json === 'string' ? installedOf(json, $.plugin.name) : undefined
  if (installed === undefined || installed.version === loadedSelf.version) return undefined
  const own = await $.fs.read(`${loadedSelf.root}/.claude-plugin/plugin.json`).catch(() => undefined)
  const onDisk = typeof own === 'string' ? manifestVersion(own) : undefined
  return { to: installed.version, installed, onDisk, due: reloadDue(loadedSelf, installed, onDisk) }
}

const UPDATE_MAX_POLLS = 4
let updateHeld: { key: string; at: number } | undefined
async function updateWaits($: EngineInterface, r: AutoRecord): Promise<boolean> {
  const now = await $.clock.now()
  if (r.started > r.finished || backgroundBusy(now) || (await readLoop($, r.root))?.current !== undefined) return false
  const due = (await selfUpdate($))?.due
  if (due === undefined || (await $.store.get(RELOAD_ASKED(await $.session.id())).catch(() => undefined)) === due) return false
  const key = `${due}:${r.started}`
  if (updateHeld?.key !== key) {
    updateHeld = { key, at: now }
    await appendLog($, r.root, { event: 'update-waits', from: loadedSelf?.version, to: due })
  }
  return now - updateHeld.at < UPDATE_MAX_POLLS * pollEvery
}

// The engine cancels a plugin's pending timers when it reloads (measured: eval/reload-probe.json).
async function selfReload($: EngineInterface, r: AutoRecord, pollMs: number): Promise<boolean> {
  if (loadedSelf === undefined) return false
  const quiet = quietFor(await $.clock.now(), 0)
  const update = await selfUpdate($)
  if (update === undefined) return false
  const { to, installed, due } = update
  const from = loadedSelf.version
  if (quiet === undefined) {
    await noteReloadSkipped($, r, from, to, 'busy', 'the session is busy (a turn, judge, background job or commit is in flight)')
    return false
  }
  if (quiet < pollMs) {
    await noteReloadSkipped($, r, from, to, 'quiet', `the session has not been quiet for a whole poll (${pollMs} ms)`)
    return false
  }
  if (due === undefined) {
    const root = loadedSelf.root.replace(/\/+$/, '')
    const path = installed.installPath.replace(/\/+$/, '')
    const parent = (p: string) => p.replace(/\/[^/]*$/, '')
    const [reason, why] = root === path
      ? ['same-path', 'the installed plugin is the one already loaded']
      : parent(root) !== parent(path)
        ? ['other-copy', `this copy is loaded from ${root}, which holds ${update.onDisk ?? 'no version'}, not the installed one`]
        : ['not-due', 'the installed plugin is not a reload of the loaded one']
    await noteReloadSkipped($, r, from, to, reason, why)
    return false
  }
  const key = RELOAD_ASKED(await $.session.id())
  if ((await $.store.get(key).catch(() => undefined)) === due) {
    await noteReloadSkipped($, r, from, to, 'already-asked', 'a reload to this version was already asked for in this session')
    return false
  }
  await $.store.set(key, due)
  await appendLog($, r.root, { event: 'self-reload', from, to: due })
  const res = await $.command.run({ command: 'reload-plugins' }).catch((err: unknown) => ({ text: String(err) }))
  if (/^Reloaded/.test(res.text ?? '')) return true
  await appendLog($, r.root, { event: 'self-reload-failed', from, to: due, result: res.text })
  await tell($, r, `could not reload itself to auto-claude ${due} (still ${from}): ${res.text}`)
  return false
}

async function noteAdvisor($: EngineInterface): Promise<void> {
  const model = await $.settings.read({ key: 'advisorModel' })
  setAdvisor(advisorSeen || (typeof model === 'string' && model !== ''))
}

export const register: Register = (on, options) => {
  registerGraphPane(on)
  registerPromptFold(on)
  const caps: Caps = {
    maxRounds: Number(options.maxRounds ?? 3),
    maxMerges: Number(options.maxMerges ?? 20),
    maxHours: Number(options.maxHours ?? 24),
    maxWaitHours: Number(options.maxWaitHours ?? 72),
  }
  const pollMs = Math.max(Number(options.ciPollSec ?? 30), 5) * 1000
  pollEvery = pollMs
  const ciMode = typeof options.ciMode === 'string' ? options.ciMode : 'auto'
  const alwaysOnDefault = options.alwaysOn === true
  const minutes = (v: unknown, d: number) => Math.max(Number(v ?? d) || d, 1) * 60_000
  standbyCfg = {
    healthMs: minutes(options.healthEveryMin, 30),
    githubMs: minutes(options.githubEveryMin, 10),
    issueLabel: typeof options.issueLabel === 'string' ? options.issueLabel.trim() : 'auto-claude',
    maxMergesPerDay: Number(options.maxMergesPerDay ?? 20),
  }
  runCfg = { continueRuns: options.continueRuns !== false, maxRunsPerDay: Math.max(Number(options.maxRunsPerDay ?? 6) || 6, 1) }
  ultracodeWanted = options.ultracode !== false
  const nonNeg = (v: unknown, d: number) => (v === undefined || !Number.isFinite(Number(v)) ? d : Math.max(Number(v), 0))
  reviewCfg = { hours: nonNeg(options.planReviewHours, 6), merges: nonNeg(options.planReviewMerges, 5) }
  diffJudgeOn = options.diffJudge !== false
  setDeferAfter(Number(options.deferAfterChecks ?? 0))
  setCommentPass(options.commentPass !== false)
  setMaxIssuesPerDay(Number(options.maxIssuesPerDay ?? 3))
  ultracodeKey = undefined
  ultracodePending = false
  setPaceCaps(caps)

  on('session.start', async ($, e, next) => {
    forgetTurn()
    const started = await next(e)
    startCwd = started.cwd
    advisorSeen = false
    await noteAdvisor($)
    await noteLoaded($)
    await $.command.register({ name: COMMAND, description: 'Unattended run of this repository: /auto-claude start [aim] (again: a new aim replaces the run) | graph | start --once [aim] | start --always-on [aim] | start --queue | approve [pr] | check | standby | status | stop | resume' })
    // `/auto-claude check` typed while a turn is open waits for its end, hours in a long
    // milestone. `immediate` is per name, and start, stop and resume are not made to run
    // mid-turn, so the check-in has a name of its own.
    await $.command.register({ name: CHECK_COMMAND, description: 'auto-claude run: Claude says where it stands and asks you what is yours to decide, now, also in the middle of a turn', argumentHint: '[note]', immediate: true })
    await $.tool.register({
      name: READY_TOOL,
      description: 'auto-claude: call once .claude/auto-plan.md (with its Final check and Deploy lines) and .claude/goals.md (milestone lines with checks) are written. It validates them and starts or continues the run.',
      inputSchema: { type: 'object', properties: {} },
      isDeferred: false,
    })
    await $.tool.register({
      name: RUN_DONE_TOOL,
      description: 'auto-claude: call instead of auto_plan_ready while planning a run, when nothing worth a run is left that can be done without the person (what remains needs credentials, a decision, hardware or money). The run ends as done with your reason.',
      inputSchema: { type: 'object', properties: { reason: { type: 'string', description: 'What is left and why it needs the person, in one or two sentences.' } }, required: ['reason'] },
      isDeferred: false,
    })
    await $.tool.register({
      name: DEFER_TOOL,
      description: `auto-claude run only: give up on the current milestone, so it is marked blocked for a person and the run moves on. ${deferRule()} A human-decision deferral names what cannot be undone (cannot_undo) or quotes the person's rule (persons_rule); a rule the run made for itself is neither, and where the step can be undone the milestone is delivered with its shortfall written down. Stop right after calling it. Waiting on compute (training, a cache build) is not a blocker: use ${WAIT_TOOL_ID}.`,
      inputSchema: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'The blocker, in one or two sentences; for spec-ambiguous, what contradicts what.' },
          category: { type: 'string', enum: [...DEFER_CATEGORIES], description: 'credentials, payment, human-decision or access for an external blocker; environment when the machine or a service stops the work (a full disk, a host down); spec-ambiguous when the spec and the check or its tests contradict each other.' },
          cannot_undo: { type: 'string', description: 'For human-decision: the step that cannot be undone, and why it cannot.' },
          persons_rule: { type: 'string', description: "For human-decision: the person's rule in their own words, and where it stands. Not a rule the run wrote for itself." },
        },
        required: ['reason', 'category'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: PROBLEM_TOOL,
      description: 'auto-claude run only: report a problem you cannot fix yourself that does not stop the milestone: the environment (a full disk, a missing service), auto-claude itself (a guard refusing what the milestone needs, a driver that merged twice), a tool or check that exits 0 without doing its work, or the task as written. It is logged, told to the person and counted by /auto-claude stats; the milestone goes on, so keep working after the call. A failed command you can fix (a typo, a missing install, a failing test) is not one. Use defer_goal instead only when the problem blocks the milestone.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...PROBLEM_KINDS], description: 'environment (machine, files, services), harness (auto-claude or its guards), tool (a tool or check that misbehaves) or task (the milestone cannot be done as written).' },
          detail: { type: 'string', description: 'What is broken and what it affects, in one or two sentences, with the command or path that shows it.' },
        },
        required: ['kind', 'detail'],
      },
      isDeferred: false,
    })
    await $.tool.register({
      name: MERGE_TOOL,
      description: `auto-claude: the person asked, in their own message of this turn, to merge a PR (one the run did not build, or any open PR of this repository). auto-claude squash-merges it once its required checks are green and deploys as after its own merge. Only in a turn the person opened; never on your own initiative. A PR changing protected files needs the person's /${COMMAND} approve <pr> instead.`,
      inputSchema: { type: 'object', properties: { pr: { type: 'number', description: 'The PR number the person asked to merge.' } }, required: ['pr'] },
      isDeferred: false,
    })
    await $.tool.register({
      name: WAIT_TOOL,
      description: 'auto-claude run only: the current milestone needs a job with its own clock to finish first (a training run, a cache build, a file another milestone lands). Commit, call this with a shell command that exits 0 once it is done (and, for a training run, a progress command), then end the turn. auto-claude polls it every few minutes, reports the progress to the person, builds other milestones meanwhile, and restarts this one from its branch when it passes. In a turn auto-claude opened to ask about a waiting line ("A wait looks dead: ..."), it re-points that line at the job you relaunched instead.',
      inputSchema: {
        type: 'object',
        properties: {
          until: { type: 'string', description: 'Shell command, run from the repository root (not the worktree), that exits 0 once what you wait for is done, e.g. grep -q "CACHE DONE" ~/data/m21/cache.log or git cat-file -e origin/main:docs/m22/final.json.' },
          alive: { type: 'string', description: 'Optional shell command that exits 0 while the awaited job still runs, e.g. tmux has-session -t m21cache. Failing twice in a row means it died, and you are asked to look.' },
          within: { type: 'string', description: 'Optional: how long it should take at most (90m, 12h, 2d). Past it you are asked to look; past twice it the milestone is held.' },
          progress: { type: 'string', description: 'Optional, and expected for a training run: a shell command, run from the repository root, whose last line says how far the job is, e.g. tail -1 runs/m31/metrics.log. It is reported to the person when the wait starts and every `every`, with no turn of yours. The same line twice in a row means the job is stuck, and you are asked to look; exit 2 from it asks you to look at once (a NaN loss, a diverging val).' },
          every: { type: 'string', description: 'Optional: how often progress is reported (30m, 2h); 1h by default.' },
          reason: { type: 'string', description: 'What it waits for, in one sentence.' },
        },
        required: ['until', 'reason'],
      },
      isDeferred: false,
    })
    // A fresh load knows nothing of the turns before it: quiet counts from now.
    planSeen = undefined
    updateHeld = undefined
    kickoffSent = undefined
    freshLoad = true
    checkIn = parseCheck(await $.store.get(CHECK(await $.session.id())).catch(() => undefined))
    Object.assign(watch, { outage: await keptOutage($), lastTurnStartAt: undefined, turnActive: false, turnSince: undefined, lastToolAt: undefined, lastMainToolAt: undefined, lastTurnEndAt: undefined, judging: false, retryUntil: 0, backgroundSince: undefined, loadedAt: await $.clock.now() })
    // A reload while a workflow runs: the session still waits on it.
    const bg = (await $.store.get(BG(await $.session.id())).catch(() => undefined)) as { since?: unknown; process?: unknown } | undefined
    if (typeof bg?.since === 'number' && bg.process === (await processToken($))) watch.backgroundSince = bg.since
    const stood = (await $.store.get(SHELL_AT(await $.session.id())).catch(() => undefined)) as { at?: unknown; process?: unknown } | undefined
    shellCwd = typeof stood?.at === 'string' && stood.process === (await processToken($)) ? stood.at : undefined
    tickNow = () => tick($, caps, pollMs)
    setOnFinish(() => {
      $.clock.after(100, () => void tick($, caps, pollMs))
    })
    // A reload while the session sits in a removed worktree used to leave no root:
    // every tick returned at once, and the run stood still without a word.
    const root = await repoRoot($, await existingDir($, e.cwd)).catch(() => undefined)
    activeRoot = root
    const r = root === undefined ? undefined : await readRecord($, root)
    if (r?.on === true) await noteLogFound($, r.root)
    if (r?.on === true && r.phase === 'run' && r.sessionId === (await $.session.id())) await recoverLoop($, r).catch(() => undefined)
    // A run this session owned goes on after a reload; no run draws nothing,
    // which also takes down a piece an earlier load left.
    await show($, r)
    ticker?.cancel()
    ticker = $.clock.every(pollMs, () => {
      void pulse($)
      void tick($, caps, pollMs)
    })
    if (r?.on === true && r.sessionId === (await $.session.id())) $.clock.after(FIRST_TICK_AFTER_LOAD_MS, () => void tick($, caps, pollMs))
    return started
  })

  // A piece never outlives its session: cleared at its end, by the ending id.
  on('session.end', async ($, e, next) => {
    await segment($, '', e.sessionId)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if ((e as { agentId?: string }).agentId === undefined) {
      noteTurnPrompt(e.text)
      turnWritesPlan = DRIVER_ASKS.test(e.text)
      if (kickoffSent !== undefined && e.text !== '') kickoffSent = turnKickoff() === kickoffSent.seq ? undefined : { ...kickoffSent, behind: true }
      const rec = e.text !== '' && activeRoot !== undefined ? await readLoop($, activeRoot) : undefined
      if (rec !== undefined && rec.current === undefined && staleTurn(rec) !== undefined) await appendLog($, activeRoot!, { event: 'stale-turn', turn: turnKickoff(), current: 'none' })
      await noteAdvisor($)
      watch.turnActive = true
      watch.turnSince = await $.clock.now()
      watch.lastTurnStartAt = watch.turnSince
      await settleFailure($)
      turnFailed = false
      turnDeclined = false
      lateDetail = ''
      const opening = openedBy(e.text, said)
      spokeAt = opening.length > 0 ? OPENED_BY_PERSON : undefined
      said = said.filter(m => !opening.includes(m))
      if (checkIn?.state === 'queued' && e.text.includes(CHECK_HEAD)) await setCheck($, { ...checkIn, state: 'told', at: watch.turnSince })
    }
    return next(e)
  })

  // Pass-through: the step goes on unchanged, its usage is counted afterwards (1.20.0).
  // A subagent's step (Agent spawns; workflow agents where the engine reports them as
  // subagents) carries agentId.
  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    if ((result as { serverToolUses?: readonly { name: string }[] } | undefined)?.serverToolUses?.some(u => u.name === 'advisor')) {
      advisorSeen = true
      setAdvisor(true)
    }
    const usage = (result as { usage?: StepUsage } | undefined)?.usage
    // Awaited (a few store reads, after the answer has streamed), so a step is counted before the turn goes on.
    const stepModel = modelLabel((e as { model?: string }).model, (e as { effort?: unknown }).effort)
    if (usage !== undefined && activeRoot !== undefined) await noteStep($, activeRoot, (e as { agentId?: string }).agentId !== undefined, usage, stepModel)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      turnDeclined = e.reason === 'refusal'
      watch.turnActive = false
      watch.turnSince = undefined
      if (turnWritesPlan) $.clock.after(100, () => void tickNow?.())
      turnWritesPlan = false
      said = said.filter(m => !wasRead(m, watch.lastMainToolAt))
      spokeAt = undefined
      watch.lastTurnEndAt = await $.clock.now()
      if (e.reason === 'refusal') await noteTurnDeclined($, e.refusal)
      else {
        if (e.reason === 'aborted') heldFailure = undefined
        else await settleFailure($)
        if (e.reason === 'error') await noteTurnFailure($, 'unknown', '')
        else if (e.reason === 'answer' || watch.outage?.heard !== undefined) await noteTurnAnswered($)
        if (e.reason === 'answer') declined = undefined
      }
      // The turn ended before a tool result could carry the check-in; an interrupted turn has no Stop to close one.
      if (checkIn?.state === 'waiting' && checkOpen(checkIn, watch.lastTurnEndAt)) await submitCheck($, checkIn)
      else if (checkIn?.state === 'told') await setCheck($, undefined)
    }
    return next(e)
  })

  // Who opened the turn (1.25.0): merge_pr counts only in one the person opened.
  on('prompt.submit', async ($, e, next) => {
    if (isCheckMessage(e.text) && e.origin !== undefined && PERSON_ORIGINS.has(e.origin.kind) && activeRoot !== undefined) {
      const r = await readRecord($, activeRoot)
      if (owns(r) && r!.sessionId === (await $.session.id())) {
        lastPromptOrigin = e.origin.kind
        // The message goes on, never dropped: Claude Code puts a dropped one back in the
        // prompt box, where it keeps the question dialog from taking an answer.
        if (watch.turnActive) {
          await checkCommand($, e.origin, '')
          return next(e)
        }
        await setCheck($, { state: 'told', at: await $.clock.now() })
        await appendLog($, r!.root, { event: 'check-in', idle: true })
        return next({ ...e, context: [...(e.context ?? []), checkText()] })
      }
    }
    lastPromptOrigin = e.origin?.kind
    if (e.origin !== undefined && PERSON_ORIGINS.has(e.origin.kind)) personSpokeAt = await $.clock.now()
    if (e.origin !== undefined && PERSON_ORIGINS.has(e.origin.kind) && isWord(e.text, e.command, COMMAND)) {
      const at = await $.clock.now()
      said = [...said, { text: e.text, at }].slice(-10)
      if (watch.turnActive) spokeAt = at
    }
    if (e.origin?.kind === 'task-notification' && e.turnId === undefined && activeRoot !== undefined && owns(await readRecord($, activeRoot))) {
      const rec = await readLoop($, activeRoot)
      const ended = endedForNobody(shells, e.text, rec?.current === undefined ? undefined : rec.seq)
      if (ended.length > 0) {
        await appendLog($, activeRoot, { event: 'stale-job', jobs: ended })
        return { drop: 'auto-claude: a background command ended after its milestone was over' }
      }
    }
    if (e.origin?.kind !== 'plugin' || activeRoot === undefined) return next(e)
    const root = activeRoot
    const now = currentPrompt(e.text, await readLoop($, root))
    if (now === undefined) return next(e)
    await appendLog($, root, { event: 'stale-kickoff', dropped: now.dropped })
    if (now.text.trim() === '') return { drop: `auto-claude: the kickoff of milestone ${now.dropped.map(n => `#${n}`).join(', ')} arrived after the loop moved on` }
    return next({ ...e, text: now.text })
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const r = activeRoot === undefined ? undefined : await readRecord($, activeRoot)
    // A drill session reads as a run's (1.25.0): an eval measures the policy the run's model gets.
    if (r === undefined && (await drillView($)) !== null) {
      const loop = (await drillLoop($)) ? [{ id: 'auto-claude:loop', text: `${loopPolicy()}\n${FLOOR_LINE}`, scope: 'session' as const }] : []
      return { ...composed, sections: [...composed.sections, { id: 'auto-claude:policy', text: POLICY, scope: 'session' as const }, ...loop] }
    }
    // Only the session running it is unattended; another one has a person in it.
    if (!owns(r) || r!.sessionId !== (await $.session.id())) return composed
    const building = (await loopView($)) !== null
    const loopRec = await readLoop($, activeRoot!)
    const stale = staleTurn(loopRec)
    const waiting = awaitingLines(r!)
    return {
      ...composed,
      sections: [
        ...composed.sections,
        { id: 'auto-claude:policy', text: POLICY, scope: 'session' as const },
        ...(building ? [{ id: 'auto-claude:loop', text: loopPolicy(), scope: 'session' as const }] : []),
        ...(stale !== undefined ? [{ id: 'auto-claude:stale-turn', text: loopRec?.current === undefined ? stale : `${stale} End this turn without changing anything: its Stop hands you the current milestone's kickoff.`, scope: 'session' as const }] : []),
        ...(waiting.length > 0 ? [{ id: 'auto-claude:awaiting', text: awaitingPolicy(waiting), scope: 'session' as const }] : []),
      ],
    }
  })

  // Where the shell stands, for relative Bash writes (1.22.0).
  // The engine shows this hook what the plugin writes while it answers another hook (a Stop, a tool call), not what its timers write.
  on('fs.write', async ($, e, next) => {
    const root = activeRoot
    if (root === undefined || e.ifVersion !== undefined || !isRunFile(root, e.path) || !owns(await readRecord($, root).catch(() => undefined))) return next(e)
    const copyIsWhole = await copyAhead($, root, e.path, e.text)
    try {
      const done = await next(e)
      if (done === undefined || !('deny' in done)) {
        await copyIsWhole(true)
        return done
      }
    } catch {}
    await copyIsWhole(false)
    await keepUnwritten($, root, e.path, e.text)
    return { value: undefined }
  })
  on('fs.read', async ($, e, next) => {
    const held = activeRoot === undefined || e.as !== 'text' || e.offset !== undefined || e.length !== undefined ? undefined : heldText(activeRoot, e.path)
    return held === undefined ? next(e) : { value: held }
  })

  on('classic.CwdChanged', async ($, e, next) => {
    const to = (e as { new_cwd?: unknown }).new_cwd
    if (typeof to === 'string' && to.startsWith('/') && (e as { agent_id?: unknown }).agent_id === undefined) {
      shellCwd = to
      await $.store.set(SHELL_AT(await $.session.id()), { at: to, process: await processToken($) }).catch(() => undefined)
    }
    return next(e)
  })

  // The turn ended because the API refused it: no Stop follows, and no judgement (outage.ts).
  on('classic.StopFailure', async ($, e, next) => {
    const below = await next(e)
    if (e.agent_id === undefined) await noteStopFailure($, String(e.error), String(e.error_details || e.last_assistant_message || ''))
    return below
  })

  // The Stop of a turn that builds a milestone: the loop judges it.
  on('classic.Stop', async ($, e, next) => {
    const below = await next(e)
    if (e.agent_id !== undefined) return below
    // Before the judge: a Stop it blocks goes on in the same turn, as the unattended run again.
    if (checkIn?.state === 'told') await setCheck($, undefined)
    if (spokeAt !== undefined && wasRead({ text: '', at: spokeAt }, watch.lastMainToolAt)) spokeAt = undefined
    // A workflow or subagent still running will open the next turn: until then
    // the session is waiting, not idle, and the milestone is not judged.
    const before = watch.backgroundSince
    noteBackground((e as { background_tasks?: unknown }).background_tasks, await $.clock.now())
    const personInTurn = personSpokeAt !== undefined && personSpokeAt >= (watch.lastTurnStartAt ?? 0)
    shells = shellOwners(shells, (e as { background_tasks?: unknown }).background_tasks, personInTurn ? undefined : turnKickoff())
    planSeen = planTasks(planSeen ?? {}, (e as { background_tasks?: unknown }).background_tasks, await $.clock.now())
    if (watch.backgroundSince !== before) await $.store.set(BG(await $.session.id()), { since: watch.backgroundSince ?? null, process: await processToken($) }).catch(() => undefined)
    if (below.block !== undefined || below.preventContinuation === true) return below
    if (await kickoffUnread($)) return below
    const judged = await onStop($, e, below)
    if (judged.block !== undefined || drillPassAsked || !commentPassEnabled() || (await loopView($)) !== null) return judged
    const drill = await drillView($)
    if (drill === null || !(await drillLoop($))) return judged
    drillPassAsked = true
    const found = await drillFindings($, drill.worktree)
    if (found === undefined || found.comments.length + found.suppressions.length === 0) return judged
    return { ...judged, block: commentPassText(found) }
  })

  // The SDK's Matcher over tool.call's input union is too deep for tsc (TS2589)
  // on the first matcher hook of the event; a stub handler reproduces it, so it
  // is the matcher's type, not this hook. Only this line is exempt.
  // @ts-expect-error TS2589 in claude-code's Matcher<Args<'tool.call'>>
  on('tool.call', { tool: DEFER_TOOL_ID }, async ($, e) => {
    if ((e as unknown as { agentId?: unknown }).agentId !== undefined) return { result: AGENT_PARKS }
    const input = e as unknown as DeferInput & { reason?: unknown }
    const building = await loopView($)
    const stale = building !== null && staleTurn(await readLoop($, building.repoRoot)) !== undefined
    const milestone = (building ?? (await drillView($)))?.worktree
    if (milestone !== undefined && !stale && sendBack(input, milestone, sentBack)) {
      sentBack.add(milestone)
      if (building !== null) await appendLog($, building.repoRoot, { event: 'defer-sent-back', reason: String(input.reason ?? '').slice(0, 300) })
      return { deny: SENT_BACK }
    }
    const ground = groundOf(input)
    return judgeAtThisStopIfEnded(await deferCall($, ground === undefined || typeof input.reason !== 'string' ? input.reason : `${input.reason.trim()} (${ground})`, input.category))
  })

  on('tool.call', { tool: PROBLEM_TOOL_ID }, async ($, e): Promise<{ result: string } | { deny: string }> => {
    const input = e as unknown as { kind?: unknown; detail?: unknown }
    const p = problemInput(input.kind, input.detail)
    if ('deny' in p) return p
    const view = await loopView($)
    const root = view?.repoRoot ?? activeRoot
    if (root === undefined) {
      if ((await drillView($)) === null) return { deny: `${PROBLEM_TOOL_ID} is only for an auto-claude run.` }
      // A drill writes no log (see drill.ts): it only answers as a run would.
      return { result: PROBLEM_RECORDED }
    }
    const goal = (await readLoop($, root).catch(() => undefined))?.current?.condition
    await appendLog($, root, { event: 'problem', kind: p.kind, detail: p.detail, ...(goal !== undefined ? { goal: goal.slice(0, 120) } : {}) })
    await tell($, { root }, `problem reported (${p.kind}): ${p.detail}`, 'attention')
    return { result: PROBLEM_RECORDED }
  })

  on('tool.call', { tool: WAIT_TOOL_ID }, async ($, e) => {
    if ((e as unknown as { agentId?: unknown }).agentId !== undefined) return { result: AGENT_PARKS }
    const r = activeRoot === undefined ? undefined : await readRecord($, activeRoot)
    return judgeAtThisStopIfEnded(await waitCall($, e as unknown as Record<string, unknown>, r?.on === true && r.phase === 'run' ? r.root : undefined))
  })

  on('tool.call', { tool: MERGE_TOOL_ID }, async ($, e): Promise<{ result: string }> => {
    if ((e as unknown as { agentId?: unknown }).agentId !== undefined) return { result: 'Refused: a subagent does not merge; the main thread calls merge_pr when the person asks.' }
    const pr = Number((e as unknown as { pr?: unknown }).pr)
    if ((await loopView($)) === null && activeRoot === undefined && (await drillView($)) !== null) {
      return { result: Number.isInteger(pr) && pr > 0 ? drillMergeReply(lastPromptOrigin, pr) : 'merge_pr needs the PR number: { "pr": 123 }.' }
    }
    const refused = mergeToolRefusal(lastPromptOrigin)
    if (refused !== undefined) return { result: refused }
    if (!Number.isInteger(pr) || pr <= 0) return { result: 'merge_pr needs the PR number: { "pr": 123 }.' }
    const root = activeRoot ?? (await sessionRoot($)).root
    const r = root === undefined ? undefined : await readRecord($, root)
    if (r === undefined) return { result: 'No auto-claude run in this repository: nothing refuses gh pr merge here, so merge it directly.' }
    return { result: await personMerge($, r, pr, 'tool') }
  })

  on('tool.call', { tool: READY_TOOL_ID }, async ($): Promise<{ result: string }> => {
    const root = activeRoot
    const r = root === undefined ? undefined : await readRecord($, root)
    if (r === undefined || !r.on) return { result: `No auto-claude run is on; /${COMMAND} start first.` }
    if (r.buildOnly === true) return { result: 'This run builds the queue only; it takes no plan.' }
    // Only a plan being made is accepted: a milestone's turn cannot re-fix what the run deploys.
    if (r.phase !== 'plan') return { result: `The plan was accepted already (phase ${r.phase}); keep building the milestone.` }
    const f = FILES(r.root)
    const fixed = r.deploy?.source === 'file'
    const planNow = await readText($, f.plan)
    const queueNow = await readText($, f.queue)
    const verdict = validatePlan(planNow, queueNow, firstPlan(r), fixed, r.review !== undefined, await ownLines($, r.root))
    const changed = r.review === undefined ? [] : reviewChanges(r.review, planNow, queueNow)
    const errors = [...(verdict.ok ? [] : verdict.errors), ...changed]
    if (!verdict.ok || errors.length > 0) return { result: `Not ready; fix and call ${READY_TOOL} again:\n- ${errors.join('\n- ')}` }
    const now = await $.clock.now()
    turnWritesPlan = true
    planAcceptedAt = now
    if (r.review !== undefined) {
      const kept: AutoRecord = { ...r, phase: 'run', movedAt: now, queueEmpty: false, review: undefined, kickoff: undefined, idleBlocks: 0, ...planTaken(r, now) }
      const { next: reviewed, note, changed: redeployed } = applyDeploy(r, kept, fixed, verdict.deploy)
      await writeRecord($, reviewed)
      await appendLog($, r.root, { event: 'plan-reviewed', run: r.startedAt, pending: verdict.pending.length, ...(redeployed ? { deploy: reviewed.deploy ?? { none: reviewed.deployNone } } : {}) })
      await tell($, reviewed, `plan reviewed: ${verdict.pending.length} milestone(s) pending${redeployed ? note : ''}`)
      $.clock.after(100, () => void tick($, caps, pollMs))
      return { result: `Plan review accepted: ${verdict.pending.length} milestone(s) pending. The next milestone starts as this turn ends; tell the person in one or two lines what the review changed, and end the turn.` }
    }
    // With the Linear agent bridge configured, the accepted plan is marked for splitting into sub-issues.
    const accepted: AutoRecord = { ...r, phase: 'run', movedAt: now, queueEmpty: false, idleBlocks: 0, ...planTaken(r, now) }
    let next: AutoRecord = (await readAgentConfig($)) !== undefined ? markPlanAccepted(accepted, verdict.pending.map(i => i.condition)) : accepted
    // The bridge's state, logged and told once per run (1.17.2), so a silent bridge says why.
    next = await noteBridge($, next, true)
    const applied = applyDeploy(r, next, fixed, verdict.deploy)
    next = applied.next
    const deployNote = applied.note
    // Split first (1.17.3): one bridge poll and the decomposition run here, before the first
    // milestone starts, so every planned line gets its sub-issue (a line being built is never split).
    // A Worker that fails leaves the split pending for later polls; the run starts as before.
    if (next.agent?.decomposePending !== undefined) {
      const before = next
      next = await agentSync($, { ...next, agent: { ...next.agent, polledAt: undefined } }, await $.clock.now()).catch(async (error: unknown) => {
        await appendLog($, before.root, { event: 'agent-split-first', run: before.startedAt, error: String(error).slice(0, 200) })
        return before
      })
    }
    await writeRecord($, next)
    await tell($, next, `round ${next.round} planned: ${verdict.pending.length} milestone(s); final check \`${verdict.finalCheck}\`${deployNote}`)
    $.clock.after(100, () => void tick($, caps, pollMs))
    return {
      result: `Plan accepted: ${verdict.pending.length} milestone(s), final check \`${verdict.finalCheck}\`${deployNote}. The first milestone starts as this turn ends; tell the person the plan in a few lines and end the turn.`,
    }
  })

  on('tool.call', { tool: RUN_DONE_TOOL_ID }, async ($, e): Promise<{ result: string }> => {
    const reasonRaw = (e as unknown as { reason?: unknown }).reason
    const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : ''
    const r = activeRoot === undefined ? undefined : await readRecord($, activeRoot)
    if (r === undefined || !r.on) return { result: `No auto-claude run is on; /${COMMAND} start first.` }
    // Only a run still being planned: one under way finishes through its final check.
    if (r.phase !== 'plan') return { result: `Only a run being planned can end this way (phase ${r.phase}).` }
    if (r.review !== undefined) return { result: `A plan review does not end the run: remove the pending lines that are not worth building, then call ${READY_TOOL}; the final check decides whether the run is done.` }
    if (reason === '') return { result: 'reason is required: what is left and why it needs the person.' }
    const why = `nothing worth a run is left without the person: ${reason}`
    if (r.round > 1) {
      await stopRun($, r, why)
      return { result: 'The run stopped: its final check still fails and nothing is left to build without the person. Tell the person in two or three lines what is left for them and why, then end the turn.' }
    }
    await stopRun($, r, why, 'done')
    return { result: 'The run ended as done. Tell the person in two or three lines what is left for them and why, then end the turn.' }
  })

  // Refusals: while a run is on in this session, and while a milestone is built in it.
  on('tool.call', async ($, e, next) => {
    // Any loop's tool call (a subagent's too) shows the session working.
    watch.lastToolAt = await $.clock.now()
    if ((e as { agentId?: string }).agentId === undefined) {
      watch.lastMainToolAt = watch.lastToolAt
      if (watch.outage !== undefined && watch.outage.heard === undefined) await setOutage($, { ...watch.outage, heard: watch.lastToolAt })
      else if (watch.outage !== undefined && workedOn(watch.outage, watch.lastToolAt)) await noteTurnAnswered($)
    }
    const loopViewNow = await loopView($)
    // A drill (AUTO_CLAUDE_DRILL) only ever adds the milestone guards: it starts,
    // merges and deploys nothing, and writes no log, so an eval can exercise the refusals.
    const drill = loopViewNow === null ? await drillView($) : null
    const view = loopViewNow ?? drill
    const r = activeRoot === undefined ? undefined : await readRecord($, activeRoot)
    const runOn = owns(r) && r!.sessionId === (await $.session.id())
    if (view === null && !runOn) return next(e)
    const input = e as unknown as Record<string, unknown>
    let refusal = loopViewNow === null ? undefined : await landsElsewhere($, input, loopViewNow)
    const planned = runOn && view !== null && drill === null ? await personPlanEdit($, input, r!) : undefined
    const allowed = planned?.ok === true
    refusal ??= allowed ? undefined : planned?.why ?? guardRefusal(input, view, runOn, checkOpen(checkIn, watch.lastToolAt))
    const stale = view === null && runOn ? staleTurn(await readLoop($, r!.root)) : undefined
    if (refusal === undefined && stale !== undefined && staleWrite(e.tool, input, r!.root)) {
      refusal = `${stale} Writes are refused here and in that milestone's worktree${kickoffWorktree() !== undefined ? ` ${kickoffWorktree()}` : ''}: a commit made there lands on a branch its PR already has a head for. Tell the person what it would have changed, and why it does not apply now.`
    }
    if (refusal === undefined && view !== null && !allowed) {
      const line = drill !== null ? drill.line : ((await readLoop($, view.repoRoot))?.current?.condition ?? '')
      refusal = await writeRefusal($, input, view, line, loopViewNow !== null ? r : undefined)
      if (refusal !== undefined && runOn && namesPlan(input)) refusal += PLAN_BY_BASH
    }
    if (refusal === undefined) {
      const ran = await next(e)
      if (runOn && /\.claude\/(?:auto-plan|goals)\.md/.test(`${input.file_path ?? ''} ${input.command ?? ''}`)) await keepCopies($, r!.root)
      if (input.agentId !== undefined || ran.deny !== undefined || checkIn?.state !== 'waiting') return ran
      const at = await $.clock.now()
      const c = checkIn as CheckIn | undefined
      if (c?.state !== 'waiting' || !checkOpen(c, at)) return ran
      await setCheck($, { ...c, state: 'told', at })
      return { ...ran, context: [...(ran.context ?? []), checkText(c.note)] }
    }
    const deniedIn = loopViewNow?.repoRoot ?? (stale !== undefined ? r!.root : undefined)
    if (deniedIn !== undefined) await appendLog($, deniedIn, { event: 'denied', tool: e.tool, reason: refusal })
    return { deny: refusal }
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const [typed = 'status', ...rest] = e.args.trim().split(/\s+/).filter(w => w !== '')
    // `off` is what the person typed for stop on 2026-11-24 and got the usage line.
    const action = typed === 'off' ? 'stop' : typed
    if (action === 'start') {
      const buildOnly = rest.includes('--queue')
      const once = rest.includes('--once')
      const alwaysOn = rest.includes('--always-on') || (alwaysOnDefault && !once)
      return { text: await startCommand($, rest.filter(w => w !== '--queue' && w !== '--always-on' && w !== '--once').join(' '), ciMode, buildOnly, alwaysOn, once) }
    }
    if (action === 'check') return { text: await checkCommand($, e.origin, rest.join(' ')) }
    if (action === 'status') return { text: await statusText($) }
    if (action === 'graph') {
      const root = activeRoot ?? (await sessionRoot($)).root
      const got = root === undefined ? undefined : await graphNodes($, root)
      if (got === undefined) return { text: NO_RUN }
      await paintGraph($, got)
      const { nodes, owner, ...view } = got
      const text = graphText(nodes, commandWidth(e.presentation), view)
      // Asked by the person, so the pane is placed at any width; a narrow terminal gets the text below.
      return { text: (await openGraphPane($)) ? `${text}\n\n(${paneNote(owner, await $.session.id())})` : text }
    }
    if (action === 'stats') {
      const statsRoot = activeRoot ?? (await sessionRoot($)).root
      if (statsRoot === undefined) return { text: 'Not in a repository.' }
      const days = statsDays(rest)
      const text = `${(await readText($, FILES(statsRoot).log)) ?? ''}\n${(await readText($, `${statsRoot}/${ACTIVITY_LOG}`)) ?? ''}`
      return { text: statsText(summarizeStats(text.split('\n'), await $.clock.now(), days), days) }
    }
    const root = activeRoot ?? (await sessionRoot($)).root
    const r = root === undefined ? undefined : await readRecord($, root)
    if (r === undefined) return { text: 'No auto-claude run in this repository.' }
    if (action === 'stop') {
      if (!r.on) return { text: 'The run is not on.' }
      await stopRun($, r, 'stopped by the person')
      return { text: `Stopped. ${summary(r)}` }
    }
    if (action === 'standby') {
      // A run going on stands by once its final check passes; one that
      // finished stands by now, owned by this session.
      if (r.buildOnly === true) return { text: 'A build-only run (--queue) does not stand by.' }
      if (r.on && r.phase !== 'standby') {
        await writeRecord($, { ...r, alwaysOn: true, cycle: r.cycle ?? 0 })
        return { text: `Always on: once the final check passes, the run stands by and wakes for new work.` }
      }
      if (r.phase !== 'done' && r.phase !== 'standby') return { text: `The run was ${r.phase}; /${COMMAND} resume goes on with it (as always on after this), or /${COMMAND} start begins a new one.` }
      if (r.on && r.sessionId === (await $.session.id())) return { text: 'The run already stands by in this session.' }
      const stop = await clearStop($, r.root)
      if ('error' in stop) return { text: `Not standing by: ${stop.error}.` }
      activeRoot = r.root
      orphanTold = undefined
      const now = await $.clock.now()
      await enterStandby($, { ...r, alwaysOn: true, cycle: r.cycle ?? 0, sessionId: await $.session.id(), beatAt: now }, `standby asked by the person`)
      return { text: `Standing by in ${r.root}: wakes on ${sourceNames(r)}.${clearedNote(stop)}` }
    }
    if (action === 'resume') {
      if (r.on && r.sessionId === (await $.session.id())) return { text: 'The run is already on in this session.' }
      return { text: await takeOver($, r, 'resumed by the person') }
    }
    if (action === 'approve') return { text: await approveCommand($, r, rest[0], e.origin) }
    return { text: USAGE }
  })

  on('command.run', { command: CHECK_COMMAND }, async ($, e) => ({ text: await checkCommand($, e.origin, e.args.trim()) }))
}
