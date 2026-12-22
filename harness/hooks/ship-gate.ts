import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PendingIssue } from '../types'
import { mergedWorktreeNote } from './extra-guards'
import { grantAllowsLinear, readGrant } from './grant'
import { heartbeatOn } from './heartbeat'
import {
  checkComment,
  checkIssueWrite,
  checkLinearAction,
  checkListIssues,
  COMMENT_TOOLS,
  commentTarget,
  ISSUE_WRITE_TOOLS,
  issueNames,
  issueWrite,
  isLinearRequest,
  LIST_TOOLS,
  repoTeam,
  withoutReminders,
} from './linear-guard'
import type { LinearFacts } from './linear-guard'
import { commandWords, programOf, segments, stripProse } from './shell'
import { DEFAULT_TOGGLES, INITIAL_LINT, INITIAL_SHIP } from './state'
import type { PromptHook, StopHook, ToolCallHook } from './state'

const shipAtom = atom({ plugin: 'harness', key: 'ship' } as const, INITIAL_SHIP, { shape: 'ship-4' })
const togglesAtom = atom({ plugin: 'harness', key: 'toggles' } as const, DEFAULT_TOGGLES, { shape: 'toggles-4' })
const lintAtom = atom({ plugin: 'harness', key: 'lint' } as const, INITIAL_LINT, { shape: 'lint-1' })
// Issue UUID to identifier, learned from Linear results in this session.
const namesAtom = atom({ plugin: 'harness', key: 'linearNames' } as const, {} as Record<string, string>, { shape: 'linear-names-1' })
const LINEAR = 'mcp__linear-server__'
const envAtom = atom({ plugin: 'harness', key: 'env' } as const, {}, { shape: 'env-1' })

// Merge and release gate (rules/linear-grooming.md §5, CLAUDE.md §5):
// - after `gh pr merge`, every issue the user handed over in this session and
//   closed by that PR (Closes/Fixes/Resolves <ID>) must get a Done transition and an evidence comment before
//   the turn may stop (2026-07-08: three misses in a row);
// - an irreversible release or deploy needs `gh pr list` (open PRs) first
//   (2026-07-09 release without a PR).

type On = Parameters<Register>[0]

const MAX_STOP_BLOCKS = 2
const ISSUE_ID = /\b[A-Z][A-Z0-9]{1,5}-\d+\b/g
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function issueIds(text: string): string[] {
  return [...new Set(text.match(ISSUE_ID) ?? [])]
}

// IDs a PR says it closes: "Closes AUD-1", "Fixes: AUD-1, AUD-2", "resolves AUD-1 and AUD-2". A bare mention
// ("Refs AUD-1", an umbrella program in a title) is a reference, not a claim to finish the issue, so it must not
// demand a Done transition (2026-11-07: umbrella issues AUD-2209/AUD-2374, named only as context, blocked every
// stop for a whole session).
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\b\s*:?\s+((?:[A-Z][A-Z0-9]{1,5}-\d+\b(?:\s*(?:,|and|&)\s*)?)+)/gi

export function closingIds(text: string): string[] {
  const out: string[] = []
  for (const match of text.matchAll(CLOSING)) out.push(...(match[1].match(ISSUE_ID) ?? []))

  return [...new Set(out)]
}

// Only IDs the Linear workspace can have: `issue_patterns` in ~/.claude/linear.json (e.g. "AX-\\d+"). Other
// TEAM-123 shapes in a PR body (security gate IDs like HSG-01, CVE numbers) are not issues and must not block a
// stop (2026-10-27: HSG-01/HSG-05 from PR 45 blocked every stop). With no patterns configured, nothing is filtered.
export function linearIds(ids: readonly string[], patterns: readonly string[] | undefined): string[] {
  if (patterns === undefined || patterns.length === 0) return [...ids]
  const tests = patterns.flatMap(pattern => {
    try {
      return [new RegExp(`^(?:${pattern})$`)]
    } catch {
      return []
    }
  })

  return ids.filter(id => tests.some(test => test.test(id)))
}

async function issuePatterns($: EngineInterface): Promise<string[] | undefined> {
  const home = (await read($, envAtom) as { home?: string }).home
  if (home === undefined) return undefined
  try {
    const patterns = (JSON.parse(await $.fs.read(`${home}/.claude/linear.json`)) as { issue_patterns?: unknown }).issue_patterns

    return Array.isArray(patterns) ? patterns.filter((p): p is string => typeof p === 'string') : undefined
  } catch {
    return undefined
  }
}

// `gh pr merge [n]` in a command: the PR's number or branch, or '' for the
// current branch's PR; undefined when the command merges nothing.
export function mergedPr(command: string): string | undefined {
  for (const segment of segments(stripProse(command))) {
    const words = commandWords(segment)
    if (programOf(words) === 'gh' && words[1] === 'pr' && words[2] === 'merge') {
      return words.slice(3).find(word => !word.startsWith('-')) ?? ''
    }
  }

  return undefined
}

export function isReleaseCommand(command: string): boolean {
  for (const segment of segments(stripProse(command))) {
    const words = commandWords(segment)
    const program = programOf(words)
    const sub = words.slice(1).join(' ')
    if (program === 'gh' && /^release create\b/.test(sub)) return true
    if (program === 'git' && words[1] === 'push' && (words.includes('--tags') || words.slice(2).some(word => /^(refs\/tags\/)?v\d/.test(word)))) {
      return true
    }
    if ((program === 'npm' || program === 'pnpm' || program === 'yarn') && words[1] === 'publish') return true
    if (program === 'cargo' && words[1] === 'publish') return true
    if ((program === 'fly' || program === 'flyctl') && words[1] === 'deploy') return true
    if (program === 'vercel' && words.includes('--prod')) return true
    if (program === 'gcloud' && words.includes('deploy')) return true
  }

  return false
}

export function isPrList(command: string): boolean {
  return segments(stripProse(command)).some(segment => {
    const words = commandWords(segment)

    return programOf(words) === 'gh' && words[1] === 'pr' && words[2] === 'list' && !words.some(word => /^--state(=|$)/.test(word) && !/open/.test(words.join(' ')))
  })
}

export function isDoneState(state: unknown): boolean {
  if (typeof state !== 'string') return false

  // A state ID cannot be read here: any state change counts, with the comment.
  return /^(done|completed|closed)$/i.test(state.trim()) || /\bdone\b/i.test(state) || UUID.test(state.trim())
}

export function unresolved(pending: readonly PendingIssue[]): PendingIssue[] {
  return pending.filter(issue => !issue.done || !issue.commented)
}

export async function shipPrompt($: EngineInterface, e: Parameters<PromptHook>[1], next: Parameters<PromptHook>[2]) {
    if (e.agent_id === undefined) {
      const text = withoutReminders(e.prompt)
      const ids = issueIds(text)
      await update($, shipAtom, ship => ({
        ...ship,
        stopBlocks: 0,
        mentioned: [...new Set([...ship.mentioned, ...ids])],
        linearRequested: ship.linearRequested || isLinearRequest(text),
      }))
    }

    return next(e)
}

// Every Linear call: deletes and merges are judged, and results teach the session which UUID is
// which issue. Runs in register.ts's one matcher-less tool.call chain.
export async function linearToolCall($: EngineInterface, e: Parameters<ToolCallHook>[1], next: Parameters<ToolCallHook>[2]) {
  if (!e.tool.startsWith(LINEAR)) return next(e)
  if ((await read($, togglesAtom)).guards) {
    const refusal = checkLinearAction(e.tool.slice(LINEAR.length), (await read($, lintAtom)).askUsed)
    if (refusal !== undefined) return { deny: refusal }
  }
  const ran = await next(e)
  if (ran.deny !== undefined || ran.isError === true) return ran
  const learned = issueNames(ran.result)
  if (Object.keys(learned).length > 0) await update($, namesAtom, names => ({ ...names, ...learned }))

  return ran
}

export function registerShipGate(on: On): void {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const toggles = await read($, togglesAtom)
    if (!toggles.shipGate) return next(e)
    const command = e.command

    if (isReleaseCommand(command)) {
      const ship = await read($, shipAtom)
      if (!ship.prListed) {
        return { deny: 'Ship gate: this release/deploy is irreversible. Before it, check open PRs: gh pr list --author @me.' }
      }
    }

    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError === true) return ran

    if (isPrList(command)) await update($, shipAtom, ship => ({ ...ship, prListed: true }))
    const pr = mergedPr(command)
    if (pr !== undefined) {
      await trackMerge($, pr, command)
      const note = toggles.guards ? await mergedWorktreeNote($, pr) : undefined
      if (note !== undefined) return { ...ran, context: [...(ran.context ?? []), note] }
    }

    return ran
  })

  for (const name of ISSUE_WRITE_TOOLS) {
    on('tool.call', { tool: `${LINEAR}${name}` }, async ($, e, next) => {
      const write = issueWrite(name, e as unknown as Record<string, unknown>)
      const refusal = await linearRefusal($, facts => checkIssueWrite(write, facts))
      if (refusal !== undefined) return { deny: refusal }
      const ran = await next(e)
      if (ran.deny !== undefined || ran.isError === true || !isDoneState(write.state)) return ran
      const names = { ...(await read($, namesAtom)), ...issueNames(ran.result) }
      await settle($, write.ids.map(id => names[id] ?? id), { done: true })

      return ran
    })
  }

  for (const name of COMMENT_TOOLS) {
    on('tool.call', { tool: `${LINEAR}${name}` }, async ($, e, next) => {
      const given = commentTarget(e as unknown as Record<string, unknown>)
      const target = given === undefined ? undefined : ((await read($, namesAtom))[given] ?? given)
      const refusal = await linearRefusal($, facts => checkComment(target, facts))
      if (refusal !== undefined) return { deny: refusal }
      const ran = await next(e)
      if (ran.deny === undefined && ran.isError !== true && target !== undefined) await settle($, [target], { commented: true })

      return ran
    })
  }

  for (const name of LIST_TOOLS) {
    on('tool.call', { tool: `${LINEAR}${name}` }, async ($, e, next) => {
      if (!(await read($, togglesAtom)).guards) return next(e)
      const input = e as unknown as Record<string, unknown>
      if (checkListIssues(input) === undefined) return next(e)
      const env = await read($, envAtom)

      return { deny: checkListIssues(input, await repoTeam($, env.home)) ?? '' }
    })
  }
}

async function settle($: EngineInterface, ids: readonly string[], change: Partial<PendingIssue>): Promise<void> {
  await update($, shipAtom, ship => ({ ...ship, pending: ship.pending.map(issue => (ids.includes(issue.id) ? { ...issue, ...change } : issue)) }))
}

// The Linear guards run under the guards toggle, before the ship gate's own
// bookkeeping of the same calls.
async function linearRefusal($: EngineInterface, check: (facts: LinearFacts) => string | undefined): Promise<string | undefined> {
  const toggles = await read($, togglesAtom)
  if (!toggles.guards) return undefined
  const ship = await read($, shipAtom)
  const lint = await read($, lintAtom)
  const requested = ship.linearRequested || (await heartbeatOn($)) || grantAllowsLinear(await readGrant($, (await read($, envAtom)).home), Date.now())

  return check({ requested, mentioned: ship.mentioned, askUsed: lint.askUsed })
}

export async function shipStop($: EngineInterface, e: Parameters<StopHook>[1], next: Parameters<StopHook>[2]) {
    const below = await next(e)
    const toggles = await read($, togglesAtom)
    if (!toggles.shipGate || e.agent_id !== undefined || below.block !== undefined || below.preventContinuation === true) {
      return below
    }
    const ship = await read($, shipAtom)
    // Entries tracked before the pattern filter existed (or under another linear.json) are re-checked here.
    const linear = new Set(linearIds(ship.pending.map(issue => issue.id), await issuePatterns($)))
    const open = unresolved(ship.pending.filter(issue => linear.has(issue.id)))
    if (open.length === 0) {
      if (ship.pending.length > 0) await update($, shipAtom, s => ({ ...s, pending: [] }))

      return below
    }
    if (ship.stopBlocks >= MAX_STOP_BLOCKS) {
      $.ui.toast(`Ship gate: still not closed in Linear: ${open.map(issue => issue.id).join(', ')}`)

      return below
    }
    await update($, shipAtom, s => ({ ...s, stopBlocks: s.stopBlocks + 1 }))

    return {
      ...below,
      block: [
        'Ship gate (rules/linear-grooming.md §5): a merged PR closes its issues in the same turn.',
        ...open.map(
          issue =>
            `- ${issue.id} (PR ${issue.pr}): ${[issue.done ? undefined : 'move to Done', issue.commented ? undefined : 'add an evidence comment with the commit hash'].filter(Boolean).join(' and ')}`,
        ),
      ].join('\n'),
    }
}

async function trackMerge($: EngineInterface, pr: string, command: string): Promise<void> {
  const cwd = command.match(/^\s*cd\s+("[^"]+"|'[^']+'|\S+)\s*&&/)?.[1]?.replace(/^['"]|['"]$/g, '')
  let text = ''
  try {
    const argv = ['gh', 'pr', 'view', ...(pr === '' ? [] : [pr]), '--json', 'title,body,commits']
    const ran = await $.process.run(argv, { timeoutMs: 20_000, ...(cwd ? { cwd } : {}) })
    if (ran.exitCode === 0) text = ran.stdout
  } catch {
    // gh unavailable: nothing to track.
  }
  const patterns = await issuePatterns($)
  const named = linearIds(issueIds(text), patterns)
  if (named.length === 0) return
  // Only issues the PR closes (Closes/Fixes/Resolves) and the user handed over are tracked; the rest is a toast.
  const ids = linearIds(closingIds(text), patterns)
  const ship = await read($, shipAtom)
  const handed = ids.filter(id => ship.mentioned.includes(id))
  const other = named.filter(id => !handed.includes(id))
  if (other.length > 0) $.ui.toast(`Merged PR ${pr} also names ${other.join(', ')}; close them in Linear if this PR finished them.`)
  if (handed.length === 0) return
  await update($, shipAtom, s => ({
    ...s,
    pending: [
      ...s.pending.filter(issue => !handed.includes(issue.id)),
      ...handed.map(id => ({ id, pr: pr === '' ? '(current branch)' : pr, done: false, commented: false })),
    ],
  }))
}
