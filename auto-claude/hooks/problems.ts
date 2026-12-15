// The problems ledger: every problem a run reported (report_problem), with what became of it.
// auto-claude/eval/problems.json is the ledger; scripts/sync-shared.ts mirrors it into
// problems-ledger.ts, with which of its tests and command paths exist, because a plugin test
// cannot read a file.

export type Disposition = 'fixed' | 'outside' | 'open'

export type Problem = {
  repo: string
  ts: string
  kind: string
  detail: string
  disposition?: Disposition
  tests?: string[]
  commands?: string[]
  reason?: string
  note?: string
}

export const DISPOSITIONS: readonly Disposition[] = ['fixed', 'outside', 'open']
export const DETAIL_CHARS = 200
const MIN_TEST_NAME = 20
const MIN_REASON = 40

export const pathsOf = (command: string): string[] => command.split(/\s+/).filter(t => t.includes('/'))

// What is wrong with the ledger, one line per fault; empty when every entry stands.
// `tests` are the test titles found in the mod's test files, `paths` the command paths that exist.
export function ledgerIssues(ledger: readonly Problem[], tests: readonly string[], paths: readonly string[]): string[] {
  const issues: string[] = []
  const seen = new Set<string>()
  const found = new Set(tests)
  const there = new Set(paths)
  for (const p of ledger) {
    const key = `${p.repo}|${p.ts}`
    if (seen.has(key)) issues.push(`${key}: repeats a repo and ts`)
    seen.add(key)
    if (p.detail.length > DETAIL_CHARS) issues.push(`${key}: detail is over ${DETAIL_CHARS} characters`)
    if (p.disposition === undefined || !DISPOSITIONS.includes(p.disposition)) {
      issues.push(`${key}: no disposition (fixed, outside or open)`)
      continue
    }
    for (const t of p.tests ?? []) {
      if (t.length < MIN_TEST_NAME) issues.push(`${key}: test name "${t}" is shorter than ${MIN_TEST_NAME} characters`)
      else if (!found.has(t)) issues.push(`${key}: names a test that does not exist: ${t}`)
    }
    for (const c of p.commands ?? []) {
      const missing = pathsOf(c).filter(path => !there.has(path))
      if (pathsOf(c).length === 0) issues.push(`${key}: command names no file: ${c}`)
      for (const path of missing) issues.push(`${key}: command names a file that does not exist: ${path}`)
    }
    if (p.disposition === 'fixed') {
      if ((p.tests ?? []).length + (p.commands ?? []).length === 0) issues.push(`${key}: fixed with no test or command that guards it`)
    } else if ((p.reason ?? '').trim().length < MIN_REASON || !/[.!?]$/.test((p.reason ?? '').trim())) {
      issues.push(`${key}: ${p.disposition} without a reason of at least one sentence`)
    }
  }
  return issues
}
