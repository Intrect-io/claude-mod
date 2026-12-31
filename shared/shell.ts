// A quote-aware reading of Bash commands: what a command writes, removes or
// moves. Several mods need it, and a mod imports nothing outside its folder, so
// this file is the source and scripts/sync-shared.ts writes each copy.
//
// Ported in auto-claude 1.21.1 from the factory-v1 reference
// (fixtures/factory-v1/reference.ts, red-teamed in rounds 1, 2 and 2b). It is a
// speed bump, not a shell: a computed name ($(...) whose output is a path,
// a script file, xargs input) is not resolved.

const basename = (p: string) => p.split('/').filter(s => s !== '').pop() ?? ''
const clean = (p: string) => p.replace(/^\.\//, '')
// A destination folder a PATH would hold: a copy into it lands as <folder>/<file>.
const BIN_DIR = /(^|\/)(?:s?bin|\.bin|shims?|tools)$/

const GNU = new Set(['find', 'grep', 'egrep', 'fgrep', 'rm', 'cp', 'mv', 'ln', 'ls', 'du', 'tar', 'chmod', 'chown', 'chgrp'])

const WRAPPERS: Record<string, { takes: readonly string[]; positional: number }> = {
  sudo: { takes: ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U'], positional: 0 },
  env: { takes: ['-u', '-S', '-C'], positional: 0 },
  timeout: { takes: ['-s', '-k', '--signal', '--kill-after'], positional: 1 },
  nice: { takes: ['-n'], positional: 0 },
  watch: { takes: ['-n', '-d', '--interval'], positional: 0 },
  xargs: { takes: ['-I', '-n', '-L', '-P', '-d', '-E', '-s'], positional: 0 },
  nohup: { takes: [], positional: 0 },
  time: { takes: [], positional: 0 },
  exec: { takes: ['-a'], positional: 0 },
  command: { takes: [], positional: 0 },
  builtin: { takes: [], positional: 0 },
  stdbuf: { takes: ['-i', '-o', '-e'], positional: 0 },
}
const KEYWORD_WORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'export', 'local', 'declare', 'readonly'])

export function progName(word: string): string {
  const b = basename(word.replace(/^\\/, '')).toLowerCase()
  return b.length > 1 && b.startsWith('g') && GNU.has(b.slice(1)) ? b.slice(1) : b
}

// Skips assignments, keywords and wrappers (with their options); returns the assignments and the rest.
export function stripPrefix(words: readonly string[]): { assigns: [string, string][]; rest: string[] } {
  const assigns: [string, string][] = []
  let i = 0
  while (i < words.length) {
    const w = words[i]!
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\+?=(.*)$/s.exec(w)
    if (m !== null) {
      assigns.push([m[1]!, m[2]!])
      i++
      continue
    }
    if (KEYWORD_WORDS.has(w)) {
      i++
      if (['export', 'local', 'declare', 'readonly'].includes(w)) while (i < words.length && words[i]!.startsWith('-')) i++
      continue
    }
    const wrap = WRAPPERS[progName(w)]
    if (wrap === undefined) break
    i++
    while (i < words.length && words[i]!.startsWith('-')) i += wrap.takes.includes(words[i]!) ? 2 : 1
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) {
      const a = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(words[i]!)!
      assigns.push([a[1]!, a[2]!])
      i++
    }
    i += wrap.positional
  }
  return { assigns, rest: words.slice(i) }
}



export type Tok = { op?: string; word?: string }
export type Seg = { words: string[]; redirects: { op: string; target: string }[]; funcs: string[] }

export const SHELLS: ReadonlySet<string> = new Set(['bash', 'sh', 'zsh', 'dash'])
export const CODE_INTERPRETERS: ReadonlySet<string> = new Set(['python', 'python3', 'node', 'bun', 'deno', 'ruby', 'perl'])

// Heredocs, found the way a shell finds them: `<<` (or `<<-`) outside quotes and not part of `<<<`, a
// delimiter (bare, quoted or backslashed), and a body that ends at a line that is exactly the delimiter
// (`<<-` also strips leading tabs).
export type Doc = { body: string; quoted: boolean; start: number; end: number }

function docLines(cmd: string): { line: string; docs: Doc[] }[] {
  const lines = cmd.split('\n')
  const out: { line: string; docs: Doc[] }[] = []
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!
    const found: { dash: boolean; delim: string; quoted: boolean; start: number; end: number }[] = []
    let quote: string | undefined
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!
      if (quote !== undefined) {
        if (ch === quote) quote = undefined
        else if (ch === '\\' && quote === '"') i++
        continue
      }
      if (ch === "'" || ch === '"') quote = ch
      else if (ch === '\\') i++
      else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]!))) break
      else if (ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<' && line[i - 1] !== '<') {
        const m = /^<<(-?)\s*(?:'([^']*)'|"([^"]*)"|(\\?)([\w.-]+))/.exec(line.slice(i))
        if (m !== null) {
          found.push({ dash: m[1] === '-', delim: m[2] ?? m[3] ?? m[5]!, quoted: m[5] === undefined || m[4] !== '', start: i, end: i + m[0].length })
          i += m[0].length - 1
        }
      }
    }
    const docs = found.map((f): Doc => {
      const body: string[] = []
      for (n++; n < lines.length; n++) {
        const l = f.dash ? lines[n]!.replace(/^\t+/, '') : lines[n]!
        if (l === f.delim) break
        body.push(l)
      }
      return { body: body.join('\n'), quoted: f.quoted, start: f.start, end: f.end }
    })
    out.push({ line, docs })
  }
  return out
}

// The line with each `<<DELIM` of `docs` replaced by what `by` gives for it.
const without = (line: string, docs: readonly Doc[], by: (d: Doc) => string): string => [...docs].reverse().reduce((l, d) => l.slice(0, d.start) + by(d) + l.slice(d.end), line)

// The command with each heredoc's body put into `docs` and `<< \u0007<n>\u0007` left where it stood,
// so that a reader of the text knows which command docs[n] is handed to.
export function markDocs(cmd: string, docs: Doc[]): string {
  return docLines(cmd)
    .map(l => without(l.line, l.docs, d => ` << \u0007${docs.push(d) - 1}\u0007 `))
    .join('\n')
}

// A body fed to a shell (`bash <<EOF`, `cd x && bash -s <<EOF`, `cat <<EOF | bash`) is commands and
// is put back inline; any other body is data and is dropped. Bodies fed to an interpreter are
// returned, for the write-in-code check. Who is fed is the simple command the `<<` stands in.
export function heredocs(cmd: string): { text: string; code: string[] } {
  const out: string[] = []
  const code: string[] = []
  for (const { line, docs } of docLines(cmd)) {
    if (docs.length === 0) {
      out.push(line)
      continue
    }
    const rewritten = without(line, docs, () => '')
    const bodies = docs.map(d => d.body)
    const said = lex(line.slice(0, docs[0]!.start))
    const fed = said.slice(said.findLastIndex(t => t.op !== undefined && SEPARATORS.has(t.op)) + 1)
    const { prog } = commandOf(fed.flatMap(t => (t.word === undefined ? [] : [t.word])))
    const pipedToShell = /\|\s*(?:\S*\/)?(?:bash|sh|zsh|dash)\b/.test(line.slice(docs[docs.length - 1]!.end))
    if (SHELLS.has(prog)) out.push(rewritten.replace(new RegExp(`(^|\\s)(?:\\S*/)?${prog}(\\s+-\\S+)*`), '$1'), ...bodies)
    else if (pipedToShell) out.push(rewritten.replace(/\|\s*(?:\S*\/)?(?:bash|sh|zsh|dash)\b.*$/, ''), ...bodies)
    else {
      out.push(rewritten)
      if (CODE_INTERPRETERS.has(prog)) code.push(...bodies)
    }
  }
  return { text: out.join('\n'), code }
}

function inlineHeredocs(cmd: string): string {
  return heredocs(cmd).text
}

// ANSI-C quoting ($'...'): the common escapes.
function ansiC(s: string): string {
  return s.replace(/\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/g, (_all, e: string) => {
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16))
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8))
    return ({ n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' } as Record<string, string>)[e] ?? e
  })
}

export function lex(cmd: string): Tok[] {
  const toks: Tok[] = []
  let cur = ''
  let has = false
  const flush = () => {
    if (has) toks.push({ word: cur })
    cur = ''
    has = false
  }
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i]!
    if (ch === '#' && !has) {
      while (i + 1 < cmd.length && cmd[i + 1] !== '\n') i++
    } else if (ch === '$' && cmd[i + 1] === "'") {
      let j = i + 2
      let raw = ''
      while (j < cmd.length && cmd[j] !== "'") {
        if (cmd[j] === '\\' && j + 1 < cmd.length) {
          raw += cmd[j]! + cmd[j + 1]!
          j += 2
          continue
        }
        raw += cmd[j]
        j++
      }
      cur += ansiC(raw)
      has = true
      i = j
    } else if (ch === "'") {
      const end = cmd.indexOf("'", i + 1)
      cur += end === -1 ? cmd.slice(i + 1) : cmd.slice(i + 1, end)
      has = true
      i = end === -1 ? cmd.length : end
    } else if (ch === '"') {
      let j = i + 1
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === '\\' && j + 1 < cmd.length) j++
        cur += cmd[j]
        j++
      }
      has = true
      i = j
    } else if (ch === '$' && cmd[i + 1] === '(') {
      let depth = 0
      let j = i + 1
      for (; j < cmd.length; j++) {
        if (cmd[j] === '(') depth++
        else if (cmd[j] === ')' && --depth === 0) break
      }
      cur += cmd.slice(i, j + 1)
      has = true
      i = j
    } else if (ch === '`') {
      const end = cmd.indexOf('`', i + 1)
      cur += end === -1 ? cmd.slice(i) : cmd.slice(i, end + 1)
      has = true
      i = end === -1 ? cmd.length : end
    } else if (ch === '\\' && i + 1 < cmd.length) {
      if (cmd[i + 1] === '\n') i++
      else {
        cur += cmd[i + 1]
        has = true
        i++
      }
    } else if (ch === ' ' || ch === '\t') flush()
    else if (ch === '\n' || ch === ';' || ch === '(' || ch === ')') {
      flush()
      toks.push({ op: ch })
    } else if (ch === '&' || ch === '|') {
      if (ch === '&' && cmd[i + 1] === '>') {
        flush()
        const app = cmd[i + 2] === '>'
        toks.push({ op: app ? '&>>' : '&>' })
        i += app ? 2 : 1
      } else {
        flush()
        if (cmd[i + 1] === ch) {
          toks.push({ op: ch + ch })
          i++
        } else toks.push({ op: ch })
      }
    } else if (ch === '>' || ch === '<') {
      const fd = /^\d+$/.test(cur) && has ? cur : ''
      if (fd !== '') {
        cur = ''
        has = false
      } else flush()
      let op = fd + ch
      if (cmd[i + 1] === ch) {
        op += ch
        i++
      }
      if (ch === '>' && cmd[i + 1] === '|') {
        op += '|'
        i++
      } else if (cmd[i + 1] === '&') {
        op += '&'
        i++
        while (i + 1 < cmd.length && /[\d-]/.test(cmd[i + 1]!)) op += cmd[++i]
      }
      toks.push({ op })
    } else {
      cur += ch
      has = true
    }
  }
  flush()
  return toks
}

// A descriptor copy (2>&1, >&2, <&0, 2>&-) has no file target.
const isFdCopy = (op: string) => /[<>]&[\d-]+$/.test(op)
export const isRedirect = (op: string) => /^\d*(?:>>?|>\||<|<>)&?$|^&>>?$/.test(op) && !isFdCopy(op)

export const SEPARATORS: ReadonlySet<string> = new Set(['\n', ';', '&&', '||', '|', '&', '(', ')'])

export function segmentsOf(cmd: string): Seg[] {
  const toks = lex(inlineHeredocs(cmd))
  const segs: Seg[] = []
  let seg: Seg = { words: [], redirects: [], funcs: [] }
  const push = () => {
    if (seg.words.length + seg.redirects.length + seg.funcs.length > 0) segs.push(seg)
    seg = { words: [], redirects: [], funcs: [] }
  }
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (t.op !== undefined && isRedirect(t.op)) {
      const next = toks[i + 1]
      if (next?.word !== undefined) {
        if (!t.op.includes('<')) seg.redirects.push({ op: t.op, target: next.word })
        i++
      }
    } else if (t.op === '(' && toks[i + 1]?.op === ')' && seg.words.length > 0) {
      seg.funcs.push(seg.words[seg.words.length - 1]!)
      seg.words.pop()
      i++
    } else if (t.op !== undefined && SEPARATORS.has(t.op)) push()
    else if (t.op !== undefined && t.op.startsWith('<')) {
      if (toks[i + 1]?.word !== undefined) i++
    } else if (t.word !== undefined) seg.words.push(t.word)
  }
  push()
  return segs
}

// The program and its arguments, past assignments, keywords and wrappers (shared with the hidden refusal's
// stripPrefix); the program as a basename (GNU g-prefix and a leading \ dropped). `export`, `declare`,
// `local` and `readonly` give assignments; git's global options (-C, -c, --no-pager, ...) are skipped.
export function commandOf(words: readonly string[]): { prog: string; args: string[]; assigns: string[] } {
  const ws = [...words]
  const { assigns, rest } = stripPrefix(ws)
  const flat = assigns.map(([n, v]) => `${n}=${v}`)
  const prog = rest.length === 0 ? '' : progName(rest[0]!)
  let args = rest.slice(1)
  if (prog === 'git') {
    while (args.length > 0 && args[0]!.startsWith('-')) args = args.slice(['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(args[0]!) ? 2 : 1)
  }
  return { prog, args, assigns: flat }
}

const ops = (args: readonly string[]) => args.filter(a => !a.startsWith('-'))

// sed -i / perl -i: the script is the word after -e (or perl's -pe, -lne...), an attached -e<script> or
// --expression=..., else sed's first operand; the rest are files.
function inPlaceFiles(prog: string, args: readonly string[]): string[] {
  const files: string[] = []
  let scriptGiven = false
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!
    if (w.startsWith('-')) {
      if (w === '-e' || w === '--expression' || w === '-f' || (prog === 'perl' && /^-[A-Za-z0-9]*[eE]$/.test(w))) {
        scriptGiven = true
        i++
      } else if (w.startsWith('--expression=') || (prog === 'sed' && /^-e./.test(w))) scriptGiven = true
      else if (prog === 'sed' && w === '-i' && args[i + 1] === '') i++
      continue
    }
    if (!scriptGiven && prog === 'sed') {
      scriptGiven = true
      continue
    }
    if (w !== '') files.push(w)
  }
  return files
}
// Not perl's -Idir and -Mmodule, whose names may hold an i.
const inPlace = (args: readonly string[]) => args.some(w => /^-(?![IMm])[A-Za-z0-9]*i/.test(w) || w.startsWith('--in-place'))

// intoDir: files a cp/mv/install/ln places into a folder (dest/basename): judged as runner files and edits, not as results.
export type BashEffects = { writes: string[]; intoDir: string[]; removed: string[]; moved: { from: string; to: string }[]; emptied: string[]; opaque: boolean; recursiveCopyDest: string[] }

const SNAPSHOT_FLAG = /^(?:-u|--update|--update-?snapshots?|--updateSnapshot|--snapshot-update)$/
const TEST_RUNNERS = new Set(['jest', 'vitest', 'pytest', 'mocha'])
const WRITE_IN_CODE = /['"]w[+b]?['"]|\bwrite(?:_text|_bytes|FileSync|File)?\s*\(|\b(?:os\.)?(?:remove|unlink|rmtree)\s*\(|\bos\.(?:replace|rename)\s*\(|\bshutil\.(?:copy\w*|move)\s*\(|\bunlinkSync\s*\(|\brmSync\s*\(/
const CODE_LITERAL = /(['"])([^'"\n]{1,200})\1/g

// Paths a piece of inline code writes or deletes: its quoted literals that look like paths,
// only when the code also visibly writes (an open with 'w', a write, remove, unlink or rmtree call).
export function codeWrites(code: string): string[] {
  if (!WRITE_IN_CODE.test(code)) return []
  return [...code.matchAll(CODE_LITERAL)].map(m => m[2]!).filter(p => /[/.]/.test(p) && !/\s/.test(p) && !/^[a-z]+:\/\//i.test(p))
}

const noEffects = (): BashEffects => ({ writes: [], intoDir: [], removed: [], moved: [], emptied: [], opaque: false, recursiveCopyDest: [] })

function addEffects(fx: BashEffects, o: BashEffects): void {
  fx.writes.push(...o.writes)
  fx.intoDir.push(...o.intoDir)
  fx.removed.push(...o.removed)
  fx.moved.push(...o.moved)
  fx.emptied.push(...o.emptied)
  fx.recursiveCopyDest.push(...o.recursiveCopyDest)
  fx.opaque ||= o.opaque
}

// Two simple commands with one key are the same command.
export const segKey = (seg: Seg): string => [...seg.words, '\u0001', ...seg.redirects.flatMap(r => [r.op, r.target])].join('\u0000')

// What one simple command writes, removes or moves; the paths are as written.
export function segEffects(seg: Seg, depth = 0): BashEffects {
  const fx = noEffects()
  const merge = (o: BashEffects) => addEffects(fx, o)
  for (const r of seg.redirects) if (r.target !== '/dev/null') fx.writes.push(r.target)
  const { prog, args } = commandOf(seg.words)
  const o = ops(args)
  if ((prog === '' || prog === ':' || prog === 'true') && seg.redirects.some(r => !r.op.includes('>>'))) fx.emptied.push(...seg.redirects.filter(r => !r.op.includes('>>')).map(r => r.target))
  if (prog === 'tee') fx.writes.push(...o)
  else if (prog === 'touch') fx.writes.push(...args.filter((a, k) => !a.startsWith('-') && !/^(?:-[a-z]*[drt]|--date|--reference|--time)$/.test(args[k - 1] ?? '')))
  else if ((prog === 'sed' || prog === 'perl') && inPlace(args)) fx.writes.push(...inPlaceFiles(prog, args))
  else if (prog === 'find') {
    const roots = args.slice(0, Math.max(0, args.findIndex(w => w.startsWith('-')) === -1 ? args.length : args.findIndex(w => w.startsWith('-')))).filter(w => w !== '')
    const k = args.findIndex(w => w === '-exec' || w === '-execdir')
    if (k !== -1 && /^(sed|perl)$/.test(progName(args[k + 1] ?? '')) && inPlace(args.slice(k + 2))) fx.writes.push(...roots)
    if (args.includes('-delete') || (k !== -1 && /^(rm|unlink)$/.test(progName(args[k + 1] ?? '')))) fx.removed.push(...roots)
  } else if (prog === 'truncate') {
    const files = args.filter((a, k) => !a.startsWith('-') && args[k - 1] !== '-s' && args[k - 1] !== '--size')
    fx.writes.push(...files)
    if (args.some((a, k) => (a === '-s' || a === '--size') && args[k + 1] === '0') || args.includes('--size=0') || args.includes('-s0')) fx.emptied.push(...files)
  } else if (prog === 'dd') {
    for (const a of args) if (a.startsWith('of=')) fx.writes.push(a.slice(3))
  } else if (prog === 'cp' || prog === 'mv' || prog === 'install' || prog === 'ln' || prog === 'rsync') {
    const long = args.find(a => a.startsWith('--target-directory='))
    const t = args.findIndex(a => a === '-t' || a === '--target-directory')
    const destIsDir = (d: string) => d.endsWith('/') || BIN_DIR.test(clean(d).replace(/\/$/, ''))
    let dest: string | undefined
    let sources: string[] = []
    if (long !== undefined) {
      dest = long.slice('--target-directory='.length)
      sources = o
    } else if (t !== -1 && args[t + 1] !== undefined) {
      dest = args[t + 1]!
      sources = o.filter(x => x !== dest)
    } else if (o.length >= 2) {
      dest = o[o.length - 1]!
      sources = o.slice(0, -1)
    }
    if (dest !== undefined && !(prog === 'rsync' && args.some(a => a === '--dry-run' || /^-[A-Za-z]*n/.test(a)))) {
      const recursive = (prog === 'cp' && args.some(a => /^-[A-Za-z]*[rRa]/.test(a) || a === '--recursive')) || prog === 'rsync'
      if (destIsDir(dest) || t !== -1 || long !== undefined) fx.intoDir.push(...sources.map(s => `${dest!.replace(/\/$/, '')}/${basename(s)}`))
      else if (recursive) fx.recursiveCopyDest.push(dest)
      else fx.writes.push(dest)
      if (prog === 'mv') for (const f of sources) fx.moved.push({ from: f, to: dest })
    }
  } else if (prog === 'rm' || prog === 'unlink') fx.removed.push(...o)
  else if (prog === 'git') {
    const sub = args[0] ?? ''
    const rest = args.slice(1)
    const isHead = (r: string | undefined) => r === 'HEAD' || r === '@'
    if (sub === 'mv') {
      const g = ops(rest)
      if (g.length >= 2) {
        fx.writes.push(g[g.length - 1]!)
        for (const f of g.slice(0, -1)) fx.moved.push({ from: f, to: g[g.length - 1]! })
      }
    } else if (sub === 'rm' && !rest.some(a => a === '--cached' || a === '--dry-run' || /^-[a-z]*n/.test(a))) fx.removed.push(...ops(rest))
    else if (sub === 'checkout') {
      const dash = rest.indexOf('--')
      if (dash === -1) {
        const g = ops(rest)
        if (g.length >= 2) {
          if (!isHead(g[0])) fx.writes.push(...g.slice(1))
        } else if (g.length === 1) fx.opaque = true
      } else {
        const rev = ops(rest.slice(0, dash))
        if (rev.length > 0 && !isHead(rev[0])) fx.writes.push(...rest.slice(dash + 1))
      }
    } else if (sub === 'restore') {
      const staged = rest.includes('--staged') || rest.includes('-S')
      const worktree = rest.includes('--worktree') || rest.includes('-W')
      if (staged && !worktree) return fx
      let source: string | undefined
      rest.forEach((a, k) => {
        if (a.startsWith('--source=')) source = a.slice('--source='.length)
        else if (a === '--source' || a === '-s') source = rest[k + 1]
      })
      const paths = rest.filter((a, k) => !a.startsWith('-') && rest[k - 1] !== '--source' && rest[k - 1] !== '-s')
      if (source !== undefined && !isHead(source)) fx.writes.push(...paths)
    } else if (['apply', 'am', 'cherry-pick', 'merge', 'pull', 'rebase', 'revert', 'switch'].includes(sub)) fx.opaque = true
    else if (sub === 'stash' && (rest[0] === 'pop' || rest[0] === 'apply')) fx.opaque = true
  } else if (SHELLS.has(prog) || prog === 'eval' || prog === 'source' || prog === '.') {
    const k = args.findIndex(a => /^-[A-Za-z]*c$/.test(a))
    if (prog === 'eval') merge(bashEffects(args.join(' '), depth + 1))
    else if (k !== -1 && args[k + 1] !== undefined) merge(bashEffects(args[k + 1]!, depth + 1))
    else if (o.length > 0) fx.opaque = true
  } else if (prog === 'xargs') {
    if (args.some(a => /^(rm|unlink|sed|perl|truncate|tee|cp|mv)$/.test(progName(a)))) fx.opaque = true
  } else if (prog === 'patch' || prog === 'make' || prog === 'gofmt' || prog === 'rustfmt' || prog === 'black' || prog === 'isort') fx.opaque = true
  else if (['npm', 'pnpm', 'yarn', 'bun'].includes(prog) && ['install', 'i', 'add', 'ci'].includes(args[0] ?? '')) fx.opaque = true
  else if ((prog === 'pip' || prog === 'pip3') && args[0] === 'install') fx.opaque = true
  else if (prog === 'uv' && ['sync', 'pip', 'add'].includes(args[0] ?? '')) fx.opaque = true
  else if (prog === 'poetry' && ['install', 'add', 'lock'].includes(args[0] ?? '')) fx.opaque = true
  else if (prog === 'cargo' && ['fmt', 'fix', 'add'].includes(args[0] ?? '')) fx.opaque = true
  else if (prog === 'go' && ['generate', 'fmt', 'mod'].includes(args[0] ?? '')) fx.opaque = true
  else if (prog === 'ruff' && (args[0] === 'format' || args.includes('--fix'))) fx.opaque = true
  else if ((prog === 'prettier' && (args.includes('--write') || args.includes('-w'))) || (prog === 'eslint' && args.includes('--fix')) || (prog === 'biome' && (args[0] === 'format' || args.includes('--write')))) fx.opaque = true
  else if (CODE_INTERPRETERS.has(prog)) {
    const inlineAt = args.findIndex(a => /^-[A-Za-z]*[ceE]$/.test(a) || a === '--eval')
    const first = args.find(a => a === '-' || !a.startsWith('-'))
    if (inlineAt !== -1) {
      const w = codeWrites(args[inlineAt + 1] ?? '')
      fx.writes.push(...w)
      if (w.length === 0) fx.opaque = true
    } else if (args[0] === '-m' && TEST_RUNNERS.has(args[1] ?? '')) {
      // python -m pytest: a test run, not a script
    } else if (first === '-' || (first !== undefined && (first.includes('/') || /\.(?:py|[cm]?[jt]s|rb|pl)$/.test(first)))) fx.opaque = true
  }
  const runsTests = TEST_RUNNERS.has(prog) || (['bun', 'npm', 'pnpm', 'yarn', 'npx', 'bunx', 'pnpx'].includes(prog) && args.some(a => a === 'test' || TEST_RUNNERS.has(a))) || (CODE_INTERPRETERS.has(prog) && args[0] === '-m' && TEST_RUNNERS.has(args[1] ?? ''))
  if (runsTests && args.some(a => SNAPSHOT_FLAG.test(a))) fx.writes.push('__snapshots__/')
  return fx
}

// `known` holds what this call already worked out: a long command repeats itself.
export function bashEffects(cmd: string, depth = 0, known: Map<string, BashEffects> = new Map()): BashEffects {
  const fx = noEffects()
  if (depth > 4) return fx
  const once = (key: string, work: () => BashEffects): BashEffects => {
    const had = known.get(key)
    if (had !== undefined) return had
    const got = work()
    known.set(key, got)
    return got
  }
  const merge = (o: BashEffects) => addEffects(fx, o)
  const docs = heredocs(cmd)
  // Code fed to an interpreter: the test paths it visibly writes are named edits; otherwise its edits are unknown.
  for (const body of docs.code) {
    const w = codeWrites(body)
    fx.writes.push(...w)
    if (w.length === 0) fx.opaque = true
  }
  for (const m of cmd.matchAll(/\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g)) {
    const inner = m[1] ?? m[2] ?? ''
    merge(once(`${depth}$${inner}`, () => bashEffects(inner, depth + 1, known)))
  }
  for (const seg of segmentsOf(cmd)) merge(once(`${depth};${segKey(seg)}`, () => segEffects(seg, depth)))
  return fx
}

// Every path a Bash command writes, removes, empties or moves away (sources and destinations),
// in the order found, without duplicates. Paths are as written (relative ones are relative to
// the command's folder); a command that changes files it does not name sets nothing here.
export function shellWrites(command: string): string[] {
  return pathsOf(bashEffects(command))
}

export function pathsOf(fx: BashEffects): string[] {
  const all = [...fx.writes, ...fx.intoDir, ...fx.recursiveCopyDest, ...fx.removed, ...fx.emptied, ...fx.moved.map(m => m.from)]
  return [...new Set(all.filter(p => p !== '' && p !== '__snapshots__/'))]
}
