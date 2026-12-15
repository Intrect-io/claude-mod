// Created: 2026-12-15
// Purpose: The problems ledger (auto-claude/eval/problems.json, mirrored by scripts/sync-shared.ts
//   into problems-ledger.ts) stands: every entry has a disposition, names only tests and files
//   that exist, and no repo and ts repeat; and the check catches each of those faults.
// Dependencies: claude-code/testing
// Test Status: run by `claude plugin test auto-claude`
import { describe, expect, test } from 'claude-code/testing'
import { FOUND_PATHS, FOUND_TESTS, LEDGER } from './problems-ledger'
import { ledgerIssues } from './problems'
import type { Problem } from './problems'

const GUARD = 'a turn opened by a milestone that is no longer current cannot record a wait on the current one (1.56.0)'
const fixed: Problem = { repo: 'claude-mod', ts: '2026-12-15T00:33:39Z', kind: 'harness', detail: 'wait_until attached to the wrong milestone', disposition: 'fixed', tests: [GUARD] }
const outside: Problem = { repo: 'Neuro', ts: '2026-12-15T11:11:08Z', kind: 'environment', detail: 'keychain search list narrowed', disposition: 'outside', reason: 'A runner job on this Mac narrows the keychain search list; the fix belongs to that runner.' }
const issues = (ledger: Problem[]) => ledgerIssues(ledger, [GUARD], ['scripts/plugin-test.test.sh'])

describe('the problems ledger (problems)', () => {
  test('every reported problem in the ledger has a disposition, names only tests and files that exist, and no repo and ts repeat (problems)', () => {
    expect(ledgerIssues(LEDGER, FOUND_TESTS, FOUND_PATHS)).toEqual([])
    expect(LEDGER.length).toBeGreaterThanOrEqual(14)
  })
  test('an entry with no disposition is a fault (problems)', () => {
    expect(issues([fixed, outside])).toEqual([])
    expect(issues([{ ...fixed, disposition: undefined }])).toEqual(['claude-mod|2026-12-15T00:33:39Z: no disposition (fixed, outside or open)'])
    expect(issues([{ ...fixed, disposition: 'done' as never }])).toEqual(['claude-mod|2026-12-15T00:33:39Z: no disposition (fixed, outside or open)'])
  })
  test('an entry naming a test or a file that does not exist is a fault (problems)', () => {
    const renamed = `${GUARD.slice(0, -9)} again (1.56.0)`
    expect(issues([{ ...fixed, tests: [renamed] }])).toEqual([`claude-mod|2026-12-15T00:33:39Z: names a test that does not exist: ${renamed}`])
    expect(issues([{ ...fixed, tests: ['short (1.56.0)'] }])).toEqual(['claude-mod|2026-12-15T00:33:39Z: test name "short (1.56.0)" is shorter than 20 characters'])
    expect(issues([{ ...fixed, tests: [], commands: ['bash scripts/gone.sh'] }])).toEqual(['claude-mod|2026-12-15T00:33:39Z: command names a file that does not exist: scripts/gone.sh'])
    expect(issues([{ ...fixed, tests: [], commands: ['bash scripts/plugin-test.test.sh'] }])).toEqual([])
  })
  test('a repo and ts that repeat are a fault (problems)', () => {
    expect(issues([fixed, outside, { ...fixed }])).toEqual(['claude-mod|2026-12-15T00:33:39Z: repeats a repo and ts'])
    expect(issues([fixed, { ...fixed, repo: 'de-artifact' }])).toEqual([])
  })
  test('fixed needs a guard; outside and open need a reason of a sentence; detail keeps its first 200 characters (problems)', () => {
    expect(issues([{ ...fixed, tests: [] }])).toEqual(['claude-mod|2026-12-15T00:33:39Z: fixed with no test or command that guards it'])
    expect(issues([{ ...outside, reason: 'runner' }])).toEqual(['Neuro|2026-12-15T11:11:08Z: outside without a reason of at least one sentence'])
    expect(issues([{ ...outside, disposition: 'open', reason: undefined }])).toEqual(['Neuro|2026-12-15T11:11:08Z: open without a reason of at least one sentence'])
    expect(issues([{ ...outside, detail: 'x'.repeat(201) }])).toEqual(['Neuro|2026-12-15T11:11:08Z: detail is over 200 characters'])
  })
})
