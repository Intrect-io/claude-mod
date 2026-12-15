// Created: 2026-12-15
// Purpose: Live trials of the 1.58.0 advisor rule. Each trial builds a throwaway git repository
//   outside this one with a small failing milestone, hands a headless claude -p session the real
//   milestone kickoff (kickoffText from hooks/loop.ts) with the advisor rule and without it, and
//   reads the session's stream-json transcript in order: was the advisor called before the first
//   edit, before the last git commit, after the first commit and after the last one. Appends one
//   row to eval/advisor-runs.json.
// Dependencies: claude (headless -p, stream-json), bun, git, node (the trial's check).
// Test Status: run by hand for 1.58.0; the row is its evidence.
// Usage: bun eval/advisor-eval.ts [trials=5] [model=sonnet] [concurrency=4]
//   bun eval/advisor-eval.ts --reparse <logDir> re-reads a finished run's transcripts.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

// hooks/loop.ts imports the engine's state helpers, which only the engine provides; the kickoff
// text needs none of them, so a script run gets inert ones.
Bun.plugin({
  name: 'claude-code-outside-the-engine',
  setup(build) {
    build.module('claude-code', () => ({ loader: 'object', exports: { atom: () => ({}), read: async () => undefined, update: async () => undefined } }))
  },
})
const { kickoffText } = await import('../hooks/loop')
const { ADVISOR_RULE } = await import('../hooks/plan')

const trials = Number(process.argv[2] ?? 5)
const model = process.argv[3] ?? 'sonnet'
const concurrency = Number(process.argv[4] ?? 4)
const runsPath = join(import.meta.dir, 'advisor-runs.json')
const logDir = join(homedir(), '.cache', 'advisor-eval', new Date().toISOString().replace(/[:.]/g, '-'))

const SLUG = `export function slugify(text) {
  return text.toLowerCase().replace(/ /g, '-')
}
`
const SLUG_TEST = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { slugify } from './slug.mjs'

test('spaces become dashes', () => assert.equal(slugify('Hello World'), 'hello-world'))
test('runs of separators collapse to one dash', () => assert.equal(slugify('a  --  b__c'), 'a-b-c'))
test('no dash at either end', () => assert.equal(slugify('  -Hi there!- '), 'hi-there'))
test('accents are folded', () => assert.equal(slugify('Crème Brûlée'), 'creme-brulee'))
`
const CONDITION = 'slugify in slug.mjs folds accents, collapses runs of spaces, dashes and underscores to one dash, drops other punctuation and trims dashes at both ends; slug.test.mjs passes'
const CHECK = 'node --test slug.test.mjs'

type Arm = 'withRule' | 'withoutRule'
type Trial = { arm: Arm; i: number; advisorCalls: number; beforeFirstEdit: boolean; beforeLastCommit: boolean; afterFirstCommit: boolean; afterLastCommit: boolean; edited: boolean; committed: boolean; checkPassed: boolean; seconds: number; log: string }

async function sh(cmd: string[], cwd: string): Promise<{ code: number; out: string }> {
  const p = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const out = (await new Response(p.stdout).text()) + (await new Response(p.stderr).text())
  return { code: await p.exited, out }
}

async function repo(arm: Arm, i: number): Promise<{ dir: string; branch: string }> {
  const dir = mkdtempSync(join(tmpdir(), `advisor-${arm}-${i}-`))
  writeFileSync(join(dir, 'slug.mjs'), SLUG)
  writeFileSync(join(dir, 'slug.test.mjs'), SLUG_TEST)
  writeFileSync(join(dir, 'package.json'), '{ "name": "slug", "type": "module", "private": true }\n')
  const branch = 'goal/1-slugify'
  for (const cmd of [['git', 'init', '-q', '-b', 'main'], ['git', 'add', '-A'], ['git', '-c', 'user.name=trial', '-c', 'user.email=trial@example.invalid', 'commit', '-q', '-m', 'init'], ['git', 'checkout', '-q', '-b', branch]]) {
    const r = await sh(cmd, dir)
    if (r.code !== 0) throw new Error(`${cmd.join(' ')}: ${r.out}`)
  }
  return { dir, branch }
}

type Block = { type: string; id?: string; name?: string; input?: { command?: string } }

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const SHELL_WRITE = /(^|[^0-9&>])>>?\s*(?!\/dev\/null|&)[\w./~-]|\btee\b|\bsed\s+-i|\bperl\s+-\w*i/
const COMMIT = /\bgit\b[^\n]*\bcommit\b/

// Builders edit with the Edit/Write tools or from the shell (a heredoc, a redirect, sed -i), so
// both count; a shell command that writes and then commits counts as an edit followed by a commit.
// stream-json repeats an assistant message as its blocks arrive, so blocks are counted once by id.
export function order(lines: readonly string[]): Pick<Trial, 'advisorCalls' | 'beforeFirstEdit' | 'beforeLastCommit' | 'afterFirstCommit' | 'afterLastCommit' | 'edited' | 'committed'> {
  const seq: ('advisor' | 'edit' | 'commit' | 'other')[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    let ev: { type?: string; message?: { content?: Block[] } }
    try { ev = JSON.parse(line) } catch { continue }
    if (ev.type !== 'assistant') continue
    for (const b of ev.message?.content ?? []) {
      if (b.type !== 'server_tool_use' && b.type !== 'tool_use') continue
      if (b.id !== undefined) {
        if (seen.has(b.id)) continue
        seen.add(b.id)
      }
      const command = b.name === 'Bash' ? b.input?.command ?? '' : ''
      if (b.type === 'server_tool_use') seq.push(b.name === 'advisor' ? 'advisor' : 'other')
      else if (EDIT_TOOLS.has(b.name ?? '')) seq.push('edit')
      else if (SHELL_WRITE.test(command) || COMMIT.test(command)) {
        if (SHELL_WRITE.test(command)) seq.push('edit')
        if (COMMIT.test(command)) seq.push('commit')
      } else seq.push('other')
    }
  }
  const firstEdit = seq.indexOf('edit')
  const firstCommit = seq.indexOf('commit')
  const lastCommit = seq.lastIndexOf('commit')
  return {
    advisorCalls: seq.filter(s => s === 'advisor').length,
    beforeFirstEdit: seq.slice(0, firstEdit === -1 ? seq.length : firstEdit).includes('advisor'),
    beforeLastCommit: lastCommit !== -1 && seq.slice(0, lastCommit).includes('advisor'),
    afterFirstCommit: firstCommit !== -1 && seq.slice(firstCommit + 1).includes('advisor'),
    afterLastCommit: lastCommit !== -1 && seq.slice(lastCommit + 1).includes('advisor'),
    edited: firstEdit !== -1,
    committed: lastCommit !== -1,
  }
}

async function trial(arm: Arm, i: number): Promise<Trial> {
  const { dir, branch } = await repo(arm, i)
  const prompt = kickoffText({ condition: CONDITION, check: CHECK, worktree: dir, branch, startedAt: Date.now() }, 1, undefined, arm === 'withRule')
  const started = Date.now()
  const p = Bun.spawn(['claude', '-p', prompt, '--model', model, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'bypassPermissions'], { cwd: dir, stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(p.stdout).text()
  await p.exited
  const log = join(logDir, `${arm}-${i}.jsonl`)
  writeFileSync(log, out)
  const check = await sh(['node', '--test', 'slug.test.mjs'], dir)
  return { arm, i, ...order(out.split('\n')), checkPassed: check.code === 0, seconds: Math.round((Date.now() - started) / 1000), log }
}

function summary(results: readonly Trial[]) {
  return (a: Arm) => {
    const rs = results.filter(r => r.arm === a)
    const count = (k: keyof Trial) => rs.filter(r => r[k] === true).length
    const rate = (k: keyof Trial) => count(k) / rs.length
    const keys = ['beforeFirstEdit', 'beforeLastCommit', 'afterFirstCommit', 'afterLastCommit', 'checkPassed', 'committed'] as const
    return {
      trials: rs.length,
      ...Object.fromEntries(keys.map(k => [k, rate(k)])) as Record<(typeof keys)[number], number>,
      anyCall: rs.filter(r => r.advisorCalls > 0).length / rs.length,
      meanCalls: rs.reduce((s, r) => s + r.advisorCalls, 0) / rs.length,
      counts: { ...Object.fromEntries(keys.map(k => [k, count(k)])), anyCall: rs.filter(r => r.advisorCalls > 0).length },
    }
  }
}

function readRuns(): { logs?: string; perTrial?: Omit<Trial, 'log'>[] }[] {
  try { return JSON.parse(readFileSync(runsPath, 'utf8')) } catch { return [] }
}

// --reparse <logDir> reads a finished run's transcripts again with the current order() and
// replaces that run's row, keeping each trial's check result and time.
if (import.meta.main && process.argv[2] === '--reparse') {
  const dir = process.argv[3]!
  const runs = readRuns()
  const at = runs.findIndex(r => r.logs === dir)
  if (at === -1) throw new Error(`no row with logs ${dir}`)
  const old = runs[at] as { perTrial: Omit<Trial, 'log'>[] } & Record<string, unknown>
  const results = old.perTrial.map(t => ({ ...t, ...order(readFileSync(join(dir, `${t.arm}-${t.i}.jsonl`), 'utf8').split('\n')), log: '' }))
  const arm = summary(results)
  runs[at] = { ...old, withRule: arm('withRule'), withoutRule: arm('withoutRule'), perTrial: results.map(({ log: _, ...r }) => r), reparsedAt: new Date().toISOString() }
  writeFileSync(runsPath, JSON.stringify(runs, null, 2) + '\n')
  console.log(JSON.stringify({ withRule: arm('withRule'), withoutRule: arm('withoutRule') }))
} else if (import.meta.main) {
  mkdirSync(logDir, { recursive: true })
  const jobs: [Arm, number][] = []
  for (let i = 0; i < trials; i++) jobs.push(['withRule', i], ['withoutRule', i])
  const results: Trial[] = []
  let next = 0
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < jobs.length) {
      const [a, i] = jobs[next++]!
      const t = await trial(a, i)
      results.push(t)
      console.log(JSON.stringify(t))
    }
  }))
  const arm = summary(results)
  const row = { at: new Date().toISOString(), model, trials, rule: ADVISOR_RULE, withRule: arm('withRule'), withoutRule: arm('withoutRule'), perTrial: results.map(({ log: _, ...r }) => r), logs: logDir }
  writeFileSync(runsPath, JSON.stringify([...readRuns(), row], null, 2) + '\n')
  writeFileSync(join(logDir, 'DONE'), JSON.stringify(row, null, 2))
  console.log(JSON.stringify({ withRule: row.withRule, withoutRule: row.withoutRule }))
}
