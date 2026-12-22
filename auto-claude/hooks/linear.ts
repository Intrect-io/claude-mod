import type { EngineInterface } from 'claude-code'

import type { LinearSync } from '../types'
import { APP_COMMENT_PREFIXES } from './agent'

// Linear sync (2026-11-13: runs kept missing issue updates). The driver, not
// the model, reads the repository's Linear project on a timer and writes back:
// - a planning prompt lists the project's open issues; a milestone that
//   resolves one starts with its ID: `- [ ] [AX-12] <end state> :: check: ...`;
// - every SYNC_MS the open issues and their newest comments are read; an issue
//   that is new or changed since the run last covered it, and has no milestone
//   pending, gets one appended to the queue (the driver's line has no check:
//   the evaluator judges it);
// - a milestone that starts moves its issues to started; one that merges moves
//   them to completed with an evidence comment, unless comments came in while it
//   was built (then a follow-up line is queued instead); a held or blocked one
//   gets a comment only.
// Only a repository mapped to a project in ~/.claude/linear.json (projectId or
// projectName under repo_mapping.<folder name>) syncs: a team alone is shared
// by many repositories. Comments the driver writes start with MARK, so its own
// writes never count as changes. Comments do not move an issue's updatedAt
// (measured 2026-11-13), so they are read on their own.

export const LINEAR_SERVER = 'linear-server'
export const SYNC_MS = 10 * 60_000
export const MARK = '[auto-claude]'
// Issues whose comments are read on each sync, newest first (plus every issue the run tracks).
export const COMMENT_SCAN = 25
// Lines appended per sync at most; the rest come on the next one.
export const MAX_APPENDS = 5
// Follow-up lines per issue at most: comments that keep coming (a model that
// comments on its own issue) must not grow the queue forever.
export const MAX_FOLLOW_UPS = 2

const ID = /^\s*((?:\[[A-Z][A-Z0-9]{1,5}-\d+\]\s*)+)/
const DONE_TYPES = new Set(['completed', 'canceled', 'cancelled', 'duplicate'])

export type LinearIssue = { id: string; title: string; updatedAt: string; statusType?: string; status?: string }
export type LinearComment = { body: string; createdAt: string }

// Issue IDs a queue condition names at its start: "[AX-1][AX-2] ...".
export function lineIssues(condition: string): string[] {
  const m = condition.match(ID)
  return m === null ? [] : [...m[1]!.matchAll(/\[([A-Z][A-Z0-9]{1,5}-\d+)\]/g)].map(x => x[1]!)
}

export function isOpen(issue: Pick<LinearIssue, 'statusType'>): boolean {
  return !DONE_TYPES.has((issue.statusType ?? '').toLowerCase())
}

// A comment auto-claude or Linear wrote, never a person: the driver's own
// (marked), the app's agent activities and Linear's session root comment
// (1.19.1). Counting those as changes queued a follow-up after every deferral,
// which posts them (AGT-4926, 2026-11-22: three deferrals for nothing).
export function isOwnComment(body: string): boolean {
  const text = body.trimStart()
  return text.startsWith(MARK) || APP_COMMENT_PREFIXES.some(p => text.startsWith(p))
}

// The latest change on an issue: its own update, or the newest comment a
// person wrote (auto-claude's and Linear's own do not count).
export function stampOf(issue: Pick<LinearIssue, 'updatedAt'>, comments: readonly LinearComment[]): string {
  let stamp = issue.updatedAt
  for (const c of comments) if (!isOwnComment(c.body) && c.createdAt > stamp) stamp = c.createdAt
  return stamp
}

// What one sync does with the open issues: lines to append and the stamps the
// run now covers. `pending`: IDs with a queue line not yet started (it reads
// the issue when it starts, so it covers any change); `active`: IDs being
// built or shipped (their changes are looked at when they merge).
export function planSync(
  issues: readonly LinearIssue[],
  comments: Readonly<Record<string, readonly LinearComment[]>>,
  seen: Readonly<Record<string, string>>,
  pending: ReadonlySet<string>,
  active: ReadonlySet<string>,
  followUps: Readonly<Record<string, number>> = {},
): { append: LinearIssue[]; seen: Record<string, string> } {
  const next: Record<string, string> = { ...seen }
  const append: LinearIssue[] = []
  for (const issue of issues) {
    if (!isOpen(issue)) continue
    const stamp = stampOf(issue, comments[issue.id] ?? [])
    const covered = seen[issue.id]
    if (covered !== undefined && stamp <= covered) continue
    if (active.has(issue.id)) continue
    if (pending.has(issue.id)) {
      next[issue.id] = stamp
      continue
    }
    if (append.length >= MAX_APPENDS) continue
    if (covered !== undefined && (followUps[issue.id] ?? 0) >= MAX_FOLLOW_UPS) {
      next[issue.id] = stamp
      continue
    }
    append.push(issue)
    next[issue.id] = stamp
  }
  return { append, seen: next }
}

// A queue line that stays one line and parses back to the same condition.
function clean(text: string, max: number): string {
  return text.replace(/<!--|-->/g, ' ').replace(/::/g, ':').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function issueLine(issue: Pick<LinearIssue, 'id' | 'title'>, followUp: boolean, since?: string): string {
  const what = followUp
    ? `the comments and changes on ${issue.id} since ${since ?? 'its last milestone'} are handled on this branch`
    : `what Linear ${issue.id} asks is resolved on this branch`
  return `- [ ] [${issue.id}] ${clean(issue.title, 90)}: ${what} (read it first: the issue and its comments in Linear; never change its state or comment on it: auto-claude does)`
}

// The open issues for the planning prompt.
export function issueBrief(issues: readonly LinearIssue[], project: string): string {
  const open = issues.filter(isOpen)
  if (open.length === 0) return `Linear project "${project}" has no open issue now; auto-claude still checks it every ${SYNC_MS / 60_000} min while the run goes.`
  return [
    `Linear project "${project}" has ${open.length} open issue(s) (auto-claude reads it every ${SYNC_MS / 60_000} min and queues what changes):`,
    ...open.slice(0, 60).map(i => `- ${i.id} [${i.status ?? i.statusType ?? '?'}] ${clean(i.title, 100)}`),
    'Read the ones that bear on the goal (the issue and its comments). Each milestone that resolves issues starts with their IDs: `- [ ] [AX-12] <end state> :: check: <command>`. auto-claude moves them to started and, once merged, to Done with an evidence comment: never change their state or comment on them yourself. An open issue you leave out gets one line under ## Decisions saying why.',
  ].join('\n')
}

// ~/.claude/linear.json's project for this repository, by its folder name.
export async function projectOf($: EngineInterface, root: string): Promise<string | undefined> {
  const home = (await $.env.get('HOME').catch(() => undefined))?.replace(/\/$/, '')
  if (home === undefined) return undefined
  try {
    const mapping = (JSON.parse(await $.fs.read(`${home}/.claude/linear.json`)) as { repo_mapping?: Record<string, { projectId?: unknown; projectName?: unknown }> }).repo_mapping
    const entry = mapping?.[root.split('/').pop() ?? '']
    const project = entry?.projectId ?? entry?.projectName
    return typeof project === 'string' && project !== '' ? project : undefined
  } catch {
    return undefined
  }
}

async function call($: EngineInterface, tool: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await $.mcp.call(LINEAR_SERVER, tool, args)
  const text = res.content.map(block => ('text' in block && typeof block.text === 'string' ? block.text : '')).join('')
  if (res.isError) throw new Error(`${tool}: ${text.slice(0, 200)}`)
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

// Open state types, asked one by one: a single list sorted by updatedAt fills
// up with recently closed issues and cuts old open ones off (measured
// 2026-11-13). New issues land in backlog by default, so backlog counts.
export const OPEN_TYPES = ['triage', 'backlog', 'unstarted', 'started'] as const

// Linear replaced its MCP tools on 2026-12-22 (save_issue became UpdateIssue, with UUIDs and
// objects). Which set answers depends on the connection, so a read tries the set that answered
// last and then the other; a write uses the set its own read just found, and is never sent twice.
type Api = 'classic' | 'current'
let answered: Api = 'classic'

async function either<T>(reads: Record<Api, () => Promise<T>>): Promise<T> {
  const first = answered
  const second: Api = first === 'classic' ? 'current' : 'classic'
  try {
    return await reads[first]()
  } catch (error) {
    const got = await reads[second]().catch(() => {
      throw error
    })
    answered = second
    return got
  }
}

function issueOf(raw: unknown, statusType?: string): LinearIssue | undefined {
  const i = (raw ?? {}) as Record<string, unknown>
  const id = typeof i.identifier === 'string' ? i.identifier : i.id
  if (typeof id !== 'string' || typeof i.updatedAt !== 'string') return undefined
  return {
    id,
    title: String(i.title ?? ''),
    updatedAt: i.updatedAt,
    statusType: typeof i.statusType === 'string' ? i.statusType : statusType,
    status: typeof i.status === 'string' ? i.status : undefined,
  }
}

const FIELDS = { identifier: true, title: true, updatedAt: true, status: true, statusType: true }

export async function listOpen($: EngineInterface, project: string): Promise<LinearIssue[]> {
  const all: LinearIssue[] = []
  const add = (issues: unknown[] | undefined, state: string) => {
    for (const raw of issues ?? []) {
      const issue = issueOf(raw, state)
      if (issue !== undefined && !all.some(x => x.id === issue.id)) all.push(issue)
    }
  }
  for (const state of OPEN_TYPES) {
    const got = await either<{ issues?: unknown[] }>({
      classic: async () => (await call($, 'list_issues', { project, state, limit: 100, orderBy: 'updatedAt', fields: ['id', 'title', 'updatedAt', 'status', 'statusType'] })) as { issues?: unknown[] },
      // At most 50 a page; `project` must be a UUID (projectId in linear.json).
      current: async () => {
        const issues: unknown[] = []
        for (let skip = 0; skip < 100; skip += 50) {
          const page = (await call($, 'ListIssues', {
            view: { type: 'Project', projectId: project },
            filter: { statusType: { $is: [state] } },
            orderBy: 'updatedAt',
            limit: 50,
            skip,
            select: FIELDS,
          })) as { issues?: unknown[] }
          if (!Array.isArray(page.issues)) throw new Error('ListIssues: no issues in the answer')
          issues.push(...page.issues)
          if (page.issues.length < 50) break
        }
        return { issues }
      },
    })
    add(got.issues, state)
  }
  // Newest change first, so the comment scan reads the live ones.
  return all.filter(isOpen).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
}

async function retrieve($: EngineInterface, id: string, select: Record<string, unknown>): Promise<Record<string, unknown>> {
  const got = (await call($, 'RetrieveEntities', { entities: [{ type: 'Issue', id }], selectByType: { Issue: select } })) as { entities?: unknown[] }
  const entity = got.entities?.[0]
  // An answer of another shape must not pass for a read: the other set's error is the real one.
  if (typeof entity !== 'object' || entity === null) throw new Error(`RetrieveEntities: no issue ${id}`)
  return entity as Record<string, unknown>
}

const COMMENT_PAGE = 10

export async function listComments($: EngineInterface, id: string): Promise<LinearComment[]> {
  const got = await either<unknown[]>({
    classic: async () => ((await call($, 'list_comments', { issueId: id, limit: COMMENT_PAGE, orderBy: 'createdAt' })) as { comments?: unknown[] }).comments ?? [],
    // Comments come oldest first, so the newest page is read from the end.
    current: async () => {
      type Page = { page?: { totalCount?: number }; items?: unknown[] }
      const read = async (offset: number) =>
        ((await retrieve($, id, { comments: { offset, limit: COMMENT_PAGE, select: { body: true, createdAt: true } } })).comments ?? {}) as Page
      const head = await read(0)
      const total = head.page?.totalCount ?? 0
      return (total > COMMENT_PAGE ? await read(total - COMMENT_PAGE) : head).items ?? []
    },
  })
  return got.flatMap(raw => {
    const c = raw as Record<string, unknown>
    return typeof c.body === 'string' && typeof c.createdAt === 'string' ? [{ body: c.body, createdAt: c.createdAt }] : []
  })
}

export async function getIssue($: EngineInterface, id: string): Promise<LinearIssue | undefined> {
  return issueOf(
    await either<unknown>({
      classic: () => call($, 'get_issue', { id, fields: ['id', 'title', 'updatedAt', 'status', 'statusType'] }),
      current: () => retrieve($, id, FIELDS),
    }),
  )
}

// The issue's UUID on the current tools, which writes need; undefined where the classic set answers.
async function currentId($: EngineInterface, id: string): Promise<string | undefined> {
  return either<string | undefined>({
    classic: async () => {
      await call($, 'get_issue', { id, fields: ['id'] })
      return undefined
    },
    current: async () => {
      const uuid = (await retrieve($, id, { identifier: true })).id
      if (typeof uuid !== 'string') throw new Error(`RetrieveEntities: no issue ${id}`)
      return uuid
    },
  })
}

export async function setState($: EngineInterface, id: string, state: 'started' | 'completed'): Promise<void> {
  const uuid = await currentId($, id)
  if (uuid === undefined) await call($, 'save_issue', { id, state })
  else await call($, 'UpdateIssue', { issue: { id: uuid }, state: { type: state } })
}

export async function comment($: EngineInterface, id: string, body: string): Promise<void> {
  const uuid = await currentId($, id)
  const text = `${MARK} ${body}`
  if (uuid === undefined) await call($, 'save_comment', { issueId: id, body: text })
  else await call($, 'PostComment', { target: { type: 'Issue', id: uuid }, body: text })
}

// One sync: reads the open issues and the newest comments, returns the lines to
// append and the new record. Errors are kept on the record, never thrown.
export async function readChanges(
  $: EngineInterface,
  sync: LinearSync,
  pending: ReadonlySet<string>,
  active: ReadonlySet<string>,
  now: number,
  runIds: ReadonlySet<string> = new Set(),
): Promise<{ sync: LinearSync; lines: string[]; open?: Set<string> }> {
  try {
    const issues = await listOpen($, sync.project)
    // Comments are read for the most recently changed issues and every issue
    // this run has a line for; an older issue's new comment waits until the
    // issue itself changes (comments do not move updatedAt).
    const tracked = new Set([...pending, ...active, ...runIds])
    const scan = issues.filter((issue, at) => at < COMMENT_SCAN || tracked.has(issue.id))
    const comments: Record<string, LinearComment[]> = {}
    for (const issue of scan) comments[issue.id] = await listComments($, issue.id)
    const planned = planSync(issues, comments, sync.seen, pending, active, sync.followUps ?? {})
    const lines = planned.append.map(issue => issueLine(issue, sync.seen[issue.id] !== undefined, sync.seen[issue.id]))
    const followUps = { ...(sync.followUps ?? {}) }
    for (const issue of planned.append) if (sync.seen[issue.id] !== undefined) followUps[issue.id] = (followUps[issue.id] ?? 0) + 1
    return { sync: { ...sync, seen: planned.seen, followUps, syncedAt: now, error: undefined }, lines, open: new Set(issues.map(issue => issue.id)) }
  } catch (error) {
    return { sync: { ...sync, syncedAt: now, error: String(error).slice(0, 200) }, lines: [] }
  }
}

export function baselineSeen(issues: readonly Pick<LinearIssue, 'id' | 'updatedAt'>[], now: number): Record<string, string> {
  const at = new Date(now).toISOString()
  const seen: Record<string, string> = {}
  for (const issue of issues) seen[issue.id] = issue.updatedAt > at ? issue.updatedAt : at
  return seen
}

// The run starts covering every open issue as it is now: the planning prompt
// shows them, so only later changes are queued by the timer.
export async function baseline($: EngineInterface, project: string, now: number): Promise<{ sync: LinearSync; brief: string }> {
  try {
    const issues = await listOpen($, project)
    // Covered up to now: comments written before the run started are not
    // changes, whichever issues the later scans happen to read.
    const seen = baselineSeen(issues, now)
    return { sync: { project, seen, syncedAt: now }, brief: issueBrief(issues, project) }
  } catch (error) {
    const why = String(error).slice(0, 200)
    return { sync: { project, seen: {}, syncedAt: now, error: why }, brief: `Linear project "${project}" could not be read (${why}); auto-claude tries again every ${SYNC_MS / 60_000} min.` }
  }
}

// The stamp an issue has right after the driver wrote to it, so the driver's
// own write is never read as a change.
async function restamp($: EngineInterface, sync: LinearSync, id: string): Promise<LinearSync> {
  const issue = await getIssue($, id).catch(() => undefined)
  if (issue === undefined) return sync
  const prev = sync.seen[id]
  return { ...sync, seen: { ...sync.seen, [id]: prev !== undefined && prev > issue.updatedAt ? prev : issue.updatedAt } }
}

// A milestone naming issues started: they move to started.
export async function onStart($: EngineInterface, sync: LinearSync, ids: readonly string[]): Promise<LinearSync> {
  for (const id of ids) {
    try {
      const issue = await getIssue($, id)
      // Closed while the line waited (cancelled, done elsewhere): never reopened.
      if (issue === undefined || !isOpen(issue)) continue
      await setState($, id, 'started')
      sync = await restamp($, sync, id)
    } catch (error) {
      sync = { ...sync, error: `${id}: ${String(error).slice(0, 160)}` }
    }
  }
  return sync
}

// What the merge site knows beyond the line (1.17.4): how many other open lines (pending, being
// built or shipping) still name each issue, and which issues are the app's agent sessions, whose
// evidence goes through the app's response activity rather than a comment under the person's name.
export type MergeContext = { remaining?: Readonly<Record<string, number>>; agentOwned?: ReadonlySet<string> }

// A milestone naming issues merged: each moves to completed with the evidence,
// unless a person changed it while it was built; then a follow-up line is
// queued and the issue stays open. An issue other open lines still name stays
// as it is until the last of them lands.
export async function onMerged($: EngineInterface, sync: LinearSync, ids: readonly string[], evidence: string, ctx: MergeContext = {}): Promise<{ sync: LinearSync; lines: string[] }> {
  const lines: string[] = []
  for (const id of ids) {
    const owned = ctx.agentOwned?.has(id) === true
    const left = ctx.remaining?.[id] ?? 0
    try {
      const issue = await getIssue($, id)
      if (issue === undefined) continue
      if (!isOpen(issue)) {
        if (!owned) await comment($, id, `${evidence}. The issue was already ${issue.status ?? issue.statusType ?? 'closed'}, so its state is left as it is.`)
        continue
      }
      const stamp = stampOf(issue, await listComments($, id))
      if (left > 0) {
        // Not the last line: the state stays, and the last landing line checks for changes.
        sync = { ...sync, seen: { ...sync.seen, [id]: stamp } }
        if (!owned) {
          await comment($, id, `${evidence}. ${left} more milestone(s) naming this issue are still open, so it stays open until the last one lands.`)
          // The comment can move updatedAt; read before it, the last landing line took it for a
          // person's change and queued a follow-up instead of moving the issue to Done (1.20.2).
          sync = await restamp($, sync, id)
        }
        continue
      }
      const covered = sync.seen[id]
      const ups = sync.followUps?.[id] ?? 0
      if (covered !== undefined && stamp > covered && ups < MAX_FOLLOW_UPS) {
        await comment($, id, `${evidence}. It changed in Linear while this was built, so it stays open and a follow-up milestone is queued.`)
        lines.push(issueLine(issue, true, covered))
        sync = { ...sync, seen: { ...sync.seen, [id]: stamp }, followUps: { ...(sync.followUps ?? {}), [id]: ups + 1 } }
        // The follow-up covers the person's change (stamp); the driver's own comment is covered too.
        sync = await restamp($, sync, id)
        continue
      }
      if (!owned) await comment($, id, `${evidence}. Moved to Done by auto-claude.`)
      await setState($, id, 'completed')
      sync = { ...sync, seen: { ...sync.seen, [id]: stamp } }
    } catch (error) {
      sync = { ...sync, error: `${id}: ${String(error).slice(0, 160)}` }
    }
  }
  return { sync, lines }
}

// A milestone naming issues was held or blocked: a comment, the state kept.
// `agentOwned`: issues that are the Linear app's agent sessions (1.19.3). They get no comment under
// the person's identity: the session already gets the app's elicitation, and the extra comment
// read as a person's change on the next sync (AGT-4926, 2026-11-22).
export async function onHeld($: EngineInterface, sync: LinearSync, ids: readonly string[], why: string, agentOwned: ReadonlySet<string> = new Set()): Promise<LinearSync> {
  for (const id of ids) {
    if (agentOwned.has(id)) continue
    try {
      await comment($, id, `The milestone for this issue was held: ${why.slice(0, 300)}. The issue stays open.`)
      // Linear can move updatedAt for the driver's own comment (AGT-4926, 2026-11-22: the issue's
      // updatedAt equals the held comment's), which the next sync read as a change and queued a
      // follow-up for (1.20.1). Covered like onStart's state write.
      sync = await restamp($, sync, id)
    } catch (error) {
      sync = { ...sync, error: `${id}: ${String(error).slice(0, 160)}` }
    }
  }
  return sync
}
