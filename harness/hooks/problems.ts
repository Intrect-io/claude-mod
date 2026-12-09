import type { EngineInterface } from 'claude-code'

export const PROBLEM_KINDS = ['environment', 'tool', 'task', 'harness'] as const
export type ProblemKind = (typeof PROBLEM_KINDS)[number]

export type Problem = { at: string; session: string; cwd: string; kind: ProblemKind; detail: string; evidence?: string }

export const REPORT_TOOL = {
  name: 'report_problem',
  description:
    'Records a problem you met that you cannot fix yourself, so the person finds it later, and lets you carry on. ' +
    'Call it when an unattended or long turn meets a problem of the task or its environment that is outside your reach: ' +
    'a file or input the task needs does not exist, a credential is missing or broken, a tool exits 0 without doing its work, ' +
    'or the harness itself refuses or misbehaves. A failed command you can fix (a typo, a missing install, a test that fails) is not one: fix it. ' +
    'Never make up what is missing (a file, its content, a result) to get past the problem. ' +
    'kind: environment (machine, files, credentials, network), tool (a tool or command that misbehaves), task (the request cannot be done as written), harness (a hook or guard of this plugin). ' +
    'detail: what is wrong and what it blocks, in one or two sentences. evidence: the command, path or output that shows it. ' +
    'Recording it ends nothing and approves nothing: after the call, go on with what can still be done and say in your report what could not.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...PROBLEM_KINDS] },
      detail: { type: 'string' },
      evidence: { type: 'string' },
    },
    required: ['kind', 'detail'],
  },
  isDeferred: false,
} as const

export function problemsPath(option: unknown, home: string | undefined): string | undefined {
  const raw = typeof option === 'string' && option.trim() !== '' ? option.trim() : '~/.claude/harness-problems.jsonl'
  if (!raw.startsWith('~/')) return raw
  return home === undefined ? undefined : `${home}${raw.slice(1)}`
}

export function parseProblems(text: string): Problem[] {
  return text.split('\n').flatMap(line => {
    if (line.trim() === '') return []
    try {
      const row = JSON.parse(line) as Problem
      return typeof row.kind === 'string' && typeof row.detail === 'string' ? [row] : []
    } catch {
      return []
    }
  })
}

export function problemsStatus(problems: readonly Problem[]): string {
  if (problems.length === 0) return 'problems reported: 0'
  const last = problems.slice(-3).map(p => `  ${p.at.slice(0, 16).replace('T', ' ')} ${p.kind}: ${p.detail.replace(/\s+/g, ' ').slice(0, 100)}`)
  return [`problems reported: ${problems.length} (last ${last.length})`, ...last].join('\n')
}

export async function readProblems($: EngineInterface, path: string): Promise<Problem[]> {
  return parseProblems(await $.fs.read(path).catch(() => ''))
}

const APPEND_TRIES = 5

async function appendLine($: EngineInterface, path: string, line: string): Promise<void> {
  for (let i = 0; i < APPEND_TRIES; i++) {
    const stat = await $.fs.stat(path).catch(() => undefined)
    const before = stat === undefined ? '' : await $.fs.read(path)
    const text = before === '' || before.endsWith('\n') ? `${before}${line}\n` : `${before}\n${line}\n`
    const written = await $.fs.write(path, text, { ifVersion: stat?.version ?? 0 })
    if (written?.isSet) return
    // claude-code 2.1.311 drops ifVersion, writes unconditionally and answers nothing: the read-back
    // is what says whether the line landed.
    if (written === undefined || written === null) {
      if ((await $.fs.read(path)).split('\n').includes(line)) return
    }
  }
  throw new Error(`${path} kept changing while it was written`)
}

export async function reportProblem($: EngineInterface, path: string | undefined, input: Record<string, unknown>, now: number): Promise<string> {
  const kind = input.kind
  const detail = typeof input.detail === 'string' ? input.detail.trim() : ''
  if (typeof kind !== 'string' || !(PROBLEM_KINDS as readonly string[]).includes(kind) || detail === '') {
    return `Not recorded: kind must be one of ${PROBLEM_KINDS.join(', ')} and detail must say what is wrong. Call report_problem again with both.`
  }
  if (path === undefined) return 'Not recorded: HOME is unknown, so there is no problems file. Carry on, and say in your report what could not be done.'
  const problem: Problem = {
    at: new Date(now).toISOString(),
    session: await $.session.id().catch(() => ''),
    cwd: await $.session.cwd().catch(() => ''),
    kind: kind as ProblemKind,
    detail,
    ...(typeof input.evidence === 'string' && input.evidence.trim() !== '' ? { evidence: input.evidence.trim() } : {}),
  }
  try {
    await appendLine($, path, JSON.stringify(problem))
  } catch (error) {
    return `Not recorded (${String(error).slice(0, 160)}). Carry on, and say in your report what could not be done.`
  }
  $.ui.toast(`harness: ${kind} problem reported — ${detail.replace(/\s+/g, ' ').slice(0, 80)}`)
  return `Recorded in ${path}. This approves nothing and ends nothing: go on with what can still be done, and say in your report what could not be done and why.`
}
