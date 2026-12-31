// Where a Bash command's writes land. The command is read in order, as bash runs it: `cd` moves the
// folder, a subshell, a pipe and `&` keep their moves to themselves, a variable holds what it was
// given, a function runs where it is called. What may go either way (`[ -d x ] && cd x`, if, case)
// is read both ways, and a name the text does not give stays unknown inside the path it is part of.
// A speed bump, not a shell: a script file written by another command is not opened.

import { ANY, joinPath, nameOf, parentOf, readProgram } from './program'
import type { Values } from './program'
import { CODE_INTERPRETERS, codeWrites, commandOf, isRedirect, lex, markDocs, pathsOf, progName, segEffects, SEPARATORS, SHELLS, stripPrefix, unmarked } from './shell'
import type { Doc, Tok } from './shell'

// A write a command makes: `path` absolute (ANY where a part of it is not known), or undefined when
// the text does not say where it is.
export type Landed = { raw: string; path: string | undefined }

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

// A value taken from the environment: unlike ANY it is not a name relative to the folder.
const ENV = '\u0003'
const REF = /\u0002(\d+)\u0002/g
const UNSURE = /[\u0001\u0003]/
const MAX_VALUES = 256
const MAX_DEPTH = 6
const MAX_NESTING = 200
const MAX_PARAMETERS = 20
// The text the readings of a command's words may add up to; what comes after is not worked out.
const MAX_TEXT = 20_000_000

// ---- the text as a tree

type Redirect = { op: string; target: string }
type Cmd = { t: 'cmd'; words: string[]; redirects: Redirect[]; docs: number[]; here: string[]; subs: List[]; arrays: { name: string; words: string[] }[] }
// What stands after a compound command: `done < list`, `} > log`, `done <<E`.
type Tail = { redirects: Redirect[]; docs: number[]; here: string[] }
type Node =
  | Cmd
  | ({ t: 'sub'; body: List } & Tail)
  | ({ t: 'group'; body: List } & Tail)
  | ({ t: 'for'; name: string; words: string[] | undefined; body: List } & Tail)
  | ({ t: 'while'; cond: List; body: List } & Tail)
  | ({ t: 'if'; ways: { cond: List; body: List }[]; other: List | undefined } & Tail)
  | { t: 'def'; name: string; body: Node }
type Pipe = { not: boolean; cmds: Node[] }
type Chain = { first: Pipe; rest: { op: '&&' | '||'; pipe: Pipe }[]; background: boolean }
type List = Chain[]

const NOTHING: ReadonlySet<string> = new Set()
const stops = (...w: string[]): ReadonlySet<string> => new Set(w)
const newCmd = (): Cmd => ({ t: 'cmd', words: [], redirects: [], docs: [], here: [], subs: [], arrays: [] })

class Parser {
  i = 0
  depth = 0
  constructor(readonly t: readonly Tok[]) {}

  op(v: string, at = this.i): boolean {
    return this.t[at]?.op === v
  }
  word(v: string): boolean {
    return this.t[this.i]?.word === v
  }
  blank(): void {
    while (this.op('\n') || this.op(';')) this.i++
  }
  // Skips to the word that has to come next.
  past(v: string): void {
    while (this.i < this.t.length && !this.word(v)) this.i++
    this.i++
  }

  list(end: ReadonlySet<string> = NOTHING): List {
    const out: List = []
    for (;;) {
      while (this.op('\n') || (this.op(';') && !(end.has(';;') && this.op(';', this.i + 1)))) this.i++
      const t = this.t[this.i]
      if (t === undefined || this.op(')') || (this.op(';') && end.has(';;')) || (t.word !== undefined && end.has(t.word))) return out
      const from = this.i
      const chain: Chain = { first: this.pipe(), rest: [], background: false }
      while (this.op('&&') || this.op('||')) {
        const op = this.t[this.i++]!.op as '&&' | '||'
        while (this.op('\n')) this.i++
        chain.rest.push({ op, pipe: this.pipe() })
      }
      if (this.op('&')) {
        chain.background = true
        this.i++
      }
      out.push(chain)
      if (this.i === from) this.i++
    }
  }

  pipe(): Pipe {
    let not = false
    while (this.word('!') || this.word('time')) {
      if (this.word('!')) not = !not
      this.i++
    }
    const cmds = [this.command()]
    while (this.op('|')) {
      this.i++
      while (this.op('&') || this.op('\n')) this.i++
      cmds.push(this.command())
    }
    return { not, cmds }
  }

  tail(): Tail {
    const c = newCmd()
    while (this.redirect(c));
    return { redirects: c.redirects, docs: c.docs, here: c.here }
  }

  // One redirect, heredoc or here-string into `c`; false when none stands here.
  redirect(c: Cmd): boolean {
    const op = this.t[this.i]?.op
    if (op === undefined || SEPARATORS.has(op)) return false
    if (/^\d*<<$/.test(op)) {
      const string = this.op('<', this.i + 1)
      const w = this.t[this.i + (string ? 2 : 1)]?.word
      this.i += string ? 3 : 2
      const doc = /^\u0007(\d+)\u0007$/.exec(w ?? '')
      if (string && w !== undefined) c.here.push(w)
      else if (doc !== null) c.docs.push(Number(doc[1]))
      return true
    }
    this.i++
    if (!isRedirect(op)) return true
    const w = this.t[this.i]?.word
    if (w !== undefined) {
      if (!op.includes('<')) c.redirects.push({ op, target: w })
      this.i++
    } else if (this.op('(')) this.substitution(c)
    return true
  }

  // <(list) and >(list)
  substitution(c: Cmd): void {
    this.i++
    if (this.depth > MAX_NESTING) return
    const list = this.list()
    if (this.op(')')) this.i++
    const only = list.length === 1 && list[0]!.rest.length === 0 && list[0]!.first.cmds.length === 1 ? list[0]!.first.cmds[0]! : undefined
    // `python3 <(cat <<E)`: the program reads the heredoc itself.
    if (only?.t === 'cmd' && only.words.length === 1 && only.words[0] === 'cat' && only.docs.length > 0) c.docs.push(...only.docs)
    else {
      c.subs.push(list)
      c.words.push(ANY)
    }
  }

  // Past `((...))`, giving the names it assigns.
  arithmetic(): string[] {
    const names: string[] = []
    let depth = 0
    for (; this.i < this.t.length; this.i++) {
      if (this.op('(')) depth++
      else if (this.op(')') && --depth === 0) break
      const m = /^([A-Za-z_]\w*)(?:[-+*/%]?=|\+\+|--)/.exec(this.t[this.i]!.word ?? '')
      if (m !== null) names.push(m[1]!)
    }
    this.i++
    return names
  }

  command(): Node {
    if (this.depth > MAX_NESTING) return this.simple()
    this.depth++
    try {
      return this.compound() ?? this.simple()
    } finally {
      this.depth--
    }
  }

  compound(): Node | undefined {
    if (this.op('(')) {
      if (this.op('(', this.i + 1)) {
        this.arithmetic()
        return { ...newCmd(), words: ['[['] }
      }
      this.i++
      const body = this.list()
      this.i++
      return { t: 'sub', body, ...this.tail() }
    }
    const w = this.t[this.i]?.word
    if (w === undefined) return undefined
    if (w === '{') {
      this.i++
      const body = this.list(stops('}'))
      this.i++
      return { t: 'group', body, ...this.tail() }
    }
    if (w === '[[') {
      this.past(']]')
      return { ...newCmd(), words: ['[['], ...this.tail() }
    }
    if (w === 'if') return this.branches()
    if (w === 'case') return this.cases()
    if (w === 'while' || w === 'until') {
      this.i++
      const cond = this.list(stops('do'))
      this.i++
      const body = this.list(stops('done'))
      this.i++
      return { t: 'while', cond, body, ...this.tail() }
    }
    if (w === 'for' || w === 'select') return this.loop()
    if (w === 'function' || (this.op('(', this.i + 1) && this.op(')', this.i + 2) && !w.endsWith('='))) {
      if (w === 'function') this.i++
      const name = this.t[this.i++]?.word ?? ''
      if (this.op('(')) this.i += 2
      this.blank()
      return { t: 'def', name, body: this.command() }
    }
    return undefined
  }

  branches(): Node {
    const ways: { cond: List; body: List }[] = []
    let other: List | undefined
    while (this.word('if') || this.word('elif')) {
      this.i++
      const cond = this.list(stops('then'))
      this.i++
      ways.push({ cond, body: this.list(stops('elif', 'else', 'fi')) })
    }
    if (this.word('else')) {
      this.i++
      other = this.list(stops('fi'))
    }
    this.i++
    return { t: 'if', ways, other, ...this.tail() }
  }

  cases(): Node {
    this.past('in')
    const ways: { cond: List; body: List }[] = []
    let other: List | undefined
    for (this.blank(); this.i < this.t.length && !this.word('esac'); this.blank()) {
      if (this.op('(')) this.i++
      const any = this.word('*')
      while (this.i < this.t.length && !this.op(')')) this.i++
      this.i++
      const body = this.list(stops(';;', 'esac'))
      if (any) other = body
      else ways.push({ cond: [], body })
    }
    this.i++
    return { t: 'if', ways, other, ...this.tail() }
  }

  loop(): Node {
    this.i++
    let name = ''
    let words: string[] | undefined
    if (this.op('(')) {
      name = this.arithmetic()[0] ?? ''
      words = [ANY]
    } else {
      name = this.t[this.i++]?.word ?? ''
      while (this.op('\n')) this.i++
      if (this.word('in')) {
        words = []
        for (this.i++; this.t[this.i]?.word !== undefined; this.i++) words.push(this.t[this.i]!.word!)
      }
    }
    this.blank()
    const braces = this.word('{')
    this.i++
    const body = this.list(stops(braces ? '}' : 'done'))
    this.i++
    return { t: 'for', name, words, body, ...this.tail() }
  }

  simple(): Cmd {
    const c = newCmd()
    for (;;) {
      const t = this.t[this.i]
      if (t === undefined) return c
      if (t.word !== undefined) {
        this.i++
        const list = /^([A-Za-z_]\w*)\+?=$/.exec(t.word)
        if (list !== null && this.op('(')) {
          const words: string[] = []
          for (this.i++; this.i < this.t.length && !this.op(')'); this.i++) if (this.t[this.i]!.word !== undefined) words.push(this.t[this.i]!.word!)
          this.i++
          c.arrays.push({ name: list[1]!, words })
        } else c.words.push(t.word)
      } else if (!this.redirect(c)) {
        if (!this.op('(')) return c
        // A parenthesis no form above takes: read what it holds, so that nothing is skipped.
        this.substitution(c)
      }
    }
  }
}

// ---- the state a command runs in

type Shell = {
  dirs: Values
  old: Values | undefined
  stack: Values[]
  vars: Map<string, Values>
  funcs: Map<string, Node>
  // The two maps are this shell's alone; a copy shares them until one of the two changes.
  own: boolean
  dead: boolean
  // `set -e`: a cd that fails ends it.
  strict: boolean
  // What `read` reads, where the text gives it.
  input: string | undefined
  // Two shells with one number read a command alike.
  version: number
}

const uniq = (v: Values): Values => {
  if (v.length < 2) return v
  const out = [...new Set(v)]
  return out.length <= MAX_VALUES ? out : [...new Set(out.map(p => (p.includes('/') ? `${parentOf(p)}/${ANY}` : ANY)))].slice(0, MAX_VALUES)
}

const total = (v: Values): number => v.reduce((n, s) => n + s.length, 0)

const TESTS: ReadonlySet<string> = new Set(['[', '[[', 'test', 'grep', 'egrep', 'rg', 'command', 'which', 'type', 'false', 'diff', 'cmp', 'pgrep'])
const ENDS: ReadonlySet<string> = new Set(['exit', 'return', 'break', 'continue'])
const COMPUTED_VARS: ReadonlySet<string> = new Set(['RANDOM', 'SECONDS', 'EPOCHSECONDS', 'EPOCHREALTIME', 'BASHPID', 'PPID', 'LINENO', 'USER', 'LOGNAME', 'HOSTNAME', 'UID', '$', '!', '?', '#', '-'])
// Programs that run the command given after their options.
const RUNNERS: ReadonlySet<string> = new Set(['uv', 'poetry', 'conda', 'micromamba', 'systemd-run', 'ionice', 'taskset', 'setsid', 'flock', 'numactl', 'chrt', 'unbuffer', 'script', 'srun'])
const PYTHON = /^(?:python|pypy)[\d.]*$/
// host:path of rsync and scp is another machine's.
const REMOTE = /^(?:[\w.-]+@)?[\w.-]+:/
const READS_CODE = /(?:\b(?:readFile(?:Sync)?|existsSync|readdirSync|statSync|createReadStream|require|import|Bun\.file)\s*\(\s*|\bfrom\s+)$/
// A word bash splits into the names it holds: `$@`, `${files[@]}`.
const ALL = /^\$(?:[@*]|\{(?:[A-Za-z_]\w*\[[@*]\]|[@*])\})$/
const BRACES = /^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s

// `a.md{,.bak}` is two words.
function braces(word: string): string[] {
  if (!word.includes('{') || word.length > 400 || /[\s$]/.test(word)) return [word]
  let out = [word]
  for (let n = 0; n < 4 && out.length < 64 && out.some(w => BRACES.test(w)); n++) {
    out = out.flatMap(w => {
      const m = BRACES.exec(w)
      return m === null ? [w] : m[2]!.split(',').map(p => m[1]! + p + m[3]!)
    })
  }
  return out
}

const KEEPS_LINES: ReadonlySet<string> = new Set(['head', 'tail', 'sort', 'uniq', 'grep', 'tac', 'shuf'])

class Walk {
  readonly out = new Map<string, Landed>()
  readonly files = new Map<string, string>()
  readonly docs: Doc[] = []
  readonly seen = new Set<string>()
  readonly given = new Map<string, Values>()
  readonly traps: { text: string; shell: Shell }[] = []
  versions = 0
  spent = 0
  loops = 0

  constructor(readonly home: string | undefined, readonly tops: readonly string[]) {}

  // ---- places

  tilde(w: string): string {
    return this.home !== undefined && /^~(?=\/|$)/.test(w) ? this.home + w.slice(1) : w
  }

  // Where a path given in one of `dirs` may be. A name nobody knows may be relative or not.
  places(value: string, dirs: Values): (string | undefined)[] {
    const p = this.tilde(value)
    if (p.startsWith('/')) return [/^\/+[\u0001\u0003]/.test(p) ? undefined : lexicalPath(p, '/')]
    if (p.startsWith(ENV)) return [undefined]
    const from = dirs.map(d => (d.startsWith('/') ? lexicalPath(p, d) : undefined))
    return p.startsWith(ANY) ? [undefined, ...from] : from
  }

  add(raw: string, values: Values, dirs: Values): void {
    for (const v of values) {
      // An unquoted `$FILES` is several words.
      for (const w of raw.startsWith('\u0002') && /\s/.test(v) ? v.split(/\s+/) : [v]) {
        if (w === '' || w === '-' || /^&?\d*$/.test(w) || w.length > 4096) continue
        for (const path of this.places(w, dirs)) {
          const key = path ?? `?${w}`
          if (!this.out.has(key)) this.out.set(key, { raw: w.replace(/[\u0001\u0003]/g, '…'), path })
        }
      }
    }
  }

  dirsOf(value: Values, dirs: Values): Values {
    return uniq(value.flatMap(v => this.places(v, dirs).map(p => p ?? ENV)))
  }

  // The repository a folder is in, as `git rev-parse --show-toplevel` prints it.
  top(dir: string): string {
    return [...this.tops].sort((a, b) => b.length - a.length).find(t => dir === t || dir.startsWith(`${t}/`)) ?? ENV
  }

  // ---- shells

  copy(s: Shell): Shell {
    s.own = false
    return { ...s, stack: [...s.stack] }
  }
  mine(s: Shell): void {
    if (s.own) return
    s.vars = new Map(s.vars)
    s.funcs = new Map(s.funcs)
    s.own = true
  }
  become(s: Shell, o: Shell): void {
    Object.assign(s, o)
  }
  change(s: Shell): void {
    s.version = ++this.versions
  }
  go(s: Shell, dirs: Values): void {
    s.old = s.dirs
    s.dirs = dirs
    this.change(s)
  }
  set(s: Shell, name: string, values: Values | undefined): void {
    if (s.vars.get(name)?.join('\0') === values?.join('\0')) return
    this.mine(s)
    if (values === undefined) s.vars.delete(name)
    else s.vars.set(name, uniq(values))
    this.change(s)
  }
  // The shell after one of two ways was taken.
  either(a: Shell, b: Shell): Shell {
    if (a.dead !== b.dead) return a.dead ? b : a
    if (a.version === b.version) return a
    const vars = new Map(a.vars)
    for (const [k, v] of b.vars) if (vars.get(k) !== v) vars.set(k, uniq([...(vars.get(k) ?? []), ...v]))
    const s: Shell = { ...a, dirs: uniq([...a.dirs, ...b.dirs]), vars, funcs: new Map([...a.funcs, ...b.funcs]), own: true }
    this.change(s)
    return s
  }

  // ---- words

  // The word with each `$name` and `$(command)` worked out: put in where it has one known value, else
  // left as a mark that stands for refs[n].
  norm(word: string, s: Shell, refs: Values[], depth: number): string {
    if (!word.includes('$') && !word.includes('`')) return unmarked(word)
    let out = ''
    const put = (v: Values) => {
      this.spent += out.length + (v[0]?.length ?? 0)
      if (this.spent > MAX_TEXT) out += `\u0002${refs.push([ANY]) - 1}\u0002`
      else out += v.length === 1 && !UNSURE.test(v[0]!) ? v[0]! : `\u0002${refs.push(v) - 1}\u0002`
    }
    for (let i = 0; i < word.length; i++) {
      const c = word[i]!
      if (c === '`') {
        const end = word.indexOf('`', i + 1)
        if (end === -1) return unmarked(out + word.slice(i))
        put(this.output(word.slice(i + 1, end), s, depth))
        i = end
      } else if (c !== '$') out += c
      else if (word[i + 1] === '(' || word[i + 1] === '{') {
        const [open, shut] = word[i + 1] === '(' ? ['(', ')'] : ['{', '}']
        let n = 0
        let j = i + 1
        for (; j < word.length; j++) {
          if (word[j] === open) n++
          else if (word[j] === shut && --n === 0) break
        }
        const inner = word.slice(i + 2, j)
        put(open === '{' ? this.parameter(inner, s, depth) : inner.startsWith('(') ? [ANY] : this.output(inner, s, depth))
        i = j
      } else {
        const m = /^(?:[A-Za-z_]\w*|[@*#?$!\d-])/.exec(word.slice(i + 1, i + 200))
        if (m === null) out += c
        else {
          put(this.variable(m[0], s))
          i += m[0].length
        }
      }
    }
    return unmarked(out)
  }

  spell(text: string, refs: readonly Values[]): Values {
    if (!text.includes('\u0002')) return [text]
    let out: string[] = ['']
    let from = 0
    for (const m of text.matchAll(REF)) {
      const lead = text.slice(from, m.index)
      const values = refs[Number(m[1])] ?? [ANY]
      this.spent += values.length * total(out) + out.length * total(values)
      out = out.length * values.length > 4096 || this.spent > MAX_TEXT ? out.map(o => o + lead + ANY) : out.flatMap(o => values.map(v => o + lead + v))
      from = m.index + m[0].length
    }
    return uniq(out.map(o => o + text.slice(from)))
  }

  words(word: string, s: Shell, depth: number): Values {
    const refs: Values[] = []
    return this.spell(this.norm(word, s, refs, depth), refs)
  }

  variable(name: string, s: Shell): Values {
    const set = s.vars.get(name)
    if (set !== undefined) return set
    if (name === 'PWD') return s.dirs
    if (name === 'OLDPWD') return s.old ?? [ENV]
    if (name === 'TMPDIR') return ['/tmp']
    return [COMPUTED_VARS.has(name) ? ANY : ENV]
  }

  parameter(inner: string, s: Shell, depth: number): Values {
    const m = depth > MAX_PARAMETERS ? null : /^([A-Za-z_]\w*|[@*?$!\d-])(?:\[[^\]]*\])?([\s\S]*)$/.exec(inner)
    if (m === null) return [ANY]
    const [, name, rest] = m as unknown as [string, string, string]
    const has = s.vars.get(name)
    const now = has ?? this.variable(name, s)
    if (rest === '') return now
    const or = /^:?([-=+?])([\s\S]*)$/.exec(rest)
    if (or !== null) {
      if (or[1] === '?') return now
      const other = this.words(or[2]!, s, depth + 1)
      if (or[1] === '+') return uniq(['', ...other])
      const value = has === undefined ? other : has.includes('') ? uniq([...has.filter(v => v !== ''), ...other]) : has
      if (or[1] === '=') this.set(s, name, value)
      return value
    }
    const cut = (v: string): string => {
      if (rest === '%/*') return parentOf(v)
      if (rest === '##*/') return v.startsWith(ENV) ? ANY : nameOf(v)
      const head = /^##?([^*?[\]]+)$/.exec(rest)?.[1]
      if (head !== undefined && v.startsWith(head)) return v.slice(head.length)
      const tail = /^%%?([^*?[\]]+)$/.exec(rest)?.[1]
      if (tail !== undefined && v.endsWith(tail)) return v.slice(0, -tail.length)
      const swap = /^\/\/?((?:\\.|[^*?[\]/\\])+)\/((?:\\.|[^\\])*)$/.exec(rest)?.slice(1).map(t => t.replace(/\\(.)/g, '$1'))
      if (swap !== undefined && !UNSURE.test(v)) return v.replaceAll(swap[0]!, swap[1]!)
      // A cut at the end stays in the folder; any other may be anything.
      return rest.startsWith('%') && v.includes('/') ? `${parentOf(v)}/${ANY}` : ANY
    }
    return uniq(now.map(cut))
  }

  // What `$(text)` prints, and what running it writes.
  output(text: string, s: Shell, depth: number): Values {
    const key = `${s.version}$${text}`
    const had = this.given.get(key)
    if (had !== undefined) return had
    const inside = this.copy(s)
    const list = this.parsed(text)
    if (depth < MAX_DEPTH) this.list(list, inside, depth + 1)
    const chain = list[list.length - 1]
    const last = chain === undefined ? undefined : (chain.rest[chain.rest.length - 1]?.pipe ?? chain.first)
    const got = last === undefined ? [''] : this.printed(last, inside, depth)
    this.given.set(key, got)
    return got
  }

  printed(pipe: Pipe, s: Shell, depth: number): Values {
    const cmd = pipe.cmds[0]!
    if (cmd.t !== 'cmd' || !pipe.cmds.slice(1).every(c => c.t === 'cmd' && KEEPS_LINES.has(progName(c.words[0] ?? '')))) return [ANY]
    const { prog, args } = commandOf(cmd.words)
    const fn = s.funcs.get(cmd.words[0] ?? '')
    if (fn !== undefined && depth < MAX_DEPTH) {
      const last = fn.t === 'group' || fn.t === 'sub' ? fn.body[fn.body.length - 1] : undefined
      return last === undefined ? [ANY] : this.printed(last.rest[last.rest.length - 1]?.pipe ?? last.first, s, depth + 1)
    }
    const given = args.filter(a => !a.startsWith('-')).map(a => this.words(a, s, depth))
    const [a, b] = given
    if (prog === 'pwd') return s.dirs
    if (prog === 'cat' && cmd.docs.length > 0) return [this.filled(this.docs[cmd.docs[cmd.docs.length - 1]!]!, s, depth)]
    if (prog === 'git' && args[0] === 'rev-parse' && args[1] === '--show-toplevel') return uniq(this.gitDirs(cmd.words, s, depth).map(d => this.top(d)))
    if (prog === 'echo' && given.length === 1) return a!
    if (prog === 'printf' && given.length === 2 && a![0] === '%s') return b!
    if ((prog === 'realpath' || prog === 'readlink') && a !== undefined) return this.dirsOf(a, s.dirs)
    if (prog === 'dirname' && a !== undefined) return uniq(a.map(v => (v.startsWith(ENV) ? ENV : parentOf(v))))
    if (prog === 'basename' && a !== undefined) return uniq(a.map(v => (v.startsWith(ENV) ? ANY : nameOf(v))))
    if (prog === 'mktemp') {
      const at = args.findIndex(x => x === '-p')
      const dir = at === -1 ? args.find(x => x.startsWith('--tmpdir='))?.slice('--tmpdir='.length) : args[at + 1]
      const name = args.find((x, i) => !x.startsWith('-') && (at === -1 || i !== at + 1))
      if (dir !== undefined) return this.words(dir, s, depth).map(d => joinPath(d, ANY))
      return name === undefined || args.some(x => /^-[a-z]*t$/.test(x) || x === '--tmpdir') ? [`/tmp/${ANY}`] : this.words(name, s, depth)
    }
    if (prog === 'ls') {
      const named = given.flat().filter(v => /[*?]/.test(v))
      return named.length > 0 ? uniq(named) : [ANY]
    }
    // `grep -rl x docs`
    if (prog === 'grep' && given.length > 1) return uniq(given.slice(1).flat().flatMap(v => [v, joinPath(v, ANY)]))
    if (prog === 'find' && a !== undefined) return uniq(a.map(v => joinPath(v, ANY)))
    return [ANY]
  }

  // ---- running

  list(list: List, s: Shell, depth: number): void {
    for (const chain of list) {
      if (chain.background) this.chain(chain, this.copy(s), depth)
      else this.chain(chain, s, depth)
    }
  }

  // `yes` is the shell where what ran so far worked, `no` where it failed; only a test is taken to
  // be able to fail, except for what stands behind `||`, which runs in no other case.
  chain(chain: Chain, s: Shell, depth: number): void {
    let may = this.mayFail(chain.first, s)
    if (!may && chain.rest.length === 0) return this.pipe(chain.first, s, depth)
    let no = this.copy(s)
    let yes = s
    this.pipe(chain.first, yes, depth)
    for (const { op, pipe } of chain.rest) {
      if (op === '&&') {
        const before = this.copy(yes)
        this.pipe(pipe, yes, depth)
        no = may ? this.either(no, before) : before
        may = may || this.mayFail(pipe, before)
      } else {
        this.pipe(pipe, no, depth)
        if (may) yes = this.either(yes, no)
        may = false
      }
    }
    const end = may ? this.either(yes, no) : yes
    if (end !== s) this.become(s, this.copy(end))
  }

  mayFail(p: Pipe, s: Shell): boolean {
    const c = p.cmds[p.cmds.length - 1]!
    if (c.t !== 'cmd') return p.not
    const { prog } = commandOf(c.words)
    // `cd x 2>/dev/null` expects that there may be no x; `! cd x` is read as the cd it is.
    if (prog === 'cd') return !p.not && !s.strict && c.redirects.some(r => r.target === '/dev/null' && /^[2&]/.test(r.op))
    return p.not || TESTS.has(prog)
  }

  pipe(p: Pipe, s: Shell, depth: number): void {
    if (p.cmds.length === 1) return this.node(p.cmds[0]!, s, depth)
    let fed: string | undefined
    p.cmds.forEach((c, i) => {
      const lines = i > 0 && c.t !== 'def' && (c.t !== 'cmd' || c.words.includes('xargs')) ? this.printed({ not: false, cmds: p.cmds.slice(0, i) }, s, depth) : undefined
      this.node(c, this.copy(s), depth, fed, lines)
      fed = this.passes(c, fed, s, depth)
    })
  }

  // The text a command of a pipe hands on, where the command line itself holds it.
  passes(c: Node, fed: string | undefined, s: Shell, depth: number): string | undefined {
    if (c.t !== 'cmd') return undefined
    const prog = progName(c.words[0] ?? '')
    if (prog === 'cat' && c.docs.length > 0) return this.filled(this.docs[c.docs[c.docs.length - 1]!]!, s, depth)
    if (prog === 'echo' || prog === 'printf') return this.said(c.words.map(w => this.words(w, s, depth)[0] ?? ''))
    return KEEPS_LINES.has(prog) || prog === 'tee' ? fed : undefined
  }

  // What echo and printf print.
  said(words: readonly string[]): string {
    const args = words.slice(1)
    if (progName(words[0]!) === 'echo') {
      while (/^-[neE]+$/.test(args[0] ?? '')) args.shift()
      return `${args.join(' ')}\n`
    }
    const rest = args.slice(1)
    return (args[0] ?? '').replace(/\\n/g, '\n').replace(/%[sdb]/g, () => rest.shift() ?? '')
  }

  node(n: Node, s: Shell, depth: number, fed?: string, lines?: Values): void {
    if (n.t === 'cmd') return this.command(n, s, depth, fed, lines)
    if (n.t === 'def') {
      this.mine(s)
      s.funcs.set(n.name, n.body)
      this.change(s)
      return
    }
    for (const r of n.redirects) this.redirect(r, s, depth)
    const input = s.input
    const given = n.docs.length > 0 ? this.filled(this.docs[n.docs[n.docs.length - 1]!]!, s, depth) : n.here.length > 0 ? this.words(n.here[0]!, s, depth)[0] : (fed ?? lines?.join('\n'))
    if (given !== undefined) s.input = given
    this.compound(n, s, depth)
    s.input = input
  }

  // A loop's body is read again when it changed what the next round starts from.
  rounds(body: List, s: Shell, depth: number): void {
    const before = s.version
    this.list(body, s, depth)
    if (s.version === before || this.loops > 3) return
    this.loops++
    this.list(body, s, depth)
    this.loops--
  }

  compound(n: Exclude<Node, Cmd | { t: 'def' }>, s: Shell, depth: number): void {
    if (n.t === 'group') this.list(n.body, s, depth)
    else if (n.t === 'sub') this.list(n.body, this.copy(s), depth)
    else if (n.t === 'while') {
      this.list(n.cond, s, depth)
      const once = this.copy(s)
      this.rounds(n.body, once, depth)
      this.become(s, this.either(s, { ...once, dead: false }))
    } else if (n.t === 'for') {
      this.set(s, n.name, n.words === undefined ? this.variable('@', s) : n.words.flatMap(braces).flatMap(w => this.split(w, s, depth)))
      this.rounds(n.body, s, depth)
      s.dead = false
    } else {
      let end: Shell | undefined
      const take = (way: Shell) => {
        end = end === undefined ? way : this.either(end, way)
      }
      for (const { cond, body } of n.ways) {
        this.list(cond, s, depth)
        const way = this.copy(s)
        this.list(body, way, depth)
        take(way)
      }
      const rest = this.copy(s)
      if (n.other !== undefined) this.list(n.other, rest, depth)
      take(rest)
      this.become(s, this.copy(end!))
    }
  }

  redirect(r: Redirect, s: Shell, depth: number): void {
    if (r.target === '/dev/null') return
    const refs: Values[] = []
    const raw = this.norm(r.target, s, refs, depth)
    this.add(raw, this.spell(raw, refs), s.dirs)
  }

  // The words an unquoted word gives: `$FILES` one for each name it holds.
  split(word: string, s: Shell, depth: number): Values {
    const got = this.words(word, s, depth)
    return word.startsWith('$') ? got.flatMap(v => v.split(/\s+/).filter(p => p !== '')) : got
  }

  parsed(text: string): List {
    const p = new Parser(lex(markDocs(text, this.docs), true))
    const list: List = []
    // A `)` or `done` nothing opened ends no command.
    while (p.i < p.t.length) {
      list.push(...p.list())
      p.i++
    }
    return list
  }

  text(text: string, s: Shell, depth: number): void {
    if (depth >= MAX_DEPTH) return
    const list = this.parsed(text)
    this.list(list, s, depth + 1)
  }

  gitDirs(words: readonly string[], s: Shell, depth: number): Values {
    let dirs = s.dirs
    words.forEach((w, i) => {
      if (w === '-C' && words[i + 1] !== undefined) dirs = this.dirsOf(this.words(words[i + 1]!, s, depth), dirs)
    })
    return dirs
  }

  assign(s: Shell, name: string, value: Values, add: boolean): void {
    const had = add ? s.vars.get(name) : undefined
    this.set(s, name, had === undefined ? value.map(v => this.tilde(v)) : had.flatMap(h => value.map(v => h + v)))
  }

  // A command read before in a shell like this one adds nothing, unless it changes the shell.
  command(c: Cmd, s: Shell, depth: number, fed?: string, lines?: Values): void {
    if (c.docs.length + c.subs.length + c.arrays.length > 0 || fed !== undefined || lines !== undefined) return this.run(c, s, depth, fed, lines)
    const key = `${s.version}\u0004${c.words.join('\0')}\u0004${c.redirects.map(r => r.target).join('\0')}`
    if (this.seen.has(key)) return
    this.run(c, s, depth)
    if (!s.dead && key.startsWith(`${s.version}\u0004`)) this.seen.add(key)
  }

  run(c: Cmd, s: Shell, depth: number, fed?: string, lines?: Values): void {
    const own = c.docs.map(d => this.docs[d]!)
    for (const sub of c.subs) this.list(sub, this.copy(s), depth)
    for (const a of c.arrays) this.set(s, a.name, [...(c.words.length === 0 ? [] : (s.vars.get(a.name) ?? [])), ...a.words.flatMap(w => this.split(w.replace(/^\[[^\]]*\]=/, ''), s, depth))])
    for (const r of c.redirects) this.redirect(r, s, depth)

    const refs: Values[] = []
    // `M[key]=value`
    const plain = c.words.filter(w => {
      const m = /^([A-Za-z_]\w*)\[[^\]]*\]\+?=([\s\S]*)$/.exec(w)
      if (m !== null) this.set(s, m[1]!, [...(s.vars.get(m[1]!) ?? []), ...this.words(m[2]!, s, depth)])
      return m === null
    })
    let words = plain.flatMap(w => {
      const all = ALL.test(w) ? this.words(w, s, depth) : undefined
      return all !== undefined && all.length < 200 && !all.some(v => UNSURE.test(v)) ? all : braces(w).map(b => this.norm(b, s, refs, depth))
    })
    // `$PY -m x`, `$RUN cmd`: the name holds the command's first words.
    if (c.words[0]?.startsWith('$') && !ALL.test(c.words[0]) && /\s/.test(words[0] ?? '')) words = [...words[0]!.split(/\s+/).filter(w => w !== ''), ...words.slice(1)]
    let { assigns, rest } = stripPrefix(words)
    if (rest.length === 0 || /^(?:export|declare|typeset|local|readonly)$/.test(words[0] ?? '')) {
      for (const [name, value] of assigns) this.assign(s, name, this.spell(value, refs), words.some(w => w.startsWith(`${name}+=`)))
      return
    }
    let dirs = s.dirs
    const lead = words.slice(0, words.length - rest.length)
    lead.forEach((w, i) => {
      const to = /^(?:-C|--chdir|-D)$/.test(w) ? lead[i + 1] : /^--chdir=(.*)$/.exec(w)?.[1]
      if (to !== undefined && lead.some(l => progName(l) === 'env' || progName(l) === 'sudo')) dirs = this.dirsOf(this.spell(to, refs), dirs)
    })
    if (RUNNERS.has(progName(rest[0]!))) {
      const at = rest.findIndex((w, i) => i > 0 && (PYTHON.test(progName(w)) || SHELLS.has(progName(w)) || /^(?:nice|env|timeout|cp|mv|rm|touch|sed|tee|node|bun)$/.test(progName(w))))
      if (at !== -1) ({ rest } = stripPrefix(rest.slice(at)))
    }
    if (rest.length === 0) return
    if (lead.some(w => progName(w) === 'xargs')) {
      const each = `\u0002${refs.push(lines ?? [ANY]) - 1}\u0002`
      const names = lead[lead.indexOf('-I') + 1]
      const mark = lead.includes('-I') && names !== undefined ? names : (lead.find(w => /^-I./.test(w))?.slice(2) ?? '{}')
      rest = rest.some(w => w.includes(mark)) ? rest.map(w => w.replaceAll(mark, each)) : [...rest, each]
    }
    this.simple({ rest, refs, dirs, assigns, c, own, fed }, s, depth)
  }

  simple(x: { rest: string[]; refs: Values[]; dirs: Values; assigns: [string, string][]; c: Cmd; own: readonly Doc[]; fed: string | undefined }, s: Shell, depth: number): void {
    const { rest, refs, dirs, c, own } = x
    const spell = (w: string): Values => this.spell(w, refs)
    const { prog, args } = commandOf(rest)
    const named = args.filter(a => !a.startsWith('-') && !a.startsWith('+'))
    const body = own.length > 0 ? this.filled(own[own.length - 1]!, s, depth) : (x.fed ?? (c.here.length > 0 ? this.words(c.here[0]!, s, depth)[0] : undefined))

    const fn = s.funcs.get(rest[0]!)
    if (fn !== undefined && depth < MAX_DEPTH) return this.called(fn, args.map(spell), s, depth)
    // `./x.sh`, written by this command.
    const script = rest[0]!.includes('/') ? spell(rest[0]!).flatMap(v => this.places(v, dirs)).map(p => (p === undefined ? undefined : this.files.get(p))).find(t => t !== undefined) : undefined
    if (script !== undefined) {
      if (/^#![^\n]*python/.test(script)) return this.python(rest, spell, dirs, s, undefined, x.assigns)
      return this.shell('bash', rest, spell, dirs, s, undefined, x.assigns, depth)
    }
    if (prog === 'cd' || prog === 'pushd') {
      const to = args.find(a => !a.startsWith('-') || a === '-')
      if (prog === 'pushd') s.stack.push(s.dirs)
      return this.go(s, to === undefined ? [this.home ?? ENV] : to === '-' ? (s.old ?? [ENV]) : this.dirsOf(spell(to), dirs))
    }
    if (prog === 'popd') return this.go(s, s.stack.pop() ?? [ENV])
    if (ENDS.has(prog)) {
      s.dead = true
      return
    }
    if (prog === 'read' || prog === 'mapfile' || prog === 'readarray') {
      const names = named.filter(n => /^[A-Za-z_]\w*$/.test(n))
      const text = body ?? s.input
      const by = x.assigns.find(([n]) => n === 'IFS')?.[1]
      const rows = prog !== 'read' || text === undefined ? undefined : text.split('\n').filter(l => l.trim() !== '').slice(0, 200).map(l => (by === undefined || by === '' ? l.trim().split(/\s+/) : l.split(by)))
      names.forEach((n, i) => this.set(s, n, rows === undefined || rows.length === 0 ? [ANY] : by === '' ? text!.split('\n') : rows.map(r => (i === names.length - 1 ? r.slice(i).join(by ?? ' ') : (r[i] ?? '')))))
      return
    }
    if (prog === 'unset') {
      for (const n of named) this.set(s, n, undefined)
      return
    }
    if (prog === 'set' && args.some(a => /^-[a-z]*e/.test(a))) s.strict = true
    if (prog === 'set' && args.includes('--')) return this.positional(s, args.slice(args.indexOf('--') + 1).map(spell))
    if (prog === 'shift') {
      const by = Number(args[0] ?? 1) || 1
      for (let i = 1; i <= 9; i++) this.set(s, String(i), s.vars.get(String(i + by)))
      return
    }
    if (prog === 'eval') {
      for (const t of spell(args.join(' '))) this.text(t, s, depth)
      return
    }
    if (prog === 'trap') {
      // Run when the shell ends, with what its names hold then.
      for (const text of spell(args[0] ?? '')) this.traps.push({ text, shell: s })
      return
    }
    if (prog === 'source' || prog === '.' || SHELLS.has(prog)) return this.shell(prog, args, spell, dirs, s, body, x.assigns, depth)
    if (PYTHON.test(prog)) return this.python(args, spell, dirs, s, body, x.assigns)
    if (CODE_INTERPRETERS.has(prog) && !(prog === 'perl' && args.some(a => /^-(?![IMm])[A-Za-z0-9]*i/.test(a)))) {
      const at = args.findIndex(a => /^-[A-Za-z]*[eE]$/.test(a) || a === '--eval')
      const code = at !== -1 ? args[at + 1] : args.every(a => a.startsWith('-')) ? body : undefined
      for (const t of code === undefined ? [] : spell(code)) this.otherCode(t, dirs)
      return
    }
    // `cat > file <<E`, `echo ... > file`: a later `python3 file` runs this text.
    const kept = prog === 'cat' || prog === 'tee' ? (body === undefined ? undefined : `${body}\n`) : prog === 'echo' || prog === 'printf' ? this.said(rest.map(w => spell(w)[0] ?? '')) : undefined
    if (kept !== undefined) {
      const add = prog === 'tee' ? args.includes('-a') : c.redirects.some(r => r.op.includes('>>'))
      for (const f of prog === 'tee' ? named : c.redirects.map(r => this.norm(r.target, s, refs, depth))) {
        for (const at of spell(f).flatMap(v => this.places(v, dirs))) {
          if (at === undefined) continue
          this.files.set(at, add ? (this.files.get(at) ?? '') + kept : kept)
          this.change(s)
        }
      }
    }
    if (prog === 'find') this.found(x, s, depth)
    const at = prog === 'git' ? this.gitDirs(rest, s, depth) : dirs
    for (const w of pathsOf(segEffects({ words: rest, redirects: [], funcs: [] }))) {
      const values = spell(w)
      this.add(w, prog === 'rsync' || prog === 'scp' ? values.filter(v => !REMOTE.test(v)) : values, at)
    }
    // A patch writes the files it names, in the folder it is applied in.
    const sub = commandOf(rest).args[0]
    if ((prog === 'patch' && !args.includes('--dry-run')) || (prog === 'git' && (sub === 'apply' || sub === 'am') && !args.some(a => /^--(?:check|stat|numstat|summary|cached)$/.test(a)))) this.add('.', [`./${ANY}`], at)
  }

  // `find x -exec cmd {} \;` runs cmd on what it finds below x.
  found(x: Parameters<Walk['simple']>[0], s: Shell, depth: number): void {
    const args = x.rest.slice(1)
    const first = args.findIndex(a => a.startsWith('-'))
    const roots = (first <= 0 ? ['.'] : args.slice(0, first)).flatMap(a => this.spell(a, x.refs))
    const each = `\u0002${x.refs.push(uniq(roots.flatMap(v => [v, joinPath(v, ANY)]))) - 1}\u0002`
    for (let i = 0; i < args.length; i++) {
      if (!/^-(?:exec|ok)(?:dir)?$/.test(args[i]!)) continue
      const end = args.findIndex((a, j) => j > i && (a === ';' || a === '+'))
      const { assigns, rest } = stripPrefix(args.slice(i + 1, end === -1 ? args.length : end).map(a => a.replaceAll('{}', each)))
      if (rest.length > 0) this.simple({ ...x, rest, assigns, own: [], fed: undefined }, s, depth)
    }
  }

  // A heredoc's body: the shell fills in its names unless the delimiter is quoted.
  filled(d: Doc, s: Shell, depth: number): string {
    if (d.quoted || !/[$`]/.test(d.body)) return d.body
    const refs: Values[] = []
    return this.norm(d.body.replaceAll('\\$', '\u0005').replaceAll('\\`', '\u0006'), s, refs, depth).replace(REF, (_, n: string) => refs[Number(n)]?.[0] ?? ANY)
  }

  positional(s: Shell, args: readonly Values[]): void {
    for (let i = 1; i <= 9; i++) this.set(s, String(i), args[i - 1])
    this.set(s, '@', args.length === 0 ? undefined : args.flat())
    this.set(s, '*', args.length === 0 ? undefined : args.flat())
  }

  called(fn: Node, args: readonly Values[], s: Shell, depth: number): void {
    const had = [...'123456789@*'].map(k => [k, s.vars.get(k)] as const)
    this.positional(s, args)
    this.node(fn, s, depth + 1)
    s.dead = false
    for (const [k, v] of had) this.set(s, k, v)
  }

  shell(prog: string, args: readonly string[], spell: (w: string) => Values, dirs: Values, s: Shell, body: string | undefined, assigns: readonly [string, string][], depth: number): void {
    const here = prog === 'source' || prog === '.'
    const inside = (given: readonly string[]): Shell => {
      if (here && given.length === 0) return s
      const sub = here ? s : { ...this.copy(s), dirs, input: undefined, version: ++this.versions }
      for (const [name, value] of assigns) this.assign(sub, name, spell(value), false)
      this.positional(sub, given.map(spell))
      return sub
    }
    const at = here ? -1 : args.findIndex(a => /^-[A-Za-z]*c$/.test(a))
    if (at !== -1) {
      for (const t of spell(args[at + 1] ?? '')) this.text(t, inside(args.slice(at + 3)), depth)
      return
    }
    // Past the options, and what -o, -O and --rcfile take.
    let i = 0
    let stdin = false
    for (; i < args.length && /^[-+]/.test(args[i]!); i++) {
      if (args[i] === '--' || args[i] === '-') {
        stdin ||= args[i] === '-'
        i++
        break
      }
      if (/^-[A-Za-z]*s/.test(args[i]!)) stdin = true
      // `bash -n x.sh` only reads it.
      if (/^-[A-Za-z]*n/.test(args[i]!)) return
      if (/^[-+][A-Za-z]*[oO]$|^--(?:rcfile|init-file)$/.test(args[i]!)) i++
    }
    const file = stdin || args[i] === '/dev/stdin' ? undefined : args[i]
    if (file === undefined) {
      if (body !== undefined) this.text(body, inside(args.slice(i)), depth)
      return
    }
    for (const p of spell(file).flatMap(v => this.places(v, dirs))) {
      const text = p === undefined ? undefined : this.files.get(p)
      if (text !== undefined) this.text(text, inside(args.slice(i + 1)), depth)
    }
  }

  python(args: readonly string[], spell: (w: string) => Values, dirs: Values, s: Shell, body: string | undefined, assigns: readonly [string, string][]): void {
    let i = 0
    while (i < args.length && /^-./.test(args[i]!) && (/^-[XW]/.test(args[i]!) || !/^-[A-Za-z]*[cm]$/.test(args[i]!))) i += /^-[XW]$/.test(args[i]!) ? 2 : 1
    const first = args[i]
    if (first !== undefined && /m$/.test(first) && first.startsWith('-')) return
    const inline = first !== undefined && /^-[A-Za-z]*c$/.test(first)
    const argv = args.slice(inline ? i + 2 : i + 1).map(spell)
    const own = new Map(assigns)
    const env = (name: string): Values | undefined => (own.has(name) ? spell(own.get(name)!) : (s.vars.get(name) ?? (name === 'HOME' && this.home !== undefined ? [this.home] : undefined)))
    const run = (code: string, file: string | undefined) =>
      readProgram(
        code,
        { dirs, argv: [[file ?? '-'], ...argv], env, file, home: this.home },
        {
          write: (path, at) => this.add(path, [path], at),
          run: (words, at) => {
            const refs: Values[] = []
            const plain = words.map(w => (w.length === 1 && !UNSURE.test(w[0]!) ? w[0]! : `\u0002${refs.push(w) - 1}\u0002`))
            const { assigns, rest } = stripPrefix(plain)
            if (rest.length > 0) this.simple({ rest, refs, dirs: at, assigns, c: newCmd(), own: [], fed: undefined }, { ...this.copy(s), dirs: at, version: ++this.versions }, 2)
          },
          shell: (text, at) => this.text(text, { ...this.copy(s), dirs: at, version: ++this.versions }, 2),
          top: at => uniq(at.map(d => this.top(d))),
        },
      )
    if (inline) for (const code of spell(args[i + 1] ?? '')) run(code, undefined)
    else if (first === undefined || first === '-' || first === '/dev/stdin') {
      if (body !== undefined) run(body, undefined)
    } else
      for (const p of spell(first).flatMap(v => this.places(v, dirs))) {
        const code = p === undefined ? undefined : this.files.get(p)
        if (code !== undefined) run(code, p)
      }
  }

  // node, bun, ruby, perl: every quoted path of a program that writes, but one it hands to a read.
  otherCode(code: string, dirs: Values): void {
    const writes = new Set(codeWrites(code).filter(w => !/[()[\]\\'"<>|;=$]/.test(w)))
    if (writes.size === 0) return
    for (const m of code.matchAll(/(['"`])([^'"`\n]{1,200})\1/g)) {
      if (writes.has(m[2]!) && !READS_CODE.test(code.slice(Math.max(0, m.index - 60), m.index))) {
        this.add(m[2]!, [m[2]!], dirs)
        writes.delete(m[2]!)
      }
    }
  }
}

// `tops`: the repositories the command may stand in, for what git says of itself.
export function landedWrites(command: string, cwd: string, home: string | undefined, tops: readonly string[]): Landed[] {
  const w = new Walk(home, tops)
  const s: Shell = { dirs: [cwd], old: undefined, stack: [], vars: new Map(home === undefined ? [] : [['HOME', [home]]]), funcs: new Map(), own: true, dead: false, strict: false, input: undefined, version: 0 }
  try {
    // The characters this reading marks a word with are none of the command's own.
    w.text(command.replace(/[\u0001-\u0007]/g, ' '), s, 0)
    for (const { text, shell } of w.traps.splice(0)) w.text(text, w.copy(shell), 1)
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    w.out.set('?', { raw: 'more than can be followed', path: undefined })
  }
  return [...w.out.values()]
}
