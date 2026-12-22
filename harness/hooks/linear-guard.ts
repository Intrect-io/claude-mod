import type { EngineInterface } from 'claude-code'

import { issueIds } from './ship-gate'

// Linear only on request (CLAUDE.md §1.5): creating issues and commenting
// happen only when the user asked for Linear work in this session. Cancelling
// or splitting an issue needs an AskUserQuestion approval in the same turn.
// An unscoped issue list is refused (2026-08-20: a sweep read every team's
// backlog instead of the repo's project).

// The heartbeat counts through heartbeatOn(), not through its own fire prompt.
const LINEAR_WORDS = /linear|리니어|이슈|\/linear-manage|\/heartbeat-loop/i
const CANCEL_STATE = /cancel|duplicate/i
const SCOPE_KEYS = ['project', 'team', 'assignee', 'query', 'parentId', 'cycle', 'label'] as const

export type LinearFacts = {
  // The user asked for Linear work in this session (prompt words or issue IDs).
  requested: boolean
  // Issue IDs the user named in this session.
  mentioned: readonly string[]
  // AskUserQuestion was answered earlier in this turn.
  askUsed: boolean
}

export function withoutReminders(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
}

export function isLinearRequest(text: string): boolean {
  return LINEAR_WORDS.test(text) || issueIds(text).length > 0
}

const refusal = (why: string) =>
  `Harness rule (CLAUDE.md §1.5): ${why} Ask the user with AskUserQuestion first; if they agree, run it again.`

// One issue write, read from either generation of the Linear MCP server. Until 2026-12-22 it was
// save_issue {id?, state, parentId}; since then CreateIssue, UpdateIssue {issue: {id}} and
// BulkUpdateIssue {issues: [{id}]}, with state and parent as objects and issue IDs as UUIDs.
// Both are read: a session opened before the change keeps the old names.
export type IssueWrite = {
  creates: boolean
  ids: string[]
  state?: string
  // The state was given as a UUID, which cannot be told from a cancel here.
  stateById: boolean
  duplicates: boolean
  parentId?: string
}

export const ISSUE_WRITE_TOOLS = ['save_issue', 'CreateIssue', 'UpdateIssue', 'BulkUpdateIssue'] as const
export const COMMENT_TOOLS = ['save_comment', 'PostComment'] as const
export const LIST_TOOLS = ['list_issues', 'ListIssues'] as const

const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)
const field = (v: unknown, key: string): unknown => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>)[key] : undefined)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

export function issueWrite(tool: string, input: Record<string, unknown>): IssueWrite {
  if (tool === 'save_issue') {
    const id = text(input.id)
    return { creates: id === undefined, ids: id === undefined ? [] : [id], state: text(input.state), stateById: false, duplicates: false, parentId: text(input.parentId) }
  }
  const targets = tool === 'BulkUpdateIssue' ? list(input.issues) : [input.issue]
  const named = text(field(input.state, 'name')) ?? text(field(input.state, 'type'))
  const relations = [...list(input.issueRelations), ...list(input.relationships)]
  return {
    creates: tool === 'CreateIssue',
    ids: targets.flatMap(target => text(field(target, 'id')) ?? []),
    state: named ?? text(field(input.state, 'id')),
    stateById: named === undefined && text(field(input.state, 'id')) !== undefined,
    duplicates: relations.some(r => field(r, 'isDuplicateOf') !== undefined || field(r, 'isDuplicatedBy') !== undefined),
    parentId: text(field(input.parent, 'id')),
  }
}

export function checkIssueWrite(write: IssueWrite, facts: LinearFacts): string | undefined {
  if (write.creates && !facts.requested) {
    return refusal('Linear issues are created only when the user asks for Linear work in this session.')
  }
  if (facts.askUsed) return undefined
  if (write.duplicates || (write.state !== undefined && CANCEL_STATE.test(write.state))) {
    return refusal(`cancelling an issue (${write.duplicates ? 'marked as a duplicate' : `state "${write.state}"`}) needs the user's approval in this turn.`)
  }
  if (write.stateById) {
    return 'Harness rule (CLAUDE.md §1.5): give the state as {name} or {type} instead of {id}; a state ID cannot be told from a cancel, which needs the user\'s approval.'
  }
  if (write.parentId !== undefined) {
    return refusal('splitting work into a sub-issue (parent) needs the user\'s approval in this turn.')
  }

  return undefined
}

// The entity a comment goes to: an issue ID (AX-12 or a UUID), or another entity's UUID.
export const commentTarget = (input: Record<string, unknown>): string | undefined => text(input.issueId) ?? text(field(input.target, 'id'))

export function checkComment(target: string | undefined, facts: LinearFacts): string | undefined {
  if (facts.requested || (target !== undefined && facts.mentioned.includes(target))) return undefined

  return refusal('Linear comments are written only when the user asks for Linear work in this session.')
}

const SCOPED_FILTER = /"(?:id|identifier|project|projectMilestone|team|assignee|creator|parentIssue|cycle|labels)"\s*:/

export function checkListIssues(input: Record<string, unknown>, team?: string): string | undefined {
  const view = text(field(input.view, 'type'))
  const scoped =
    view !== undefined
      ? view !== 'All' || SCOPED_FILTER.test(JSON.stringify(input.filter ?? {}))
      : SCOPE_KEYS.some(key => {
          const value = input[key]
          return typeof value === 'string' ? value.trim() !== '' : value !== undefined && value !== null
        })
  if (scoped) return undefined
  const hint = team === undefined ? '' : ` This repo maps to team "${team}" in ~/.claude/linear.json; narrow it to that team's project.`

  return `Harness rule (rules/linear-grooming.md): listing issues without a project, team or assignee reads every team's backlog.${hint}`
}

// Linear tools that remove or merge something. A delete is stronger than a cancel, so it needs the
// same approval. A merge through Linear passes neither the ship gate nor an auto-claude run's merge
// policy, which both read `gh pr merge`, so it is sent there.
export function checkLinearAction(tool: string, askUsed: boolean): string | undefined {
  if (tool === 'MergePullRequest' || tool === 'EnablePullRequestAutoMerge') {
    return `Harness rule (ship gate): ${tool} merges outside the ship gate. When the user asked for the merge, use gh pr merge.`
  }
  if (tool.startsWith('Delete') && !askUsed) return refusal(`${tool} removes something from Linear, which needs the user's approval in this turn.`)

  return undefined
}

// Issue UUIDs and their identifiers (AX-12), read from a Linear tool's result: PostComment and
// UpdateIssue take UUIDs, while the user and the PR name identifiers. Nested objects stop the
// match, so a milestone's ID is never taken for the issue's.
const ID_PAIR = /"id":"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"[^{}]{0,2000}?"identifier":"([A-Z][A-Z0-9]{0,6}-\d+)"/g

export function issueNames(result: unknown): Record<string, string> {
  const raw = (typeof result === 'string' ? result : JSON.stringify(result) ?? '').replace(/\\"/g, '"')
  return Object.fromEntries([...raw.matchAll(ID_PAIR)].map(m => [m[1]!, m[2]!]))
}

// The team ~/.claude/linear.json maps the current repo to, by the repo
// folder's name. Only `repo_mapping` is read; the file's api_key never leaves.
export async function repoTeam($: EngineInterface, home: string | undefined): Promise<string | undefined> {
  if (home === undefined) return undefined
  try {
    const mapping = (JSON.parse(await $.fs.read(`${home}/.claude/linear.json`)) as { repo_mapping?: Record<string, { team?: unknown }> }).repo_mapping
    const root = (await $.process.run(['git', 'rev-parse', '--show-toplevel'], { timeoutMs: 5_000 })).stdout.trim()
    const name = root.split('/').at(-1) ?? ''
    const team = mapping?.[name]?.team

    return typeof team === 'string' ? team : undefined
  } catch {
    return undefined
  }
}

// Linear requests and issue IDs from the user's earlier prompts, for a plugin
// loaded into a running session (its state starts empty on reload).
export async function seedFromTranscript($: EngineInterface): Promise<{ requested: boolean; mentioned: string[] }> {
  try {
    const rows = await $.session.messages()
    // Injected reminders quote CLAUDE.md, which itself talks about Linear.
    const prompts = rows
      .filter(row => row.role === 'user' && row.toolResults === undefined)
      .map(row => withoutReminders(row.text))
      .filter(text => text.trim() !== '')

    return {
      requested: prompts.some(isLinearRequest),
      mentioned: [...new Set(prompts.flatMap(issueIds))],
    }
  } catch {
    return { requested: false, mentioned: [] }
  }
}
