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
// Only a repository mapped to a project in ~/.claude/linear.json (projectId under
// repo_mapping.<folder name>; Linear's tools take the project's UUID) syncs: a team alone is
// shared by many repositories. Comments the driver writes start with MARK, so its own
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

// `uid`: Linear's own UUID for the issue. Its tools name an issue by that on a write,
// while the queue and the person read the identifier (AX-12).
export type LinearIssue = { id: string; title: string; updatedAt: string; statusType?: string; status?: string; uid?: string }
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
  return text.replace(/<!--|-->/g, ' ').replace(/:(\s*:)+/g, ':').replace(/\s+/g, ' ').trim().slice(0, max)
}

export function issueLine(issue: Pick<LinearIssue, 'id' | 'title'>, followUp: boolean, since?: string): string {
  const what = followUp
    ? `the comments and changes on ${issue.id} since ${since ?? 'its last milestone'} are handled on this branch`
    : `what Linear ${issue.id} asks is resolved on this branch`
  return `- [ ] [${issue.id}] ${clean(issue.title, 90)}: ${what} (read it first: get_issue and list_comments on ${issue.id}; never change its state or comment on it: auto-claude does)`
}

// The open issues for the planning prompt.
export function issueBrief(issues: readonly LinearIssue[], project: string): string {
  const open = issues.filter(isOpen)
  if (open.length === 0) return `Linear project "${project}" has no open issue now; auto-claude still checks it every ${SYNC_MS / 60_000} min while the run goes.`
  return [
    `Linear project "${project}" has ${open.length} open issue(s) (auto-claude reads it every ${SYNC_MS / 60_000} min and queues what changes):`,
    ...open.slice(0, 60).map(i => `- ${i.id} [${i.status ?? i.statusType ?? '?'}] ${clean(i.title, 100)}`),
    'Read the ones that bear on the goal (get_issue, list_comments). Each milestone that resolves issues starts with their IDs: `- [ ] [AX-12] <end state> :: check: <command>`. auto-claude moves them to started and, once merged, to Done with an evidence comment: never change their state or comment on them yourself. An open issue you leave out gets one line under ## Decisions saying why.',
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

// Linear renamed its MCP tools on 2026-12-22 (`list_issues` and the rest became
// `ListIssues` and take a `view`); the names below are that set. Reads select the fields
// they need; the fields are Linear's own (`identifier` is the readable AX-12 `id`).
const ISSUE_FIELDS = { identifier: true, title: true, updatedAt: true, status: true, statusType: true }
// List reads answer 50 rows at most.
const PAGE = 50

function issueOf(raw: unknown): LinearIssue | undefined {
  const i = raw as Record<string, unknown> | undefined
  const id = typeof i?.identifier === 'string' ? i.identifier : undefined
  const updatedAt = typeof i?.updatedAt === 'string' ? i.updatedAt : undefined
  if (i === undefined || id === undefined || updatedAt === undefined) return undefined
  return {
    id,
    uid: typeof i.id === 'string' ? i.id : undefined,
    title: String(i.title ?? ''),
    updatedAt,
    statusType: typeof i.statusType === 'string' ? i.statusType : undefined,
    status: typeof i.status === 'string' ? i.status : undefined,
  }
}

// Linear writes its own markdown with the punctuation escaped, so the driver's mark comes
// back as "\[auto-claude\]" and would count as a person's change (2026-12-24).
function plain(body: string): string {
  return body.replace(/\\([[\]*_`#~])/g, '$1')
}

// The project's UUID: Linear's list reads take one, while linear.json may hold only the name.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export async function projectUid($: EngineInterface, project: string): Promise<string> {
  if (UUID.test(project)) return project
  // SearchEntities is fuzzy (it gives projects of other names too), so only the exact name counts.
  const got = (await call($, 'SearchEntities', {
    queries: [project],
    entityType: 'Project',
    selectByType: { Project: { id: true, name: true } },
  })) as { results?: Array<{ id?: unknown; name?: unknown }> }
  const hit = (got.results ?? []).find(r => typeof r.name === 'string' && r.name.toLowerCase() === project.toLowerCase())
  if (hit === undefined || typeof hit.id !== 'string') {
    throw new Error(`Linear project "${project}" was not found by its name: check ~/.claude/linear.json, or give the entry its projectId`)
  }
  return hit.id
}

// Open state types, asked as one filter: a single list sorted by updatedAt fills
// up with recently closed issues and cuts old open ones off (measured
// 2026-11-13). New issues land in backlog by default, so backlog counts.
export const OPEN_TYPES = ['triage', 'backlog', 'unstarted', 'started'] as const

export async function listOpen($: EngineInterface, project: string): Promise<LinearIssue[]> {
  const view = { type: 'Project', projectId: await projectUid($, project) }
  const all: LinearIssue[] = []
  for (let skip = 0; skip < 4 * PAGE; skip += PAGE) {
    const got = (await call($, 'ListIssues', {
      view,
      filter: { statusType: { $is: [...OPEN_TYPES] } },
      limit: PAGE,
      skip,
      orderBy: 'updatedAt',
      select: ISSUE_FIELDS,
    })) as { issues?: unknown[]; page?: { hasMore?: boolean } }
    const rows = got.issues ?? []
    for (const raw of rows) {
      const issue = issueOf(raw)
      if (issue !== undefined && !all.some(x => x.id === issue.id)) all.push(issue)
    }
    if (rows.length < PAGE || got.page?.hasMore !== true) break
  }
  // Newest change first, so the comment scan reads the live ones.
  return all.filter(isOpen).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
}

export async function listComments($: EngineInterface, id: string): Promise<LinearComment[]> {
  const got = (await call($, 'RetrieveEntities', {
    entities: [{ type: 'Issue', id }],
    selectByType: { Issue: { comments: { limit: 10, select: { body: true, createdAt: true } } } },
  })) as { entities?: Array<{ comments?: { items?: unknown[] } }> }
  return (got.entities?.[0]?.comments?.items ?? []).flatMap(raw => {
    const c = raw as Record<string, unknown>
    return typeof c.body === 'string' && typeof c.createdAt === 'string' ? [{ body: plain(c.body), createdAt: c.createdAt }] : []
  })
}

export async function getIssue($: EngineInterface, id: string): Promise<LinearIssue | undefined> {
  const got = (await call($, 'RetrieveEntities', {
    entities: [{ type: 'Issue', id }],
    selectByType: { Issue: ISSUE_FIELDS },
  })) as { entities?: unknown[] }
  return issueOf((got.entities ?? [])[0])
}

// A write names the issue by its UUID, so it reads the issue first.
async function uidOf($: EngineInterface, id: string): Promise<string> {
  const issue = await getIssue($, id)
  if (issue?.uid === undefined) throw new Error(`${id}: Linear did not answer with the issue's own id`)
  return issue.uid
}

export async function setState($: EngineInterface, id: string, state: 'started' | 'completed'): Promise<void> {
  await call($, 'UpdateIssue', { issue: { id: await uidOf($, id) }, state: { type: state } })
}

export async function comment($: EngineInterface, id: string, body: string): Promise<void> {
  await call($, 'PostComment', { body: `${MARK} ${body}`, target: { type: 'Issue', id: await uidOf($, id) } })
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
