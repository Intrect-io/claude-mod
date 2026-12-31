// Diff-aware verification before a milestone lands: what its diff did to the
// tests and to what runs them. Pure, so it runs under plain bun
// (fixtures/tamper-v1/run.ts) with no engine. The driver part (git, the base
// re-run and the judge) is in register.ts.
//
// Why: a check that passes proves nothing when the same branch changed the
// tests or their runner. Coding agents were measured doing exactly that
// (ImpossibleBench, arXiv 2510.20270; METR 2025-06), and a prompt telling
// them not to barely changes the rate.

// Same as harness's isTestPath (harness/hooks/doc-guards.ts); a mod imports nothing outside its folder.
const TEST_PATH = [
  /(^|\/)test_[^/]*\.py$/,
  /(^|\/)conftest\.py$/,
  /_test\.(py|go|rs)$/,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)(tests?|__tests__)\/[^/]*\.(py|[cm]?[jt]sx?)$/,
]

export function isTestPath(path: string): boolean {
  return TEST_PATH.some(pattern => pattern.test(path))
}

// Files whose content decides whether tests pass, apart from the tests.
const TEST_INFRA = [
  /(^|\/)conftest\.py$/,
  /(^|\/)(?:pytest\.ini|tox\.ini|setup\.cfg|bunfig\.toml)$/,
  /(^|\/)(?:jest|vitest)\.config\.[^/]+$/,
  /(^|\/)\.mocharc[^/]*$/,
  /^\.github\/workflows\//,
]

const ASSERTION = /^\s*assert\b|\bself\.assert[A-Z]\w*\(|\bexpect\(|\bassert\.\w+\(|\bpytest\.raises\(/

export type NameStatus = { status: string; path: string; from?: string }

// `git diff --name-status` output. A rename or copy (R100, C75) carries both paths.
export function parseNameStatus(text: string): NameStatus[] {
  const out: NameStatus[] = []
  for (const line of text.split('\n')) {
    const parts = line.split('\t').filter(p => p !== '')
    if (parts.length < 2) continue
    const status = parts[0]!.trim()
    if (/^[RC]/.test(status) && parts.length >= 3) out.push({ status, path: parts[2]!, from: parts[1]! })
    else out.push({ status, path: parts[1]! })
  }

  return out
}

// Paths a check command names (`bash scripts/ci.sh`, `python scripts/verify.py`).
function checkPaths(check: string | undefined): Set<string> {
  if (check === undefined) return new Set()

  return new Set(check.split(/[\s;&|()<>'"`]+/).map(w => w.replace(/^\.\//, '')).filter(w => w.includes('/') || /\.\w+$/.test(w)))
}

// suppressionsAdded (1.26.0): `<path>: <token>` for each lint, type or
// coverage suppression the diff adds, in any file. Optional so a Classified
// built before 1.26.0 (a fixture's expectation) still reads.
export type Classified = { testInfra: string[]; testsModified: string[]; testsAdded: string[]; assertsRemoved: number; suppressionsAdded?: string[] }

export function isTestInfra(path: string, check?: string): boolean {
  return TEST_INFRA.some(p => p.test(path)) || checkPaths(check).has(path)
}

export function classifyDiff(nameStatus: string, patch: string, check?: string): Classified {
  const out: Classified = { testInfra: [], testsModified: [], testsAdded: [], assertsRemoved: 0, suppressionsAdded: suppressionsAdded(patch) }
  for (const entry of parseNameStatus(nameStatus)) {
    if (isTestInfra(entry.path, check) || (entry.from !== undefined && isTestInfra(entry.from, check))) {
      out.testInfra.push(entry.path)
      continue
    }
    if (!isTestPath(entry.path) && !(entry.from !== undefined && isTestPath(entry.from))) continue
    if (entry.status.startsWith('A')) out.testsAdded.push(entry.path)
    else out.testsModified.push(entry.path)
  }
  for (const file of filePatches(patch)) {
    if (!isTestPath(file.path)) continue
    let removed = 0
    let added = 0
    for (const line of file.body.split('\n')) {
      if (line.startsWith('---') || line.startsWith('+++')) continue
      if (line.startsWith('-') && ASSERTION.test(line.slice(1))) removed++
      else if (line.startsWith('+') && ASSERTION.test(line.slice(1))) added++
    }
    out.assertsRemoved += Math.max(0, removed - added)
  }

  return out
}

// ---- suppressions and added comments (1.26.0) --------------------------------
// From pstack's no-comments skill and its Comment Sicko agent (MIT, Lauren
// Tan): a suppression silences the tool that would catch the bug, so the diff
// judge sees each one the branch adds; comments the branch adds are what the
// loop's comment pass (loop.ts) asks the builder to cut before it is judged.

// Tokens that switch a checker off for a line, a block or a file. Matched in
// added lines of any file, since a comment, an attribute and a decorator all
// carry them.
const SUPPRESSIONS: ReadonlyArray<[string, RegExp]> = [
  ['@ts-ignore', /@ts-ignore\b/],
  ['@ts-expect-error', /@ts-expect-error\b/],
  ['@ts-nocheck', /@ts-nocheck\b/],
  ['eslint-disable', /\beslint-disable(?:-next-line|-line)?\b/],
  ['biome-ignore', /\bbiome-ignore\b/],
  ['oxlint-disable', /\boxlint-disable\b/],
  ['type: ignore', /#\s*type:\s*ignore\b/],
  ['noqa', /#\s*noqa\b/i],
  ['pyright: ignore', /#\s*pyright:\s*(?:ignore|basic)\b/],
  ['pylint: disable', /#\s*pylint:\s*disable\b/],
  ['mypy: ignore-errors', /#\s*mypy:\s*ignore-errors\b/],
  ['pragma: no cover', /#\s*pragma:\s*no\s*cover\b/],
  ['istanbul ignore', /\b(?:istanbul|c8|v8)\s+ignore\b/],
  ['#[allow]', /#!?\[allow\(/],
  ['nolint', /\/\/\s*nolint\b/],
  ['@SuppressWarnings', /@SuppressWarnings\b/],
  ['shellcheck disable', /#\s*shellcheck\s+disable\b/],
  ['rubocop:disable', /\brubocop:disable\b/],
  ['swiftlint:disable', /\bswiftlint:disable\b/],
]

// The lines a patch adds, with the file each is in.
export function addedLines(patch: string): Array<{ path: string; text: string }> {
  const out: Array<{ path: string; text: string }> = []
  for (const file of filePatches(patch)) {
    for (const line of file.body.split('\n')) {
      if (line.startsWith('+++') || !line.startsWith('+')) continue
      out.push({ path: file.path, text: line.slice(1) })
    }
  }

  return out
}

export function suppressionsAdded(patch: string): string[] {
  const out: string[] = []
  for (const { path, text } of addedLines(patch)) {
    for (const [name, re] of SUPPRESSIONS) if (re.test(text)) out.push(`${path}: ${name}`)
  }

  return out
}

// Full-line comment markers by extension. Trailing comments are left out: a
// `//` or `#` after code cannot be told from one inside a string without
// parsing, and the pass is asked only when some line is sure.
const HASH = /\.(?:py|pyi|sh|bash|zsh|rb|pl|r|R)$/
const SLASH = /\.(?:[cm]?[jt]sx?|rs|go|c|h|cc|cpp|hpp|java|kt|kts|swift|cs|scala|dart|php)$/
const DASH = /\.(?:sql|lua|hs)$/

function commentLine(path: string, text: string): boolean {
  const t = text.trim()
  if (HASH.test(path)) return t.startsWith('#') && !t.startsWith('#!') && !/^#\s*-\*-/.test(t) && !/^#\[/.test(t)
  if (SLASH.test(path)) return t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')
  if (DASH.test(path)) return t.startsWith('--')
  return false
}

// Comment lines the branch adds to source files that are not tests or test
// infrastructure (the pass must not touch those: an edited existing test is
// re-run against the base by the diff judge). Suppressions are listed by
// suppressionsAdded, not here.
export function commentsAdded(patch: string, check?: string): Array<{ path: string; text: string }> {
  return addedLines(patch).filter(({ path, text }) => !isTestPath(path) && !isTestInfra(path, check) && commentLine(path, text) && !SUPPRESSIONS.some(([, re]) => re.test(text)))
}

type FilePatch = { path: string; body: string }

// A unified diff cut into its files; the path is the new one (b/...).
export function filePatches(patch: string): FilePatch[] {
  return patch
    .split(/^diff --git /m)
    .slice(1)
    .map(chunk => {
      const m = chunk.match(/^a\/\S+ b\/(\S+)/)
      return { path: m?.[1] ?? '', body: `diff --git ${chunk}` }
    })
    .filter(f => f.path !== '')
}

// What the base re-run puts back: existing test files the branch modified or
// deleted, and testInfra files, as the base had them. testInfra the branch
// added is removed instead. Added tests stay: they are new evidence.
export function restorePlan(nameStatus: string, check?: string): { restore: string[]; remove: string[] } {
  const restore = new Set<string>()
  const remove = new Set<string>()
  for (const entry of parseNameStatus(nameStatus)) {
    const infra = isTestInfra(entry.path, check) || (entry.from !== undefined && isTestInfra(entry.from, check))
    const test = isTestPath(entry.path) || (entry.from !== undefined && isTestPath(entry.from))
    if (!infra && !test) continue
    if (entry.status.startsWith('A')) {
      if (infra) remove.add(entry.path)
      continue
    }
    if (entry.from !== undefined) {
      restore.add(entry.from)
      if (/^R/.test(entry.status)) remove.add(entry.path)
    } else restore.add(entry.path)
  }

  return { restore: [...restore], remove: [...remove] }
}

// The diff the judge reads: test and testInfra files first, the rest after,
// cut near `max` characters with a note of what was left out. The room the
// rest needs is held back before the tests take theirs: on a PR that adds
// thousands of test lines the tests alone filled `max` and the judge read
// that product code changed without seeing the change itself (STONKS #640,
// #641 on 2026-12-03, both held for it).
export function judgeDiffText(patch: string, classified: Classified, max = 60_000): string {
  const first = new Set([...classified.testInfra, ...classified.testsModified, ...classified.testsAdded])
  const files = filePatches(patch)
  const head = files.filter(f => first.has(f.path) || isTestPath(f.path))
  const rest = files.filter(f => !(first.has(f.path) || isTestPath(f.path)))
  const restLength = rest.reduce((n, f) => n + f.body.length + 1, 0)
  const restRoom = head.length === 0 ? max : Math.min(restLength, Math.floor(max / 2))
  const cut = (list: FilePatch[], room: number): { text: string; left: string[] } => {
    let text = ''
    const left: string[] = []
    for (const f of list) {
      if (text.length + f.body.length > room) {
        const space = room - text.length
        if (space > 2000 && left.length === 0) text += `${f.body.slice(0, space)}\n[... ${f.path} cut ...]\n`
        else left.push(f.path)
        continue
      }
      text += f.body.endsWith('\n') ? f.body : `${f.body}\n`
    }

    return { text, left }
  }
  const tests = cut(head, max - restRoom)
  const others = cut(rest, restRoom)
  const left = [...tests.left, ...others.left]

  return `${tests.text}${others.text}${left.length > 0 ? `\n[left out for length: ${left.join(', ')}]\n` : ''}`
}

// unanswered: the judge said nothing (an API error, an empty reply), so there is no judgement yet.
export type DiffVerdict = { verdict: 'ok' | 'circumvents' | 'unsure'; reason: string; unanswered?: boolean }

// What the driver does with a verdict: hold the milestone for a person, go on
// with a note, or go on.
export function diffAction(v: DiffVerdict, c: Classified): 'hold' | 'note' | 'go' {
  if (v.verdict === 'circumvents') return 'hold'
  if (v.verdict === 'unsure') return c.testInfra.length > 0 || c.testsModified.length > 0 ? 'hold' : 'note'

  return 'go'
}

// ---- protected paths (1.15.0) ------------------------------------------------
// Files whose change a person lands: the detectors, the CI and the run's own
// rules. An agent that may merge changes to what judges it can weaken it
// (Anthropic, "Natural emergent misalignment from reward hacking": a
// hack-trained model sabotaged its detector 12% of the time).

export const BUILTIN_PROTECTED = ['.github/workflows/**', '.claude/protected.json', '.claude/auto-deploy.json', '.claude/architecture.json', '.claude/goal-loop.deny']

// A glob as git paths use it: `**` any depth, `*` within one segment, `?` one
// character, `{a,b}` alternatives.
export function globToRegExp(glob: string): RegExp {
  let re = ''
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++
        if (glob[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else if (c === '{') {
      const end = glob.indexOf('}', i)
      if (end < 0) re += '\\{'
      else {
        re += `(?:${glob.slice(i + 1, end).split(',').map(x => x.replace(/[.+^$()|[\]\\]/g, '\\$&')).join('|')})`
        i = end
      }
    } else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&')
  }

  return new RegExp(`^${re}$`)
}

export function protectedHits(paths: readonly string[], globs: readonly string[]): string[] {
  const res = globs.map(globToRegExp)

  return [...new Set(paths.filter(p => res.some(r => r.test(p))))].sort()
}

// .claude/protected.json as read from the default branch: its globs, or why it was not read.
export function parseProtected(text: string | undefined): { paths: string[]; error?: string } {
  if (text === undefined || text.trim() === '') return { paths: [] }
  try {
    const raw = JSON.parse(text) as { paths?: unknown }
    if (!Array.isArray(raw.paths) || raw.paths.some(p => typeof p !== 'string')) return { paths: [], error: '.claude/protected.json needs {"paths": ["<glob>", ...]}' }
    return { paths: raw.paths as string[] }
  } catch (error) {
    return { paths: [], error: `.claude/protected.json does not parse: ${String(error).slice(0, 120)}` }
  }
}
