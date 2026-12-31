// Loop-mode guards: pure checks on a tool call while an auto-claude loop goal runs.
// Each returns the refusal text, or undefined to let the call through.
// Regexes are a second line of defence; worktree isolation and the push rules
// are the first.

import { globToRegExp, protectedHits } from './verify'
import { CODE_INTERPRETERS, commandOf, heredocs, pathsOf, segEffects, segKey, segmentsOf, SHELLS, shellWrites, stepsOf, stripPrefix } from './shell'
import type { Seg } from './shell'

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
// not say (a name the shell or the program computes).
export type Landed = { raw: string; path: string | undefined }

const NAME = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g
const COMPUTED = /[$`]/
const SUBSTITUTION = /\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g
// host:path of rsync and scp is another machine's.
const REMOTE = /^(?:[\w.-]+@)?[\w.-]+:/
// A quoted literal of a program that is no path: a piece of code, an operator.
const NO_PATH = /[()[\]\\'"<>|;=]/
const MAX_READINGS = 64
const MAX_DEPTH = 4

// `seen`: the commands read since the folder or a variable last changed; read again they add nothing.
type Shell = { dir: string | undefined; vars: Map<string, readonly string[]>; seen: Set<string> }

// Whether the text around a place in a program (what stands before and after it) only reads it.
function readHere(before: string, after: string): boolean {
  return (
    (/\bopen\(\s*$/.test(before) && /^\s*(?:,\s*(?:(?:encoding|errors|newline)\s*=[^,)]*|(?:mode\s*=\s*)?(['"])r[bt]?\1)\s*)*\)/.test(after)) ||
    /^\s*\.(?:read_text|read_bytes|exists|is_file|is_dir|stat|glob|rglob|iterdir)\b/.test(after) ||
    /^\s+(?:not\s+)?in\b/.test(after) ||
    /\bpath\.(?:insert|append)\([^)\n]*$/.test(before) ||
    (/\bshutil\.copy\w*\(\s*$/.test(before) && /^\s*,/.test(after)) ||
    /\.(?:startswith|endswith|split|count|index|find)\(\s*$/.test(before) ||
    // str.replace takes two texts; os.replace and Path.replace move a file.
    (!/\bos\.replace\([^)\n]*$/.test(before) && ((/\.replace\(\s*$/.test(before) && /^\s*,/.test(after)) || /\.replace\([^)\n]*,\s*$/.test(before)))
  )
}

const AROUND = 120

// The folder a program's name stands for, where one line gives it: `m = Path("/a")`, `m = "/a"`,
// `m = Path.home() / "a"` (as `~/a`). A name given twice stands for nothing.
function folderOf(name: string, code: string): string | undefined {
  const given = [...code.matchAll(new RegExp(`(?:^|[\\n;])\\s*${name}\\s*=(?!=)\\s*([^\\n;]*)`, 'g'))].map(m => m[1]!.trim())
  if (given.length !== 1) return undefined
  const m = /^(?:(Path\.home\(\)\s*\/)\s*|(?:pathlib\.)?Path\(\s*)?(['"])([^'"]+)\2\s*\)?$/.exec(given[0]!)
  return m === null ? undefined : m[1] !== undefined ? `~/${m[3]}` : m[3]
}

// How a program uses a path it names: it only reads it, it joins it to a folder (`base / "a.txt"`;
// `folder` undefined where the text does not name it), or it may write it. A name the path is given
// to is followed one step.
type Use = { does: 'read' | 'write' } | { does: 'join'; folder: string | undefined }

function useOf(literal: string, code: string): Use {
  let use: Use = { does: 'read' }
  for (const q of ["'", '"']) {
    for (let at = code.indexOf(q + literal + q); at !== -1; at = code.indexOf(q + literal + q, at + 1)) {
      let before = code.slice(Math.max(0, at - AROUND), at).replace(/[rbuf]$/, '')
      let after = code.slice(at + literal.length + 2, at + literal.length + 2 + AROUND)
      if (/\bPath\(\s*$/.test(before) && /^\s*\)/.test(after)) {
        before = before.replace(/(?:\bpathlib\.)?\bPath\(\s*$/, '')
        after = after.replace(/^\s*\)/, '')
      }
      if (readHere(before, after)) continue
      if (/\bPath\.home\(\)\s*\/\s*$/.test(before)) {
        use = { does: 'join', folder: '~' }
        continue
      }
      if (/(?:[\w)\]]\s*\/|\bjoin\([^()]*,)\s*$/.test(before)) {
        // `(base / "a.txt").read_text()`
        if (/\([^()]*$/.test(before) && readHere('', after.replace(/^\s*\)/, ''))) continue
        const base = /([A-Za-z_]\w*)\s*\/\s*$/.exec(before)?.[1]
        use = { does: 'join', folder: base === undefined ? undefined : folderOf(base, code) }
        continue
      }
      const name = /(?:^|[\n;])\s*([A-Za-z_]\w*)\s*=\s*$/.exec(before)?.[1]
      if (name === undefined || !/^\s*(?:$|[\n;#])/.test(after)) return { does: 'write' }
      const uses = [...code.matchAll(new RegExp(`(?<![\\w.])${name}(?!\\w|\\s*=[^=])`, 'g'))]
      // `name / "a.txt"` is judged where "a.txt" stands.
      const harmless = (from: string, to: string) => readHere(from, to) || /^\s*\/\s*[rbuf]?['"]/.test(to)
      if (!uses.every(m => harmless(code.slice(Math.max(0, m.index - AROUND), m.index), code.slice(m.index + name.length, m.index + name.length + AROUND)))) return { does: 'write' }
    }
  }
  return use
}

// What a command writes, read in order, as the shell would: `cd`, a subshell's own folder,
// `~`, and variables the command itself sets to a literal, a list (`for f in a b`) or mktemp.
// Before 1.79.0 none of these were followed, and of the 188 writes refused in five days
// (2026-12-26 to 31) 160 went to a scratch folder or to the very worktree the refusal asked for.
export function landedWrites(command: string, cwd: string, home: string | undefined): Landed[] {
  const out = new Map<string, Landed>()
  const tilde = (w: string) => (home !== undefined && /^~(?=\/|$)/.test(w) ? home + w.slice(1) : w)
  const land = (raw: string, at: string | undefined): string | undefined => {
    const p = tilde(raw)
    return COMPUTED.test(p) || (!p.startsWith('/') && at === undefined) ? undefined : lexicalPath(p, at ?? '/')
  }
  const add = (raw: string, path: string | undefined) => {
    const key = path ?? `?${raw}`
    if (!out.has(key)) out.set(key, { raw, path })
  }
  // The readings of a list of words, each variable the same in all of them.
  const readings = (words: readonly string[], vars: Shell['vars']): string[][] => {
    const names = new Set(words.flatMap(w => (w.includes('$') ? [...w.matchAll(NAME)].map(m => (m[1] ?? m[2])!) : [])))
    let sets: Record<string, string>[] = [{}]
    for (const name of names) {
      const values = vars.get(name)
      if (values !== undefined) sets = sets.flatMap(s => values.map(v => ({ ...s, [name]: v }))).slice(0, MAX_READINGS)
    }
    if (names.size === 0) return [[...words]]
    return sets.map(s => words.map(w => (w.includes('$') ? w.replace(NAME, (all, a?: string, b?: string) => s[(a ?? b)!] ?? all) : w)))
  }
  const program = (code: string, writes: readonly string[], at: string | undefined) => {
    for (const w of writes) {
      if (NO_PATH.test(w)) continue
      const use = useOf(w, code)
      if (use.does === 'write') add(w, land(w, at))
      else if (use.does === 'join') add(w, use.folder === undefined ? undefined : land(`${use.folder}/${w}`, at))
    }
  }

  const read = (text: string, shell: Shell, depth: number): void => {
    if (depth > MAX_DEPTH) return
    const docs = heredocs(text)
    const code = [...docs.code]
    const scopes: Shell[] = []
    const inner = (w: string): string =>
      w.includes('$(') || w.includes('`')
        ? w.replace(SUBSTITUTION, (_, a?: string, b?: string) => {
            const text = a ?? b ?? ''
            if (fresh(shell, `$${text}`)) read(text, { dir: shell.dir, vars: new Map(shell.vars), seen: new Set() }, depth + 1)
            return '$()'
          })
        : w
    for (const step of stepsOf(docs.text)) {
      if (step === '(') scopes.push({ dir: shell.dir, vars: new Map(shell.vars), seen: new Set() })
      else if (step === ')') {
        const outer = scopes.pop()
        if (outer !== undefined) Object.assign(shell, outer)
      } else one(step, shell, depth, code, inner)
    }
    for (const body of code) program(body, shellWrites(`python3 - <<'CODE_END'\n${body}\nCODE_END`), shell.dir)
  }

  const fresh = (shell: Shell, key: string): boolean => !shell.seen.has(key) && shell.seen.add(key) !== undefined
  const setVar = (shell: Shell, name: string, values: readonly string[] | undefined) => {
    if (shell.vars.get(name)?.join('\0') === values?.join('\0')) return
    if (values === undefined) shell.vars.delete(name)
    else shell.vars.set(name, values)
    shell.seen.clear()
  }
  const goTo = (shell: Shell, dir: string | undefined) => {
    if (shell.dir !== dir) shell.seen.clear()
    shell.dir = dir
  }

  const one = (seg: Seg, shell: Shell, depth: number, code: string[], inner: (w: string) => string) => {
    // A program that takes the next heredoc is not the one before it, though it reads the same.
    if (!fresh(shell, segKey(seg)) && code.length === 0) return
    const { assigns, rest } = stripPrefix(seg.words)
    if (seg.words[0] === 'for' && seg.words[2] === 'in') {
      const list = readings(seg.words.slice(3).map(inner), shell.vars).flat()
      if (list.length > 0 && !list.some(v => COMPUTED.test(v))) setVar(shell, seg.words[1]!, list.map(tilde).slice(0, MAX_READINGS))
      else setVar(shell, seg.words[1]!, undefined)
      return
    }
    if (rest.length === 0) {
      for (const [name, value] of assigns) {
        const got = /^\$\(\s*mktemp\b[^)]*\)$/.test(value) ? ['/tmp/mktemp'] : /^\$\(\s*pwd\s*\)$/.test(value) && shell.dir !== undefined ? [shell.dir] : readings([inner(value)], shell.vars).map(r => tilde(r[0]!))
        setVar(shell, name, got.some(v => COMPUTED.test(v)) ? undefined : got)
      }
    }
    const place = (to: string): string | undefined => {
      const got = readings([inner(to)], here()).map(r => r[0]!)
      return got.length === 1 ? land(got[0]!, shell.dir) : undefined
    }
    const here = () => (shell.dir === undefined ? shell.vars : new Map([...shell.vars, ['PWD', [shell.dir]]]))
    const { prog, args } = commandOf(seg.words)
    if (prog === 'cd' || prog === 'pushd') {
      const to = args.find(a => !a.startsWith('-') || a === '-')
      goTo(shell, to === undefined ? home : to === '-' ? undefined : place(to))
      return
    }
    if (prog === 'popd') {
      goTo(shell, undefined)
      return
    }
    const names = seg.redirects.map(r => r.target)
    if (names.length === 0 && seg.words.length > 0 && QUIET.has(prog) && !seg.words.some(w => COMPUTED.test(w))) return
    const vars = [...seg.words, ...names].some(w => w.includes('PWD')) ? here() : shell.vars
    const c = prog === 'git' ? rest.indexOf('-C') : -1
    const at = c > 0 && rest[c + 1] !== undefined ? place(rest[c + 1]!) : shell.dir
    const script = SHELLS.has(prog) ? args.findIndex(a => /^-[A-Za-z]*c$/.test(a)) : -1
    const runs = prog === 'eval' ? args.join(' ') : script === -1 ? undefined : args[script + 1]
    if (runs !== undefined) {
      for (const [t] of readings([runs], vars)) read(t!, prog === 'eval' ? shell : { dir: shell.dir, vars: new Map(shell.vars), seen: new Set() }, depth + 1)
    }
    const words = runs === undefined ? seg.words.map(inner) : []
    const targets = names.map(inner)
    for (const reading of readings([...words, ...targets], vars)) {
      const said: Seg = { words: reading.slice(0, words.length), redirects: seg.redirects.map((r, i) => ({ op: r.op, target: reading[words.length + i]! })), funcs: [] }
      if (CODE_INTERPRETERS.has(prog)) {
        for (const r of said.redirects) if (r.target !== '/dev/null') add(r.target, land(r.target, at))
        const said2 = commandOf(said.words).args
        const k = said2.findIndex(a => /^-[A-Za-z]*[ceE]$/.test(a) || a === '--eval')
        if (prog === 'perl') for (const w of pathsOf(segEffects({ ...said, redirects: [] }, depth))) add(w, land(w, at))
        else if (k !== -1) program(said2[k + 1] ?? '', pathsOf(segEffects({ ...said, redirects: [] }, depth)), at)
        continue
      }
      for (const w of pathsOf(segEffects(said, depth))) if (!((prog === 'rsync' || prog === 'scp') && REMOTE.test(w))) add(w, land(w, at))
    }
    if (CODE_INTERPRETERS.has(prog) && code.length > 0 && args.every(a => a.startsWith('-'))) {
      const body = code.shift()!
      program(body, shellWrites(`python3 - <<'CODE_END'\n${body}\nCODE_END`), at)
    }
  }

  read(command, { dir: cwd, vars: new Map(home === undefined ? [] : [['HOME', [home]]]), seen: new Set() }, 0)
  return [...out.values()]
}

// Programs that write no file without a redirect: most of what a long command holds.
const QUIET: ReadonlySet<string> = new Set(['', 'echo', 'printf', 'cat', 'ls', 'grep', 'head', 'tail', 'wc', 'true', 'false', 'test', '[', 'sleep', 'date'])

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
  let names: boolean | undefined
  for (const w of landed) {
    const why = w.path !== undefined ? checkPath(w.path, g) : (names ??= namesMain(command, ctx, home)) ? checkPath(ctx.repoRoot, g) : undefined
    if (why !== undefined) return `${why} (the command writes ${w.raw}${w.path === undefined ? ', whose place it computes, and names the main checkout' : w.path === w.raw ? '' : `, which is ${w.path}`})`
  }
  const writes = shellWrites(command)
  return protectedWrite([...new Set([...landed.flatMap(w => (w.path === undefined ? [] : [w.path])), ...writes.map(p => lexicalPath(p, base)), ...writes])], ctx)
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
