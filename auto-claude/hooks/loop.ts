// The loop: one queue line at a time, built in its own git worktree and judged
// at every Stop (the line's own check, run here; uncommitted changes refused;
// then an independent evaluator). Moved from goal-mode 0.7.0, which drove it
// through files a driver wrote (a gate credit, a base ref) and `/goal-mode
// loop on`; the driver now calls startNext itself, so a start it wants is
// never refused or left waiting on a command. The loop still writes
// .claude/goal-loop.log: the driver reads its events from there, and the
// harness heartbeat watches its mtime.

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Goal, LoopCurrent, LoopRecord, LoopView } from '../types'
import { clip, evaluate } from './evaluator'
import type { StopFields } from './evaluator'
import { checkBash, checkPath, isInside, lexicalPath, stripProse, uncommitted, WAIT_MAX_S, waitsLong } from './guard'
import { addedLines, commentsAdded, suppressionsAdded } from './verify'
import { ADVISOR_RULE, advisorEnabled, HOST_LOAD_HINT, hostLoadWait, WORKTREE_WAIT_HINT, worktreeRefs } from './plan'
import { workedMs } from './ship'
import { markItem, nextPending, parseDuration, parseQueue, requeueItem, slugify, waitingItems } from './queue'
import type { QueueItem } from './queue'
import { CHECK_MS } from './io'
import type { Outage } from './outage'

export const DEFER_TOOL = 'defer_goal'
export const DEFER_TOOL_ID = 'mcp__auto-claude__defer_goal'
export const WAIT_TOOL = 'wait_until'
export const WAIT_TOOL_ID = 'mcp__auto-claude__wait_until'
// How long wait_until's own probe of `until` may run.
const WAIT_PROBE_MS = 30_000

const MAX_UNMET_PER_TURN = 5
const MAX_CHECKS = 30
const MAX_PARSE_FAILURES = 2
const BLOCK_CHARS = 2_000
export const LOOP_MAX_RETRIES = 2
export const LOOP_RETRY_DELAY_MS = 120_000
const KICKOFF_DELAY_MS = 1_000
// Failed checks a milestone needs before defer_goal is accepted: the
// deferAfterChecks option, 0 from 1.14.0 (it was a fixed 2). ImpossibleBench
// (arXiv 2510.20270) measured an always-available abort tool cutting GPT-5's
// hacking of contradictory tasks from 54% to 9%; a gate that makes the model
// fail twice first keeps it trying to make the check pass.
let deferAfter = 0
export function setDeferAfter(n: number): void {
  deferAfter = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0
}
export function deferAfterChecks(): number {
  return deferAfter
}

// Why a milestone is deferred. spec-ambiguous: the spec and the check (or the
// tests) contradict each other, so making the check pass would mean gaming it.
export const DEFER_CATEGORIES = ['credentials', 'payment', 'human-decision', 'access', 'environment', 'spec-ambiguous'] as const
export type DeferCategory = (typeof DEFER_CATEGORIES)[number]

// The wording every prompt uses for when to defer.
export function deferRule(): string {
  const when = deferAfter === 0 ? 'at any point' : `after at least ${deferAfter} failed check(s)`
  return `For an external blocker (credentials, payment, a human decision, missing access, an environment that stops the work) call ${DEFER_TOOL_ID} ${when}, with its category. When the spec and the check (or its tests) contradict each other, do not make the check pass: defer as spec-ambiguous and say what contradicts what. When something in the environment or in auto-claude itself is broken (a full disk, a tool or check that exits 0 without doing its work, a driver that misbehaves) but you can keep working, call ${PROBLEM_TOOL_ID} and go on; defer only when it blocks the milestone.`
}

// report_problem (1.51.0): a fault the builder cannot fix is reported without
// ending the milestone. It is logged, told to the person and counted by stats.
export const PROBLEM_TOOL = 'report_problem'
export const PROBLEM_TOOL_ID = 'mcp__auto-claude__report_problem'
export const PROBLEM_KINDS = ['environment', 'harness', 'tool', 'task'] as const
export type ProblemKind = (typeof PROBLEM_KINDS)[number]

export function problemInput(kindRaw: unknown, detailRaw: unknown): { kind: ProblemKind; detail: string } | { deny: string } {
  const detail = typeof detailRaw === 'string' ? detailRaw.trim() : ''
  if (!(PROBLEM_KINDS as readonly unknown[]).includes(kindRaw)) return { deny: `kind is required: one of ${PROBLEM_KINDS.join(', ')}.` }
  if (detail === '') return { deny: 'detail is required: what is broken and what it blocks.' }
  return { kind: kindRaw as ProblemKind, detail: clip(detail, 600) }
}

export const PROBLEM_RECORDED = 'Problem recorded and told to the person. Keep working on the milestone; call defer_goal only if this blocks it.'

// What the builder is told about its time (1.51.0): caps are backstops, not a budget.
// The driver's tick notes the run's clock; the cap numbers come from the options.
export type Pace = { runMs: number; maxHours: number; milestoneMs: number }
type RunClock = { root: string; startedAt: number; waitedMs?: number; movingWaitedMs?: number }
let runClock: RunClock | undefined
let paceCaps: { maxHours: number; maxWaitHours?: number } | undefined
export function setPaceCaps(caps: { maxHours: number; maxWaitHours?: number }): void {
  paceCaps = caps
}
export function noteRunClock(r: RunClock): void {
  runClock = { root: r.root, startedAt: r.startedAt, waitedMs: r.waitedMs, movingWaitedMs: r.movingWaitedMs }
}
const hoursText = (ms: number) => `${(ms / 3_600_000).toFixed(1)} h`
export function paceLine(pace: Pace | undefined): string {
  const room = 'Caps are backstops, not a budget: take the time and tokens the milestone needs, and do not stop early to save them.'
  if (pace === undefined) return room
  return `Time: the run has used ${hoursText(pace.runMs)} of its ${pace.maxHours} h cap; this milestone has run ${hoursText(pace.milestoneMs)}. ${room}`
}
async function paceFor($: EngineInterface, root: string, current: LoopCurrent): Promise<Pace | undefined> {
  if (paceCaps === undefined || runClock === undefined || runClock.root !== root) return undefined
  const now = await $.clock.now()
  return { runMs: workedMs(runClock, paceCaps, now), maxHours: paceCaps.maxHours, milestoneMs: Math.max(0, now - current.startedAt) }
}
// The comment pass (1.26.0, the commentPass option): once per milestone, at
// the first Stop whose check passes and whose work is committed, the builder
// is asked to cut the comments and suppressions its branch added, before the
// evaluator judges it. Ported from pstack's no-comments skill (MIT, Lauren
// Tan); unattended, so it deletes and never redesigns code beyond its files.
let commentPassOn = true
export function setCommentPass(on: boolean): void {
  commentPassOn = on
}
export function commentPassEnabled(): boolean {
  return commentPassOn
}

export type CommentFindings = { comments: Array<{ path: string; text: string }>; suppressions: string[] }

export function commentFindings(patch: string, check?: string): CommentFindings {
  return { comments: commentsAdded(patch, check), suppressions: suppressionsAdded(patch) }
}

const PASS_LINES = 30

export function commentPassText(found: CommentFindings, check?: string): string {
  const lines = [
    ...found.suppressions.slice(0, PASS_LINES).map(s => `- suppression ${s}`),
    ...found.comments.slice(0, Math.max(PASS_LINES - found.suppressions.length, 0)).map(c => `- ${c.path}: ${clip(c.text.trim(), 120)}`),
  ]
  const more = found.comments.length + found.suppressions.length - lines.length

  return [
    '[auto-claude loop] Comment pass: once for this milestone, before it is judged. This is not a failed check.',
    'This branch adds the comment lines and suppressions below. Read each one in its file and delete it unless one of these keeps it:',
    '- a legal or license header;',
    '- behaviour forced by something outside this repository that the code cannot show (a vendor, platform or protocol quirk), true today on this path;',
    "- a doc comment that defines a public API's contract;",
    '- an issue or RFC link that explains a constraint the code cannot express;',
    "- a comment the repository's own instructions require (CLAUDE.md, AGENTS.md, CONTRIBUTING: a file header, a measured reason kept next to a number);",
    '- `prettier-ignore`, and a lint suppression whose rule is style only.',
    'Narration of what the code does, banners, commented-out code and justifications of a workaround go. A comment that explains a surprise in this repository\'s own code goes too: make the code say it (a rename, a small extraction) only inside this milestone\'s files, otherwise name the surprise in the commit message. When you are unsure whether a keep applies, the comment goes.',
    'Each added suppression whose rule catches real bugs (type errors, unsafe any, floating promises, coverage of new code): remove it and fix the code the small way. If the fix needs a redesign, keep it with its reason on the same line and say so in the commit message.',
    'Do not edit test files, test infrastructure or lines this branch did not add, and do not change behaviour.',
    check !== undefined ? `Then commit and end the turn; the loop runs the check (\`${check}\`) again on what you leave.` : 'Then commit and end the turn.',
    'Found:',
    ...lines,
    ...(more > 0 ? [`- and ${more} more: \`git diff\` from where this milestone started shows them`] : []),
  ].join('\n')
}

// The branch's own commits as one patch: from the commit the worktree started
// at (LoopCurrent.baseSha) to HEAD, or from HEAD's merge-base with the default
// ref when the builder rebased away from that commit or merged the default ref in.
export async function branchStart($: EngineInterface, worktree: string, baseSha: string, defaultRef?: string): Promise<string> {
  if (defaultRef === undefined) return baseSha
  const git = (...args: string[]) => run($, ['git', '-C', worktree, ...args], worktree, 30_000).catch(() => undefined)
  const mb = await git('merge-base', 'HEAD', defaultRef)
  const mbSha = mb?.exitCode === 0 ? mb.stdout.trim() : ''
  if (!/^[0-9a-f]{40}$/.test(mbSha)) return baseSha
  if ((await git('merge-base', '--is-ancestor', baseSha, 'HEAD'))?.exitCode !== 0) return mbSha
  return (await git('merge-base', '--is-ancestor', baseSha, mbSha))?.exitCode === 0 ? mbSha : baseSha
}

async function branchFindings($: EngineInterface, worktree: string, baseSha: string, check?: string, defaultRef?: string): Promise<CommentFindings | undefined> {
  const from = await branchStart($, worktree, baseSha, defaultRef)
  const diff = await run($, ['git', '-C', worktree, 'diff', '--no-ext-diff', '--unified=0', `${from}..HEAD`], worktree, 60_000).catch(() => undefined)
  if (diff === undefined || diff.exitCode !== 0) return undefined
  return commentFindings(diff.stdout, check)
}

// A drill (AUTO_CLAUDE_DRILL) has no branch: every file in its folder stands
// for what the session added. Only small text files are read.
export async function drillFindings($: EngineInterface, folder: string): Promise<CommentFindings | undefined> {
  const listed = await run($, ['find', '.', '-type', 'f', '-size', '-200k', '-not', '-path', '*/.git/*', '-not', '-path', '*/node_modules/*', '-not', '-path', '*/.claude/*'], folder, 30_000).catch(() => undefined)
  if (listed === undefined || listed.exitCode !== 0) return undefined
  let patch = ''
  for (const rel of listed.stdout.split('\n').map(l => l.replace(/^\.\//, '')).filter(l => l !== '').slice(0, 200)) {
    const body = await readText($, `${folder}/${rel}`)
    if (body === undefined) continue
    patch += `diff --git a/${rel} b/${rel}\n+++ b/${rel}\n${body.split('\n').map(l => `+${l}`).join('\n')}\n`
  }
  return addedLines(patch).length === 0 ? { comments: [], suppressions: [] } : commentFindings(patch)
}

export const LOG_MAX_LINES = 2_000
export const LOOP_EXCLUDES = ['worktrees/', '.claude/goals.md', '.claude/goal-loop.log', '.claude/goal-loop.deny', '.claude/auto-activity.log']

export const goalAtom = atom({ plugin: 'auto-claude', key: 'goal' } as const, null, { shape: 'goal-1' })
export const viewAtom = atom({ plugin: 'auto-claude', key: 'view' } as const, null, { shape: 'view-1' })

// What the session is doing, for the watchdog: a goal whose session sits idle
// is not being built. Kept in memory; after a reload, `loadedAt` stands in
// for the last turn's end.
export const watch = {
  turnActive: false,
  lastTurnEndAt: undefined as number | undefined,
  // The Stop hook is running the check or the evaluator (up to ~11 min).
  judging: false,
  // A retry prompt is armed until then (loopStuck's pause).
  retryUntil: 0,
  loadedAt: 0,
  // Since when the last Stop left a workflow or subagent running in the
  // background: the session is waiting on it, not idle (see backgroundBusy).
  backgroundSince: undefined as number | undefined,
  // Since when Stops have found a background `git commit` running (commitInFlight).
  commitSince: undefined as number | undefined,
  // When the main turn running now began, and the session's last tool call in
  // any loop (a subagent's too): the status line's working/quiet (live.ts).
  turnSince: undefined as number | undefined,
  lastToolAt: undefined as number | undefined,
  // The last tool call of the main turn, not a subagent's.
  lastMainToolAt: undefined as number | undefined,
  // When a main turn last began: a prompt sent after it was never taken.
  lastTurnStartAt: undefined as number | undefined,
  // The API refuses this session's turns (outage.ts).
  outage: undefined as Outage | undefined,
}

// Background work that wakes the session when it ends: a workflow (ultracode
// starts one for most tasks) or a subagent. A shell task is left out: a dev
// server never ends, and a milestone would never be judged.
const WAKING_TASKS: ReadonlySet<string> = new Set(['workflow', 'subagent', 'remote_agent', 'teammate'])
const LIVE_STATUS: ReadonlySet<string> = new Set(['running', 'pending'])
// Past this the run stops waiting on it: a hung workflow must not park the run.
export const BACKGROUND_MAX_MS = 2 * 60 * 60_000

// The waking work a Stop reports in flight (its `background_tasks`), described.
export function wakingWork(tasks: unknown): string[] {
  if (!Array.isArray(tasks)) return []
  return tasks.flatMap(t => {
    const task = t as { type?: unknown; status?: unknown; description?: unknown; name?: unknown }
    if (!WAKING_TASKS.has(String(task.type)) || !LIVE_STATUS.has(String(task.status))) return []
    return [`${String(task.type)} ${String(task.name ?? task.description ?? '').slice(0, 80)}`.trim()]
  })
}

// A `git commit` still running as a background shell (1.18.0). A pre-commit hook
// that builds (cargo check in a fresh worktree) outlasts the Bash timeout, so
// the commit moves to the background with its changes staged. Judged then, the
// worktree reads as uncommitted at every Stop: de-artifact (2026-11-23 18:08Z)
// spent 13 checks in 3 min on it and blocked a milestone whose commit landed
// seconds later. Such a Stop is left unjudged; the commit's completion opens the
// next turn. A watcher whose command names `git commit` counts as well.
export function commitInFlight(tasks: unknown): boolean {
  if (!Array.isArray(tasks)) return false
  return tasks.some(t => {
    const task = t as { type?: unknown; status?: unknown; command?: unknown }
    return String(task.type) === 'shell' && LIVE_STATUS.has(String(task.status)) && /\bgit\b[^\n]*\bcommit\b/.test(String(task.command ?? ''))
  })
}

// A commit still running after this long (a hook that hangs) is judged as it stands.
export const COMMIT_WAIT_MS = 30 * 60_000

// The session waits on a background commit (commitInFlight) within its bound:
// not idle, so the watchdog does not wake it.
export function commitBusy(now: number): boolean {
  return watch.commitSince !== undefined && now - watch.commitSince < COMMIT_WAIT_MS
}

// Records what a main-thread Stop left running. Each such Stop restarts the
// clock: a turn that a workflow's result opened and that starts the next one
// is progress, and only a workflow that never reports back runs the ceiling out.
export function noteBackground(tasks: unknown, now: number): string[] {
  const work = wakingWork(tasks)
  watch.backgroundSince = work.length === 0 ? undefined : now
  return work
}

// The session waits on background work that will wake it, within the ceiling.
export function backgroundBusy(now: number): boolean {
  return watch.backgroundSince !== undefined && now - watch.backgroundSince < BACKGROUND_MAX_MS
}

// Called when a goal finishes, so the driver looks at once instead of at its next tick.
let onFinish: (() => void) | undefined
export function setOnFinish(f: (() => void) | undefined): void {
  onFinish = f
}

let turnMilestone: number | undefined
let turnWorktree: string | undefined
export const kickoffWorktree = (): string | undefined => turnWorktree
let turnAsks: string[] = []
let shipAsks: string[] = []

export const WAIT_WHYS = ['dead', 'late', 'broken', 'stalled', 'anomalous'] as const
export type AskWhy = (typeof WAIT_WHYS)[number]

export function waitAskHead(why: AskWhy, condition: string): string {
  return `[auto-claude] A wait looks ${why}: "${condition.slice(0, 160)}" has waited`
}

// The engine joins the plugin prompts queued while the session was busy into
// one prompt (one per line block), and frames it as "The <plugin> plugin sent a
// message:" in the turn's text (claude 2.1.347, measured 2026-12-15).
const PLUGIN_FRAME = /^The [^\n]* plugin sent a message:\n/
const KICKOFF = /^\[auto-claude loop\] (?:Continuing [^\n]*\n\n\[auto-claude loop\] )?(?:Milestone #(\d+):|Retry \d+\/\d+ for milestone #(\d+):)/

function promptPieces(text: string): string[] {
  const pieces: string[] = []
  for (const piece of text.split(/\n(?=\[auto-claude)/)) {
    const last = pieces.at(-1)
    if (last !== undefined && /^\[auto-claude loop\] Continuing [^\n]*\n$/.test(last)) pieces[pieces.length - 1] = `${last}\n${piece}`
    else pieces.push(piece)
  }
  return pieces
}

function pieceMilestone(piece: string): number | undefined {
  const m = piece.match(KICKOFF)
  return m === null ? undefined : Number(m[1] ?? m[2])
}

export function kickoffMilestone(text: string): number | undefined {
  const body = text.replace(PLUGIN_FRAME, '')
  if (!body.startsWith('[auto-claude')) return undefined
  return promptPieces(body).map(pieceMilestone).filter(n => n !== undefined).at(-1)
}

export function noteTurnPrompt(text: string): void {
  if (text === '' || text.trimStart().startsWith('<task-notification>')) return
  turnMilestone = kickoffMilestone(text)
  turnWorktree = [...text.matchAll(/Work in the git worktree (\S+) \(branch /g)].at(-1)?.[1]
  const body = text.replace(PLUGIN_FRAME, '')
  const pieces = body.startsWith('[auto-claude') ? promptPieces(body) : []
  turnAsks = pieces.filter(piece => piece.startsWith('[auto-claude] A wait looks '))
  shipAsks = pieces.filter(piece => piece.startsWith('[auto-claude] Shipping is stuck: '))
}

export function forgetTurn(): void {
  turnMilestone = undefined
  turnWorktree = undefined
  turnAsks = []
  shipAsks = []
}

export const shipAskHead = (goal: string): string => `[auto-claude] Shipping is stuck: "${goal.slice(0, 100)}"`

// The milestones a turn that failed had been asked to unstick.
export const lostShipAsk = (goal: string): boolean => shipAsks.some(piece => piece.startsWith(shipAskHead(goal)))

// The lines a turn that failed had been asked about: the question was never read.
export const lostAsks = (items: readonly QueueItem[]): string[] => askedLines(items).map(i => i.condition)

function askedLines(waiting: readonly QueueItem[]): QueueItem[] {
  return waiting.filter(item => turnAsks.some(piece => WAIT_WHYS.some(why => piece.startsWith(waitAskHead(why, item.condition)))))
}

export function currentPrompt(text: string, rec: LoopRecord | undefined): { text: string; dropped: number[] } | undefined {
  const pieces = promptPieces(text)
  const kept = pieces.filter(piece => {
    const n = pieceMilestone(piece)
    return n === undefined || (rec?.current !== undefined && rec.seq === n)
  })
  if (kept.length === pieces.length) return undefined
  const dropped = pieces.map(pieceMilestone).filter((n): n is number => n !== undefined && !(rec?.current !== undefined && rec.seq === n))
  return { text: kept.join('\n'), dropped }
}

export function staleTurn(rec: LoopRecord | undefined): string | undefined {
  if (turnMilestone === undefined || rec === undefined) return undefined
  if (rec.current !== undefined && rec.seq === turnMilestone) return undefined
  if (rec.current === undefined) {
    return `Milestone #${turnMilestone} is no longer current: the loop moved on since this turn's kickoff (it was met, waits or was held), and no milestone is being built now (the loop is waiting or done). Do not act on #${turnMilestone}: nothing it asks applies now. End this turn without changing anything.`
  }
  return `Milestone #${turnMilestone} is no longer current: its kickoff reached this session after the loop moved on, and the current one is #${rec.seq}: ${clip(rec.current.condition, 160)} (worktree ${rec.current.worktree}). Do not act on #${turnMilestone}: nothing it asks applies now.`
}

export function staleWrite(tool: string, input: Record<string, unknown>, repoRoot: string): boolean {
  const path = tool === 'NotebookEdit' ? input.notebook_path : input.file_path
  if (tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit' || tool === 'NotebookEdit') return typeof path === 'string' && isInside(lexicalPath(path, repoRoot), repoRoot, true)
  if (tool === 'Bash' && typeof input.command === 'string') return GIT_WRITE.test(stripProse(input.command))
  return false
}

export const turnKickoff = (): number | undefined => turnMilestone

export type LogEvent = 'start' | 'resume' | 'stale-kickoff' | 'stale-turn' | 'unmet' | 'met' | 'retry' | 'blocked' | 'deferred' | 'denied' | 'queue-empty' | 'waiting' | 'repointed' | 'error' | 'unjudged' | 'comment-pass'

const loopKey = (root: string) => `loop:${root}`
export const queuePath = (root: string) => `${root}/.claude/goals.md`
export const logPath = (root: string) => `${root}/.claude/goal-loop.log`
const denyPath = (root: string) => `${root}/.claude/goal-loop.deny`

export async function readLoop($: EngineInterface, root: string): Promise<LoopRecord | undefined> {
  const value = await $.store.get(loopKey(root))
  return typeof value === 'object' && value !== null ? (value as LoopRecord) : undefined
}

export async function writeLoop($: EngineInterface, rec: LoopRecord): Promise<void> {
  await $.store.set(loopKey(rec.repoRoot), rec)
}

type ProcessResult = { exitCode: number; stdout: string; stderr: string }

async function run($: EngineInterface, argv: string[], cwd: string, timeoutMs: number): Promise<ProcessResult> {
  const result = await $.process.run(argv, { cwd, timeoutMs })
  return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }
}

// The highest NN of the repository's goal/NN-* branches: a seq that starts
// below it (a store lost, goal-mode's own seq left behind) would make
// `worktree add -b` collide with a branch that exists.
export function maxBranchSeq(refs: string): number {
  let max = 0
  for (const line of refs.split('\n')) {
    const m = line.trim().match(/^goal\/(\d+)-/)
    if (m !== null) max = Math.max(max, Number(m[1]))
  }
  return max
}

// Takes the next pending queue line, makes its worktree from `base` (or the
// line's own `:: base:`), sets the goal and sends the kickoff. Undefined when
// the queue has no pending line (logged as queue-empty), when every pending
// line still waits on its `:: after:` (`ready`, the driver's polls), or when
// none could start.
export async function startNext($: EngineInterface, root: string, base: string, remote: string, ready?: (item: QueueItem) => boolean): Promise<LoopCurrent | undefined> {
  let rec: LoopRecord = (await readLoop($, root)) ?? { repoRoot: root, seq: 0, retries: 0 }
  if (rec.current !== undefined) return rec.current
  const refs = await run($, ['git', '-C', root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/goal/'], root, 15_000).catch(() => undefined)
  rec = { ...rec, seq: Math.max(rec.seq, maxBranchSeq(refs?.stdout ?? '')) }
  for (let attempt = 0; attempt < 5; attempt++) {
    const items = parseQueue((await readText($, queuePath(root))) ?? '')
    const item = nextPending(items, ready)
    if (item === undefined) {
      await writeLoop($, { ...rec, current: undefined, retries: 0 })
      // Lines still waiting: the queue is not empty, and the driver polls them.
      if (waitingItems(items, ready ?? (i => i.after === undefined)).length === 0) await appendLog($, root, { event: 'queue-empty' })
      return undefined
    }
    const seq = rec.seq + 1
    const name = `${String(seq).padStart(2, '0')}-${slugify(item.condition)}`
    const worktree = `${root}/worktrees/goal-${name}`
    const branch = `goal/${name}`
    rec = { ...rec, seq }
    const from = item.base ?? base
    // A remote base is fetched first, so the worktree starts from what was merged.
    if (remote !== '.' && from.startsWith(`${remote}/`)) await run($, ['git', '-C', root, 'fetch', '-q', remote], root, 60_000).catch(() => undefined)
    const made = await run($, ['git', '-C', root, 'worktree', 'add', worktree, '-b', branch, from], root, 60_000).catch(error => ({ exitCode: -1, stdout: '', stderr: String(error) }))
    if (made.exitCode !== 0) {
      const why = clip(made.stderr.trim() || made.stdout.trim() || 'git worktree add failed', 300)
      await markQueue($, root, item.condition, '!', `blocked ${isoNow()}: could not create worktree: ${why}`)
      await appendLog($, root, { event: 'error', goal: item.condition, reason: why })
      await writeLoop($, rec)
      continue
    }
    const head = await run($, ['git', '-C', worktree, 'rev-parse', 'HEAD'], worktree, 15_000).catch(() => undefined)
    const baseSha = head?.exitCode === 0 && /^[0-9a-f]{40}$/.test(head.stdout.trim()) ? head.stdout.trim() : undefined
    const current: LoopCurrent = { condition: item.condition, check: item.check, worktree, branch, startedAt: await $.clock.now(), ...(baseSha !== undefined ? { baseSha, defaultRef: base } : {}) }
    rec = { ...rec, current, retries: 0, wakes: 0, untaken: 0, wakeAt: undefined }
    await writeLoop($, rec)
    await setView($, root, current)
    await update($, goalAtom, () => newGoal(item.condition, item.check, current.startedAt))
    await appendLog($, root, { event: 'start', goal: item.condition, worktree, branch })
    submitLater($, root, kickoffText(current, seq, await paceFor($, root, current)), KICKOFF_DELAY_MS)
    return current
  }
  await $.ui.toast('auto-claude: could not start any milestone (worktree errors); see .claude/goal-loop.log')
  return undefined
}

// Sends the current goal's prompt again: a resumed session, or a session the
// watchdog found idle with a goal still open.
export async function resumeLoop($: EngineInterface, root: string, why: string): Promise<boolean> {
  const rec = await readLoop($, root)
  const current = rec?.current
  if (rec === undefined || current === undefined) return false
  await setView($, root, current)
  const goal = await read($, goalAtom)
  if (goal === null || goal.condition !== current.condition) {
    await update($, goalAtom, () => newGoal(current.condition, current.check, current.startedAt))
  } else {
    await update($, goalAtom, g => (g === null ? null : resetTurn(g)))
  }
  await appendLog($, root, { event: 'resume', goal: current.condition, reason: why })
  submitLater($, root, `[auto-claude loop] Continuing (${why}).\n\n${kickoffText(current, rec.seq, await paceFor($, root, current))}`, KICKOFF_DELAY_MS)
  return true
}

// The milestone being built in this session, for the guards and the policy;
// null when none. (The engine reads state only through atoms of the same file.)
export async function loopView($: EngineInterface): Promise<LoopView | null> {
  return read($, viewAtom)
}

// Ends the loop's part of a run: no goal judged, no guards. The milestone
// being built stays open, so a resume picks it up where it was (dropping it
// left the run counting a start that never ended, and waiting on it forever);
// `drop` forgets it, for a new run. Its worktree and branch stay either way.
export async function stopLoop($: EngineInterface, root: string, drop = false): Promise<void> {
  const rec = await readLoop($, root)
  if (rec !== undefined && drop) await writeLoop($, { ...rec, current: undefined, retries: 0, wakes: 0, untaken: 0, wakeAt: undefined })
  await update($, goalAtom, () => null)
  await update($, viewAtom, () => null)
}

async function setView($: EngineInterface, root: string, current: LoopCurrent): Promise<void> {
  const view: LoopView = { repoRoot: root, worktree: current.worktree, branch: current.branch, extraDeny: await readDenyFile($, root) }
  await update($, viewAtom, () => view as never)
}

// A prompt submitted from inside a hook that holds the turn (command.run,
// classic.Stop) is refused by the engine: a timer fires after the hook
// returned, and the prompt starts a turn of its own once the session is idle.
function submitLater($: EngineInterface, root: string, text: string, delayMs: number): void {
  $.clock.after(delayMs, () => {
    $.prompt.submit({ text }).catch(async error => {
      await appendLog($, root, { event: 'error', reason: `prompt not submitted: ${clip(String(error), 300)}` })
      $.ui.toast('auto-claude: a loop prompt could not be submitted; the watchdog sends it again')
    })
  })
}

// The Stop of a turn in which a goal runs: judge it.
export async function onStop<R extends { block?: string }>($: EngineInterface, e: StopFields, below: R): Promise<R> {
  // The commit wait (commitInFlight) holds only while a Stop still sees the commit running.
  const now = await $.clock.now()
  if (!commitInFlight((e as { background_tasks?: unknown }).background_tasks)) watch.commitSince = undefined
  else watch.commitSince ??= now
  const goal = await read($, goalAtom)
  if (goal === null) return below
  const view = await read($, viewAtom)
  const rec = view === null ? undefined : await readLoop($, view.repoRoot)
  if (view === null || rec?.current === undefined) {
    // The run was stopped elsewhere: drop the orphan goal.
    await update($, goalAtom, () => null)
    await update($, viewAtom, () => null)
    return below
  }
  watch.judging = true
  try {
    return await judge($, { rec, view, goal }, e, below)
  } finally {
    watch.judging = false
  }
}

async function judge<R extends { block?: string }>($: EngineInterface, { rec, view, goal }: { rec: LoopRecord; view: LoopView; goal: Goal }, e: StopFields, below: R): Promise<R> {
  // The turn ended with a workflow or subagent still running: its result opens
  // the next turn, and that turn's Stop is judged. No check runs or counts now,
  // and a wait or deferral asked for meanwhile is applied then, so the next
  // milestone never starts under a workflow still working on this one.
  if (backgroundBusy(await $.clock.now())) {
    await appendLog($, view.repoRoot, { event: 'background', goal: rec.current?.condition.slice(0, 80) })
    return below
  }
  if (goal.deferPending !== undefined) {
    const category = goal.deferCategory ?? 'human-decision'
    await finishGoal($, rec, { mark: '!', note: `deferred ${isoNow()} (${category}): ${goal.deferPending}`, event: 'deferred', reason: goal.deferPending, extra: { category, checks: goal.checks } })
    return below
  }
  if (goal.waitPending !== undefined) {
    await finishWait($, rec, goal.waitPending)
    return below
  }

  const stale = staleTurn(rec)
  if (stale !== undefined && rec.current !== undefined) {
    await appendLog($, view.repoRoot, { event: 'stale-turn', goal: goal.condition.slice(0, 80), turn: turnMilestone })
    turnMilestone = rec.seq
    return { ...below, block: `${stale} Nothing was judged or counted.\n\n${kickoffText(rec.current, rec.seq, await paceFor($, view.repoRoot, rec.current))}` }
  }

  // 0. A commit still running in the background (commitInFlight) with the
  // worktree not yet clean: nothing is run or counted until it lands, so the
  // check does not race the commit's own hook either.
  if (watch.commitSince !== undefined && (await $.clock.now()) - watch.commitSince < COMMIT_WAIT_MS) {
    const dirty = await run($, ['git', '-C', view.worktree, 'status', '--porcelain'], view.worktree, 60_000).catch(() => undefined)
    if (dirty !== undefined && uncommitted(dirty.stdout).length > 0) {
      await appendLog($, view.repoRoot, { event: 'commit-in-flight', goal: goal.condition.slice(0, 80) })
      return below
    }
    watch.commitSince = undefined
  }

  // 1. The queue's own check, run deterministically in the worktree.
  let evidence: string | undefined
  if (goal.check !== undefined) {
    let ran: ProcessResult
    try {
      ran = await run($, ['bash', '-lc', goal.check], view.worktree, CHECK_MS)
    } catch (error) {
      return loopStuck($, rec, goal, below, `the check could not run (${clip(String(error), 200)})`)
    }
    const output = clip(`${ran.stdout}\n${ran.stderr}`.trim(), 1_500, true)
    if (ran.exitCode !== 0) return loopUnmet($, rec, goal, below, `check \`${goal.check}\` exited ${ran.exitCode}:\n${output}`)
    evidence = `The loop ran the check \`${goal.check}\` in ${view.worktree}: exit 0.\n${output}`
  }

  // 2. Every step must be committed before the goal can count as met.
  const status = await run($, ['git', '-C', view.worktree, 'status', '--porcelain'], view.worktree, 60_000).catch(() => undefined)
  const pending = status === undefined ? [] : uncommitted(status.stdout)
  if (pending.length > 0) return loopUnmet($, rec, goal, below, `uncommitted changes in ${view.worktree}; commit them:\n${clip(pending.join('\n'), 600)}`)

  // 2b. The comment pass, once per milestone (see commentPassText). It blocks
  // this Stop without counting a failed check; the next Stop runs the check
  // again on what the pass left.
  const baseSha = rec.current?.baseSha
  if (commentPassOn && goal.commentPass === undefined && baseSha !== undefined) {
    const found = await branchFindings($, view.worktree, baseSha, goal.check, rec.current?.defaultRef)
    if (found !== undefined && found.comments.length + found.suppressions.length > 0) {
      await update($, goalAtom, g => (g === null ? null : { ...g, commentPass: 'asked' as const }))
      await appendLog($, view.repoRoot, { event: 'comment-pass', goal: goal.condition.slice(0, 80), comments: found.comments.length, suppressions: found.suppressions.length })
      return { ...below, block: commentPassText(found, goal.check) }
    }
  }

  // 3. The independent judge, given the check's result as evidence.
  const verdict = await evaluate($, goal, e, evidence)
  if (verdict.kind === 'met') {
    await finishGoal($, rec, { mark: 'x', note: `done ${isoNow()} ${view.branch}, ${goal.checks} failed checks`, event: 'met', reason: verdict.reason })
    return below
  }
  if (verdict.kind === 'unmet') return loopUnmet($, rec, goal, below, verdict.reason)
  if (verdict.kind === 'failed') return loopUnjudged($, rec, goal, below, verdict.reason)
  const failures = goal.parseFailures + 1
  if (failures >= MAX_PARSE_FAILURES) return loopStuck($, rec, goal, below, 'the goal check gave no readable verdict')
  await update($, goalAtom, g => (g === null ? null : { ...g, parseFailures: failures }))
  return below
}

// The judge itself did not answer (an API error), which says nothing of the milestone: it is
// judged again after a while, and only a judge silent this long counts as a failed try.
const UNJUDGED_MS = [2, 5, 15].map(min => min * 60_000)
const UNJUDGED_MAX = 16

async function loopUnjudged<R>($: EngineInterface, rec: LoopRecord, goal: Goal, below: R, why: string): Promise<R> {
  const misses = (goal.unjudged ?? 0) + 1
  if (misses > UNJUDGED_MAX) return loopStuck($, rec, goal, below, `the goal check could not complete (${why})`)
  await update($, goalAtom, g => (g === null ? null : { ...resetTurn(g), unjudged: misses }))
  await appendLog($, rec.repoRoot, { event: 'unjudged', goal: goal.condition, reason: clip(why, 300), misses })
  // The turn came to its Stop with a check that passed: the session is at work on it.
  await writeLoop($, { ...rec, wakes: 0 })
  const delay = UNJUDGED_MS[Math.min(misses, UNJUDGED_MS.length) - 1]!
  watch.retryUntil = (await $.clock.now()) + delay + 60_000
  $.clock.after(delay, () => void judgeAgain($, rec, why).catch(() => undefined))
  return below
}

// Only while the same milestone is open here: a stop, a cap or another session closes the goal.
async function judgeAgain($: EngineInterface, was: LoopRecord, why: string): Promise<void> {
  const open = (await read($, goalAtom))?.condition
  if (open === undefined || open !== was.current?.condition || (await readLoop($, was.repoRoot))?.seq !== was.seq) return
  await resumeLoop($, was.repoRoot, `the judge of the last Stop gave no answer (${clip(why, 120)}); if nothing is left to do, end the turn and it is judged again`)
}

async function loopUnmet<R extends { block?: string }>($: EngineInterface, rec: LoopRecord, goal: Goal, below: R, reason: string): Promise<R> {
  const counted = await countUnmet($, reason)
  await appendLog($, rec.repoRoot, { event: 'unmet', goal: goal.condition, reason: clip(reason, 300), checks: counted.checks })
  if (counted.checks >= MAX_CHECKS) {
    await finishGoal($, rec, { mark: '!', note: `blocked ${isoNow()}: unmet after ${counted.checks} checks: ${clip(reason, 200)}`, event: 'blocked', reason: reason })
    return below
  }
  if (counted.unmetThisTurn >= MAX_UNMET_PER_TURN) return loopStuck($, rec, goal, below, 'goal checks kept finding it unmet this turn')
  return { ...below, block: blockText(reason, { ...goal, checks: counted.checks }) }
}

// Stuck: retry with a change of approach after a pause, then give up on the
// goal and move on. The stop itself is allowed either way.
export async function loopStuck<R>($: EngineInterface, rec: LoopRecord, goal: Goal, below: R, because: string): Promise<R> {
  if (rec.retries >= LOOP_MAX_RETRIES || rec.current === undefined) {
    const last = goal.lastReason ?? because
    await finishGoal($, rec, { mark: '!', note: `blocked ${isoNow()}: ${clip(last, 200)}`, event: 'blocked', reason: last })
    return below
  }
  const retries = rec.retries + 1
  await writeLoop($, { ...rec, retries })
  await update($, goalAtom, g => (g === null ? null : resetTurn(g)))
  await appendLog($, rec.repoRoot, { event: 'retry', goal: goal.condition, reason: because, retries })
  watch.retryUntil = (await $.clock.now()) + LOOP_RETRY_DELAY_MS + 5_000
  // The cause goes first: the retry prompt names what stopped this turn, which the model's own
  // last reasons may not (a check that could not run is not an unmet check).
  const stuck = (await read($, goalAtom))?.recentReasons ?? []
  const reasons = [because, ...stuck.filter(reason => reason !== because)]
  submitLater($, rec.repoRoot, retryText(rec.current, rec.seq, retries, reasons), LOOP_RETRY_DELAY_MS)
  return below
}

// Gives up on the current goal from outside a Stop (the watchdog woke an idle
// session too often): blocked, and the driver moves on.
export async function blockCurrent($: EngineInterface, root: string, why: string): Promise<void> {
  const rec = await readLoop($, root)
  if (rec?.current === undefined) return
  await finishGoal($, rec, { mark: '!', note: `blocked ${isoNow()}: ${clip(why, 200)}`, event: 'blocked', reason: why })
}

// Marks the queue line and logs; the driver reads the event and ships, holds
// or starts the next goal. The worktree and branch stay.
type Outcome = { mark: 'x' | '!'; note: string; event: LogEvent; reason: string; extra?: Record<string, unknown> }

async function finishGoal($: EngineInterface, rec: LoopRecord, { mark, note, event, reason, extra }: Outcome): Promise<void> {
  const current = rec.current
  if (current === undefined) return
  // A pause armed for this milestone is not the next one's.
  watch.retryUntil = 0
  await markQueue($, rec.repoRoot, current.condition, mark, note)
  await appendLog($, rec.repoRoot, { event, goal: current.condition, reason: clip(reason, 300), branch: current.branch, ...(extra ?? {}) })
  $.ui.toast(`auto-claude: milestone ${mark === 'x' ? 'met' : event}: ${clip(current.condition, 80)}`)
  await update($, goalAtom, () => null)
  await update($, viewAtom, () => null)
  await writeLoop($, { ...rec, current: undefined, retries: 0, wakes: 0, untaken: 0, wakeAt: undefined })
  onFinish?.()
}

// wait_until applied: the line goes back to the queue, waiting on its
// command, and restarts from the branch built so far once that passes. The
// session is free for other lines meanwhile.
async function finishWait($: EngineInterface, rec: LoopRecord, wait: NonNullable<Goal['waitPending']>): Promise<void> {
  const current = rec.current
  if (current === undefined) return
  const text = await readText($, queuePath(rec.repoRoot))
  if (text !== undefined) {
    await $.fs.write(queuePath(rec.repoRoot), requeueItem(text, current.condition, wait, current.branch, `waiting since ${isoNow()}: ${wait.reason}`)).catch(() => undefined)
  }
  await appendLog($, rec.repoRoot, { event: 'waiting', goal: current.condition, reason: clip(wait.reason, 300), branch: current.branch, after: wait.after })
  $.ui.toast(`auto-claude: milestone waits on \`${clip(wait.after, 60)}\`: ${clip(current.condition, 60)}`)
  await update($, goalAtom, () => null)
  await update($, viewAtom, () => null)
  await writeLoop($, { ...rec, current: undefined, retries: 0, wakes: 0, untaken: 0, wakeAt: undefined })
  onFinish?.()
}

type WaitInput = { until: string; alive: string; within: string; progress: string; every: string; reason: string }

function waitInput(input: Record<string, unknown>): WaitInput {
  const text = (k: string) => (typeof input[k] === 'string' ? (input[k] as string).trim() : '')
  return { until: text('until'), alive: text('alive'), within: text('within'), progress: text('progress'), every: text('every'), reason: text('reason') }
}

function badWait(w: WaitInput): string | undefined {
  if (w.until === '') return 'until is required: a shell command that exits 0 once what you wait for is done (e.g. grep -q "DONE" ~/data/x/cache.log).'
  if (w.reason === '') return 'reason is required.'
  const refs = worktreeRefs(`${w.until} ${w.alive} ${w.progress}`)
  if (refs.length > 0) return `${refs[0]} will not be there when this is polled: ${WORKTREE_WAIT_HINT}.`
  if (hostLoadWait(`${w.until} ${w.alive}`)) return `A wait on the host's load or uptime may never pass: ${HOST_LOAD_HINT}.`
  if (w.within !== '' && parseDuration(w.within) === undefined) return `within must be a duration like 90m, 12h or 2d, not "${w.within}".`
  if (w.every !== '' && parseDuration(w.every) === undefined) return `every must be a duration like 30m, 1h or 2h, not "${w.every}".`
  if (w.every !== '' && w.progress === '') return 'every says how often progress is reported: give progress too, or leave every out.'
  return undefined
}

const waitOf = (w: WaitInput) => ({ after: w.until, ...(w.alive !== '' ? { alive: w.alive } : {}), ...(w.within !== '' ? { within: w.within } : {}), ...(w.progress !== '' ? { progress: w.progress } : {}), ...(w.every !== '' ? { every: w.every } : {}) })

async function passesNow($: EngineInterface, until: string, root: string): Promise<boolean> {
  const probe = await run($, ['bash', '-lc', until], root, WAIT_PROBE_MS).catch(error => ({ exitCode: -1, stdout: '', stderr: String(error) }))
  return probe.exitCode === 0
}

function waitNotes(w: WaitInput): string {
  return `${w.alive !== '' ? ' If the alive command fails, you are asked to look.' : ''}${w.progress !== '' ? ` Progress is reported to the person now and every ${w.every !== '' ? w.every : '1h'}; if it stops moving or exits 2, you are asked to look.` : ' No progress was given, so the person hears nothing until it is over: for a long job, call again with progress.'}`
}

const listWaiting = (items: readonly QueueItem[]) => items.map(i => `\n- "${clip(i.condition, 120)}" :: after: ${clip(i.after ?? '', 120)}`).join('')

// wait_until: the milestone needs something with its own clock (a training
// run, a cache build, a file another milestone lands). Recorded only; the next
// Stop puts the line back to wait, so the driver, not the model, watches it.
export async function waitCall($: EngineInterface, input: Record<string, unknown>, runRoot?: string): Promise<{ deny: string } | { result: string }> {
  const w = waitInput(input)
  const goal = await read($, goalAtom)
  const view = await read($, viewAtom)
  // A turn that opened before the milestone being built started is not the ask turn:
  // the driver's kickoff reached it after its own prompt did, the notice waiting in the
  // queue having opened the turn (ArtifactNet, 2026-12-27T08:13Z: the notice about #620's
  // wait opened the turn, #625 started in it, and #625's two waits were re-pointed onto
  // #620's line, each replacing its own after, so the reading would have started before
  // any training). Such a turn is building the milestone, and its wait is the
  // milestone's. Only a turn that opened after the milestone started, the one the driver
  // opens to ask about a waiting line, re-points.
  const askTurn = goal === null || view === null || (watch.turnSince !== undefined && watch.turnSince >= goal.setAt)
  if (turnMilestone === undefined && turnAsks.length > 0 && runRoot !== undefined && askTurn) return repointWait($, runRoot, w)
  if (goal === null || view === null) {
    const waiting = runRoot === undefined ? [] : parseQueue((await readText($, queuePath(runRoot))) ?? '').filter(i => i.mark === ' ' && i.after !== undefined)
    const fix = waiting.length === 0 ? '' : ` To point a waiting line at a relaunched job, edit its \`:: after:\` (and \`:: alive:\`, \`:: progress:\`) in .claude/goals.md; the driver polls the new commands. Waiting now:${listWaiting(waiting)}`
    return { deny: `${WAIT_TOOL_ID} is only for milestones of a running auto-claude loop, and for the turn auto-claude opens to ask about a waiting line.${fix}` }
  }
  const staleWait = staleTurn(await readLoop($, view.repoRoot))
  if (staleWait !== undefined) return { deny: `${staleWait} Nothing was recorded: end this turn, and its Stop hands you the current milestone's kickoff.` }
  const bad = badWait(w)
  if (bad !== undefined) return { deny: bad }
  if (await passesNow($, w.until, view.repoRoot)) return { deny: `\`${w.until}\` already exits 0: what it waits for is done. Keep working on the milestone.` }
  const status = await run($, ['git', '-C', view.worktree, 'status', '--porcelain'], view.worktree, 60_000).catch(() => undefined)
  const dirty = status === undefined ? [] : uncommitted(status.stdout)
  if (dirty.length > 0) return { deny: `Commit your work first: the milestone restarts from ${view.branch} once the wait is over.\n${clip(dirty.join('\n'), 400)}` }
  await update($, goalAtom, g => (g === null ? null : { ...g, waitPending: { ...waitOf(w), reason: w.reason } }))
  return { result: `Wait recorded. End the turn now. auto-claude polls \`${clip(w.until, 120)}\` every few minutes and restarts this milestone from ${view.branch} when it exits 0; other milestones go on meanwhile.${waitNotes(w)}` }
}

async function repointWait($: EngineInterface, root: string, w: WaitInput): Promise<{ deny: string } | { result: string }> {
  const bad = badWait(w)
  if (bad !== undefined) return { deny: bad }
  const text = (await readText($, queuePath(root))) ?? ''
  const waiting = parseQueue(text).filter(i => i.mark === ' ' && i.after !== undefined)
  const asked = askedLines(waiting)
  if (asked.length === 0) return { deny: `The line this turn asked about no longer waits in .claude/goals.md (it started, finished or was held), so nothing was re-pointed.${waiting.length > 0 ? ` Waiting now:${listWaiting(waiting)}` : ''}` }
  if (asked.length > 1) return { deny: `This turn asked about ${asked.length} waiting lines, so ${WAIT_TOOL_ID} cannot tell which to re-point: edit the \`:: after:\` (and \`:: alive:\`, \`:: progress:\`) of the one whose job you relaunched in .claude/goals.md.${listWaiting(asked)}` }
  const item = asked[0]!
  if ((await readLoop($, root))?.current?.condition === item.condition) return { deny: `"${clip(item.condition, 120)}" is being built now: its wait is over, so nothing was re-pointed.` }
  const dirty = item.base === undefined ? [] : await uncommittedIn($, root, item.base)
  if (dirty.length > 0) return { deny: `Commit your work first: the line restarts from ${item.base} in a new worktree, so what is not committed in ${branchWorktree(root, item.base!)} is left behind.\n${clip(dirty.join('\n'), 400)}` }
  const done = await passesNow($, w.until, root)
  await $.fs.write(queuePath(root), requeueItem(text, item.condition, waitOf(w), item.base, `waiting since ${isoNow()}: ${w.reason}`))
  await appendLog($, root, { event: 'repointed', goal: item.condition, reason: clip(w.reason, 300), after: w.until, ...(item.base !== undefined ? { base: item.base } : {}) })
  $.ui.toast(`auto-claude: wait re-pointed to \`${clip(w.until, 60)}\`: ${clip(item.condition, 60)}`)
  const from = item.base ?? 'the run\'s base'
  const when = done ? `\`${clip(w.until, 120)}\` exits 0 already, so it starts from ${from} at the next poll.` : `It now waits on \`${clip(w.until, 120)}\`, polled every few minutes from the repository root, and starts again from ${from} when it exits 0.${waitNotes(w)}`
  return { result: `Wait recorded for "${clip(item.condition, 120)}". ${when} Note what you found under ## Decisions in .claude/auto-plan.md, then end the turn.` }
}

const branchWorktree = (root: string, branch: string) => `${root}/worktrees/${branch.replace(/^goal\//, 'goal-')}`

async function uncommittedIn($: EngineInterface, root: string, branch: string): Promise<string[]> {
  if (!branch.startsWith('goal/')) return []
  const wt = branchWorktree(root, branch)
  if ((await run($, ['test', '-d', wt], root, 15_000)).exitCode !== 0) return []
  const status = await run($, ['git', '-C', wt, 'status', '--porcelain'], wt, 60_000).catch(() => undefined)
  return status === undefined || status.exitCode !== 0 ? [] : uncommitted(status.stdout)
}

// defer_goal: recorded only; the next Stop marks the goal and moves on, so a
// new goal is never judged against this turn's transcript.
export async function deferCall($: EngineInterface, reasonRaw: unknown, categoryRaw?: unknown): Promise<{ deny: string } | { result: string }> {
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : ''
  const goal = await read($, goalAtom)
  const view = await read($, viewAtom)
  if (goal === null || view === null) return { deny: `${DEFER_TOOL_ID} is only for milestones of a running auto-claude loop.` }
  const staleDefer = staleTurn(await readLoop($, view.repoRoot))
  if (staleDefer !== undefined) return { deny: `${staleDefer} Nothing was deferred: end this turn, and its Stop hands you the current milestone's kickoff.` }
  if (goal.checks < deferAfter) {
    return { deny: `Too early to defer: only ${goal.checks} failed check(s). Keep working; defer only an external blocker after ${deferAfter} failed checks.` }
  }
  if (reason === '') return { deny: 'reason is required.' }
  if (!(DEFER_CATEGORIES as readonly unknown[]).includes(categoryRaw)) return { deny: `category is required: one of ${DEFER_CATEGORIES.join(', ')}.` }
  const category = categoryRaw as DeferCategory
  await update($, goalAtom, g => (g === null ? null : { ...g, deferPending: reason, deferCategory: category }))
  return { result: 'Deferral recorded. Stop now; the loop marks this milestone blocked and moves to the next one.' }
}

// Refusals while a run is on in this session (`runOn`) and while a goal runs
// in it (`view`). The person cannot answer, a plan-mode turn would hold the
// run, and a session goal of Claude Code's own (/goal) would block the loop's
// stops (measured in de-artifact: the run idled to its 24 h cap).
// A run never rests inside a turn either: auto-claude watches CI, merges and
// deploys itself, and wakes the session when it has work for it.
const WAIT_TOOLS: ReadonlySet<string> = new Set(['CronCreate', 'ScheduleWakeup', 'Monitor'])
const WAIT_REFUSAL = `auto-claude run: do not wait or schedule a wake-up inside a turn. auto-claude watches CI, merges and deploys by itself. To wait on a training run, a cache build or another job, call ${WAIT_TOOL_ID} with a shell command that exits 0 once it is done, then end the turn: the driver polls it and prompts this session again. To keep the person posted on a long job, give ${WAIT_TOOL_ID} a progress command: auto-claude reports it every hour with no wake-up of yours. Otherwise keep working on the milestone, or end the turn if it is done (sleeps under ${WAIT_MAX_S} s are fine).`

// `checkIn`: the person opened a check-in (check.ts), so the main thread may ask them.
export function guardRefusal(e: Record<string, unknown>, view: LoopView | null, runOn: boolean, checkIn = false): string | undefined {
  const tool = String(e.tool)
  const agent = e.agentId !== undefined
  if (agent && (runOn || view !== null)) {
    if (WAIT_TOOLS.has(tool) || (tool === 'Bash' && typeof e.command === 'string' && waitsLong(e.command))) return AGENT_PARKS
  }
  // A workflow agent's shell starts in the session's directory, which may be
  // the main checkout: its git writes must name the worktree.
  if (agent && view !== null && tool === 'Bash' && typeof e.command === 'string' && GIT_WRITE.test(stripProse(e.command)) && !e.command.includes(view.worktree)) {
    return `auto-claude milestone: a workflow agent runs git writes in the worktree only: cd ${view.worktree} && <command>, or git -C ${view.worktree} <command>. Committing is the main thread's job.`
  }
  if (runOn || view !== null) {
    if (tool === 'AskUserQuestion' && (!checkIn || agent)) return `auto-claude run: nobody can answer. Decide with a stated assumption (the recommended or safest option), or call ${DEFER_TOOL_ID} for an external blocker.`
    if (tool === 'EnterPlanMode') return 'auto-claude run: plan mode would hold the run; plan inline and keep working.'
    if (tool === 'ProposeGoal' || tool === 'mcp__goal-mode__set_goal') return 'auto-claude run: the loop sets each milestone as the goal itself; a session goal would block it.'
    if (WAIT_TOOLS.has(tool) || (tool === 'Bash' && typeof e.command === 'string' && waitsLong(e.command))) return WAIT_REFUSAL
    // Typed into the session's own terminal (tmux send-keys), the command would
    // reach the plugin as the person's own (composer origin) and pass its check.
    if (tool === 'Bash' && typeof e.command === 'string' && /auto-claude\s+approve\b/.test(e.command)) return 'auto-claude run: /auto-claude approve is the person\'s word alone; tell them the PR waits for it, and never send it yourself.'
  }
  if (view === null) return undefined
  if (tool === 'Bash' && typeof e.command === 'string') return checkBash(e.command, view)
  if ((tool === 'Edit' || tool === 'Write' || tool === 'MultiEdit') && typeof e.file_path === 'string') return checkPath(e.file_path, view)
  if (tool === 'NotebookEdit' && typeof e.notebook_path === 'string') return checkPath(e.notebook_path, view)
  return undefined
}

// Git commands that change a checkout or its history.
// The subcommand right after `git` and its global options, so `git diff -- add.py` is a read.
const GIT_WRITE = /\bgit(?:\s+(?:-[Cc]\s+\S+|--[\w-]+(?:=\S+)?))*\s+(commit|add|checkout|switch|merge|rebase|stash|restore|cherry-pick|am|apply|reset|rm|mv)\b/

// What a workflow agent is told when it would wait or park the milestone: that is the main thread's call.
export const AGENT_PARKS = `auto-claude run: a workflow agent does not wait or park the milestone. Finish with what you have and return what is still pending (the job, how to check it) to the main thread; it calls ${WAIT_TOOL_ID} or ${DEFER_TOOL_ID}.`

// Ultracode runs workflows: their agents must keep to the milestone's worktree.
export const WORKFLOW_RULE = "Workflows and subagents: use them when the milestone splits into parts that each need their own context (independent modules, a broad search, a long log); otherwise work directly. When you do, give every agent the milestone's worktree path and have it work there, with no isolation: 'worktree' (an agent's edits or git writes elsewhere are refused). Agents neither commit nor wait: you commit their work, and a job still running comes back to you for the wait tool. Ending the turn while a workflow runs is fine: the milestone is judged at the Stop of the turn its result opens."

export const loopPolicy = (): string => `# auto-claude milestone — ACTIVE
You are building one milestone of an unattended auto-claude run. Nobody is watching this session.
- Do not ask questions (AskUserQuestion is refused, except in a check-in the person opens: auto-claude tells you when) and do not enter plan mode. Decide with a stated assumption and record it in the commit message.
- A "CONFIDENCE HALT" becomes a call to ${DEFER_TOOL_ID} with the reason and its category. ${deferRule()} Otherwise keep working.
- Waiting on compute (a training run, a cache build, a job you launched, a file another milestone lands) is not a blocker: commit, call ${WAIT_TOOL_ID} with a shell command that exits 0 once it is done, an alive command that fails if the job died and, for a training run or anything over an hour, a progress command whose last line says how far it is (epoch, loss, ETA; exit 2 when it looks wrong), then end the turn. auto-claude reports that progress to the person; a cron, Monitor or scheduled wake-up is not how a run reports. Never defer for it.
- Work only inside the milestone's worktree; commit after each meaningful step. Push only your goal/* branch, never main or with force. auto-claude pushes, merges and deploys for you.
- Never wait inside a turn (no long sleep, CI watch, Monitor, cron or scheduled wake-up); ${WAIT_TOOL_ID} is how a milestone waits. While an earlier milestone's CI runs you are already building the next one; when this one is done, end the turn and the next prompt comes by itself.
- ${WORKFLOW_RULE}
${PRINCIPLES()}`

// Engineering rules for the builder, from pstack's principles (MIT, Lauren Tan):
// prove it works, fix root causes, subtract before you add, and no comments.
const PRINCIPLES = (): string =>
  [
    '- Prove it works: run the real thing the milestone delivers (the command, the endpoint, the build) and leave its output in the transcript. A passing proxy is not the proof.',
    '- Fix the root cause: reproduce a failure and find why before changing code. Never add a guard, retry or catch that only hides the symptom.',
    '- Subtract before you add: delete what your change makes dead or superseded instead of building beside it.',
    "- The check is the floor, not the target. Once it passes, ask what would make this milestone's outcome clearly better toward the run's Goal (correct in the general case, not only the checked one; failure modes closed; measured, not assumed), do it on this branch with proof, then ask again of the improved result, and stop for good only when the rise has reached its ceiling. Each rung, those you take and the next one you leave, names a case that stands for its class and the reading a command printed on it. A rise you attempted and left at the same reading is one attempt, and you stop only after two attempts in a row, each a different approach, each naming its command and reading in the commit. Stop climbing sooner only where the next rise belongs to another milestone, is a feature the Goal never asked for, or cannot be proven by a run. Before you end the turn, write the next rung you did not take into the last commit message (`Next rung: ...`), amending the last commit or adding one if the code was committed before you named it: the plan review reads commits, so a rung only in your final message never reaches it. Earn that line in this order, each step its own command, before the commit that carries it: (1) have a command that runs many inputs of the class you would handle next, not one call, and prints how many pass (k/N), writing its file in the worktree if there is none; (2) run it and read the count; (3) commit that file with the work, the message ending in `Next rung:`, the command you ran in backticks, the count from its own last line, and what the inputs it fails have in common, as in `Next rung: \`python3 tests/edge_cases.py\` printed 41/48: the 7 it fails are dates before 1970`. Pass the message through a quoted heredoc (`git commit -F - <<'EOF'`) so the shell keeps its backticks. A rung that only says what to do next, or shows one input's result, is not one, and a count no command printed in this turn, or a file you did not write and run, is worse than none. Where no command can show the next rise, write the line all the same and say why: a turn that ends with no `Next rung:` line hides the climb from the review.",
    `- Write no comment that narrates the code, draws a banner or defends a workaround, and add no lint, type or coverage suppression to get past a check.${commentPassOn ? ' Before the milestone is judged, the loop asks once for a pass over the comments and suppressions this branch added.' : ''}`,
  ].join('\n')

export const FLOOR_LINE = 'Passing is the floor: once the milestone is met, keep raising its outcome toward the Goal until the next rise leaves this milestone, has no proof, or two attempts in a row, each a different approach, each naming its command and reading, leave that reading where it was. Before the turn ends, put that next rung in your last commit message (`Next rung: ...`, with the command you ran and the count it printed, and never left out), amending the last commit if the code was committed first.'

export function kickoffText(current: LoopCurrent, seq: number, pace?: Pace, advisor = advisorEnabled()): string {
  return [
    `[auto-claude loop] Milestone #${seq}: ${current.condition}`,
    current.check
      ? `Check (the loop runs it in the worktree at every stop; it must exit 0): ${current.check}`
      : 'No check command: an independent evaluator judges the milestone from the transcript, so leave real evidence.',
    FLOOR_LINE,
    `Work in the git worktree ${current.worktree} (branch ${current.branch}); cd there first. Edits elsewhere in the repository are refused, so the merge stays one reviewable branch.`,
    paceLine(pace),
    'Commit after each meaningful step: the milestone is not accepted with uncommitted changes.',
    `You may push only this branch (git push -u origin ${current.branch}); never main/master, never with force. auto-claude opens the PR, merges and deploys once the milestone is met.`,
    `Nobody is watching: do not ask questions. Decide with a stated assumption and record it in the commit message. ${deferRule()}`,
    `If it needs a job to finish first (training, a cache build), launch or check the job, commit, and call ${WAIT_TOOL_ID} with a shell command that exits 0 once it is done (and a progress command for a long job: the person is told how far it is every hour); auto-claude polls it and resumes this milestone.`,
    ...(advisor ? [ADVISOR_RULE] : []),
    WORKFLOW_RULE.replace("the milestone's worktree path", `the worktree path ${current.worktree}`),
  ].join('\n')
}

export function retryText(current: LoopCurrent, seq: number, retries: number, reasons: readonly string[], advisor = advisorEnabled()): string {
  // A check cut off at its time limit refutes nothing. vega-router #33 (2026-12-24) was
  // aborted at its limit under load and the old text told the model its premise had been refuted.
  const aborted = reasons.some(reason => reason.includes('the check could not run'))
  return [
    `[auto-claude loop] Retry ${retries}/${LOOP_MAX_RETRIES} for milestone #${seq}: ${current.condition}`,
    'The last checks found it unmet:',
    ...reasons.map(reason => `- ${clip(reason, 400)}`),
    aborted
      ? `The check did not fail: it could not finish within ${CHECK_MS / 60_000} min on this host (see above), and the engine refuses a longer run. Make it fit that time instead of changing what it proves: run the parts one after another where they share a setup, drop what this milestone does not need to prove, or take the suite's slowest case down to the reading it gives. A check that timed out does not refute a premise.`
      : 'The checks keep refuting what your attempts so far assumed. Test that shared premise first, then take a materially different approach; do not retry a variant of the last one.',
    `Pick one that clears the milestone with margin, not one that only scrapes past the check (a subagent may investigate). Continue in ${current.worktree} on ${current.branch}.`,
    ...(advisor ? [ADVISOR_RULE] : []),
  ].join('\n')
}

async function readText($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    return await $.fs.read(path)
  } catch {
    return undefined
  }
}

async function markQueue($: EngineInterface, root: string, condition: string, mark: 'x' | '!', note: string): Promise<void> {
  const text = await readText($, queuePath(root))
  // The queue file vanished: the log still records the outcome.
  if (text !== undefined) await $.fs.write(queuePath(root), markItem(text, condition, mark, note)).catch(() => undefined)
}

async function readDenyFile($: EngineInterface, root: string): Promise<string[]> {
  return ((await readText($, denyPath(root))) ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
}

// Appends run one after another: each reads and rewrites the whole file, so
// two at once in this process (the Stop hook's and the driver tick's) lost
// one of the lines (measured in 1.11.0's tests: the loop's met line).
export function serial(): <T>(job: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job, job)
    chain = next.catch(() => undefined)
    return next
  }
}

const logQueue = serial()

export function appendLog($: EngineInterface, root: string, entry: Record<string, unknown>): Promise<void> {
  const line = JSON.stringify({ ts: isoNow(), ...entry })
  return logQueue(async () => {
    try {
      const text = (await readText($, logPath(root))) ?? ''
      const lines = text.split('\n').filter(l => l !== '')
      lines.push(line)
      await $.fs.write(logPath(root), `${lines.slice(-LOG_MAX_LINES).join('\n')}\n`)
    } catch {
      // Logging never stops the loop.
    }
  })
}

function newGoal(condition: string, check: string | undefined, setAt: number): Goal {
  return { condition, check, setAt, checks: 0, unmetThisTurn: 0, parseFailures: 0, recentReasons: [] }
}

function resetTurn(goal: Goal): Goal {
  return { ...goal, unmetThisTurn: 0, parseFailures: 0 }
}

async function countUnmet($: EngineInterface, reason: string): Promise<{ checks: number; unmetThisTurn: number }> {
  const goal = await update($, goalAtom, g =>
    g === null ? null : { ...g, unjudged: 0, checks: g.checks + 1, unmetThisTurn: g.unmetThisTurn + 1, lastReason: reason, recentReasons: [...g.recentReasons, reason].slice(-3) },
  )
  return { checks: goal?.checks ?? 0, unmetThisTurn: goal?.unmetThisTurn ?? 0 }
}

function blockText(reason: string, goal: Goal): string {
  return clip(
    `Milestone not met (failed check ${goal.checks} of ${MAX_CHECKS}; at ${MAX_CHECKS} the milestone is held): ${reason}\nKeep working toward it: ${goal.condition}${goal.check ? `\nCheck (the loop runs it at your next stop): ${goal.check}` : '\nNo check command judges this milestone: leave the real output that shows it is met in the transcript.'}`,
    BLOCK_CHARS,
  )
}

function isoNow(): string {
  return new Date().toISOString().replace(/\.\d+Z$/, 'Z')
}
