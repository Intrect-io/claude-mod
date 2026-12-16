// Created: 2026-12-16
// Purpose: Check the problems ledger (auto-claude/eval/problems.json) against the logs themselves.
//   Reads every <repo>/.claude/goal-loop.log under the dev folder and every snapshot
//   <cache>/problems-*/<repo>/goal-loop.log (a log keeps only its last 2000 lines, so an old
//   event may be only in a snapshot), takes each `problem` event from --from to --until, and
//   exits 1 naming every event with no ledger entry, every ledger entry in that window that
//   matches no event, and every test a fixed entry names that is not a (pass) line of the
//   plugin test output given with --pass.
// Usage: bun auto-claude/eval/problems-scan.ts --until <iso> --pass <plugin-test output>
//   [--from <iso>] [--ledger <problems.json>] [--dev <dir>] [--cache <dir>]
// Dependencies: bun; auto-claude/hooks/problems.ts
// Test Status: matching tested by the (problems) plugin tests; run on this Mac's logs by the run-2 Final check
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { passedTitles, problemEvents, scanIssues } from '../hooks/problems'
import type { Problem, RepoLog } from '../hooks/problems'

const args = process.argv.slice(2)
const arg = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const until = arg('until')
const passFile = arg('pass')
if (until === undefined || passFile === undefined || Number.isNaN(Date.parse(until))) {
  console.error('usage: bun auto-claude/eval/problems-scan.ts --until <iso> --pass <plugin-test output> [--from <iso>] [--ledger <file>] [--dev <dir>] [--cache <dir>]')
  process.exit(2)
}
const from = arg('from') ?? '2026-12-01T00:00:00Z'
const ledgerFile = arg('ledger') ?? join(import.meta.dir, 'problems.json')
const dev = arg('dev') ?? join(homedir(), 'dev')
const cache = arg('cache') ?? join(homedir(), '.cache', 'auto-claude')

const dirs = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name) : [])
const live = dirs(dev).map(repo => ({ repo, path: join(dev, repo, '.claude', 'goal-loop.log') }))
const snaps = dirs(cache)
  .filter(d => d.startsWith('problems-'))
  .flatMap(snap => dirs(join(cache, snap)).map(repo => ({ repo, path: join(cache, snap, repo, 'goal-loop.log') })))
const read = (files: { repo: string; path: string }[]): RepoLog[] => files.filter(f => existsSync(f.path)).map(f => ({ repo: f.repo, text: readFileSync(f.path, 'utf8') }))
const liveLogs = read(live)
const snapLogs = read(snaps)
if (liveLogs.length + snapLogs.length === 0) {
  console.error(`problems-scan: no goal-loop.log under ${dev}/*/.claude or ${cache}/problems-*/*: nothing to check`)
  process.exit(1)
}

const ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')) as Problem[]
const passLines = passedTitles(readFileSync(passFile, 'utf8'))
const events = problemEvents([...liveLogs, ...snapLogs], from, until)
const inLive = new Set(problemEvents(liveLogs, from, until).map(e => `${e.repo}|${e.ts}`))
const snapOnly = events.filter(e => !inLive.has(`${e.repo}|${e.ts}`))

console.log(`problems-scan: ${liveLogs.length} live logs and ${snapLogs.length} snapshot logs read; ${events.length} problem events from ${from} to ${until} (${snapOnly.length} only in a snapshot); ${ledger.length} ledger entries; ${passLines.length} (pass) lines in ${passFile}`)
for (const e of snapOnly) console.log(`  only in a snapshot: ${e.repo}|${e.ts}`)
const issues = scanIssues(events, ledger, passLines, from, until)
if (passLines.length === 0) issues.unshift(`${passFile} has no (pass) lines: give the output of bash scripts/plugin-test.sh auto-claude`)
for (const issue of issues) console.log(`  ${issue}`)
if (issues.length > 0) {
  console.log(`problems-scan: ${issues.length} issue(s)`)
  process.exit(1)
}
console.log('problems-scan: every problem event has a ledger entry, and every fixed entry names tests that passed')
