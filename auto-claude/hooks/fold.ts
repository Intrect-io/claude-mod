// The prompts auto-claude submits (kickoffs, retries, plan nudges) run to dozens of lines and
// bury the conversation. Their transcript row is folded to the headline; ctrl+o shows the full
// text, and the model still reads every word, since a UserMessage rewrite changes the row alone.
import type { Register } from 'claude-code'

export const PLUGIN = 'auto-claude'
export const HEADLINE_MAX = 120

const MARKER = /^\[auto-claude[\] ]/

// A short label line ending in ':' (a Stop hook's "Stop hook feedback:") joins the line after it.
function headLines(text: string): { head: string; rest: number } {
  const lines = text.split('\n').map(l => l.trim()).filter(l => l !== '')
  const joined = lines.length > 1 && lines[0].endsWith(':') && [...lines[0]].length <= 40
  return { head: joined ? `${lines[0]} ${lines[1]}` : (lines[0] ?? ''), rest: lines.length - (joined ? 2 : 1) }
}

export function foldText(text: string): string {
  const { head, rest } = headLines(text)
  if (head === '') return text
  const chars = [...head]
  const headline = chars.length > HEADLINE_MAX ? `${chars.slice(0, HEADLINE_MAX - 1).join('')}…` : head
  if (rest <= 0 && headline === head) return text
  return rest <= 0 ? `${headline} (ctrl+o for all)` : `${headline} (+${rest} more line${rest === 1 ? '' : 's'}, ctrl+o for all)`
}

type Origin = { kind: string; name?: string }

// A row this plugin submitted, or a re-prompt that is not the person's own typing and opens
// with auto-claude's marker (a Stop hook's feedback carries no plugin stamp).
export function isOurs(origin: Origin, text: string): boolean {
  if (origin.kind === 'plugin') return origin.name === PLUGIN
  if (origin.kind === 'composer' || origin.kind === 'bridge') return false
  return MARKER.test(headLines(text).head.replace(/^Stop hook feedback:\s*/i, ''))
}

export const registerPromptFold = (on: Parameters<Register>[0]): void => {
  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    const { text, origin, isExpanded } = e.props
    if (isExpanded || !isOurs(origin, text)) return next(e)
    const folded = foldText(text)
    return folded === text ? next(e) : next({ ...e, props: { ...e.props, text: folded } })
  })
}
