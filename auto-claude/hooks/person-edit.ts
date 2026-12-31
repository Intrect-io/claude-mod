// What the person just said may be written into the run's plan while a milestone is built.
//
// A milestone writes only in its worktree, and .claude/auto-plan.md and goals.md lie outside
// it, so a decision the person typed during a milestone reached neither. On 2026-12-31 the edit
// of one such decision was refused 26 s after it was typed; the plan went on saying the opposite
// until the person started the run over. In five days 20 such edits were refused. Now the model may make them, with the Edit tool, in a turn in which the person
// spoke, and the whole result is checked: only ## Decisions and pending lines may differ.

import { parseQueue } from './queue'

export type PlanFile = 'plan' | 'queue'

// The file as the call would leave it; undefined when the call would not apply (the tool says why).
export function edited(before: string, input: Record<string, unknown>): string | undefined {
  if (typeof input.content === 'string') return input.content
  const from = input.old_string
  const to = input.new_string
  if (typeof from !== 'string' || typeof to !== 'string' || from === '' || !before.includes(from)) return undefined
  return input.replace_all === true ? before.split(from).join(to) : before.replace(from, () => to)
}

const DECISIONS = /^## Decisions\b[^\n]*\n[\s\S]*?(?=^## |(?![\s\S]))/m
const outsideDecisions = (plan: string) => plan.replace(DECISIONS, '## Decisions\n')

export function planEditError(before: string, after: string): string | undefined {
  if (!DECISIONS.test(after)) return 'the ## Decisions section is gone'
  return outsideDecisions(before).trim() === outsideDecisions(after).trim() ? undefined : 'only ## Decisions may change here; ## Goal, the Final check, Deploy and the milestones stand until the plan is made again'
}

// `held`: lines the driver counts on word for word (the one being built, its own fix lines).
export function queueEditError(before: string, after: string, held: readonly string[]): string | undefined {
  const raw = (text: string) => {
    const lines = text.split('\n')
    return parseQueue(text).map(item => ({ item, text: lines[item.line]!.trim() }))
  }
  const was = raw(before)
  const now = raw(after)
  const left = new Map<string, number>()
  for (const l of now) left.set(l.text, (left.get(l.text) ?? 0) + 1)
  for (const l of was) {
    if (l.item.mark === ' ' && !held.includes(l.item.condition)) continue
    const n = left.get(l.text) ?? 0
    if (n === 0) return `${l.item.mark === ' ' ? 'the line being built or repaired' : 'a done or blocked line'} must stay as it is: "${l.item.condition.slice(0, 100)}"`
    left.set(l.text, n - 1)
  }
  const same = new Set(was.map(l => l.text))
  const seen = new Set<string>()
  for (const l of now) {
    if (seen.has(l.item.condition)) return `two lines say the same: "${l.item.condition.slice(0, 100)}"`
    seen.add(l.item.condition)
    if (same.has(l.text)) continue
    if (l.item.mark !== ' ') return `a line is not marked done or blocked by hand: "${l.item.condition.slice(0, 100)}"`
    if (l.item.check === undefined && l.item.pr === undefined) return `a changed line needs its \`:: check:\`: "${l.item.condition.slice(0, 100)}"`
  }
  return undefined
}
