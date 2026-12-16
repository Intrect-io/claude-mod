// Created: 2026-12-16
// Purpose: How measurable a plan's climb is (1.65.0), the score ambition-eval gives a plan beside
//   its judge: a rung bullet under ## Decisions is measured when it names a reading and quotes a
//   command one of the plan's checks runs.
// Dependencies: hooks/plan.ts (finalCheckOf), hooks/queue.ts (parseQueue)
// Test Status: hooks/ambition.test.ts, the (1.65.0) plugin tests
import { finalCheckOf } from './plan'
import { parseQueue } from './queue'

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()

export function decisionItems(plan: string): string[] {
  const section = plan.split(/^## Decisions[^\n]*\n/m)[1]?.split(/^## /m)[0] ?? ''
  const items: string[] = []
  for (const line of section.split('\n')) {
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(line) && !/^\s{2,}/.test(line)) items.push(line)
    else if (line.trim() !== '' && items.length > 0) items[items.length - 1] += ` ${line}`
  }
  return items.map(squash)
}

export function planChecks(plan: string, queue: string): string[] {
  const checks = parseQueue(queue).map(i => i.check).filter((c): c is string => c !== undefined)
  const final = finalCheckOf(plan)
  return [...(final !== undefined ? [final] : []), ...checks].map(squash)
}

const isRung = (item: string): boolean => /\brungs?\b|\bclimb/i.test(item)

export function checkedCommands(item: string, checks: readonly string[]): string[] {
  return [...item.matchAll(/`([^`]+)`/g)]
    .map(m => squash(m[1]!))
    .filter(c => c.split(' ').length >= 2 && checks.some(check => check.includes(c)))
}

export function hasReading(item: string): boolean {
  const prose = item
    .replace(/`[^`]*`/g, ' ')
    .replace(/^(?:[-*]|\d+\.)\s+/, '')
    .replace(/\b(?:rungs?|milestones?|steps?|phases?|rounds?|runs?)\s*#?\d+/gi, ' ')
    .replace(/\(\d+\)|(?<![\w.])\d+\)/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?/g, ' ')
    .replace(/\bv?\d+\.\d+\.\d+\b/g, ' ')
    .replace(/#\d+/g, ' ')
  if (/(?<![\w.-])\d+(?:\.\d+)?(?:%|\/\d+)?(?![\w-])/.test(prose)) return true
  const verdict = '(?:pass(?:es|ed)?|fail(?:s|ed)?|match(?:es|ed)?|exit(?:s|ed)? 0|agree[sd]?)'
  return new RegExp(`\\b(?:all|every|none of|no)\\b[^.;]{0,80}?\\b${verdict}\\b|\\b${verdict}\\b[^.;]{0,40}?\\b(?:on|for|over) (?:all|every|each)\\b`, 'i').test(prose)
}

export function measuredRungs(plan: string, queue: string): string[] {
  const checks = planChecks(plan, queue)
  return decisionItems(plan).filter(item => isRung(item) && hasReading(item) && checkedCommands(item, checks).length > 0)
}
