// What a python program given to a command line writes: its statements are read in order and the
// path handed to each call that writes a file (open(p, "w"), p.write_text(), shutil.copy(a, p),
// subprocess.run([...])) is worked out from the literals it was built of. Not an interpreter: a
// branch is read both ways, a loop body once with every value of its list, and what the text does
// not say (an argument, a file's content) stands as ANY inside the path.

// Text that is only known once the program or the shell runs.
export const ANY = '\u0001'
export type Values = readonly string[]

export type ProgramStart = { dirs: Values; argv: readonly Values[]; env: (name: string) => Values | undefined; file: string | undefined; home: string | undefined }
export type ProgramDoes = {
  write: (path: string, dirs: Values) => void
  run: (words: readonly Values[], dirs: Values) => void
  shell: (text: string, dirs: Values) => void
  // The top folders of the repositories `dirs` lie in.
  top: (dirs: Values) => Values
}

const MAX_VALUES = 256
const MAX_STEPS = 400_000
const MAX_CALLS = 40

const uniq = (v: Values): Values => {
  const out = [...new Set(v)]
  return out.length <= MAX_VALUES ? out : [...new Set(out.map(p => (p.includes('/') ? `${p.slice(0, p.lastIndexOf('/'))}/${ANY}` : ANY)))].slice(0, MAX_VALUES)
}

export const joinPath = (a: string, b: string): string => (b.startsWith('/') || a === '' ? b : b === '' ? a : `${a.replace(/\/+$/, '')}/${b}`)
export const parentOf = (p: string): string => {
  const t = p.length > 1 ? p.replace(/\/+$/, '') : p
  const at = t.lastIndexOf('/')
  return at > 0 ? t.slice(0, at) : at === 0 ? '/' : t === ANY ? ANY : '.'
}
export const nameOf = (p: string): string => p.replace(/\/+$/, '').split('/').pop() ?? ''

// ---- text to tokens, tokens to a tree of statements

type Tok = { k: 'name' | 'str' | 'num' | 'op'; v: string; parts?: (string | Tok[])[] }
type Line = { ind: number; toks: Tok[] }
type Node = { toks: Tok[]; body: Node[] }

const STRING = /([rRbBuUfF]{0,2})('''|"""|'|")/y
const NUMBER = /\d[\w.]*/y
const NAME = /[\p{L}_][\p{L}\p{N}_]*/uy
const OP = /\*\*=?|\/\/=?|->|:=|[-+*/%@&|^<>=!]=|<<=?|>>=?|\.\.\.|[^\s]/y
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\n': '', '\\': '\\', "'": "'", '"': '"', '0': '\0' }
const OPENS = new Set(['(', '[', '{'])
const CLOSES = new Set([')', ']', '}'])
const BLOCKS = new Set(['if', 'elif', 'else', 'for', 'while', 'with', 'try', 'except', 'finally', 'def', 'class', 'async', 'match', 'case'])

const unescape = (s: string) => s.replace(/\\([\s\S])/g, (all, c: string) => ESCAPES[c] ?? all)

// The pieces of an f-string: its text, and the tokens of each `{expression}`.
function fParts(s: string, raw: boolean): (string | Tok[])[] {
  const out: (string | Tok[])[] = []
  let text = ''
  for (let i = 0; i < s.length; i++) {
    if ((s[i] === '{' || s[i] === '}') && s[i + 1] === s[i]) text += s[i++]
    else if (s[i] !== '{') text += s[i]
    else {
      let depth = 0
      let quote = ''
      let j = i + 1
      let end = -1
      for (; j < s.length; j++) {
        const c = s[j]!
        if (quote !== '') {
          if (c === quote) quote = ''
        } else if (c === "'" || c === '"') quote = c
        else if (c === '}' && depth === 0) break
        else if (OPENS.has(c)) depth++
        else if (CLOSES.has(c)) depth--
        else if (depth === 0 && end === -1 && (c === ':' || (c === '!' && s[j + 1] !== '='))) end = j
      }
      out.push(raw ? text : unescape(text), linesOf(s.slice(i + 1, end === -1 ? j : end)).flatMap(l => l.toks))
      text = ''
      i = j
    }
  }
  out.push(raw ? text : unescape(text))
  return out
}

function linesOf(code: string): Line[] {
  const lines: Line[] = []
  let line: Line = { ind: 0, toks: [] }
  let depth = 0
  let start = true
  const end = (ind: number) => {
    if (line.toks.length > 0) lines.push(line)
    line = { ind, toks: [] }
  }
  const take = (re: RegExp, at: number): RegExpExecArray | null => {
    re.lastIndex = at
    return re.exec(code)
  }
  for (let i = 0; i < code.length; ) {
    const c = code[i]!
    if (c === '\n') {
      if (depth === 0) {
        end(0)
        start = true
      }
      i++
    } else if (c === ' ' || c === '\t' || c === '\r') {
      if (start && depth === 0) line.ind += c === '\t' ? 8 : 1
      i++
    } else if (c === '\\' && code[i + 1] === '\n') i += 2
    else if (c === '#') while (i < code.length && code[i] !== '\n') i++
    else {
      start = false
      if (c === ';' && depth === 0) {
        // `if x: a; b`: b belongs to the block its line opened.
        end(line.ind + (BLOCKS.has(line.toks[0]?.v ?? '') ? 0.5 : 0))
        i++
        continue
      }
      const s = take(STRING, i)
      if (s !== null) {
        const from = i + s[0].length
        const q = s[2]!
        let j = from
        while (j < code.length && !code.startsWith(q, j) && !(q.length === 1 && code[j] === '\n')) j += code[j] === '\\' ? 2 : 1
        const body = code.slice(from, j)
        const raw = /r/i.test(s[1]!)
        line.toks.push(/f/i.test(s[1]!) ? { k: 'str', v: '', parts: fParts(body, raw) } : { k: 'str', v: raw ? body : unescape(body) })
        i = j + q.length
        continue
      }
      const n = take(NUMBER, i) ?? undefined
      const w = n === undefined ? take(NAME, i) : null
      const o = n === undefined && w === null ? take(OP, i)! : undefined
      const v = (n ?? w ?? o)![0]
      if (OPENS.has(v)) depth++
      else if (CLOSES.has(v)) depth = Math.max(0, depth - 1)
      line.toks.push({ k: n !== undefined ? 'num' : w !== null ? 'name' : 'op', v })
      i += v.length
    }
  }
  end(0)
  return lines
}

function treeOf(lines: readonly Line[]): Node[] {
  const top: Node[] = []
  const open: { ind: number; body: Node[] }[] = [{ ind: -1, body: top }]
  for (const l of lines) {
    while (open.length > 1 && open[open.length - 1]!.ind >= l.ind) open.pop()
    const node: Node = { toks: l.toks, body: [] }
    open[open.length - 1]!.body.push(node)
    open.push({ ind: l.ind, body: node.body })
  }
  return top
}

// ---- values

// `gives`: a generator, whose call is the list of what it yields.
type Fn = { params: { name: string; dflt?: Tok[]; star?: boolean; rest?: boolean }[]; body: Node[] | Tok[]; scope: Scope; busy: number; gives: boolean; called: boolean }
// A class: how it is made, and the names its arguments are kept under when it has no __init__.
type Cls = { init?: Fn; fields: string[] }
// `s` the texts it may be, `path` a Path object; `items` a list (`many`: its length is not known);
// `ref` a name nobody in the program defined (a module, a builtin); `on` the object of a method.
type V = {
  s?: Values
  path?: boolean
  items?: V[]
  many?: boolean
  // The lists this one may be.
  alts?: V[]
  cls?: Cls
  // Not set by the command line: `or` and `if` take the other side.
  unset?: boolean
  dict?: [V, V][]
  file?: V
  ref?: string
  fn?: Fn
  on?: V
  name?: string
  num?: number
  none?: boolean
}

const UNKNOWN: V = {}
const NONE: V = { none: true }
// A name of the environment the command does not set.
const UNSET: V = { unset: true }
// An open file or a buffer: writing to it names no path.
const BUFFER: V = { file: { num: 0 } }
const text = (...s: string[]): V => ({ s })
const pathOf = (s: Values): V => ({ s: uniq(s), path: true })
const textsOf = (v: V | undefined): Values => v?.s ?? [ANY]
const each = (v: V, f: (s: string) => string): V => (v.s === undefined ? UNKNOWN : { ...v, s: uniq(v.s.map(f)) })

function either(a: V, b: V): V {
  if (a === b || b.none || b.unset) return a
  if (a.none || a.unset) return b
  if (a.s !== undefined && b.s !== undefined) return { s: uniq([...a.s, ...b.s]), path: a.path || b.path }
  if (a.items !== undefined && b.items !== undefined) {
    const alts = [...(a.alts ?? [a]), ...(b.alts ?? [b])]
    if (a.items.length === b.items.length && !a.many && !b.many) return { items: a.items.map((v, i) => either(v, b.items![i]!)), alts }
    return { items: [...a.items, ...b.items], many: true, alts }
  }
  if (a.file !== undefined && b.file !== undefined) return { file: either(a.file, b.file) }
  const known = Object.keys(a).length > 0 ? a : b
  return known.s !== undefined ? { ...known, s: uniq([...known.s, ANY]) } : known
}

const elementOf = (v: V | undefined): V => {
  const items = v?.items ?? v?.dict?.map(([k]) => k)
  return items === undefined || items.length === 0 ? UNKNOWN : items.reduce(either)
}
const many = (v: V): V => ({ items: [v], many: true })

function product(parts: readonly Values[]): Values {
  let out: string[] = ['']
  for (const p of parts) out = p.length * out.length > 4096 ? [...uniq(out.map(o => o + ANY))] : p.length === 1 ? out.map(o => o + p[0]!) : [...uniq(out.flatMap(o => p.map(s => o + s)))]
  return out
}

class Scope {
  readonly vars = new Map<string, V>()
  // `global x`, `nonlocal x`: the scope that holds x.
  readonly links = new Map<string, Scope>()
  constructor(readonly outer?: Scope) {}
  set(name: string, v: V): void {
    ;(this.links.get(name) ?? this).vars.set(name, v)
  }
  link(name: string, global: boolean): void {
    let at: Scope | undefined = this.outer
    while (at?.outer !== undefined && (global || !at.vars.has(name))) at = at.outer
    if (at !== undefined) this.links.set(name, at)
  }
  get(name: string): V | undefined {
    return (this.links.get(name) ?? this).vars.get(name) ?? this.outer?.get(name)
  }
  // Reads each way with its own copy of the names and of the folder, and keeps what any of them may
  // have left.
  ways(ways: readonly (() => void)[], all: boolean, c: Ctx): void {
    c.steps += this.vars.size * ways.length
    const before = new Map(this.vars)
    const from = c.dirs
    const after: Map<string, V>[] = all ? [] : [before]
    const dirs: string[] = all ? [] : [...from]
    for (const way of ways) {
      this.put(before)
      c.dirs = from
      way()
      after.push(new Map(this.vars))
      dirs.push(...c.dirs)
    }
    c.dirs = uniq(dirs)
    const first = after.shift()!
    this.put(first)
    for (const m of after) for (const [k, v] of m) this.vars.set(k, this.vars.has(k) ? either(this.vars.get(k)!, v) : v)
  }
  private put(vars: ReadonlyMap<string, V>): void {
    this.vars.clear()
    for (const [k, v] of vars) this.vars.set(k, v)
  }
}

// ---- what the standard library does with a path

const SAME = new Set(['str', 'list', 'sorted', 'set', 'tuple', 'reversed', 'iter', 'tqdm', 'tqdm.tqdm', 'tqdm.auto.tqdm', 'os.fspath', 'os.fsdecode', 'os.path.normpath', 'os.path.expandvars', 'copy.copy', 'copy.deepcopy', 'typing.cast'])
const OPENERS = /(?:^|\.)(?:open|ZipFile|TarFile|File|SoundFile)$/
const REMOVES = new Set(['os.remove', 'os.unlink', 'os.rmdir', 'os.removedirs', 'os.truncate', 'shutil.rmtree', 'shutil.make_archive'])
const MOVES = new Set(['os.rename', 'os.replace', 'os.renames', 'shutil.move'])
const COPIES = new Set(['pyarrow.parquet.write_table', 'safetensors.torch.save_file', 'safetensors.numpy.save_file', 'shutil.copy', 'shutil.copyfile', 'shutil.copy2', 'shutil.copytree', 'shutil.unpack_archive', 'os.symlink', 'os.link', 'torch.save', 'joblib.dump', 'urllib.request.urlretrieve'])
const RUNS = new Set(['subprocess.run', 'subprocess.call', 'subprocess.check_call', 'subprocess.check_output', 'subprocess.Popen', 'subprocess.getoutput', 'subprocess.getstatusoutput', 'os.system', 'os.popen'])
// Library calls that take the file first: numpy.save(p, a), soundfile.write(p, a), df.to_csv(p).
const SAVES = /^(?:save|savez|savez_compressed|savetxt|savefig|imwrite|imsave|write|to_(?:csv|parquet|json|excel|pickle|feather|file|html|markdown|hdf|netcdf))$/
const MAPS = /^(?:map|imap|imap_unordered|starmap|thread_map|process_map)$/

class Ctx {
  steps = 0
  calls = 0
  dirs: Values
  // Where a `yield` left the folder: what the body of a `with` runs in.
  yielded: Values | undefined
  readonly env = new Map<string, V>()
  readonly props = new Set<string>()
  // Positional arguments argparse has given out.
  taken = 0
  readonly attrs = new Map<string, V>()
  readonly methods = new Map<string, Fn>()
  constructor(readonly start: ProgramStart, readonly does: ProgramDoes) {
    this.dirs = start.dirs
  }

  write(v: V | undefined): void {
    if (v === undefined || v.none || v.num !== undefined || v.file !== undefined || v.ref?.startsWith('sys.std')) return
    for (const s of textsOf(v)) this.does.write(s, this.dirs)
  }

  keep(name: string, v: V): void {
    const had = this.attrs.get(name)
    this.attrs.set(name, had === undefined ? v : either(had, v))
  }

  absolute(v: V): V {
    return v.s === undefined ? v : { ...v, s: uniq(v.s.flatMap(s => (s.startsWith('/') ? [tidy(s)] : this.dirs.map(d => tidy(joinPath(d, s)))))) }
  }

  opens(path: V | undefined, mode: V | undefined): V {
    if (path === undefined) return UNKNOWN
    if (path.file !== undefined) return path
    if (mode?.s?.some(m => /[wax+]/.test(m) && m.length <= 6)) this.write(path)
    return { file: path }
  }

  call(f: V, pos: V[], kw: ReadonlyMap<string, V>): V {
    if (f.fn !== undefined) return this.user(f.fn, pos, kw)
    if (f.cls !== undefined) return this.make(f.cls, pos, kw)
    const out = f.on !== undefined ? this.method(f.on, f.name!, pos, kw) : f.ref !== undefined ? this.library(f.ref, pos, kw) : UNKNOWN
    // A function handed over is called by whoever took it: map(f, xs), submit(f, x), Thread(target=f, args=(x,)).
    const last = (f.name ?? f.ref ?? '').split('.').pop()!
    for (const [i, a] of pos.entries()) {
      if (a.fn !== undefined) this.user(a.fn, MAPS.test(last) ? pos.slice(i + 1).map(elementOf) : pos.slice(i + 1), kw)
    }
    for (const a of kw.values()) if (a.fn !== undefined) this.user(a.fn, kw.get('args')?.items ?? [], new Map())
    return out
  }

  // An object: its fields are known by name, whichever object of the program they are asked of.
  make(cls: Cls, pos: readonly V[], kw: ReadonlyMap<string, V>): V {
    if (cls.init !== undefined) this.user(cls.init, [UNKNOWN, ...pos], kw)
    else cls.fields.forEach((name, i) => {
      const v = pos[i] ?? kw.get(name)
      if (v !== undefined) this.keep(name, v)
    })
    return {}
  }

  user(fn: Fn, pos: readonly V[], kw: ReadonlyMap<string, V>): V {
    fn.called = true
    if (fn.busy > 0) return UNKNOWN
    if (this.calls >= MAX_CALLS) throw new RangeError('calls too deep to follow')
    const sc = new Scope(fn.scope)
    fn.params.forEach((p, i) => {
      const given = p.rest ? { dict: [...kw].filter(([k]) => !fn.params.some(q => q.name === k)).map(([k, v]): [V, V] => [text(k), v]) } : p.star ? { items: pos.slice(i) as V[] } : (pos[i] ?? kw.get(p.name))
      sc.vars.set(p.name, given ?? (p.dflt === undefined ? UNKNOWN : new Reader(p.dflt, fn.scope, this).expr()))
    })
    fn.busy++
    this.calls++
    try {
      const body = fn.body
      if (body.length > 0 && 'k' in body[0]!) return new Reader(body as Tok[], sc, this).expr()
      const back = new Runner(this, sc).block(body as Node[]) ?? NONE
      return fn.gives ? many(back) : back
    } finally {
      fn.busy--
      this.calls--
    }
  }

  library(ref: string, pos: V[], kw: ReadonlyMap<string, V>): V {
    const [a, b] = pos
    const last = ref.slice(ref.lastIndexOf('.') + 1)
    // Path.write_text(p, "x")
    if (/^Path\.(?!cwd$|home$)/.test(ref) && a !== undefined) return this.method(a, last, pos.slice(1), kw)
    if (MOVES.has(ref)) {
      this.write(a)
      this.write(b ?? kw.get('dst'))
      return b ?? UNKNOWN
    }
    if (REMOVES.has(ref)) {
      this.write(a)
      return UNKNOWN
    }
    if (COPIES.has(ref)) {
      this.write(b ?? kw.get('dst') ?? kw.get('f') ?? kw.get('filename'))
      return b ?? UNKNOWN
    }
    if (RUNS.has(ref)) {
      const dirs = kw.get('cwd')?.s === undefined ? this.dirs : kw.get('cwd')!.s!.flatMap(c => this.dirs.map(d => joinPath(d, c)))
      const what = a ?? kw.get('args')
      const lists = what?.items === undefined ? [] : (what.alts ?? [what])
      for (const w of lists) this.does.run(w.items!.map(textsOf), dirs)
      for (const s of what?.s ?? []) this.does.shell(s, dirs)
      const said = lists.length === 1 ? lists[0]!.items!.map(v => textsOf(v)[0]!) : []
      if (said[0] === 'git' && said.at(-1) === '--show-toplevel') return { s: this.does.top(said[1] === '-C' ? dirs.map(d => tidy(joinPath(d, said[2]!))) : dirs) }
      return UNKNOWN
    }
    if (SAME.has(ref)) return a ?? (ref === 'str' ? text('') : { items: [], many: true })
    switch (ref) {
      case 'Path':
        return pos.length === 0 ? pathOf(['.']) : { ...pos.reduce(slash), path: true }
      case 'Path.cwd':
      case 'os.getcwd':
        return pathOf(this.dirs)
      case 'Path.home':
        return pathOf([this.start.home ?? ANY])
      case 'os.path.abspath':
      case 'os.path.realpath':
        return this.absolute(a ?? UNKNOWN)
      case 'io.StringIO':
      case 'io.BytesIO':
        return BUFFER
      case 'os.open':
        if (b !== undefined && b.ref !== 'os.O_RDONLY') this.write(a)
        return UNKNOWN
      case 'contextlib.chdir':
        this.yielded = a === undefined ? this.dirs : this.absolute(a).s
        return UNKNOWN
      case 'collections.namedtuple':
        return { cls: { fields: b?.items?.flatMap(i => i.s ?? []) ?? (b?.s?.[0] ?? '').split(/[\s,]+/) } }
      case 'types.SimpleNamespace':
        for (const [k, v] of kw) this.keep(k, v)
        return {}
      case 'dict':
        return { dict: [...(a?.dict ?? []), ...[...kw].map(([k, v]): [V, V] => [text(k), v])] }
      case 'shlex.split':
        return this.method(a ?? UNKNOWN, 'split', [], new Map())
      case 'itertools.chain':
        return many(pos.length === 0 ? UNKNOWN : pos.map(elementOf).reduce(either))
      case 'os.path.expanduser':
        return this.expanded(a)
      case 'os.path.join':
        return pos.length === 0 ? UNKNOWN : pos.reduce(slash)
      case 'os.path.dirname':
        return each(a ?? UNKNOWN, parentOf)
      case 'os.path.basename':
        return each(a ?? UNKNOWN, nameOf)
      case 'os.path.split':
        return { items: [each(a ?? UNKNOWN, parentOf), each(a ?? UNKNOWN, nameOf)] }
      case 'os.path.splitext':
        return { items: [each(a ?? UNKNOWN, s => s.replace(/\.[^./]*$/, '')), each(a ?? UNKNOWN, s => /\.[^./]*$/.exec(s)?.[0] ?? '')] }
      case 'os.chdir':
        if (a !== undefined) this.dirs = uniq(textsOf(a).flatMap(s => this.dirs.map(d => joinPath(d, s))))
        return UNKNOWN
      case 'os.listdir':
        return many(text(ANY))
      case 'os.scandir':
        return many(each(a ?? pathOf(['.']), s => joinPath(s, ANY)))
      case 'os.walk': {
        const under = a?.s === undefined ? UNKNOWN : { s: uniq(a.s.flatMap(s => [s, joinPath(s, ANY)])) }
        return many({ items: [under, many(text(ANY)), many(text(ANY))] })
      }
      case 'glob.glob':
      case 'glob.iglob':
        return many(a ?? UNKNOWN)
      case 'os.environ.get':
      case 'os.getenv': {
        return this.fromEnv(a) ?? b ?? UNSET
      }
      case 'enumerate':
        return many({ items: [UNKNOWN, elementOf(a)] })
      case 'zip':
        if (pos.length > 0 && pos.every(p => p.items !== undefined && !p.many && p.items.length === a!.items!.length)) return { items: a!.items!.map((_, i) => ({ items: pos.map(p => p.items![i]!) })) }
        return many({ items: pos.map(elementOf) })
      case 'range':
        return many(text(ANY))
      case 'next':
      case 'max':
      case 'min':
        return pos.length > 1 && ref !== 'next' ? pos.reduce(either) : elementOf(a)
      case 'filter':
        return b ?? UNKNOWN
      case 'map':
        if (a !== undefined && b?.items !== undefined && !b.many) return { items: b.items.map(v => (a.fn !== undefined ? this.user(a.fn, [v], new Map()) : a.ref !== undefined ? this.library(a.ref, [v], new Map()) : UNKNOWN)) }
        return many(a?.fn !== undefined ? this.user(a.fn, pos.slice(1).map(elementOf), new Map()) : a?.ref !== undefined ? this.library(a.ref, pos.slice(1).map(elementOf), new Map()) : UNKNOWN)
      case 'tempfile.mkdtemp':
      case 'tempfile.gettempdir':
        return each(kw.get('dir') ?? text('/tmp'), s => joinPath(s, ANY))
      case 'tempfile.mkstemp':
        return { items: [UNKNOWN, each(kw.get('dir') ?? text('/tmp'), s => joinPath(s, ANY))] }
      case 'tempfile.TemporaryDirectory':
      case 'tempfile.NamedTemporaryFile':
        return { file: each(kw.get('dir') ?? text('/tmp'), s => joinPath(s, ANY)) }
    }
    if (OPENERS.test(ref)) return this.opens(a ?? kw.get('file') ?? kw.get('name'), b ?? kw.get('mode'))
    if (ref.includes('.') && SAVES.test(last) && !/^(?:sys|os|logging)\./.test(ref)) this.write(a ?? kw.get('file') ?? kw.get('fname') ?? kw.get('path') ?? kw.get('path_or_buf'))
    return UNKNOWN
  }

  fromEnv(k: V | undefined): V | undefined {
    if (k?.s?.length !== 1) return undefined
    const own = this.env.get(k.s[0]!)
    const known = own === undefined ? this.start.env(k.s[0]!) : undefined
    return own ?? (known === undefined ? undefined : { s: known })
  }

  // argparse: the name an option is kept under, with its default or what the command line gives it.
  option(pos: readonly V[], kw: ReadonlyMap<string, V>): V {
    const names = pos.flatMap(p => p.s ?? [])
    const long = names.find(n => n.startsWith('--')) ?? names[0]
    if (long === undefined) return UNKNOWN
    const dest = kw.get('dest')?.s?.[0] ?? long.replace(/^-+/, '').replaceAll('-', '_')
    const argv = this.start.argv.slice(1)
    const at = argv.findIndex(v => names.includes(v[0] ?? ''))
    const given = long.startsWith('-') ? (at === -1 ? undefined : argv[at + 1]) : argv.filter((v, i) => !v[0]!.startsWith('-') && !argv[i - 1]?.[0]?.startsWith('-'))[this.taken++]
    this.keep(dest, given !== undefined ? { s: given } : (kw.get('default') ?? UNKNOWN))
    return UNKNOWN
  }

  method(on: V, name: string, pos: V[], kw: ReadonlyMap<string, V>): V {
    const [a, b] = pos
    const own = on.s === undefined ? this.methods.get(name) : undefined
    if (own !== undefined) return this.user(own, [UNKNOWN, ...pos], kw)
    if (on.file !== undefined) {
      if (name === 'extractall') this.write(a ?? kw.get('path') ?? text('.'))
      if (name === '__enter__') return on
      return UNKNOWN
    }
    if (on.dict !== undefined) {
      if (name === 'items') return on.dict.length === 0 ? UNKNOWN : { items: on.dict.map(([k, v]) => ({ items: [k, v] })) }
      if (name === 'keys') return { items: on.dict.map(([k]) => k) }
      if (name === 'values') return { items: on.dict.map(([, v]) => v) }
      if (name === 'update') {
        on.dict.push(...(a?.dict ?? []), ...[...kw].map(([k, v]): [V, V] => [text(k), v]))
        return UNKNOWN
      }
      if (name === 'setdefault') {
        const had = on.dict.find(([k]) => k.s?.[0] === a?.s?.[0])
        if (had !== undefined) return had[1]
        on.dict.push([a ?? UNKNOWN, b ?? NONE])
        return b ?? NONE
      }
      if (name === 'get') return on.dict.map(([, v]) => v).concat(b ?? []).reduce<V>((x, y) => (x === UNKNOWN ? y : either(x, y)), UNKNOWN)
    }
    if (on.items !== undefined) {
      if ((name === 'append' || name === 'add') && a !== undefined) on.items.push(a)
      else if ((name === 'extend' || name === 'update') && a?.items !== undefined) on.items.push(...a.items)
      else if (name === 'insert' && b !== undefined) on.items.push(b)
      else if (name === 'pop') return elementOf(on)
      else if (name === 'copy') return on
      if (/^(?:append|add|extend|update|insert|sort|reverse)$/.test(name)) on.many = true
      return UNKNOWN
    }
    if (name === 'add_argument') return this.option(pos, kw)
    switch (name) {
      case 'write_text':
      case 'write_bytes':
      case 'touch':
      case 'unlink':
      case 'rmdir':
      case 'symlink_to':
      case 'hardlink_to':
        this.write(on)
        return UNKNOWN
      case 'rename':
      case 'replace':
        // Path.replace(target) moves a file; str.replace takes two texts.
        if (name === 'replace' && pos.length !== 1) return replaced(on, a, b)
        if (a === undefined || a.dict !== undefined || a.ref !== undefined || kw.size > 0) return UNKNOWN
        this.write(on)
        this.write(a)
        return a
      case 'open':
        return this.opens(on, a ?? kw.get('mode'))
      case 'joinpath':
        return { ...[on, ...pos].reduce(slash), path: true }
      case 'with_name':
        return { ...slash(each(on, parentOf), a ?? UNKNOWN), path: true }
      case 'with_stem':
        return { ...slash(each(on, parentOf), text(ANY)), path: true }
      case 'with_suffix':
        return on.s === undefined ? UNKNOWN : pathOf(product([on.s.map(s => s.replace(/\.[^./]*$/, '')), textsOf(a)]))
      case 'expanduser':
        return this.expanded(on)
      case 'resolve':
      case 'absolute':
        return this.absolute(on)
      case 'as_posix':
      case 'encode':
      case 'decode':
      case '__str__':
        return on
      case 'glob':
      case 'rglob':
      case 'iterdir':
        return many({ s: uniq(textsOf(on).map(s => joinPath(s, ANY))), path: true })
      case 'relative_to':
        return { s: uniq(textsOf(on).map(s => textsOf(a).map(p => `${p.replace(/\/+$/, '')}/`).find(p => s.startsWith(p) && p !== `${ANY}/`)?.length ?? -1).map((n, i) => (n === -1 ? ANY : textsOf(on)[i]!.slice(n)))), path: true }
      case 'removeprefix':
        return each(on, s => (a?.s?.length === 1 && s.startsWith(a.s[0]!) ? s.slice(a.s[0]!.length) : s))
      case 'removesuffix':
        return each(on, s => (a?.s?.length === 1 && s.endsWith(a.s[0]!) ? s.slice(0, -a.s[0]!.length) : s))
      case 'strip':
      case 'rstrip':
      case 'lstrip':
        return pos.length === 0 ? each(on, s => s.trim()) : each(on, s => (textsOf(a).every(c => s.endsWith(c) || s.startsWith(c)) ? ANY : s))
      case 'split':
      case 'splitlines':
      case 'rsplit': {
        const only = on.s?.length === 1 && !on.s[0]!.includes(ANY) ? on.s[0]! : undefined
        if (only === undefined) return many(text(ANY))
        const pieces = name === 'splitlines' ? only.split('\n') : a?.s?.length === 1 ? only.split(a.s[0]!) : only.split(/\s+/).filter(s => s !== '')
        return { items: pieces.map(p => text(p)) }
      }
      case 'join':
        if (a?.items !== undefined && !a.many && on.s !== undefined) return { s: uniq(product(a.items.flatMap((v, i) => (i === 0 ? [textsOf(v)] : [on.s!, textsOf(v)])))) }
        return text(ANY)
      case 'format':
        return this.formatted(on, pos, kw)
      case 'extractall':
        this.write(a ?? kw.get('path') ?? text('.'))
        return UNKNOWN
    }
    if (SAVES.test(name) && name !== 'write') {
      const to = a ?? kw.get('path_or_buf') ?? kw.get('fname') ?? kw.get('path')
      // `form.save(x)`: only a text can be a file's name here.
      if (name !== 'save' || to?.s !== undefined) this.write(to)
    }
    return UNKNOWN
  }

  expanded(v: V | undefined): V {
    return each(v ?? UNKNOWN, s => (/^~(?=\/|$)/.test(s) ? (this.start.home ?? ANY) + s.slice(1) : s))
  }

  formatted(on: V, pos: readonly V[], kw: ReadonlyMap<string, V>): V {
    if (on.s === undefined) return UNKNOWN
    return {
      s: uniq(
        on.s.flatMap(s => {
          let auto = 0
          return product(s.split(/(\{[^{}]*\})/).map((piece): Values => {
            const m = /^\{([^{}:!]*)[^{}]*\}$/.exec(piece)
            if (m === null) return [piece]
            const v = m[1] === '' ? pos[auto++] : /^\d+$/.test(m[1]!) ? pos[Number(m[1])] : kw.get(m[1]!)
            return textsOf(v)
          }))
        }),
      ),
    }
  }
}

function slash(a: V, b: V): V {
  return { s: uniq(textsOf(a).flatMap(x => textsOf(b).map(y => joinPath(x, y)))), path: a.path || b.path }
}

function replaced(on: V, a: V | undefined, b: V | undefined): V {
  if (on.s === undefined) return UNKNOWN
  const [from, to] = [a?.s, b?.s]
  if (from?.length !== 1 || to?.length !== 1 || from[0]!.includes(ANY) || from[0] === '') return { ...on, s: uniq([...on.s, ANY]) }
  return each(on, s => s.replaceAll(from[0]!, to[0]!))
}

// `import a.b as c`, `from a import b`: names as the tables above write them.
// The path without `.` and `..`, as resolve() gives it.
function tidy(p: string): string {
  const out: string[] = []
  for (const seg of p.split('/')) {
    if (seg === '..') out.pop()
    else if (seg !== '' && seg !== '.') out.push(seg)
  }
  return `${p.startsWith('/') ? '/' : ''}${out.join('/')}`
}

const canonical = (ref: string): string => ref.replace(/^pathlib\./, '').replace(/^(?:PosixPath|PurePath|PurePosixPath)\b/, 'Path').replace(/^posixpath\b/, 'os.path').replace(/^(?:builtins|io|codecs)\.open$/, 'open').replace(/^(StringIO|BytesIO)$/, 'io.$1').replace(/^contextmanager$/, 'contextlib.contextmanager')

// ---- expressions

const closings = new WeakMap<readonly Tok[], Int32Array>()
function closingOf(toks: readonly Tok[], at: number): number {
  let m = closings.get(toks)
  if (m === undefined) {
    m = new Int32Array(toks.length).fill(toks.length)
    const open: number[] = []
    toks.forEach((t, i) => {
      if (t.k !== 'op') return
      if (OPENS.has(t.v)) open.push(i)
      else if (CLOSES.has(t.v)) {
        const o = open.pop()
        if (o !== undefined) m![o] = i
      }
    })
    closings.set(toks, m)
  }
  return m[at]!
}

// `"--write" in sys.argv`, where both are given: 1 or 0.
function holds(list: V, v: V, not: boolean): V {
  if (v.s?.length !== 1 || list.items === undefined || list.many || !list.items.every(i => i.s?.length === 1 && !i.s[0]!.includes(ANY))) return UNKNOWN
  return { num: list.items.some(i => i.s![0] === v.s![0]) !== not ? 1 : 0 }
}

const isWord = (t: Tok | undefined, v: string) => t !== undefined && t.k !== 'str' && t.v === v

// The first of `words` between two places that stands in no bracket.
function find(toks: readonly Tok[], from: number, to: number, words: ReadonlySet<string>): number {
  for (let i = from; i < to; i++) {
    const t = toks[i]!
    if (t.k === 'str') continue
    if (words.has(t.v)) return i
    if (t.k === 'op' && OPENS.has(t.v)) i = closingOf(toks, i)
  }
  return -1
}

const FOR = new Set(['for'])
const COMMA = new Set([','])
const COLON = new Set([':'])
const ASSIGN = new Set(['='])
const COMPARE = new Set(['==', '!=', '<', '>', '<=', '>=', 'in', 'is', 'not'])
const LAMBDA_END = new Set([',', ')', ']', '}'])

class Reader {
  constructor(readonly t: readonly Tok[], readonly sc: Scope, readonly c: Ctx, public i = 0, readonly end = t.length) {}

  is(v: string): boolean {
    return this.i < this.end && isWord(this.t[this.i], v)
  }
  eat(v: string): boolean {
    if (!this.is(v)) return false
    this.i++
    return true
  }

  // `a, b` as python reads it at the top of a statement.
  list(): V {
    const first = this.expr()
    if (!this.is(',')) return first
    const items = [first]
    while (this.eat(',')) if (this.i < this.end && !this.is('=')) items.push(this.expr())
    return { items }
  }

  expr(): V {
    if (++this.c.steps > MAX_STEPS) throw new RangeError('program too long to follow')
    if (this.eat('lambda')) {
      const colon = find(this.t, this.i, this.end, COLON)
      const params = paramsOf(this.t.slice(this.i, colon === -1 ? this.end : colon))
      const stop = find(this.t, colon + 1, this.end, LAMBDA_END)
      const body = this.t.slice(colon + 1, stop === -1 ? this.end : stop)
      this.i = stop === -1 ? this.end : stop
      return { fn: { params, body, scope: this.sc, busy: 0, gives: false, called: false } }
    }
    while (this.eat('*') || this.eat('**') || this.eat('await') || this.eat('yield') || this.eat('from'));
    const a = this.logic()
    if (this.is(':=')) {
      const name = this.t[this.i - 1]!
      this.i++
      const v = this.expr()
      if (name.k === 'name') this.sc.set(name.v, v)
      return v
    }
    if (!this.eat('if')) return a
    this.logic()
    return this.eat('else') ? either(a, this.expr()) : a
  }

  logic(): V {
    let v = this.compare()
    while (this.eat('or') || this.eat('and')) v = either(v, this.compare())
    return v
  }

  compare(): V {
    if (this.eat('not')) {
      this.compare()
      return UNKNOWN
    }
    let v = this.bits()
    while (this.i < this.end && this.t[this.i]!.k !== 'str' && COMPARE.has(this.t[this.i]!.v)) {
      const op = this.t[this.i++]!.v
      const not = op === 'not' && this.eat('in')
      if (op === 'is') this.eat('not')
      v = op === 'in' || not ? holds(this.bits(), v, not) : (this.bits(), UNKNOWN)
    }
    return v
  }

  bits(): V {
    let v = this.sum()
    while (this.eat('|') || this.eat('&') || this.eat('^') || this.eat('<<') || this.eat('>>')) v = either(v, this.sum())
    return v
  }

  sum(): V {
    let v = this.term()
    for (;;) {
      if (this.eat('+')) {
        const r = this.term()
        if (v.items !== undefined && r.items !== undefined) v = { items: [...v.items, ...r.items], many: v.many || r.many }
        else v = v.s === undefined && r.s === undefined ? UNKNOWN : { s: product([textsOf(v), textsOf(r)]) }
      } else if (this.eat('-')) {
        this.term()
        v = UNKNOWN
      } else return v
    }
  }

  term(): V {
    let v = this.unary()
    for (;;) {
      if (this.eat('/')) {
        const r = this.unary()
        v = v.s === undefined && r.s === undefined ? UNKNOWN : slash(v, r)
      } else if (this.eat('%')) {
        const r = this.unary()
        const given = r.items !== undefined && !r.many ? r.items : [r]
        let n = 0
        v = v.s?.length === 1 ? { s: uniq(product(v.s[0]!.split(/(%[-\d.]*[sdrfiug])/).map((p): Values => (/^%[-\d.]*[sdrfiug]$/.test(p) ? textsOf(given[n++]) : [p])))) } : UNKNOWN
      } else if (this.eat('*')) {
        this.unary()
        v = v.items !== undefined ? v : UNKNOWN
      } else if (this.eat('//') || this.eat('@')) {
        this.unary()
        v = UNKNOWN
      } else return v
    }
  }

  unary(): V {
    if (this.eat('-')) {
      const v = this.unary()
      return v.num === undefined ? UNKNOWN : { num: -v.num }
    }
    if (this.eat('+') || this.eat('~')) return this.unary()
    const v = this.postfix()
    if (this.eat('**')) this.unary()
    return v
  }

  postfix(): V {
    let v = this.atom()
    for (;;) {
      if (this.eat('.')) v = this.attr(v, this.t[this.i++]?.v ?? '')
      else if (this.is('(')) {
        const close = Math.min(closingOf(this.t, this.i), this.end)
        const { pos, kw } = this.args(this.i + 1, close)
        this.i = close + 1
        v = this.c.call(v, pos, kw)
      } else if (this.is('[')) {
        const close = Math.min(closingOf(this.t, this.i), this.end)
        v = this.index(v, this.i + 1, close)
        this.i = close + 1
      } else return v
    }
  }

  args(from: number, to: number): { pos: V[]; kw: Map<string, V> } {
    const pos: V[] = []
    const kw = new Map<string, V>()
    for (let i = from; i < to; ) {
      const comma = find(this.t, i, to, COMMA)
      const end = comma === -1 ? to : comma
      if (end > i) {
        const named = this.t[i]!.k === 'name' && isWord(this.t[i + 1], '=')
        const star = isWord(this.t[i], '*')
        const v = this.element(named ? i + 2 : star ? i + 1 : i, end)
        if (named) kw.set(this.t[i]!.v, v)
        else if (star) pos.push(...(v.items ?? [UNKNOWN]))
        else if (isWord(this.t[i], '**')) for (const [k, x] of v.dict ?? []) for (const name of k.s ?? []) kw.set(name, x)
        else pos.push(v)
      }
      i = end + 1
    }
    return { pos, kw }
  }

  // One expression, or `x for y in ys if z`.
  element(from: number, to: number): V {
    const loop = find(this.t, from, to, FOR)
    if (loop === -1) return new Reader(this.t, this.sc, this.c, from, to).expr()
    return many(this.looped(loop, to, sc => new Reader(this.t, sc, this.c, from, loop).expr()))
  }

  looped(loop: number, to: number, body: (sc: Scope) => V): V {
    const r = new Reader(this.t, new Scope(this.sc), this.c, loop, to)
    while (r.eat('for') || (r.eat('async') && r.eat('for'))) {
      const target = r.i
      while (r.i < to && !r.is('in')) r.i++
      const targets = this.t.slice(target, r.i)
      r.i++
      bind(targets, elementOf(r.logic()), r.sc, this.c)
      while (r.eat('if')) r.logic()
    }
    return body(r.sc)
  }

  index(v: V, from: number, to: number): V {
    const slice = find(this.t, from, to, COLON) !== -1
    if (v.ref === 'os.environ') return this.c.fromEnv(this.element(from, to)) ?? UNKNOWN
    if (slice) {
      if (v.items !== undefined) {
        const m = /^(-?\d*):(-?\d*)$/.exec(this.t.slice(from, to).map(t => t.v).join(''))
        return v.many || m === null ? { ...v, many: true } : { items: v.items.slice(Number(m[1]), m[2] === '' ? undefined : Number(m[2])) }
      }
      const cut = to - from === 3 && isWord(this.t[from], ':') && isWord(this.t[from + 1], '-') ? Number(this.t[from + 2]!.v) : Number.NaN
      return Number.isNaN(cut) ? UNKNOWN : each(v, s => (s.slice(-cut).includes(ANY) ? ANY : s.slice(0, -cut)))
    }
    const k = this.element(from, to)
    if (v.dict !== undefined) {
      const hit = v.dict.filter(([key]) => k.s === undefined || key.s === undefined || key.s.some(s => k.s!.includes(s)))
      return hit.length === 0 ? UNKNOWN : hit.map(([, x]) => x).reduce(either)
    }
    if (v.items === undefined) return UNKNOWN
    if (k.num === undefined || v.many) return elementOf(v)
    // Past the end the program would stop, so nothing comes of it.
    return v.items[k.num < 0 ? v.items.length + k.num : k.num] ?? NONE
  }

  attr(v: V, name: string): V {
    if (v.ref !== undefined) {
      const ref = canonical(`${v.ref}.${name}`)
      if (ref === 'sys.argv') return { items: this.c.start.argv.map(s => ({ s })) }
      if (ref === 'os.sep') return text('/')
      if (ref === 'os.devnull') return text('/dev/null')
      if (ref === 'os.pardir') return text('..')
      if (ref === 'sys.executable') return text('python3')
      return { ref }
    }
    if (v.file !== undefined && name === 'name') return v.file
    if (v.s !== undefined) {
      if (name === 'parent') return { ...each(v, parentOf), path: true }
      if (name === 'name') return { s: uniq(v.s.map(nameOf)) }
      if (name === 'stem') return { s: uniq(v.s.map(s => nameOf(s).replace(/(?!^)\.[^.]*$/, ''))) }
      if (name === 'suffix') return { s: uniq(v.s.map(s => /\.[^./]*$/.exec(s)?.[0] ?? (s.endsWith(ANY) ? ANY : ''))) }
      if (name === 'path') return v
      if (name === 'parents') {
        const up: V[] = []
        for (let p = each(v, parentOf); up.length < 12; p = each(p, parentOf)) up.push({ ...p, path: true })
        return { items: up }
      }
    }
    const free = v.s === undefined && v.items === undefined && v.dict === undefined
    if (free && this.c.props.has(name) && this.c.methods.has(name)) return this.c.user(this.c.methods.get(name)!, [UNKNOWN], new Map())
    const kept = free ? this.c.attrs.get(name) : undefined
    return { ...kept, on: v, name }
  }

  atom(): V {
    const t = this.t[this.i]
    if (t === undefined || this.i >= this.end) return UNKNOWN
    if (t.k === 'str') {
      const parts: Values[] = []
      while (this.i < this.end && this.t[this.i]!.k === 'str') {
        const s = this.t[this.i++]!
        if (s.parts === undefined) parts.push([s.v])
        else for (const p of s.parts) parts.push(typeof p === 'string' ? [p] : textsOf(new Reader(p, this.sc, this.c).expr()))
      }
      return { s: uniq(product(parts)) }
    }
    this.i++
    if (t.k === 'num') return { num: Number(t.v) }
    if (t.k === 'name') {
      if (t.v === 'None') return NONE
      if (t.v === 'True' || t.v === 'False') return { num: 1 }
      if (t.v === '__file__') return text(this.c.start.file ?? ANY)
      return this.sc.get(t.v) ?? { ref: canonical(t.v) }
    }
    if (!OPENS.has(t.v)) return UNKNOWN
    const close = Math.min(closingOf(this.t, this.i - 1), this.end)
    const from = this.i
    this.i = close + 1
    if (t.v === '{') return this.braces(from, close)
    if (find(this.t, from, close, FOR) !== -1) return this.element(from, close)
    if (t.v === '(') {
      if (from === close) return { items: [] }
      return new Reader(this.t, this.sc, this.c, from, close).list()
    }
    return { items: this.args(from, close).pos }
  }

  braces(from: number, to: number): V {
    const loop = find(this.t, from, to, FOR)
    const pair = (a: number, z: number, sc: Scope): [V, V] => {
      const colon = find(this.t, a, z, COLON)
      return [new Reader(this.t, sc, this.c, a, colon === -1 ? z : colon).expr(), colon === -1 ? UNKNOWN : new Reader(this.t, sc, this.c, colon + 1, z).expr()]
    }
    if (find(this.t, from, loop === -1 ? to : loop, COLON) === -1) return from === to ? { dict: [] } : loop === -1 ? { items: this.args(from, to).pos } : this.element(from, to)
    const dict: [V, V][] = []
    if (loop !== -1) {
      this.looped(loop, to, sc => {
        dict.push(pair(from, loop, sc))
        return UNKNOWN
      })
      return { dict }
    }
    for (let i = from; i < to; ) {
      const comma = find(this.t, i, to, COMMA)
      const end = comma === -1 ? to : comma
      if (end > i && isWord(this.t[i], '**')) dict.push(...(this.element(i + 1, end).dict ?? []))
      else if (end > i) dict.push(pair(i, end, this.sc))
      i = end + 1
    }
    return { dict }
  }
}

function bind(targets: readonly Tok[], v: V, sc: Scope, c: Ctx): void {
  let toks = targets
  while (toks.length > 1 && toks[0]!.k === 'op' && (toks[0]!.v === '(' || toks[0]!.v === '[') && closingOf(toks, 0) === toks.length - 1) toks = toks.slice(1, -1)
  if (find(toks, 0, toks.length, COMMA) !== -1) {
    let n = 0
    for (let i = 0; i < toks.length; ) {
      const comma = find(toks, i, toks.length, COMMA)
      const end = comma === -1 ? toks.length : comma
      if (end > i) bind(toks.slice(i, end), v.items === undefined ? UNKNOWN : v.many || isWord(toks[i], '*') ? elementOf(v) : (v.items[n] ?? UNKNOWN), sc, c)
      n++
      i = end + 1
    }
    return
  }
  const last = toks[toks.length - 1]
  if (last?.k !== 'name') {
    // `d[k] = v`
    const open = toks.findIndex(t => t.k === 'op' && t.v === '[')
    if (toks[0]?.v === 'os' && toks[2]?.v === 'environ' && open === 3) {
      for (const k of new Reader(toks, sc, c, 4, toks.length - 1).expr().s ?? []) c.env.set(k, v)
    }
    const d = open === 1 ? sc.get(toks[0]!.v)?.dict : undefined
    if (d !== undefined) d.push([new Reader(toks, sc, c, 2, toks.length - 1).expr(), v])
    return
  }
  if (toks.length === 1) sc.set(last.v, v)
  else if (isWord(toks[toks.length - 2], '.')) c.keep(last.v, v)
}

function paramsOf(toks: readonly Tok[]): Fn['params'] {
  const out: Fn['params'] = []
  for (let i = 0; i < toks.length; ) {
    const comma = find(toks, i, toks.length, COMMA)
    const end = comma === -1 ? toks.length : comma
    const star = isWord(toks[i], '*')
    const rest = isWord(toks[i], '**')
    const name = toks[star || rest ? i + 1 : i]
    const eq = find(toks, i, end, ASSIGN)
    if (name?.k === 'name' && end > i) out.push({ name: name.v, star, rest, ...(eq === -1 ? {} : { dflt: toks.slice(eq + 1, end) as Tok[] }) })
    i = end + 1
  }
  return out
}

// ---- statements

class Runner {
  constructor(readonly c: Ctx, readonly sc: Scope) {}

  value(toks: readonly Tok[], from = 0, to = toks.length): V {
    return to <= from ? UNKNOWN : new Reader(toks, this.sc, this.c, from, to).list()
  }

  // The statements of a node's block: what stands after its colon, then the lines below it.
  under(n: Node, colon: number): Node[] {
    return colon !== -1 && colon < n.toks.length - 1 ? [{ toks: n.toks.slice(colon + 1), body: [] }, ...n.body] : n.body
  }

  // Runs the statements; gives what they may return.
  block(nodes: readonly Node[]): V | undefined {
    let back: V | undefined
    const gives = (v: V | undefined) => {
      if (v !== undefined) back = back === undefined ? v : either(back, v)
    }
    let marks: string[] = []
    for (let i = 0; i < nodes.length; i++) {
      let n = nodes[i]!
      if (isWord(n.toks[0], '@')) {
        marks.push(n.toks.map(t => t.v).join(''))
        continue
      }
      if (isWord(n.toks[0], 'async')) n = { toks: n.toks.slice(1), body: n.body }
      const head = n.toks[0]!.k === 'name' ? n.toks[0]!.v : ''
      const colon = BLOCKS.has(head) ? find(n.toks, 1, n.toks.length, COLON) : -1
      if (head === 'def') this.define(n)
      else if (head === 'class') this.classOf(n, marks)
      else if (head === 'if' || head === 'try' || head === 'match') {
        const ways: Node[] = head === 'match' ? n.body : [n]
        while (head !== 'match' && /^(?:elif|else|except)$/.test(nodes[i + 1]?.toks[0]?.v ?? '')) ways.push(nodes[++i]!)
        const all = head === 'try' || ways.some(w => isWord(w.toks[0], 'else'))
        this.sc.ways(
          ways.map(w => () => {
            const at = find(w.toks, 1, w.toks.length, COLON)
            if ((isWord(w.toks[0], 'if') || isWord(w.toks[0], 'elif')) && this.value(w.toks, 1, at === -1 ? w.toks.length : at).num === 0) return
            gives(this.block(this.under(w, at)))
          }),
          all,
          this.c,
        )
      } else if (head === 'global' || head === 'nonlocal') for (const t of n.toks.slice(1)) {
        if (t.k === 'name') this.sc.link(t.v, head === 'global')
      }
      else if (head === 'for') {
        const at = n.toks.findIndex(t => isWord(t, 'in'))
        const over = new Reader(n.toks, this.sc, this.c, at + 1, colon === -1 ? n.toks.length : colon).list()
        bind(n.toks.slice(1, at), elementOf(over), this.sc, this.c)
        gives(this.block(this.under(n, colon)))
      } else if (head === 'with') {
        let to = colon === -1 ? n.toks.length : colon
        let from = 1
        if (isWord(n.toks[1], '(') && closingOf(n.toks, 1) === to - 1) [from, to] = [2, to - 1]
        const outside = this.c.dirs
        while (from < to) {
          const r = new Reader(n.toks, this.sc, this.c, from, to)
          this.c.yielded = undefined
          const got = r.expr()
          const v = this.c.yielded === undefined ? got : elementOf(got)
          this.c.dirs = this.c.yielded ?? this.c.dirs
          if (r.eat('as')) {
            const end = find(n.toks, r.i, to, COMMA)
            // `with TemporaryDirectory() as d` gives the folder's name.
            bind(n.toks.slice(r.i, end === -1 ? to : end), n.toks.slice(from, r.i).some(t => isWord(t, 'TemporaryDirectory')) ? (v.file ?? v) : v, this.sc, this.c)
            r.i = end === -1 ? to : end
          }
          from = Math.max(r.i, from) + 1
        }
        const inside = this.c.dirs
        gives(this.block(this.under(n, colon)))
        if (inside !== outside) this.c.dirs = outside
      } else if (head !== '' && BLOCKS.has(head) && colon !== -1) {
        this.value(n.toks, 1, colon)
        gives(this.block(this.under(n, colon)))
      } else if (head === 'return' || head === 'yield') {
        if (head === 'yield') this.c.yielded = this.c.dirs
        gives(n.toks.length > 1 ? this.value(n.toks, 1) : NONE)
      } else if (head === 'import' || head === 'from') this.imports(n.toks)
      else if (!/^(?:raise|assert|del|pass|break|continue)$/.test(head)) this.simple(n.toks)
      marks = []
    }
    return back
  }

  // A function's name and what a call of it reads.
  functionOf(n: Node): { name: string; fn: Fn } | undefined {
    const at = n.toks.findIndex(t => isWord(t, 'def')) + 1
    const name = n.toks[at]?.v
    if (name === undefined) return undefined
    const close = closingOf(n.toks, at + 1)
    const colon = find(n.toks, close, n.toks.length, COLON)
    const gives = (b: readonly Node[]): boolean => b.some(x => x.toks.some(t => isWord(t, 'yield')) || (!isWord(x.toks[0], 'def') && gives(x.body)))
    const body = this.under(n, colon)
    return { name, fn: { params: paramsOf(n.toks.slice(at + 2, close)), body, scope: this.sc, busy: 0, gives: gives(body), called: false } }
  }

  define(n: Node): void {
    const got = this.functionOf(n)
    if (got !== undefined) this.sc.set(got.name, { fn: got.fn })
  }

  classOf(n: Node, marks: readonly string[]): void {
    const cls: Cls = { fields: [] }
    let mark = ''
    for (const m of n.body) {
      if (isWord(m.toks[0], '@')) {
        mark = m.toks.map(t => t.v).join('')
        continue
      }
      if (isWord(m.toks[0], 'def') || isWord(m.toks[1], 'def')) {
        const got = this.functionOf(m)
        if (got?.name === '__init__') cls.init = got.fn
        else if (got !== undefined) this.c.methods.set(got.name, got.fn)
        if (got !== undefined && /property$/.test(mark)) this.c.props.add(got.name)
      } else if (m.toks[0]?.k === 'name' && m.toks.length > 2 && (isWord(m.toks[1], ':') || isWord(m.toks[1], '='))) {
        if (isWord(m.toks[1], ':')) cls.fields.push(m.toks[0].v)
        const eq = find(m.toks, 1, m.toks.length, ASSIGN)
        if (eq !== -1) this.c.keep(m.toks[0].v, this.value(m.toks, eq + 1))
      }
      mark = ''
    }
    if (marks.length === 0 && !n.toks.some(t => isWord(t, 'NamedTuple'))) cls.fields = []
    if (n.toks[1] !== undefined) this.sc.set(n.toks[1].v, { cls })
  }

  imports(toks: readonly Tok[]): void {
    const words = toks.filter(t => !isWord(t, '(') && !isWord(t, ')'))
    const from = isWord(words[0], 'from')
    const at = from ? words.findIndex(t => isWord(t, 'import')) : 0
    const mod = from ? words.slice(1, at).map(t => t.v).join('') : ''
    for (let i = at + 1; i < words.length; i++) {
      let name = ''
      while (i < words.length && !isWord(words[i], ',') && !isWord(words[i], 'as')) name += words[i++]!.v
      const ref = canonical(from ? `${mod}.${name}` : name)
      if (isWord(words[i], 'as')) {
        const as = words[i + 1]?.v
        i += 2
        if (as !== undefined) this.sc.set(as, { ref })
      } else if (from) this.sc.set(name, { ref })
    }
  }

  simple(toks: readonly Tok[]): void {
    const eqs: number[] = []
    for (let at = find(toks, 0, toks.length, ASSIGN); at !== -1; at = find(toks, at + 1, toks.length, ASSIGN)) eqs.push(at)
    if (eqs.length === 0) {
      const add = toks.length > 2 && toks[0]!.k === 'name' && (isWord(toks[1], '+=') || isWord(toks[1], '/='))
      const v = this.value(toks, add ? 2 : 0)
      if (!add) return
      const had = this.sc.get(toks[0]!.v) ?? UNKNOWN
      this.sc.set(toks[0]!.v, isWord(toks[1], '/=') ? slash(had, v) : had.items !== undefined && v.items !== undefined ? { items: [...had.items, ...v.items], many: true } : had.s === undefined ? UNKNOWN : { s: product([had.s, textsOf(v)]) })
      return
    }
    const v = this.value(toks, eqs[eqs.length - 1]! + 1)
    let from = 0
    for (const at of eqs) {
      const typed = find(toks, from, at, COLON)
      bind(toks.slice(from, typed === -1 ? at : typed), v, this.sc, this.c)
      from = at + 1
    }
  }
}

const LOOKS_WRITING = /['"][wax]b?\+?['"]|\bwrite(?:_text|_bytes)?\s*\(|\b(?:remove|unlink|rmtree|rename|replace|copy\w*|move)\s*\(/

// Tells `does` each file the program writes and each command it runs. A program too long or too
// odd to follow counts as one write to a place it does not say.
export function readProgram(code: string, start: ProgramStart, does: ProgramDoes): void {
  const c = new Ctx(start, does)
  try {
    const top = new Runner(c, new Scope())
    top.block(treeOf(linesOf(code)))
    // Methods nothing here calls are called by whoever the class was made for.
    for (const fn of c.methods.values()) if (!fn.called) c.user(fn, [], new Map())
  } catch (e) {
    if (!(e instanceof RangeError)) throw e
    if (LOOKS_WRITING.test(code)) does.write(ANY, start.dirs)
  }
}
