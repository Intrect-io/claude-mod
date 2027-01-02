// The loop's work queue: a Markdown checklist a person writes, one goal per
// line. auto-claude's loop reads and marks it; its driver writes it and reads
// it, so both must parse it the same way. `[ ]` pending, `[x]` done, `[!]` blocked; the loop appends its note as
// a trailing HTML comment so the line stays readable.
//
//   - [ ] fix add() :: check: pytest -q tests/test_counter.py
//   - [x] fix add() :: check: pytest -q <!-- done 2026-10-24T13:10Z goal/01-fix-add, 4 checks -->
//   - [ ] make CI green on PR #4 :: check: gh pr checks 4 :: base: goal/03-x   (worktree starts from that ref)
//   - [ ] the parser fix lands :: check: pytest -q :: pr: 116   (an open PR adopted as it is: nothing is built)
//
// A line that waits on something with its own clock (a training run, a cache
// build, a file another milestone lands) names it as shell commands after its
// check, in this order, each optional, `base` always last:
//
//   - [ ] record the M21 cache :: check: pytest -q :: after: grep -q DONE ~/data/cache.log :: alive: tmux has-session -t cache :: progress: tail -1 ~/data/cache.log :: every: 1h :: within: 12h
//
// `after` must exit 0 before the line starts; the driver polls it. `alive`
// failing says the awaited job died; `within` is how long the wait may take
// before the model is asked to look (`90m`, `12h`, `2d`). `progress` prints
// how far the job is (its last line is reported every `every`, 1h by
// default); exit 2 from it asks the model to look. The three commands may come
// in any order, as may `every` and `within`.
//
// People, editors and models write checklists in more ways than that. Any line
// end, bullet (`-`, `*`, `+`, `•`, a dash, `1.`, `1)`) and amount or kind of
// space is read as the line above would be. A line that looks like a milestone
// and still cannot be read is named by unreadableLines, never passed over.

export type QueueMark = ' ' | 'x' | '!'

export type QueueItem = {
  line: number
  mark: QueueMark
  condition: string
  check?: string
  // The ref the goal's worktree starts from, over .claude/goal-loop.base.
  base?: string
  // A wait: the line starts only once `after` exits 0.
  after?: string
  alive?: string
  withinMs?: number
  // Reported while the line waits: how far the job is, every `everyMs`.
  progress?: string
  everyMs?: number
  // An open PR of the repository adopted as this line's work (` :: pr: 116`):
  // the driver ships that PR instead of building a worktree (1.25.0).
  pr?: number
  note?: string
}

const SPACE = '[\\s\\u200b\\u2060]'
const BULLET = `(?:[-*+•‣◦·–—]|\\d{1,9}[.)])`
const ITEM = new RegExp(`^(${SPACE}*${BULLET}${SPACE}*)\\[${SPACE}*([xX!]?)${SPACE}*\\](?!\\()([\\s\\S]*)$`)
const EDGES = new RegExp(`^${SPACE}+|${SPACE}+$`, 'g')
const NOTE = /\s*<!--([\s\S]*?)-->\s*$/
const LINE_END = /\r\n|[\n\r\u2028\u2029]/
// What opens a field: `::` with a space on one side of it at least.
const OPENS = '(?:\\s+::\\s*|::\\s+)'
const ENDS = `(?=${OPENS}[a-z]+:|\\s*$)`
const CHECK = new RegExp(`${OPENS}check:`, 'i')
const BASE = new RegExp(`${OPENS}base:\\s*(\\S+)\\s*$`, 'i')
// `:: within:` and `:: every:` take one duration each, wherever they stand.
const DURATION_FIELD = new RegExp(`${OPENS}(within|every):\\s*(\\S+)${ENDS}`, 'gi')
// `:: pr:` takes one PR number, wherever it stands among the fields.
const PR_FIELD = new RegExp(`${OPENS}pr:\\s*#?(\\d+)${ENDS}`, 'i')
const COMMAND_FIELD = new RegExp(`${OPENS}(after|alive|progress):`, 'gi')

const trim = (text: string): string => text.replace(EDGES, '')

// The lines of a queue and what ends each one; joined again they are the text, byte for byte.
function splitLines(text: string): { lines: string[]; ends: string[] } {
  const parts = text.split(new RegExp(`(${LINE_END.source})`))
  return { lines: parts.filter((_, i) => i % 2 === 0), ends: parts.filter((_, i) => i % 2 === 1) }
}

export const queueLines = (text: string): string[] => splitLines(text).lines

// One line replaced, by its QueueItem.line; every other byte stays.
export function replaceLine(text: string, line: number, change: (raw: string) => string): string {
  const { lines, ends } = splitLines(text)
  return lines.map((raw, i) => `${i === line ? change(raw) : raw}${ends[i] ?? ''}`).join('')
}

// A milestone line in front of and behind the text it holds: `- [ ] ` and the rest.
export function splitItem(raw: string): { head: string; rest: string } | undefined {
  const m = raw.match(ITEM)
  if (m === null) return undefined
  const rest = m[3]!.replace(new RegExp(`^${SPACE}+`), '')
  return { head: raw.slice(0, raw.length - rest.length), rest }
}

// `90m`, `12h`, `2d`, `1.5h` in milliseconds; undefined for anything else.
export function parseDuration(text: string): number | undefined {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s*([mhd])$/)
  if (m === null) return undefined
  const unit = m[2] === 'm' ? 60_000 : m[2] === 'h' ? 3_600_000 : 86_400_000
  const ms = Number(m[1]) * unit
  return ms > 0 ? ms : undefined
}

type Command = 'after' | 'alive' | 'progress'

// Takes the wait's commands (` :: after:`, ` :: alive:`, ` :: progress:`) off
// the end of a line body, in whatever order they were written.
function takeCommands(body: string): { body: string; values: Partial<Record<Command, string>> } {
  const last = new Map([...body.matchAll(COMMAND_FIELD)].map(m => [m[1]!.toLowerCase() as Command, { from: m.index, to: m.index + m[0].length }]))
  const found = [...last].sort((a, b) => a[1].from - b[1].from)
  if (found.length === 0) return { body, values: {} }
  const values: Partial<Record<Command, string>> = {}
  found.forEach(([name, at], i) => {
    const value = trim(body.slice(at.to, found[i + 1]?.[1].from ?? body.length))
    if (value !== '') values[name] = value
  })
  return { body: body.slice(0, found[0]![1].from), values }
}

export function parseQueue(text: string): QueueItem[] {
  const items: QueueItem[] = []
  queueLines(text).forEach((raw, line) => {
    const match = raw.match(ITEM)
    if (match === null) return
    const mark = (match[2]!.toLowerCase() || ' ') as QueueMark
    let body = match[3]!
    let note: string | undefined
    const noteMatch = body.match(NOTE)
    if (noteMatch !== null) {
      note = (noteMatch[1] ?? '').trim()
      body = body.slice(0, noteMatch.index)
    }
    let pr: number | undefined
    body = body.replace(PR_FIELD, (_, n: string) => {
      pr = Number(n)
      return ''
    })
    let base: string | undefined
    const baseMatch = body.match(BASE)
    if (baseMatch !== null) {
      base = baseMatch[1]
      body = body.slice(0, baseMatch.index)
    }
    let withinMs: number | undefined
    let everyMs: number | undefined
    body = body.replace(DURATION_FIELD, (_, name: string, value: string) => {
      if (name.toLowerCase() === 'within') withinMs = parseDuration(value)
      else everyMs = parseDuration(value)
      return ''
    })
    const commands = takeCommands(body)
    body = commands.body
    const { after, alive, progress } = commands.values
    const field = body.match(CHECK)
    const condition = trim(field === null ? body : body.slice(0, field.index))
    const check = field === null ? undefined : trim(body.slice(field.index! + field[0].length)) || undefined
    if (condition === '') return
    items.push({
      line,
      mark,
      condition,
      check,
      ...(after !== undefined ? { after } : {}),
      ...(alive !== undefined ? { alive } : {}),
      ...(withinMs !== undefined ? { withinMs } : {}),
      ...(progress !== undefined ? { progress } : {}),
      ...(everyMs !== undefined ? { everyMs } : {}),
      ...(base !== undefined ? { base } : {}),
      ...(pr !== undefined && pr > 0 ? { pr } : {}),
      note,
    })
  })

  return items
}

const BOXES = /[\[［][^\]］]{0,4}[\]］]|[☐□☑]/g
const ODD_BOX = new RegExp(`^${SPACE}*${BULLET}${SPACE}*(?:[\\[［]${SPACE}*[^\\p{L}\\p{N}\\]］]{0,3}${SPACE}*[\\]］](?!\\()|[☐□])${SPACE}*[^\\s]`, 'u')
const BARE_BOX = new RegExp(`^${SPACE}*(?:[\\[［]${SPACE}*[\\]］]|[☐□])${SPACE}*[^\\s(:]`)
const LONE_FIELD = new RegExp(`^${SPACE}*::\\s*(?:check|base|pr|after|alive|progress|within|every):`, 'i')
const HAS_FIELD = new RegExp(`${OPENS}(?:check|base|pr|after|alive|progress|within|every):(?!\\s*<)`, 'i')
const ENDS_OPEN = /(?:::|&&|\|\|?|\\|::\s*[a-z]+:)$/i
const LISTED = new RegExp(`^${SPACE}*(?:${BULLET}|[\\[［☐□])`)
const HAS_CHECK = new RegExp(`${CHECK.source}\\s*[^\\s<]`, 'i')

const quoteLeftOpen = (command: string): boolean => /["']/.test(command.replace(/\\.|"(?:\\.|[^"\\])*"|'[^']*'/g, ''))

// A pending line that stops in the middle: of a field, of a command, or before its check.
function cutShort(item: QueueItem, raw: string): boolean {
  return ENDS_OPEN.test(trim(raw)) || [item.check, item.after, item.alive, item.progress].some(c => c !== undefined && quoteLeftOpen(c))
}

// The lines someone meant as a milestone and parseQueue cannot read: a box with another mark in it, a box
// without a bullet, a list line with a check but no box or no end state, a field wrapped onto a line of its
// own. Comments, code spans and prose are text.
export function unreadableLines(text: string): string[] {
  const read = new Map(parseQueue(text).map(item => [item.line, item]))
  const shown = text.replace(/<!--[\s\S]*?-->/g, c => c.replace(/[^\n\r\u2028\u2029]/g, ' '))
  const raw = queueLines(text)
  return queueLines(shown).flatMap((line, i) => {
    if (read.has(i)) return []
    const above = read.get(i - 1)
    const plain = line.replace(/`[^`]*`/g, '`')
    const wrapped = above?.mark === ' ' && trim(line) !== '' && (cutShort(above, raw[i - 1]!) || HAS_FIELD.test(plain))
    const checked = LISTED.test(line) && HAS_CHECK.test(plain)
    return wrapped || checked || LONE_FIELD.test(line) || ODD_BOX.test(line) || (BARE_BOX.test(line) && line.match(BOXES)?.length === 1) ? [trim(raw[i]!)] : []
  })
}

// The next line to build. A line built on another branch (`:: base:`, a
// driver's fix goal) goes first: it repairs work already shipped, which later
// lines may build on. `ready` says whether a waiting line's `after` passed;
// by default a waiting line is never ready, so a caller that does not poll
// waits never starts one early.
export function nextPending(items: readonly QueueItem[], ready: (item: QueueItem) => boolean = item => item.after === undefined): QueueItem | undefined {
  const open = items.filter(item => item.mark === ' ' && ready(item))
  return open.find(item => item.base !== undefined) ?? open[0]
}

// Pending lines still waiting on their `after`.
export function waitingItems(items: readonly QueueItem[], ready: (item: QueueItem) => boolean): QueueItem[] {
  return items.filter(item => item.mark === ' ' && item.after !== undefined && !ready(item))
}

// Marks the first pending line whose condition matches, so a person editing
// the file meanwhile does not shift the loop onto the wrong line.
export function markItem(text: string, condition: string, mark: 'x' | '!', note: string): string {
  const target = parseQueue(text).find(item => item.mark === ' ' && item.condition === condition)
  if (target === undefined) return text
  return replaceLine(text, target.line, raw => `${raw.replace(NOTE, '').replace(/\[[^\]]*\]/, `[${mark}]`)} <!-- ${cleanNote(note)} -->`)
}

export type Wait = { after: string; alive?: string; within?: string; progress?: string; every?: string }

// Puts a pending line back to wait: it keeps its condition and check, waits on
// `after`, and starts again from `base` (the branch it was built on so far).
export function requeueItem(text: string, condition: string, wait: Wait, base: string | undefined, note: string): string {
  const target = parseQueue(text).find(item => item.mark === ' ' && item.condition === condition)
  if (target === undefined) return text
  const fields = [
    target.check !== undefined ? ` :: check: ${target.check}` : '',
    ` :: after: ${oneLine(wait.after)}`,
    wait.alive !== undefined && wait.alive.trim() !== '' ? ` :: alive: ${oneLine(wait.alive)}` : '',
    wait.progress !== undefined && wait.progress.trim() !== '' ? ` :: progress: ${oneLine(wait.progress)}` : '',
    wait.every !== undefined && wait.every.trim() !== '' ? ` :: every: ${wait.every.trim()}` : '',
    wait.within !== undefined && wait.within.trim() !== '' ? ` :: within: ${wait.within.trim()}` : '',
    base !== undefined ? ` :: base: ${base}` : '',
  ].join('')
  return replaceLine(text, target.line, raw => `${splitItem(raw)!.head}${target.condition}${fields} <!-- ${cleanNote(note)} -->`)
}

export function summarize(items: readonly QueueItem[]): { done: number; blocked: number; pending: number; total: number } {
  const count = (mark: QueueMark) => items.filter(item => item.mark === mark).length

  return { done: count('x'), blocked: count('!'), pending: count(' '), total: items.length }
}

export function slugify(condition: string): string {
  const slug = condition
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30)
    .replace(/-+$/, '')

  return slug === '' ? 'goal' : slug
}

function cleanNote(note: string): string {
  return note.replace(/--!?>/g, '- ->').replace(/\n/g, ' ')
}

function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim()
}
