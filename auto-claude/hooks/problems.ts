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

export type RepoLog = { repo: string; text: string }
export type ProblemEvent = { repo: string; ts: string; kind: string; detail: string }

export function problemEvents(logs: readonly RepoLog[], from: string, until: string): ProblemEvent[] {
  const lo = Date.parse(from)
  const hi = Date.parse(until)
  const events = new Map<string, ProblemEvent>()
  for (const log of logs) {
    for (const line of log.text.split('\n')) {
      let e: { event?: unknown; ts?: unknown; kind?: unknown; detail?: unknown }
      try {
        e = JSON.parse(line) as typeof e
      } catch {
        continue
      }
      if (e === null || typeof e !== 'object' || e.event !== 'problem' || typeof e.ts !== 'string') continue
      const at = Date.parse(e.ts)
      if (!(at >= lo && at <= hi)) continue
      const key = `${log.repo}|${e.ts}`
      if (!events.has(key)) events.set(key, { repo: log.repo, ts: e.ts, kind: typeof e.kind === 'string' ? e.kind : '', detail: typeof e.detail === 'string' ? e.detail : '' })
    }
  }
  return [...events.values()].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) || a.repo.localeCompare(b.repo))
}

export function passedTitles(output: string): string[] {
  const titles: string[] = []
  for (const line of output.split('\n')) {
    const m = /^\(pass\) (.*?)(?: \[[^\]]*\])?\s*$/.exec(line)
    if (m !== null) titles.push(m[1]!)
  }
  return titles
}

const passed = (title: string, lines: readonly string[]): boolean => lines.some(l => l === title || l.endsWith(` > ${title}`))

export function scanIssues(events: readonly ProblemEvent[], ledger: readonly Problem[], passLines: readonly string[], from: string, until: string): string[] {
  const issues: string[] = []
  const entries = new Set(ledger.map(p => `${p.repo}|${p.ts}`))
  const logged = new Set(events.map(e => `${e.repo}|${e.ts}`))
  for (const e of events) {
    const key = `${e.repo}|${e.ts}`
    if (!entries.has(key)) issues.push(`${key}: no entry in the ledger (${e.kind}: ${e.detail.slice(0, 100)})`)
  }
  for (const p of ledger) {
    const key = `${p.repo}|${p.ts}`
    const at = Date.parse(p.ts)
    if (at >= Date.parse(from) && at <= Date.parse(until) && !logged.has(key)) issues.push(`${key}: matches no problem event in the logs read`)
    if (p.disposition !== 'fixed') continue
    for (const t of p.tests ?? []) if (!passed(t, passLines)) issues.push(`${key}: names a test that did not pass: ${t}`)
  }
  return issues
}
