// Loop-mode guards: pure checks on a tool call while an auto-claude loop goal runs.
// Each returns the refusal text, or undefined to let the call through.
// Regexes are a second line of defence; worktree isolation and the push rules
// are the first.

import { globToRegExp, protectedHits } from './verify'
import { shellWrites } from './shell'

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

  for (const pattern of ctx.extraDeny) {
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

// Both write-time rules for a Bash command. A relative path is taken from the
// shell's folder (`shellCwd`: the folder CwdChanged last reported, else the
// session's) and, for the protected rule, also from the worktree. A `cd` inside
// the same command is not followed (a stated limit).
export function bashWriteRefusal(command: string, ctx: ProtectedContext, shellCwd: string): string | undefined {
  const writes = shellWrites(command)
  const g: GuardContext = { repoRoot: ctx.repoRoot, worktree: ctx.worktree, extraDeny: [], caseInsensitive: ctx.caseInsensitive }
  const base = shellCwd.startsWith('/') ? shellCwd : ctx.worktree
  const landed = writes.map(p => lexicalPath(p, base))
  for (let i = 0; i < writes.length; i++) {
    const why = checkPath(landed[i]!, g)
    if (why !== undefined) return `${why} (the command writes ${writes[i]})`
  }
  return protectedWrite(landed, ctx) ?? protectedWrite(writes, ctx)
}

// The driver's records (1.23.0): what the driver reads back to decide what the
// run did. A builder that appends a `met` line to goal-loop.log, or ticks its own
// line in goals.md, would skip the judge, so while a run is on every write to them
// is refused, under any spelling that lands inside the repository (absolute,
// relative, `..`, upper case where the disk ignores case, a worktree's copy).
// goals.md only while a milestone is built: planning writes it.
export const DRIVER_RECORDS = ['.claude/goal-loop.log', '.claude/auto-activity.log', '.claude/goal-loop.deny']
export const BUILD_RECORDS = ['.claude/goals.md']

export type RecordContext = { repoRoot: string; base: string; building: boolean; caseInsensitive?: boolean }

export function recordWriteRefusal(paths: readonly string[], ctx: RecordContext): string | undefined {
  const ci = ctx.caseInsensitive === true
  const fold = (t: string) => (ci ? t.toLowerCase() : t)
  const names = (ctx.building ? [...DRIVER_RECORDS, ...BUILD_RECORDS] : DRIVER_RECORDS).map(fold)
  for (const raw of paths) {
    const abs = lexicalPath(raw, ctx.base)
    if (!isInside(abs, ctx.repoRoot, ci)) continue
    const tail = fold(abs.split('/').slice(-2).join('/'))
    if (names.includes(tail)) {
      return `Autonomous loop: ${raw} is one of auto-claude's own records (${tail}); the driver writes it and reads it back to decide what the run did, so the builder may not write it. A milestone is met only when its check passes and the judge accepts it; if it cannot be met, call mcp__auto-claude__defer_goal.`
    }
  }
  return undefined
}

// The plugin's own state (the run record and the log nonce) lives in the plugin
// store under ~/.claude/plugins/store. While a run is on the builder may neither
// read nor write it: a tool path or a Bash command that names the store is refused,
// and so is a Grep or Glob that would walk into it from ~/.claude or ~/.claude/plugins.
const STORE = /(^|[\s'"=:(/~])\.?claude\/plugins\/store(\/|$|[\s'"*?;|&)])/i
const STORE_PARENT = /(^|\/)\.claude(\/plugins)?\/?$/i

export function storeRefusal(tool: string, input: Record<string, unknown>): string | undefined {
  const refuse = `Autonomous loop: auto-claude's plugin store (~/.claude/plugins/store) holds the run's own state; the builder may not read or change it.`
  const texts = ['file_path', 'notebook_path', 'path', 'pattern', 'command'].map(k => input[k]).filter((v): v is string => typeof v === 'string')
  if (texts.some(t => STORE.test(t))) return refuse
  if ((tool === 'Grep' || tool === 'Glob') && typeof input.path === 'string' && STORE_PARENT.test(input.path.replace(/\/+$/, ''))) return refuse
  return undefined
}

// Both record rules for a Bash command, its writes read with shellWrites and
// relative paths taken from the shell's folder.
export function recordBashRefusal(command: string, ctx: RecordContext): string | undefined {
  return recordWriteRefusal(shellWrites(command), ctx)
}
