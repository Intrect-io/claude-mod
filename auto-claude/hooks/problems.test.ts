// Created: 2026-12-15
// Purpose: The problems ledger (auto-claude/eval/problems.json, mirrored by scripts/sync-shared.ts
//   into problems-ledger.ts) stands: every entry has a disposition, names only tests and files
//   that exist, and no repo and ts repeat; and the check catches each of those faults.
// Dependencies: claude-code/testing
// Test Status: run by `claude plugin test auto-claude`
import { describe, expect, test } from 'claude-code/testing'
import { FOUND_PATHS, FOUND_TESTS, LEDGER } from './problems-ledger'
import { ledgerIssues, passedTitles, problemEvents, scanIssues } from './problems'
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

describe('the problems scan (problems)', () => {
  const FROM = '2026-12-01T00:00:00Z'
  const UNTIL = '2026-12-16T09:15:00Z'
  const ev = (ts: string, kind = 'harness', detail = 'the guard refused a shared path') => JSON.stringify({ ts, event: 'problem', kind, detail })
  const other = JSON.stringify({ ts: '2026-12-15T00:30:00Z', event: 'met', goal: 'g' })
  const live = { repo: 'claude-mod', text: [other, ev('2026-12-15T00:33:39Z'), '{"ts":"2026-12-15T01:00:00Z","event":"prob'].join('\n') }
  const snap = { repo: 'claude-mod', text: [ev('2026-12-14T10:00:00Z'), ev('2026-12-15T00:33:39Z')].join('\n') }
  const pass = `(pass) waits on compute (:: after:, wait_until) > ${GUARD} [101.92ms]\n(fail) the problems ledger (problems) > another test (problems) [1.00ms]\n`
  test('an event in no ledger entry is named by its repo and ts; one with an entry is not (problems)', () => {
    const events = problemEvents([live], FROM, UNTIL)
    expect(events.map(e => `${e.repo}|${e.ts}`)).toEqual(['claude-mod|2026-12-15T00:33:39Z'])
    expect(scanIssues(events, [fixed], passedTitles(pass), FROM, UNTIL)).toEqual([])
    expect(scanIssues(events, [], passedTitles(pass), FROM, UNTIL)).toEqual(['claude-mod|2026-12-15T00:33:39Z: no entry in the ledger (harness: the guard refused a shared path)'])
    expect(scanIssues(events, [{ ...fixed, repo: 'de-artifact' }], passedTitles(pass), FROM, UNTIL)[0]).toBe('claude-mod|2026-12-15T00:33:39Z: no entry in the ledger (harness: the guard refused a shared path)')
  })
  test('a fixed entry whose test is not a (pass) line is named; a failed line or a longer title does not count as its pass (problems)', () => {
    const events = problemEvents([live], FROM, UNTIL)
    expect(passedTitles(pass)).toEqual([`waits on compute (:: after:, wait_until) > ${GUARD}`])
    expect(scanIssues(events, [fixed], [], FROM, UNTIL)).toEqual([`claude-mod|2026-12-15T00:33:39Z: names a test that did not pass: ${GUARD}`])
    expect(scanIssues(events, [{ ...fixed, tests: ['another test (problems)'] }], passedTitles(pass), FROM, UNTIL)).toEqual(['claude-mod|2026-12-15T00:33:39Z: names a test that did not pass: another test (problems)'])
    expect(scanIssues(events, [{ ...fixed, tests: ['the current one (1.56.0)'] }], passedTitles(pass), FROM, UNTIL)).toEqual(['claude-mod|2026-12-15T00:33:39Z: names a test that did not pass: the current one (1.56.0)'])
    expect(scanIssues(events, [{ ...outside, repo: 'claude-mod', ts: '2026-12-15T00:33:39Z' }], [], FROM, UNTIL)).toEqual([])
  })
  test('an event only in a snapshot counts once, beside the same event in the live log; a torn line and events outside the window are left out (problems)', () => {
    const events = problemEvents([live, snap, { repo: 'claude-mod', text: ev('2026-12-14T10:00:00Z') }], '2026-12-14T00:00:00Z', UNTIL)
    expect(events.map(e => `${e.repo}|${e.ts}`)).toEqual(['claude-mod|2026-12-14T10:00:00Z', 'claude-mod|2026-12-15T00:33:39Z'])
    expect(problemEvents([snap], '2026-12-14T10:00:01Z', '2026-12-15T00:33:38Z')).toEqual([])
    expect(scanIssues(events, [fixed], passedTitles(pass), '2026-12-14T00:00:00Z', UNTIL)).toEqual(['claude-mod|2026-12-14T10:00:00Z: no entry in the ledger (harness: the guard refused a shared path)'])
  })
  test('a ledger entry in the window that matches no event is named, one outside the window is not (problems)', () => {
    const events = problemEvents([live], FROM, UNTIL)
    const typo = { ...outside, ts: '2026-12-15T11:11:09Z' }
    expect(scanIssues(events, [fixed, typo], passedTitles(pass), FROM, UNTIL)).toEqual(['Neuro|2026-12-15T11:11:09Z: matches no problem event in the logs read'])
    expect(scanIssues(events, [fixed, { ...typo, ts: '2026-12-17T00:00:00Z' }], passedTitles(pass), FROM, UNTIL)).toEqual([])
  })
  test('the ledger holds the 20 problems reported from 2026-12-01 to 2026-12-16T09:15:00Z, the double count fixed and each open one naming the line that fixes it (problems)', () => {
    const inRun2 = LEDGER.filter(p => Date.parse(p.ts) >= Date.parse(FROM) && Date.parse(p.ts) <= Date.parse(UNTIL))
    expect(inRun2).toHaveLength(20)
    const doubleCount = inRun2.find(p => p.repo === 'claude-mod' && p.ts === '2026-12-16T09:14:33Z')
    expect(doubleCount?.disposition).toBe('fixed')
    expect(doubleCount?.tests?.length).toBeGreaterThan(0)
    for (const p of inRun2.filter(e => e.disposition === 'open')) expect(p.reason).toMatch(/1\.6[78]\.0/)
  })
  test('the ledger holds the 20 problems reported after that up to 2026-12-17T02:17:00Z: the commit in a left worktree fixed by 1.71.0 tests, the held CI by 1.70.0 tests alone, what run 3 found and did not fix left open, and no reason written twice (problems)', () => {
    const inRun3 = LEDGER.filter(p => Date.parse(p.ts) > Date.parse(UNTIL) && Date.parse(p.ts) <= Date.parse('2026-12-17T02:17:00Z'))
    expect(inRun3).toHaveLength(20)
    const at = (repo: string, ts: string) => inRun3.find(p => p.repo === repo && p.ts === ts)
    const leftWorktree = at('claude-mod', '2026-12-16T13:24:21Z')
    expect(leftWorktree?.disposition).toBe('fixed')
    expect(leftWorktree?.tests?.length).toBeGreaterThan(0)
    expect(leftWorktree?.tests?.every(t => t.endsWith('(1.71.0)'))).toBe(true)
    const heldCi = at('de-leak-rt', '2026-12-16T16:01:07Z')
    expect(heldCi?.disposition).toBe('fixed')
    expect(heldCi?.tests?.length).toBeGreaterThan(0)
    expect(heldCi?.tests?.every(t => t.endsWith('(1.70.0)'))).toBe(true)
    expect(heldCi?.note).toContain('13:09:53Z')
    for (const [repo, ts] of [['claude-mod', '2026-12-16T10:55:44Z'], ['claude-mod', '2026-12-16T10:13:15Z'], ['de-artifact', '2026-12-16T14:59:52Z']] as const) {
      expect(at(repo, ts)?.disposition).toBe('open')
      expect(at(repo, ts)?.reason).toContain('A fix would')
    }
    const said = inRun3.map(p => p.reason ?? p.note ?? '')
    expect(said.every(s => s.length >= 40)).toBe(true)
    expect(new Set(said).size).toBe(20)
  })
  test('the ledger holds the 20 problems reported after that up to 2026-12-17T12:33:00Z: the Final check cut fixed by (1.72.0) tests, the earlier fixes left to their own versions, the harness halves still open and each with what would fix it (problems)', () => {
    const inRound2 = LEDGER.filter(p => Date.parse(p.ts) > Date.parse('2026-12-17T02:17:00Z') && Date.parse(p.ts) <= Date.parse('2026-12-17T12:33:00Z'))
    expect(inRound2).toHaveLength(20)
    const at = (repo: string, ts: string) => inRound2.find(p => p.repo === repo && p.ts === ts)
    const cut = at('claude-mod', '2026-12-17T11:41:10Z')
    expect(cut?.disposition).toBe('fixed')
    expect(cut?.tests?.length).toBeGreaterThan(0)
    expect(cut?.tests?.every(t => t.endsWith('(1.72.0)'))).toBe(true)
    // The planning reminder of 04:54:20Z: only what its own case reports (a turn that is open, and
    // the workflow whose background guard lapsed), so 1.69.0's tests are named and no other.
    const reminder = at('claude-mod', '2026-12-17T04:54:20Z')
    expect(reminder?.disposition).toBe('fixed')
    expect(reminder?.tests?.every(t => t.endsWith('(1.69.0)'))).toBe(true)
    // The run stopped while its planner worked is not fixed by a test: it needs the reload itself.
    expect(at('claude-mod', '2026-12-17T12:31:59Z')?.disposition).toBe('open')
    expect(at('claude-mod', '2026-12-17T12:31:59Z')?.reason).toContain('self-reload-skipped')
    // A milestone check cut at loop.ts's 600 s is not 1.72.0's to fix: its harness half stays open.
    for (const ts of ['2026-12-17T06:01:12Z', '2026-12-17T09:09:33Z']) {
      expect(at('claude-mod', ts)?.disposition).toBe('open')
      expect(at('claude-mod', ts)?.reason).toContain('loop.ts')
    }
    // The two earlier fixes name their own version's passing tests.
    expect(at('claude-mod', '2026-12-17T08:07:33Z')?.tests?.every(t => t.endsWith('(1.67.0)'))).toBe(true)
    expect(at('claude-mod', '2026-12-17T08:32:33Z')?.tests?.every(t => t.endsWith('(1.68.0)'))).toBe(true)
    const said = inRound2.map(p => p.reason ?? p.note ?? '')
    expect(said.every(s => s.length >= 40)).toBe(true)
    expect(new Set(said).size).toBe(20)
  })
})
