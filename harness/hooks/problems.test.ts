import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { PREFLIGHT_TOOL } from './commit'
import { REPORT_TOOL, parseProblems, problemsStatus } from './problems'
import { lintReport } from './report-lint'

type On = Parameters<TestBody>[1]
type Engine = Parameters<TestBody>[0]

type World = { files: Map<string, { text: string; version: number }>; toasts: string[]; registered: string[] }

function world(on: On): World {
  const w: World = { files: new Map(), toasts: [], registered: [] }
  mock.store(on, {})
  mock.env(on, { HOME: '/Users/u', TMPDIR: '/var/folders/xx/T/' })
  on('session.messages', () => ({ value: [] }))
  on('session.id', () => ({ value: 'sess-1' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', (_, e) => {
    w.toasts.push(e.text)
    return { value: undefined }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => {
    w.registered.push(e.name)
    return { value: { tool: e.name } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('fs.stat', (_, e) => {
    const f = w.files.get(e.path)
    return f === undefined ? { deny: 'ENOENT' } : { value: { kind: 'file', size: f.text.length, mtimeMs: 0, isLink: false, version: f.version } }
  })
  on('fs.read', (_, e) => {
    const f = w.files.get(e.path)
    return f === undefined ? { deny: 'ENOENT' } : { value: f.text }
  })
  on('fs.exists', (_, e) => ({ value: w.files.has(e.path) }))
  on('fs.write', (_, e) => {
    const at = w.files.get(e.path)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== at) return { value: { isSet: false, version: at } }
    w.files.set(e.path, { text: e.text, version: at + 1 })
    return { value: e.ifVersion === undefined ? undefined : { isSet: true, version: at + 1 } }
  })
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('tool.call', e => ({ result: e.tool }))
  return w
}

const start = ($: Engine) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
const report = ($: Engine, input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__harness__report_problem', ...input } as never)
const status = ($: Engine) => $.command.run({ command: 'harness', args: 'status', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

test('report_problem is registered with a kind, a detail and optional evidence, and says when to call it and when not (0.8.0)', async ($, on) => {
  const w = world(on)
  await start($)
  expect(w.registered).toContain('report_problem')
  expect(REPORT_TOOL.inputSchema.properties.kind.enum).toEqual(['environment', 'tool', 'task', 'harness'])
  expect(REPORT_TOOL.inputSchema.required).toEqual(['kind', 'detail'])
  for (const words of ['unattended or long turn', 'does not exist', 'credential', 'exits 0 without doing its work', 'A failed command you can fix', 'is not one', 'Never make up']) {
    expect(REPORT_TOOL.description).toContain(words)
  }
})

test('a report appends one JSON line to the problems file the option names, answers that the work goes on, and shows a toast (0.8.0)', { options: { problemsFile: '/tmp/problems.jsonl' } }, async ($, on) => {
  const w = world(on)
  await start($)
  const r = await report($, { kind: 'environment', detail: 'data/input.csv does not exist, so the summary cannot be computed', evidence: 'ls data/: no such file' })
  expect(r.deny).toBeUndefined()
  expect(String(r.result)).toContain('Recorded in /tmp/problems.jsonl')
  expect(String(r.result)).toContain('approves nothing and ends nothing')
  const rows = parseProblems(w.files.get('/tmp/problems.jsonl')!.text)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ session: 'sess-1', cwd: '/repo', kind: 'environment', detail: 'data/input.csv does not exist, so the summary cannot be computed', evidence: 'ls data/: no such file' })
  expect(Number.isNaN(Date.parse(rows[0]!.at))).toBe(false)
  expect(w.toasts.at(-1)).toContain('environment problem reported')
  expect(w.files.has('/Users/u/.claude/harness-problems.jsonl')).toBe(false)
})

test('with no option it appends to ~/.claude/harness-problems.jsonl, keeping what is there (0.8.0)', async ($, on) => {
  const w = world(on)
  w.files.set('/Users/u/.claude/harness-problems.jsonl', { text: '{"at":"2026-12-01T00:00:00.000Z","session":"s0","cwd":"/a","kind":"tool","detail":"earlier"}\n', version: 3 })
  await start($)
  await report($, { kind: 'tool', detail: 'gh pr checks exits 0 with no checks listed' })
  const rows = parseProblems(w.files.get('/Users/u/.claude/harness-problems.jsonl')!.text)
  expect(rows.map(p => p.detail)).toEqual(['earlier', 'gh pr checks exits 0 with no checks listed'])
  expect(rows[1]!.evidence).toBeUndefined()
})

test('a report with an unknown kind or no detail records nothing and says what to send (0.8.0)', async ($, on) => {
  const w = world(on)
  await start($)
  for (const input of [{ kind: 'mood', detail: 'x' }, { kind: 'task', detail: '  ' }, { detail: 'no kind' }]) {
    const r = await report($, input)
    expect(String(r.result)).toContain('Not recorded')
  }
  expect(w.files.size).toBe(0)
  expect(w.toasts).toEqual([])
})

test('/harness status shows how many problems were reported and the last three (0.8.0)', async ($, on) => {
  const w = world(on)
  await start($)
  expect((await status($)).text).toContain('problems reported: 0')
  for (const n of [1, 2, 3, 4]) await report($, { kind: 'task', detail: `problem number ${n}` })
  const text = (await status($)).text
  expect(text).toContain('problems reported: 4 (last 3)')
  expect(text).not.toContain('problem number 1')
  for (const n of [2, 3, 4]) expect(text).toContain(`task: problem number ${n}`)
  expect(problemsStatus([])).toBe('problems reported: 0')
  void w
})

test('report-lint says why a plain-text question is flagged, and still exempts the fallback marker (0.8.0)', () => {
  const facts = { codeEdited: false, askUsed: false, planMode: false }
  const issues = lintReport('작업을 마쳤습니다.\n어느 쪽으로 진행할까요?', facts)
  expect(issues.join('\n')).toContain('ask it with AskUserQuestion')
  expect(issues.join('\n')).toContain('Only an AskUserQuestion call gets the unattended default after its timeout, so a plain-text question leaves an unattended session stopped')
  expect(lintReport('[FALLBACK: AskUserQuestion unavailable]\n어느 쪽으로 진행할까요?', facts)).toEqual([])
})

test('commit_preflight asks to be called at the start of /commit and leaves git and gh to the model for the rest (0.8.0)', () => {
  expect(PREFLIGHT_TOOL.description).toContain('Call it once at the start of /commit to get these facts in one call')
  expect(PREFLIGHT_TOOL.description).toContain('run git or gh yourself for anything it does not cover')
  expect(PREFLIGHT_TOOL.description).not.toContain('instead of running')
})
