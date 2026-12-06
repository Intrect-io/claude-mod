// Created: 2026-12-07
// Purpose: Pure cases for 1.25.0: the `:: pr:` queue field, who may adopt a PR, merge_pr's
//   origin gate, the carry line of a PR that cannot land, adopted items beside the milestones,
//   and the deny file no longer matching read-only commands.
// Dependencies: claude-code/testing
// Test Status: run by `claude plugin test auto-claude`
import { describe, expect, test } from 'claude-code/testing'
import { markItem, nextPending, parseQueue } from './queue'
import { carryLine, drillMergeReply, mergeToolRefusal, unadoptable } from './register'
import { adoptedOpen, inFlight, unfinished } from './ship'
import { checkBash, onlyReads } from './guard'
import type { ShipItem } from '../types'

const item = (over: Partial<ShipItem>): ShipItem => ({ goal: 'g', headRef: 'goal/01-g', branch: 'goal/01-g', state: 'ci', red: 0, since: 0, ...over })

describe(':: pr: queue field', () => {
  test('parsed wherever it stands, kept through markItem, and never built', () => {
    const text = '- [ ] parser lands :: check: pytest -q :: pr: 116\n- [ ] other :: check: true :: pr: #9 :: base: origin/x\n- [ ] plain :: check: true'
    const items = parseQueue(text)
    expect(items[0]).toMatchObject({ condition: 'parser lands', check: 'pytest -q', pr: 116 })
    expect(items[1]).toMatchObject({ condition: 'other', check: 'true', pr: 9, base: 'origin/x' })
    expect(items[2]!.pr).toBeUndefined()
    const marked = markItem(text, 'parser lands', 'x', 'adopted PR #116')
    expect(parseQueue(marked)[0]).toMatchObject({ mark: 'x', pr: 116, check: 'pytest -q' })
    expect(nextPending(items, i => i.pr === undefined)?.condition).toBe('plain')
  })
})

describe('adoption', () => {
  const open = { state: 'OPEN', headRefName: 'feat/x', isCrossRepository: false }
  test('only an open, same-repository PR not shipping already', () => {
    expect(unadoptable(open, 'main', [], 5)).toBeUndefined()
    expect(unadoptable({ ...open, state: 'MERGED' }, 'main', [], 5)).toContain('merged, not open')
    expect(unadoptable({ ...open, state: 'MISSING' }, 'main', [], 5)).toContain('does not exist')
    expect(unadoptable({ ...open, isCrossRepository: true }, 'main', [], 5)).toContain('fork')
    expect(unadoptable({ ...open, headRefName: 'main' }, 'main', [], 5)).toContain('from main itself')
    expect(unadoptable(open, 'main', [item({ pr: 5 })], 5)).toContain('already shipping')
    expect(unadoptable(open, 'main', [item({ pr: 5, state: 'held' })], 5)).toBeUndefined()
  })
  test('merge_pr counts only in a turn the person opened', () => {
    expect(mergeToolRefusal('composer')).toBeUndefined()
    expect(mergeToolRefusal('bridge')).toBeUndefined()
    for (const o of ['plugin', 'task-notification', 'peer', 'scheduled-trigger', undefined]) expect(mergeToolRefusal(o)).toContain('Refused')
  })
  test('merge_pr in a drill: an eval turn (sdk) stands for the person, records nothing; a plugin turn is refused', () => {
    expect(drillMergeReply('sdk', 12)).toContain('Drill: PR #12 would be queued')
    expect(drillMergeReply('composer', 12)).toContain('Nothing was recorded')
    expect(drillMergeReply('plugin', 12)).toContain('Refused')
  })
  test('a PR that cannot land is carried onto a goal branch from its head', () => {
    const line = carryLine({ goal: 'parser lands', pr: 116, check: 'pytest -q', headRef: 'feat/x' }, 'CI failed', 'origin')
    expect(parseQueue(line)[0]).toMatchObject({ check: 'pytest -q', base: 'origin/feat/x' })
    expect(parseQueue(line)[0]!.pr).toBeUndefined()
    expect(line).toContain("Carry PR #116's work")
  })
  test('adopted items ship beside the milestones: never in flight, never stacked on', () => {
    const ships = [item({ adopted: 'plan', pr: 3, headRef: 'feat/x' }), item({ state: 'push' })]
    expect(inFlight(ships)?.headRef).toBe('goal/01-g')
    expect(unfinished(ships)).toHaveLength(1)
    expect(adoptedOpen(ships).map(s => s.pr)).toEqual([3])
    expect(adoptedOpen([item({ adopted: 'person', state: 'merged' })])).toHaveLength(0)
  })
})

describe('deny file on read-only commands', () => {
  const ctx = { worktree: '/repo/worktrees/goal-01', extraDeny: ['\\bgh\\s+pr\\s+merge\\b'] }
  test('a reader naming a denied command passes; running it does not', () => {
    expect(onlyReads("grep -n '^gh pr merge' .claude/goal-loop.deny")).toBe(true)
    expect(onlyReads('git log --grep "gh pr merge"')).toBe(true)
    expect(onlyReads('gh pr merge 3')).toBe(false)
    expect(onlyReads("echo 'gh pr merge 3' | sh")).toBe(false)
    expect(onlyReads('grep x f | xargs gh pr merge')).toBe(false)
    expect(onlyReads("sed -i 's/a/b/' f")).toBe(false)
    expect(onlyReads('cat a > b')).toBe(false)
    expect(onlyReads('grep $(gh pr merge 3) f')).toBe(false)
    expect(checkBash("grep -n '^gh pr merge' f", ctx as never)).toBeUndefined()
    expect(checkBash('gh pr merge 3', ctx as never)).toContain('goal-loop.deny')
    expect(checkBash("echo 'gh pr merge 3' | sh", ctx as never)).toContain('goal-loop.deny')
  })
})
