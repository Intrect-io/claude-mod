import { deployOf, finalCheckOf, goalSection, validatePlan } from './plan'
import { parseQueue, queueLines, unreadableLines } from './queue'

export type Said = { text: string; at: number }

export const isWord = (text: string, command: { name: string; args: string } | undefined, own: string): boolean =>
  text.trim() !== '' && (command === undefined || (command.args.trim() !== '' && command.name.replace(/^.*:/, '') !== own))

// Claude Code opens one turn with all queued messages, each on lines of its own.
export const openedBy = (turn: string, said: readonly Said[]): Said[] => said.filter(m => `\n${turn.trim()}\n`.includes(`\n${m.text.trim()}\n`))

// Claude Code delivers a message typed mid-turn with the next tool result; without one it opens the next turn.
export const wasRead = (m: Said, lastToolAt: number | undefined): boolean => (lastToolAt ?? 0) > m.at

// Claude Code's Edit also removes the newline when it deletes the end of a line.
export function edited(before: string, input: Record<string, unknown>): string[] {
  if (typeof input.content === 'string') return [input.content]
  const from = input.old_string
  const to = input.new_string
  if (typeof from !== 'string' || typeof to !== 'string' || from === '' || !before.includes(from)) return []
  const swap = (old: string) => (input.replace_all === true ? before.split(old).join(to) : before.replace(old, () => to))
  return to === '' && !from.endsWith('\n') && before.includes(`${from}\n`) ? [swap(from), swap(`${from}\n`)] : [swap(from)]
}

const DECISIONS = /^## Decisions\b[^\n]*(?:\n[\s\S]*?)?(?=^## |(?![\s\S]))/m
const outsideDecisions = (plan: string) => plan.replace(DECISIONS, '').trim()
const STANDS = '## Goal, the Final check, Deploy and the milestones stand until the plan is made again'

const newFaults = (was: readonly [string | undefined, string | undefined], now: readonly [string | undefined, string | undefined]): string | undefined => {
  const faults = (v: ReturnType<typeof validatePlan>) => (v.ok ? [] : v.errors)
  const old = new Set(faults(validatePlan(was[0], was[1], false, false, true)))
  return faults(validatePlan(now[0], now[1], false, false, true)).find(e => !old.has(e))
}

export function planEditError(before: string, after: string, queue?: string): string | undefined {
  if (!DECISIONS.test(after)) return 'the ## Decisions section is gone'
  if (outsideDecisions(before) !== outsideDecisions(after)) return `only ## Decisions may change here; ${STANDS}`
  const reads = (plan: string) => JSON.stringify([goalSection(plan), finalCheckOf(plan), deployOf(plan)])
  if (reads(before) !== reads(after)) return `a line under ## Decisions would be read as the Goal, the Final check or Deploy; ${STANDS}`
  return newFaults([before, queue], [after, queue])
}

export function queueEditError(before: string, after: string, held: readonly string[], plan?: string): string | undefined {
  const unread = new Set(unreadableLines(before))
  const raw = (text: string) => {
    const lines = queueLines(text)
    const items = parseQueue(text)
    const at = new Set(items.map(i => i.line))
    return { items: items.map(item => ({ item, text: lines[item.line]!.trim() })), rest: lines.filter((l, i) => !at.has(i) && l.trim() !== '' && !unread.has(l.trim())).map(l => l.trim()) }
  }
  const was = raw(before)
  const now = raw(after)
  const left = new Map<string, number>()
  for (const l of now.items) left.set(l.text, (left.get(l.text) ?? 0) + 1)
  for (const l of was.items) {
    if (l.item.mark === ' ' && !held.includes(l.item.condition)) continue
    const n = left.get(l.text) ?? 0
    if (n === 0) return `${l.item.mark === ' ' ? 'the line being built or repaired' : 'a done or blocked line'} must stay as it is: "${l.item.condition.slice(0, 100)}"`
    left.set(l.text, n - 1)
  }
  if (was.rest.join('\n') !== now.rest.join('\n')) {
    const odd = now.rest.find(l => !was.rest.includes(l)) ?? was.rest.find(l => !now.rest.includes(l)) ?? ''
    return `only pending lines "- [ ] <end state> :: check: <command>" may change here, each on one line, not: "${odd.slice(0, 100)}"`
  }
  const same = new Set(was.items.map(l => l.text))
  const seen = new Set<string>()
  for (const l of now.items) {
    if (seen.has(l.item.condition)) return `two lines say the same: "${l.item.condition.slice(0, 100)}"`
    seen.add(l.item.condition)
    if (same.has(l.text)) continue
    if (l.item.mark !== ' ') return `a line is not marked done or blocked by hand: "${l.item.condition.slice(0, 100)}"`
    if (l.item.check === undefined) return `a changed line needs its \`:: check:\`: "${l.item.condition.slice(0, 100)}"`
  }
  return newFaults([plan, before], [plan, after])
}
