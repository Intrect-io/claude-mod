// The D1 event queue (migrations/0001_init.sql). A row is unique on its event key,
// so a retried or re-sent webhook is written once.

import type { QueuedEvent } from './webhook'

// project_id: null = not looked up yet (or the lookup failed), '' = the issue has no project.
export const NO_PROJECT = ''
// How long an unresolved row holds back the rows after it before a failed lookup gives it up.
export const HOLD_BACK_MS = 30 * 60_000
export const PAGE = 100

export type EventRow = {
  id: number
  action: 'created' | 'prompted'
  sessionId: string
  issueId: string
  projectId: string | null
  identifier: string | null
  title: string | null
  url: string | null
  prompt: string | null
  signal: string | null
  createdAt: number
}

type DbRow = {
  id: number
  key: string
  action: 'created' | 'prompted'
  session_id: string
  issue_id: string
  project_id: string | null
  identifier: string | null
  title: string | null
  url: string | null
  prompt: string | null
  signal: string | null
  created_at: number
}

const toRow = (r: DbRow): EventRow => ({
  id: r.id,
  action: r.action,
  sessionId: r.session_id,
  issueId: r.issue_id,
  projectId: r.project_id,
  identifier: r.identifier,
  title: r.title,
  url: r.url,
  prompt: r.prompt,
  signal: r.signal,
  createdAt: r.created_at,
})

// True when this delivery should be answered as new: the row is new, or an earlier delivery's
// write committed only after that delivery was answered 503 (never confirmed). False when a
// delivery of this event was already answered 200.
export async function insertEvent(db: D1Database, e: QueuedEvent, now: number): Promise<boolean> {
  const result = await db
    .prepare(
      'INSERT OR IGNORE INTO events (key, delivery_id, action, session_id, issue_id, identifier, title, url, prompt, signal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(e.key, e.deliveryId ?? null, e.action, e.sessionId, e.issueId, e.identifier ?? null, e.title ?? null, e.url ?? null, e.prompt ?? null, e.signal ?? null, now)
    .run()
  if ((result.meta.changes ?? 0) > 0) return true
  const row = await db.prepare('SELECT confirmed FROM events WHERE key = ?').bind(e.key).first<{ confirmed: number }>()
  return row !== null && row.confirmed === 0
}

// Marks the event answered 200, so later deliveries of it are duplicates.
export async function confirmEvent(db: D1Database, key: string): Promise<void> {
  await db.prepare('UPDATE events SET confirmed = 1 WHERE key = ?').bind(key).run()
}

export async function setProject(db: D1Database, key: string, projectId: string): Promise<void> {
  await db.prepare('UPDATE events SET project_id = ? WHERE key = ?').bind(projectId, key).run()
}

export async function setProjectById(db: D1Database, id: number, projectId: string): Promise<void> {
  await db.prepare('UPDATE events SET project_id = ? WHERE id = ?').bind(projectId, id).run()
}

export const LOOKUP_BATCH = 20

// Rows after the cursor whose project is not known yet, oldest first.
export async function unresolvedSince(db: D1Database, since: number, limit = LOOKUP_BATCH): Promise<Array<{ id: number; issueId: string; createdAt: number }>> {
  const { results } = await db
    .prepare('SELECT id, issue_id, created_at FROM events WHERE id > ? AND project_id IS NULL ORDER BY id LIMIT ?')
    .bind(since, limit)
    .all<{ id: number; issue_id: string; created_at: number }>()
  return results.map(r => ({ id: r.id, issueId: r.issue_id, createdAt: r.created_at }))
}

// The project's rows after the cursor, below `before` when an unresolved row holds the rest back.
export async function eventsSince(db: D1Database, projectId: string, since: number, before?: number): Promise<EventRow[]> {
  const sql =
    before === undefined
      ? 'SELECT * FROM events WHERE id > ? AND project_id = ? ORDER BY id LIMIT ?'
      : 'SELECT * FROM events WHERE id > ? AND id < ? AND project_id = ? ORDER BY id LIMIT ?'
  const stmt = before === undefined ? db.prepare(sql).bind(since, projectId, PAGE) : db.prepare(sql).bind(since, before, projectId, PAGE)
  const { results } = await stmt.all<DbRow>()
  return results.map(toRow)
}

// ---------------------------------------------------------------- Slack decisions (0004)

export type Choice = 'keep' | 'model' | 'hold'
export type Decision = { choice: Choice; user: string; at: number }
// Decisions older than this are deleted by the cron.
export const DECISION_TTL_MS = 30 * 24 * 3_600_000

// The first decision for a token wins. inserted: this call wrote it; choice: the stored choice
// (this one when inserted, the earlier one otherwise).
export async function insertDecision(
  db: D1Database,
  d: { token: string; choice: Choice; userId: string; userName: string },
  now: number,
): Promise<{ inserted: boolean; choice: Choice }> {
  const result = await db
    .prepare('INSERT OR IGNORE INTO slack_decisions (token, choice, user_id, user_name, decided_at) VALUES (?, ?, ?, ?, ?)')
    .bind(d.token, d.choice, d.userId, d.userName, now)
    .run()
  if ((result.meta.changes ?? 0) > 0) return { inserted: true, choice: d.choice }
  const row = await db.prepare('SELECT choice FROM slack_decisions WHERE token = ?').bind(d.token).first<{ choice: Choice }>()
  return { inserted: false, choice: row?.choice ?? d.choice }
}

// The decided tokens among `tokens` (at most 50, so the bound parameters stay under D1's limit).
export async function decisionsFor(db: D1Database, tokens: string[]): Promise<Record<string, Decision>> {
  const out: Record<string, Decision> = {}
  if (tokens.length === 0) return out
  const { results } = await db
    .prepare(`SELECT token, choice, user_id, decided_at FROM slack_decisions WHERE token IN (${tokens.map(() => '?').join(', ')})`)
    .bind(...tokens)
    .all<{ token: string; choice: Choice; user_id: string; decided_at: number }>()
  for (const r of results) out[r.token] = { choice: r.choice, user: r.user_id, at: r.decided_at }
  return out
}

export async function pruneDecisions(db: D1Database, now: number): Promise<void> {
  await db.prepare('DELETE FROM slack_decisions WHERE decided_at < ?').bind(now - DECISION_TTL_MS).run()
}
