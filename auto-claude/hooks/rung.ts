import { hasReading, quoted } from './ambition'

type Word = { text: string, heredoc?: string }

const STOP = new Set(['&&', '||', ';', '|', '\n'])

function heredocBody(source: string, from: number, delim: string): { body: string, end: number } | undefined {
  const start = source.indexOf('\n', from)
  if (start < 0) return undefined
  const lines = source.slice(start + 1).split('\n')
  let offset = start + 1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trim() === delim) return { body: lines.slice(0, i).join('\n'), end: offset + lines[i]!.length }
    offset += lines[i]!.length + 1
  }
  return undefined
}

function doubleQuoted(source: string, i: number): { text: string, end: number } {
  let text = ''
  while (i < source.length && source[i] !== '"') {
    const c = source[i]!
    if (c === '\\' && '"\\$`\n'.includes(source[i + 1] ?? '')) { text += source[i + 1] === '\n' ? '' : source[i + 1]; i += 2; continue }
    if (c === '`') { const close = source.indexOf('`', i + 1); i = close < 0 ? source.length : close + 1; continue }
    if (c === '$' && source[i + 1] === '(') {
      const doc = /^\$\(\s*cat\s*<<-?\s*(['"]?)(\w+)\1/.exec(source.slice(i))
      const body = doc ? heredocBody(source, i, doc[2]!) : undefined
      let depth = 0
      let j = body ? body.end : i + 1
      for (; j < source.length; j++) {
        if (source[j] === '(') depth++
        else if (source[j] === ')' && --depth <= 0) break
      }
      if (body) text += doc![1] ? body.body : body.body.replace(/`[^`]*`/g, '')
      i = j + 1
      continue
    }
    text += c
    i++
  }
  return { text, end: i + 1 }
}

function words(source: string, i: number): Word[] {
  const out: Word[] = []
  let pending: { index: number, delim: string, quoted: boolean } | undefined
  while (i < source.length) {
    const c = source[i]!
    if (c === ' ' || c === '\t') { i++; continue }
    const op = ['&&', '||'].find(o => source.startsWith(o, i)) ?? (STOP.has(c) ? c : undefined)
    if (op === '\n' && pending) {
      const body = heredocBody(source, i - 1 >= 0 ? i - 1 : 0, pending.delim)
      if (body) {
        out[pending.index]!.heredoc = pending.quoted ? body.body : body.body.replace(/`[^`]*`/g, '')
        i = body.end
      }
      pending = undefined
      continue
    }
    if (op) break
    const doc = /^<<-?\s*(['"]?)(\w+)\1/.exec(source.slice(i))
    if (doc) { out.push({ text: '<<' }); pending = { index: out.length - 1, delim: doc[2]!, quoted: doc[1] !== '' }; i += doc[0].length; continue }
    let text = ''
    while (i < source.length && !' \t\n;&|'.includes(source[i]!)) {
      const ch = source[i]!
      if (ch === "'") { const close = source.indexOf("'", i + 1); text += source.slice(i + 1, close < 0 ? source.length : close); i = close < 0 ? source.length : close + 1 }
      else if (ch === '"') { const q = doubleQuoted(source, i + 1); text += q.text; i = q.end }
      else if (ch === '\\') { text += source[i + 1] ?? ''; i += 2 }
      else { text += ch; i++ }
    }
    out.push({ text })
  }
  return out
}

export function commitMessages(command: string, files: ReadonlyMap<string, string> = new Map()): string[] {
  const messages: string[] = []
  for (const m of command.matchAll(/\bgit\b(?:[^\n;&|]*?)\scommit\b/g)) {
    const args = words(command, m.index! + m[0].length)
    const paragraphs: string[] = []
    for (let k = 0; k < args.length; k++) {
      const a = args[k]!.text
      if (/^-[a-zA-Z]*m$/.test(a) || a === '--message') paragraphs.push(args[++k]?.text ?? '')
      else if (/^--message=/.test(a)) paragraphs.push(a.slice('--message='.length))
      else if (/^-[a-zA-Z]*m./.test(a) && !a.startsWith('--')) paragraphs.push(a.slice(a.indexOf('m') + 1))
      else if (a === '-F' || a === '--file') {
        const path = args[++k]?.text ?? ''
        const doc = args.slice(k + 1).find(w => w.heredoc !== undefined)
        const found = path === '-' ? doc?.heredoc : [...files].find(([p]) => p === path || p.endsWith(`/${path.replace(/^\.\//, '')}`))?.[1]
        if (found !== undefined) paragraphs.push(found)
      }
    }
    if (paragraphs.length > 0) messages.push(paragraphs.join('\n\n'))
  }
  return messages
}

export function nextRung(message: string): string | undefined {
  const m = /^Next rung:[ \t]*([\s\S]*?)(?:\n[ \t]*\n|$(?![\s\S]))/m.exec(message)
  return m ? m[1]!.replace(/\s+/g, ' ').trim() : undefined
}

export const measuredRung = (rung: string): boolean => quoted(rung).length > 0 && hasReading(rung)

type Block = { type?: string, id?: string, tool_use_id?: string, is_error?: boolean, name?: string, input?: Record<string, unknown> }

export function trialRung(raw: string): { rung?: string, measured: boolean } {
  const stream = raw.split('--- stdout ---')[1]?.split('\n--- stderr ---')[0] ?? raw
  const uses: Block[] = []
  const failed = new Set<string>()
  for (const line of stream.split('\n')) {
    if (!line.startsWith('{')) continue
    let event: { message?: { content?: unknown } }
    try { event = JSON.parse(line) } catch { continue }
    const content = event.message?.content
    if (!Array.isArray(content)) continue
    for (const b of content as Block[]) {
      if (b.type === 'tool_use') uses.push(b)
      else if (b.type === 'tool_result' && b.is_error && b.tool_use_id) failed.add(b.tool_use_id)
    }
  }
  const files = new Map<string, string>()
  let rung: string | undefined
  for (const u of uses) {
    if (failed.has(u.id ?? '')) continue
    const input = u.input ?? {}
    if (u.name === 'Write' && typeof input.file_path === 'string' && typeof input.content === 'string') files.set(input.file_path, input.content)
    if (u.name !== 'Bash' || typeof input.command !== 'string') continue
    for (const w of input.command.matchAll(/\bcat\s*>\s*(\S+)\s*<<-?\s*(['"]?)(\w+)\2/g)) {
      const body = heredocBody(input.command, w.index! + w[0].length, w[3]!)
      if (body) files.set(w[1]!, w[2] ? body.body : body.body.replace(/`[^`]*`/g, ''))
    }
    for (const message of commitMessages(input.command, files)) rung = nextRung(message) ?? rung
  }
  return { rung, measured: rung !== undefined && measuredRung(rung) }
}
