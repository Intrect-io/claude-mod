// The run as a graph (1.28.0): the milestones of goals.md as nodes in the order they start,
// each with where it stands now (waiting, building, in CI, merged, held, blocked), and the
// PRs the run adopted beside them. Pure: the queue, the ship items and the milestone being
// built go in, nodes and their text come out. The idea of a drawn run is oh-my-hermes' dag-ulw (MIT); the
// model is this repository's own.
import type { FinalState, GraphNode, NodeCost, NodeState, ShipItem } from '../types'
import type { QueueItem } from './queue'
import { shortCount, shortDuration } from './tokens'

export type { FinalState, GraphNode, NodeCost, NodeState } from '../types'

const FINAL_NODE: Record<FinalState, NodeState> = { pending: 'pending', running: 'building', passed: 'merged', failed: 'blocked' }

const FINAL_LABEL: Record<FinalState, string> = { pending: 'pending', running: 'running', passed: 'passed', failed: 'failed, runs again after the next round' }

export function finalStateOf(r: { phase: string; round: number; note?: string; finalCiSince?: number; buildOnly?: boolean }): FinalState | undefined {
  if (r.buildOnly === true) return undefined
  if (r.phase === 'final') return 'running'
  if (r.phase === 'standby') return 'passed'
  if (r.phase === 'done') return /final check passed/.test(r.note ?? '') ? 'passed' : 'pending'
  if (r.finalCiSince !== undefined || r.round > 1 || /final check still fails/.test(r.note ?? '')) return 'failed'
  return 'pending'
}

const SHIP_STATES: Record<ShipItem['state'], NodeState> = {
  stacked: 'push',
  push: 'push',
  ci: 'ci',
  fixing: 'fixing',
  merged: 'merged',
  held: 'held',
  'awaiting-human': 'awaiting-human',
}

const MARK: Record<NodeState, string> = {
  pending: '○',
  waiting: '◌',
  building: '◐',
  push: '◑',
  ci: '◑',
  fixing: '◑',
  merged: '●',
  held: '✕',
  'awaiting-human': '◈',
  blocked: '✕',
}

const LABEL: Record<NodeState, string> = {
  pending: 'pending',
  waiting: 'waiting',
  building: 'building',
  push: 'pushing',
  ci: 'in CI',
  fixing: 'fixing CI',
  merged: 'merged',
  held: 'held',
  'awaiting-human': 'waits for a person',
  blocked: 'blocked',
}

// `building`: the condition of the milestone the loop is building now.
// `isReady`: a line with `:: after:` counts as waiting until this says its wait is over.
// `run.final`: where the run's Final check stands; drawn as the last node when given.
export function buildGraph(
  items: readonly QueueItem[],
  ships: readonly ShipItem[],
  building: string | undefined,
  isReady: (item: QueueItem) => boolean = i => i.after === undefined,
  costs: Readonly<Record<string, NodeCost>> = {},
  run: { final?: FinalState } = {},
): GraphNode[] {
  const nodes: GraphNode[] = []
  for (const [i, item] of items.entries()) {
    if (item.pr !== undefined && item.mark === ' ') {
      const ship = ships.find(s => s.pr === item.pr)
      nodes.push({ id: i + 1, title: item.condition, state: ship === undefined ? 'pending' : SHIP_STATES[ship.state], pr: item.pr, adopted: true })
      continue
    }
    const ship = ships.find(s => s.goal === item.condition && s.adopted === undefined)
    let state: NodeState
    if (item.mark === '!') state = 'blocked'
    else if (ship !== undefined) state = SHIP_STATES[ship.state]
    else if (item.mark === 'x') state = 'merged'
    else if (item.condition === building) state = 'building'
    else if (!isReady(item)) state = 'waiting'
    else state = 'pending'
    nodes.push({
      id: i + 1,
      title: item.condition,
      state,
      ...(ship?.pr !== undefined ? { pr: ship.pr } : {}),
      ...(item.check !== undefined ? { check: item.check } : {}),
      ...(state === 'waiting' && item.after !== undefined ? { waitsOn: item.after } : {}),
      ...(item.note !== undefined && (state === 'blocked' || state === 'held') ? { note: item.note } : {}),
      ...(costs[item.condition] !== undefined ? { cost: costs[item.condition] } : {}),
    })
  }
  if (run.final !== undefined && nodes.length > 0) nodes.push({ id: 0, title: 'Final check', state: FINAL_NODE[run.final], final: run.final })
  return nodes
}

function costParts(c: NodeCost | undefined): string[] {
  if (c === undefined) return []
  return [...(c.ms !== undefined ? [shortDuration(c.ms)] : []), ...(c.tokens !== undefined && c.tokens > 0 ? [`${shortCount(c.tokens)} tok`] : []), ...(c.model !== undefined ? [c.model] : [])]
}

// Terminal cells: Hangul, CJK and fullwidth forms take two, combining marks none.
function cellsOf(ch: string): number {
  const c = ch.codePointAt(0) ?? 0
  if ((c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200d) || c === 0xfe0f) return 0
  const wide =
    (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff)
  return wide ? 2 : 1
}

export const cells = (s: string): number => [...s].reduce((n, ch) => n + cellsOf(ch), 0)

function clip(s: string, n: number): string {
  if (cells(s) <= n) return s
  let out = ''
  let used = 0
  for (const ch of s) {
    const w = cellsOf(ch)
    if (used + w > Math.max(n - 1, 0)) break
    out += ch
    used += w
  }
  return `${out}…`
}

const pad = (s: string, n: number) => `${s}${' '.repeat(Math.max(n - cells(s), 0))}`

const TITLE_LINES = 2

function more(line: string, inner: number): string {
  if (line.endsWith('…')) return line
  if (cells(line) + 2 <= inner) return `${line} …`
  const space = line.trimEnd().lastIndexOf(' ')
  const kept = space > 0 ? line.slice(0, space).trimEnd() : ''
  return kept.trim() !== '' && !/^\S+ \d+\.$/.test(kept.trim()) ? `${kept} …` : clip(`${line}…`, inner)
}

// `flush`: a word longer than a continued line starts flush left, using the indent too. A row
// keeps the indent, so its second line cannot be taken for another node.
function wrapTitle(head: string, title: string, inner: number, flush = true): string[] {
  const words = title.replace(/\s+/g, ' ').trim().split(' ')
  const indent = '  '
  const out: string[] = []
  const headAlone = cells(head) + cells(words[0] ?? '') > inner
  if (headAlone) out.push(head.trimEnd())
  const leads = headAlone ? [indent, indent] : [head, indent]
  let at = 0
  for (const lead of leads.slice(0, TITLE_LINES)) {
    if (at >= words.length) break
    let line = lead
    let empty = true
    while (at < words.length) {
      const word = words[at]!
      const next = empty ? `${line}${word}` : `${line} ${word}`
      if (cells(next) <= inner) {
        line = next
        empty = false
        at++
        continue
      }
      if (!empty) break
      line = lead === head || !flush ? clip(`${lead}${word}`, inner) : clip(word, inner)
      empty = false
      at++
      break
    }
    out.push(line)
  }
  if (at < words.length) out[out.length - 1] = more(out[out.length - 1]!, inner)
  return out
}

// A title that repeats a long start of the title drawn above it is drawn from where the two
// first differ, the shared words as `…`. Long is at least as many characters as a reader
// needs to tell one milestone from the next (24).
const SHARED_MIN = 24

function sharedTail(above: string | undefined, title: string): string {
  if (above === undefined) return title
  const a = above.replace(/\s+/g, ' ').trim().split(' ')
  const b = title.replace(/\s+/g, ' ').trim().split(' ')
  let k = 0
  while (k < a.length && k < b.length && a[k] === b[k]) k++
  return k < b.length && b.slice(0, k).join(' ').length >= SHARED_MIN ? `… ${b.slice(k).join(' ')}` : title
}

// An ISO stamp in a note reads as its month, day and minute: 2026-11-22T14:15:51Z is 11-22 14:15.
const shortStamps = (s: string) => s.replace(/\b\d{4}-(\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?Z\b/g, '$1 $2')

// A wait is drawn by its end, where its command names what it waits for: when the whole of it
// does not fit in two lines, its first words give way to `…`.
function waitLines(waitsOn: string, inner: number): string[] {
  const words = waitsOn.replace(/\s+/g, ' ').trim().split(' ')
  for (let from = 0; from < words.length; from++) {
    const text = from === 0 ? words.join(' ') : `… ${words.slice(from).join(' ')}`
    const lines = wrapTitle('  waits: ', text, inner)
    if (!lines.at(-1)!.endsWith('…') || from === words.length - 1) return lines
  }
  return []
}

function mergedRow(n: GraphNode, width: number): string {
  const head = `${MARK.merged} ${n.id}. ${n.title.replace(/\s+/g, ' ').trim()}`
  const cost = costParts(n.cost)
  const tails = [[...(n.pr !== undefined ? [`#${n.pr}`] : []), ...cost], cost.slice(0, 2), cost.slice(0, 1), []].map(parts => (parts.length > 0 ? ` · ${parts.join(' · ')}` : ''))
  const tail = tails.find(t => width - cells(t) >= cells(`${MARK.merged} ${n.id}. `) + 16) ?? ''
  return `${clip(head, width - cells(tail))}${tail}`
}

// A pending or waiting milestone that is not the next one: one row, its glyph telling which.
// Where one line cannot keep the first words of its title (32 characters, about five words),
// as in a narrow pane, the title goes on to a second line.
const ROW_MIN = 32

function rowOf(n: GraphNode, title: string, width: number): string[] {
  const head = `${MARK[n.state]} ${n.id}. `
  const flat = `${head}${title.replace(/\s+/g, ' ').trim()}`
  return cells(flat) <= width || width - 1 - cells(head) >= ROW_MIN ? [clip(flat, width)] : wrapTitle(head, title, width, false)
}

const FOLD_OVER = 6
const FOLD_KEEP = 3

// The counts on the first line, the ones that need a person first.
const TALLY: readonly NodeState[] = ['awaiting-human', 'held', 'blocked', 'fixing', 'ci', 'push', 'building', 'waiting']

// The first line: how far the run is, what it took, and what the open milestones are doing.
// Where it does not fit, the totals go first, then the counts from the least urgent, which
// become `+N` (the milestones they counted). A part is never cut.
function headerText(steps: readonly GraphNode[], width: number): string {
  const done = steps.filter(n => n.state === 'merged').length
  const tally = TALLY.flatMap(state => {
    const count = steps.filter(n => n.state === state).length
    return count > 0 ? [{ text: `${count} ${LABEL[state]}`, count }] : []
  })
  const ms = steps.reduce((sum, n) => sum + (n.cost?.ms ?? 0), 0)
  const tokens = steps.reduce((sum, n) => sum + (n.cost?.tokens ?? 0), 0)
  const totals = [...(ms > 0 ? [shortDuration(ms)] : []), ...(tokens > 0 ? [`${shortCount(tokens)} tok`] : [])]
  const first = `${done}/${steps.length} merged`
  const line = (parts: string[]) => parts.join(' · ')
  const all = line([first, ...totals, ...tally.map(t => t.text)])
  if (cells(all) <= width) return all
  for (let kept = tally.length; kept >= 0; kept--) {
    const left = tally.slice(kept).reduce((sum, t) => sum + t.count, 0)
    const text = line([first, ...tally.slice(0, kept).map(t => t.text), ...(left > 0 ? [`+${left}`] : [])])
    if (cells(text) <= width) return text
  }
  return clip(first, width)
}

// A box: its state, PR and whether it is next in the top rule, then the title, what it took,
// what it waits on and its note, each of the last two over up to two lines.
function boxOf(n: GraphNode, title: string, width: number, isNext: boolean): string[] {
  const inner = width - 4
  const row = (text: string) => `│ ${pad(clip(text, inner), inner)} │`
  const tag = clip([LABEL[n.state], ...(n.pr !== undefined ? [`PR #${n.pr}`] : []), ...(n.adopted === true ? ['adopted'] : []), ...(isNext ? ['next'] : [])].join(' · '), width - 6)
  const spent = costParts(n.cost).join(' · ')
  return [
    `┌─ ${tag} ${'─'.repeat(width - 5 - cells(tag))}┐`,
    ...wrapTitle(`${MARK[n.state]} ${n.id}. `, title, inner).map(row),
    ...(spent !== '' ? [row(`  ${spent}`)] : []),
    ...(n.waitsOn !== undefined ? waitLines(n.waitsOn, inner).map(row) : []),
    ...(n.note !== undefined ? wrapTitle('  ', shortStamps(n.note), inner).map(row) : []),
    `└${'─'.repeat(width - 2)}┘`,
  ]
}

const MIN_WIDTH = 16

function wrapAll(text: string, width: number, indent = '  '): string[] {
  const inner = width - cells(indent)
  const out: string[] = []
  let line = ''
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    const next = line === '' ? word : `${line} ${word}`
    if (cells(next) <= inner) {
      line = next
      continue
    }
    if (line !== '') out.push(line)
    line = cells(word) <= inner ? word : clip(word, inner)
  }
  if (line !== '') out.push(line)
  return out.map(l => `${indent}${l}`)
}

export function detailLines(n: GraphNode, width: number): string[] {
  const w = Math.max(Math.floor(width), MIN_WIDTH)
  const spent = costParts(n.cost).join(' · ')
  return [
    `condition: ${n.title}`,
    ...(n.check !== undefined ? [`check: ${n.check}`] : []),
    ...(n.pr !== undefined ? [`PR #${n.pr}`] : []),
    ...(n.waitsOn !== undefined ? [`waits on: ${n.waitsOn}`] : []),
    ...(n.note !== undefined ? [`note: ${n.note}`] : []),
    ...(spent !== '' ? [`took: ${spent}`] : []),
  ].flatMap(field => wrapAll(field, w))
}

export const nodeKey = (id: number): string => `node:${id}`

// Drawn as rows unless next; every other open state is boxed.
const ROWS: readonly NodeState[] = ['pending', 'waiting']

export type GraphBlock = { key: string; state?: NodeState; lines: string[] }

export function graphBlocks(nodes: readonly GraphNode[], width = 72): GraphBlock[] {
  const steps = nodes.filter(n => n.final === undefined)
  if (steps.length === 0) return []
  const w = Math.max(Math.floor(width), MIN_WIDTH)
  const next = (steps.find(n => n.state === 'pending') ?? steps.find(n => n.state === 'waiting'))?.id
  const out: GraphBlock[] = [{ key: 'header', lines: [headerText(steps, w), ''] }]
  const lead = steps.findIndex(n => n.state !== 'merged')
  const leading = lead < 0 ? steps.length : lead
  const folded = leading > FOLD_OVER ? leading - FOLD_KEEP : 0
  if (folded > 0) out.push({ key: 'fold', state: 'merged', lines: [clip(`${MARK.merged} ${steps[0]!.id}-${steps[folded - 1]!.id} · ${folded} merged`, w)] })
  let above: GraphNode | undefined
  for (const n of steps.slice(folded)) {
    // A merged row is clipped, so no title is drawn against it.
    const title = sharedTail(above?.state === 'merged' ? undefined : above?.title, n.title)
    const lines = n.state === 'merged' ? [mergedRow(n, w)] : ROWS.includes(n.state) && n.id !== next ? rowOf(n, title, w) : boxOf(n, title, w, n.id === next)
    out.push({ key: nodeKey(n.id), state: n.state, lines })
    above = n
  }
  const final = nodes.find(n => n.final !== undefined)
  if (final?.final !== undefined) out.push({ key: nodeKey(final.id), state: final.state, lines: [clip(`${MARK[final.state]} ${final.title} · ${FINAL_LABEL[final.final]}`, w)] })
  return out
}

export const EMPTY_GRAPH = 'The queue is empty: no milestones to draw.'

// The width /auto-claude graph draws at (1.33.0): the terminal's as the command runs, less the
// cells the transcript indents a command's output by, so no box wraps; 72 where the engine
// does not say (an engine before presentation, or a run with no terminal).
const COMMAND_GUTTER = 6

export function commandWidth(presentation: { columns?: number } | undefined): number {
  const columns = presentation?.columns
  return typeof columns === 'number' && Number.isFinite(columns) && columns > 0 ? Math.floor(columns) - COMMAND_GUTTER : 72
}

export function graphText(nodes: readonly GraphNode[], width = 72): string {
  const blocks = graphBlocks(nodes, width)
  return blocks.length === 0 ? EMPTY_GRAPH : blocks.flatMap(b => b.lines).join('\n')
}
