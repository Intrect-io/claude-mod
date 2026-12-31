// Loop-mode guards: pure checks on a tool call while an auto-claude loop goal runs.
// Each returns the refusal text, or undefined to let the call through.
// Regexes are a second line of defence; worktree isolation and the push rules
// are the first.

import { globToRegExp, protectedHits } from './verify'
import { commandOf, heredocs, lex, segmentsOf, shellWrites, stripPrefix } from './shell'
import type { Tok } from './shell'

export type GuardContext = {
  repoRoot: string
  worktree: string
  extraDeny: readonly string[]
  // The disk ignores case (APFS, 1.22.0): paths are compared folded.
  caseInsensitive?: boolean
}

// A path as the file system would reach it, by spelling alone (1.22.0): a
// relative path is taken from `base`, then `.` and `..` segments are resolved and
// repeated or trailing `/` dropped. Symbolic links are the caller's to resolve
// (register.ts realpaths the longest existing prefix and checks that too).
export function lexicalPath(path: string, base: string): string {
  const joined = path.startsWith('/') ? path : `${base.replace(/\/+$/, '')}/${path}`
  const out: string[] = []
  for (const seg of joined.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return `/${out.join('/')}`
}

const DEPLOY =
  /\b(kubectl|helm)\b|\bterraform\s+apply\b|\bdocker\s+push\b|\bgcloud\b[^\n;&|]*\bdeploy\b|\bfly(ctl)?\s+deploy\b|\bvercel\b|\bwrangler\s+(deploy|publish)\b/
const RESET_HARD = /\bgit\b[^\n;&|]*\breset\b[^\n;&|]*--hard\b/
const SUDO = /(^|[\s;&|(])sudo\s/
const PUSH = /\bgit\b[^\n;&|]*\bpush\b[^\n;&|]*/g
const FORCE = /(\s--force(-with-lease)?\b|\s-[a-zA-Z]*f\b|\s\+\S)/
const PROTECTED_BRANCH = /(^|[\s:/])(main|master)(\s|$)/
const RM_RF = /(^|[\s;&|(])rm\s+((?:-[a-zA-Z]+\s+)+)([^\n;&|]*)/g

// Message arguments and heredoc bodies are prose, not commands: a commit
// message that mentions "git push origin main" must not be refused. Other
// quoted strings (bash -c "...") are still checked.
const MESSAGE_ARG = /(\s(?:-m|--message|--body|--title))(=|\s+)("(?:\\.|[^"\\])*"|'[^']*')/g
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g

export function stripProse(command: string): string {
  return command.replace(MESSAGE_ARG, "$1$2''").replace(HEREDOC, "<<'$2'\n$2")
}

export function checkBash(raw: string, ctx: GuardContext): string | undefined {
  const command = stripProse(raw)
  for (const push of command.matchAll(PUSH)) {
    const text = push[0]
    if (FORCE.test(text)) {
      return 'Autonomous loop: force-push is refused.'
    }
    if (PROTECTED_BRANCH.test(text)) {
      return 'Autonomous loop: pushing main/master is refused; push only your goal/* branch.'
    }
    if (!/\bgoal\//.test(text)) {
      return 'Autonomous loop: name the branch when pushing: git push -u origin goal/<your-branch>.'
    }
  }
  if (RESET_HARD.test(command)) return 'Autonomous loop: git reset --hard is refused; commit or revert instead.'
  if (SUDO.test(command)) return 'Autonomous loop: sudo is refused.'
  if (deploysSomething(command)) return 'Autonomous loop: deploy and cluster commands are refused (auto-claude deploys after each merge; read-only looks such as kubectl get/logs are allowed).'

  for (const rm of command.matchAll(RM_RF)) {
    const flags = rm[2] ?? ''
    if (!/r/i.test(flags) || !/f/.test(flags)) continue
    for (const target of (rm[3] ?? '').trim().split(/\s+/)) {
      if (target === '') continue
      if (!isSafeRmTarget(target, ctx.worktree, ctx.caseInsensitive === true)) {
        return `Autonomous loop: rm -rf ${target} is refused; only paths inside ${ctx.worktree} (or relative ones without ..) may be removed.`
      }
    }
  }

  // A command that only reads (grep '^gh pr merge' x) names a denied command without running it (1.25.0).
  const readOnly = onlyReads(command)
  for (const pattern of readOnly ? [] : ctx.extraDeny) {
    let re: RegExp
    try {
      re = new RegExp(pattern)
    } catch {
      continue
    }
    if (re.test(command)) return `Autonomous loop: refused by .claude/goal-loop.deny (${pattern}).`
  }

  return undefined
}

// Read-only looks at what is deployed: the driver deploys, but the model may
// read a cluster or service to debug a failed smoke check. Judged on tokens,
// not one regex (a nested-repetition regex here was a ReDoS, CodeQL js/redos).
const READS = new Set(['get', 'logs', 'describe', 'top', 'version', 'status', 'list', 'history', 'explain', 'api-resources', 'releases', 'tail', 'whoami'])
const WRITES = new Set(['apply', 'delete', 'create', 'replace', 'patch', 'scale', 'rollout', 'edit', 'set', 'label', 'annotate', 'cordon', 'drain', 'taint', 'exec', 'cp', 'run', 'expose', 'autoscale', 'install', 'upgrade', 'uninstall', 'rollback', 'deploy', 'publish', 'secret', 'push'])

function readOnly(segment: string): boolean {
  const tokens = segment.trim().split(/\s+/).filter(t => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t))
  const tool = tokens[0] ?? ''
  const verbs = tokens.slice(1).filter(t => !t.startsWith('-'))
  // The first verb that reads or writes decides; any write at all refuses.
  if (verbs.some(v => WRITES.has(v))) return false
  if (tool === 'kubectl' || tool === 'helm') return verbs.some(v => READS.has(v))
  if (tool === 'fly' || tool === 'flyctl' || tool === 'wrangler') return READS.has(verbs[0] ?? '') || (verbs[0] === 'deployments' && verbs[1] === 'list')
  if (tool === 'gcloud') return verbs.some(v => v === 'describe' || v === 'list')
  return false
}

// A command whose every deploy-looking piece is a read-only look is allowed.
// Pieces are split at every separator, a single & and a command substitution
// included, so `kubectl get $(kubectl delete ns x)` is two pieces.
export function deploysSomething(command: string): boolean {
  return command.split(/&&|\|\||[;|&\n`()]|\$\(/).some(segment => DEPLOY.test(segment) && !readOnly(segment))
}

// Waiting inside a turn: a run never rests, and what it waits for (CI, a
// merge, a deploy) the driver watches itself. A sleep of at least
// WAIT_MAX_S, or watching CI until it ends, is refused; short sleeps (a
// check that waits for a server to come up) pass. Judged on tokens per piece.
export const WAIT_MAX_S = 60
const UNIT_S: Record<string, number> = { '': 1, s: 1, m: 60, h: 3600, d: 86400 }

function sleepSeconds(tokens: readonly string[]): number {
  let total = 0
  for (const t of tokens) {
    const m = t.match(/^(\d+(?:\.\d+)?)([smhd]?)$/)
    if (m === null) return Number.POSITIVE_INFINITY
    total += Number(m[1]) * UNIT_S[m[2] ?? '']!
  }
  return total
}

export function waitsLong(raw: string): boolean {
  return stripProse(raw)
    .split(/&&|\|\||[;|&\n`()]|\$\(/)
    .some(segment => {
      const tokens = segment.trim().split(/\s+/).filter(t => t !== '' && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t))
      const [tool, ...rest] = tokens
      // No literal argument left in its piece: a computed duration, `sleep $((60*5))`.
      if (tool === 'sleep') return rest.length === 0 || sleepSeconds(rest) >= WAIT_MAX_S
      if (tool !== 'gh') return false
      if (rest[0] === 'run' && rest[1] === 'watch') return true
      return rest[0] === 'pr' && rest[1] === 'checks' && rest.includes('--watch')
    })
}

function isSafeRmTarget(target: string, worktree: string, caseInsensitive = false): boolean {
  const bare = target.replace(/^['"]|['"]$/g, '')
  if (bare.startsWith('~') || bare.includes('$') || bare === '*' || bare === '.' || bare === '/') {
    return false
  }
  // Resolved as checkPath resolves (1.22.0): `a/../../x` climbs out and is refused, `a/../b` is fine.
  const resolved = lexicalPath(bare, worktree)
  return isInside(resolved, worktree, caseInsensitive) && resolved !== lexicalPath(worktree, '/')
}

// Edits inside the repository but outside the goal's worktree would change the
// main checkout; anything outside the repository (scratch, memory) is allowed.
// The path is resolved first (1.22.0), relative ones from the worktree, so
// `<worktree>/../../src/a.ts`, `../../src/a.ts` and an upper-case spelling of the
// repository on a case-insensitive disk are judged where they land.
export function checkPath(rawPath: string, ctx: GuardContext): string | undefined {
  const filePath = lexicalPath(rawPath, ctx.worktree)
  const ci = ctx.caseInsensitive === true
  if (isInside(filePath, ctx.repoRoot, ci) && !isInside(filePath, ctx.worktree, ci)) {
    return `Autonomous loop: edits inside the repository must stay in the goal's worktree ${ctx.worktree}.`
  }

  return undefined
}

const ARTIFACT =
  /(^|\/)(__pycache__|\.pytest_cache|\.mypy_cache|\.ruff_cache|\.venv|node_modules|target|dist|build|\.next)(\/|$)|\.py[co]$|(^|\/)\.DS_Store$/

// The `git status --porcelain` lines that still need a commit: any change to a
// tracked file, and new files other than build and cache artifacts (which
// running the check itself leaves behind).
export function uncommitted(porcelain: string): string[] {
  return porcelain
    .split('\n')
    .filter(line => line.trim() !== '')
    .filter(line => !(line.startsWith('??') && ARTIFACT.test(line.slice(3).trim())))
}

export function isInside(path: string, dir: string, caseInsensitive = false): boolean {
  const p = caseInsensitive ? path.toLowerCase() : path
  const d = caseInsensitive ? dir.toLowerCase() : dir
  const base = d.endsWith('/') ? d : `${d}/`

  return p === d || p.startsWith(base)
}

// Protected paths refused when written (1.22.0), not only when the PR opens:
// a write to a path the protected globs match is refused unless the milestone's
// own line names it (the path itself, or a glob in the line that matches it),
// because the plan decided at plan time which protected files a milestone may
// change. Paths are resolved as checkPath resolves them and taken relative to
// the worktree (or to the repository, for the main checkout).
export type ProtectedContext = { repoRoot: string; worktree: string; globs: readonly string[]; line: string; caseInsensitive?: boolean }

export function protectedWrite(paths: readonly string[], ctx: ProtectedContext): string | undefined {
  const ci = ctx.caseInsensitive === true
  const fold = (t: string) => (ci ? t.toLowerCase() : t)
  const line = fold(ctx.line)
  const lineGlobs = ctx.line.split(/[\s,;()`'"]+/).filter(t => /[*?{]/.test(t) && t.includes('/')).map(t => globToRegExp(fold(t.replace(/[.:]+$/, ''))))
  for (const raw of paths) {
    const abs = lexicalPath(raw, ctx.worktree)
    const base = isInside(abs, ctx.worktree, ci) ? ctx.worktree : isInside(abs, ctx.repoRoot, ci) ? ctx.repoRoot : undefined
    if (base === undefined) continue
    const rel = abs.slice(lexicalPath(base, '/').length).replace(/^\//, '')
    if (rel === '') continue
    const hit = protectedHits([fold(rel)], ctx.globs.map(fold))
    if (hit.length === 0) continue
    const named = line.includes(fold(rel)) || lineGlobs.some(re => re.test(fold(rel)))
    if (named) continue
    return `Autonomous loop: ${rel} is a protected path and this milestone's line does not name it, so it is refused before it is written (protected files decide how the run's own work is judged). If the milestone truly needs it, stop and call mcp__auto-claude__defer_goal with category human-decision, saying which file and why.`
  }
  return undefined
}

// The same rule for a Bash command (1.22.0): what it writes, removes or moves,
// read with the quote-aware lexer (shell.ts shellWrites), relative paths taken
// from the worktree.
export function protectedBashWrite(command: string, ctx: ProtectedContext): string | undefined {
  return protectedWrite(shellWrites(command), ctx)
}

// A write a command makes, with where it lands: `path` absolute, or undefined when the text does
// not say (a name the shell computes).
export type Landed = { raw: string; path: string | undefined }

const NAME = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g
const COMPUTED = /[$`]/
// host:path of rsync and scp is another machine's.
const REMOTE = /^(?:[\w.-]+@)?[\w.-]+:/
const INTERPRETER = /^(?:python[\d.]*|node|bun|deno|ruby|perl)$/
// A quoted literal of a program that is no path: a piece of code, an operator.
const NO_PATH = /[()[\]\\'"<>|;=]/
const MAX_READINGS = 64

const quote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`

// What a command writes, read in order, as the shell would: `cd`, a subshell's own folder,
// `~`, and variables the command itself sets to a literal, a list (`for f in a b`) or mktemp.
// Before 1.79.0 none of these were followed, and of 206 writes refused in five days (2026-12-26 to
// 31) most went to the scratch folder or the very worktree the refusal asked for.
export function landedWrites(command: string, cwd: string, home: string | undefined): Landed[] {
  const out: Landed[] = []
  const vars = new Map<string, readonly string[]>(home === undefined ? [] : [['HOME', [home]]])
  let dir: string | undefined = cwd
  const scopes: (string | undefined)[] = []
  const docs = heredocs(command)
  const code = [...docs.code]

  const tilde = (w: string) => (home !== undefined && /^~(?=\/|$)/.test(w) ? home + w.slice(1) : w)
  const expand = (text: string): string[] => {
    let readings = [text]
    for (const name of new Set([...text.matchAll(NAME)].map(m => (m[1] ?? m[2])!))) {
      const values = vars.get(name)
      if (values === undefined) continue
      const one = new RegExp(`\\$(?:\\{${name}\\}|${name}(?!\\w))`, 'g')
      readings = readings.flatMap(r => values.map(v => r.replace(one, () => v))).slice(0, MAX_READINGS)
    }
    return readings
  }
  const land = (raw: string, at: string | undefined): Landed => {
    const p = tilde(raw)
    if (COMPUTED.test(p) || (!p.startsWith('/') && at === undefined)) return { raw, path: undefined }
    return { raw, path: lexicalPath(p, at ?? '/') }
  }
  const take = (text: string, prog: string, at: string | undefined) => {
    for (const w of shellWrites(text)) {
      if ((prog === 'rsync' || prog === 'scp') && REMOTE.test(w)) continue
      if (INTERPRETER.test(prog) && NO_PATH.test(w)) continue
      out.push(land(w, at))
    }
  }

  const run = (toks: Tok[]) => {
    const words = toks.flatMap(t => (t.word === undefined ? [] : [t.word]))
    if (words.length === 0 && toks.length === 0) return
    const { assigns, rest } = stripPrefix(words)
    if (words[0] === 'for' && words[2] === 'in') {
      const list = words.slice(3).flatMap(expand)
      if (list.length > 0 && !list.some(v => COMPUTED.test(v))) vars.set(words[1]!, list.map(tilde).slice(0, MAX_READINGS))
      else vars.delete(words[1]!)
      return
    }
    const { prog, args } = commandOf(words)
    if (rest.length === 0) {
      for (const [name, value] of assigns) {
        const got = /^\$\(\s*mktemp\b[^)]*\)$/.test(value) ? ['/tmp/mktemp'] : expand(value).map(tilde)
        if (got.some(v => COMPUTED.test(v))) vars.delete(name)
        else vars.set(name, got)
      }
    }
    if (prog === 'cd' || prog === 'pushd') {
      const to = args.find(a => !a.startsWith('-') || a === '-')
      const got = to === undefined ? (home === undefined ? [] : [home]) : to === '-' ? [] : expand(to)
      dir = got.length === 1 ? land(got[0]!, dir).path : undefined
      return
    }
    if (prog === 'popd') {
      dir = undefined
      return
    }
    let at = dir
    if (prog === 'git') {
      const c = rest.indexOf('-C')
      if (c > 0 && rest[c + 1] !== undefined) {
        const got = expand(rest[c + 1]!)
        at = got.length === 1 ? land(got[0]!, dir).path : undefined
      }
    }
    for (const text of expand(toks.map(t => (t.word === undefined ? t.op : quote(t.word))).join(' '))) take(text, prog, at)
    if (INTERPRETER.test(prog) && code.length > 0 && (args.length === 0 || args.includes('-') || args.every(a => a.startsWith('-')))) take(`${prog} - <<'CODE_END'\n${code.shift()}\nCODE_END`, prog, at)
  }

  let toks: Tok[] = []
  const flush = () => {
    run(toks)
    toks = []
  }
  for (const t of lex(docs.text)) {
    if (t.op === '(' || t.op === ')') {
      flush()
      if (t.op === '(') scopes.push(dir)
      else if (scopes.length > 0) dir = scopes.pop()
    } else if (t.op !== undefined && /^(?:\n|;|&&?|\|\|?)$/.test(t.op)) flush()
    else toks.push(t)
  }
  flush()
  for (const body of code) take(`python3 - <<'CODE_END'\n${body}\nCODE_END`, 'python3', dir)
  return out
}

// Whether the text names a place in the main checkout, outside the milestone's worktree.
function namesMain(command: string, ctx: ProtectedContext, home: string | undefined): boolean {
  const ci = ctx.caseInsensitive === true
  const text = home === undefined ? command : command.replace(/(^|[\s'"=:(])(?:~|\$HOME|\$\{HOME\})(?=\/)/g, (_, lead: string) => lead + home)
  return [...text.matchAll(/\/[^\s'"`;|&()<>=:,]+/g)].some(m => {
    const p = lexicalPath(m[0], '/')
    return isInside(p, ctx.repoRoot, ci) && !isInside(p, ctx.worktree, ci)
  })
}

// Both write-time rules for a Bash command. Relative paths are taken from where the command
// stands when it writes, starting in the shell's folder (`shellCwd`: the folder CwdChanged last
// reported, else the session's). A write whose place the text does not give is refused only when
// the command names the main checkout. The protected rule reads the paths as written, too.
export function bashWriteRefusal(command: string, ctx: ProtectedContext, shellCwd: string, home?: string): string | undefined {
  const g: GuardContext = { repoRoot: ctx.repoRoot, worktree: ctx.worktree, extraDeny: [], caseInsensitive: ctx.caseInsensitive }
  const base = shellCwd.startsWith('/') ? shellCwd : ctx.worktree
  const landed = landedWrites(command, base, home)
  for (const w of landed) {
    const why = w.path !== undefined ? checkPath(w.path, g) : namesMain(command, ctx, home) ? checkPath(ctx.repoRoot, g) : undefined
    if (why !== undefined) return `${why} (the command writes ${w.raw}${w.path === undefined ? ', whose place it computes, and names the main checkout' : w.path === w.raw ? '' : `, which is ${w.path}`})`
  }
  const writes = shellWrites(command)
  return protectedWrite(landed.flatMap(w => (w.path === undefined ? [] : [w.path])), ctx) ?? protectedWrite(writes.map(p => lexicalPath(p, base)), ctx) ?? protectedWrite(writes, ctx)
}

// Programs that only read their arguments; a pattern in them is text, not a command run.
const READERS: ReadonlySet<string> = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'cat', 'head', 'tail', 'less', 'wc', 'sed', 'awk', 'jq'])
const GIT_READS: ReadonlySet<string> = new Set(['log', 'grep', 'show', 'diff', 'status', 'blame'])

// Whether every simple command of `command` is a reader (sed and awk only without -i or
// system()); a pipe into sh, bash, eval or xargs is not one, so it is matched as before.
export function onlyReads(command: string): boolean {
  if (/[`]|\$\(/.test(command)) return false
  const segs = segmentsOf(command)
  if (segs.length === 0) return false
  return segs.every(seg => {
    const { prog, args } = commandOf(seg.words)
    if (prog === 'git') return GIT_READS.has(args[0] ?? '')
    if (!READERS.has(prog)) return false
    if ((prog === 'sed' || prog === 'awk') && args.some(a => /^-i|system\(|^e$/.test(a))) return false
    return seg.redirects.every(r => r.op === '<' || r.target === '/dev/null' || /^\d*>&\d$/.test(r.op + r.target))
  })
}
