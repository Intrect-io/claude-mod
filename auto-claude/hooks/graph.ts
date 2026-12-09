// The run as a graph (1.28.0): the milestones of goals.md as nodes in the order they start,
// each with where it stands now (waiting, building, in CI, merged, held, blocked), and the
// PRs the run adopted beside them. Pure: the queue, the ship items and the milestone being
// built go in, text comes out. The idea of a drawn run is oh-my-hermes' dag-ulw (MIT); the
// model is this repository's own.
//
// The text (1.30.0) is drawn at whatever width it is given: a header with how far the run is,
// merged milestones as one-line rows, a box for each one still open with its title wrapped
// over two lines, and the run's Final check last. eval/graph-audit.ts holds it to that.
import type { ShipItem } from '../types'
import type { QueueItem } from './queue'
import { shortCount, shortDuration } from './tokens'

export type NodeState = 'pending' | 'waiting' | 'building' | 'push' | 'ci' | 'fixing' | 'merged' | 'held' | 'awaiting-human' | 'blocked'

export type GraphNode = {
  id: number
  title: string
  state: NodeState
  pr?: number
  // What it waits for (`:: after:`), shown while the line waits.
  waitsOn?: string
  // The note a held or blocked line carries.
  note?: string
  adopted?: boolean
  // What it took (1.29.0): wall time, every token kind summed, and the models by label.
  cost?: NodeCost
  // The run's Final check, drawn after the milestones (1.30.0). Its id is 0.
  final?: FinalState
}

export type FinalState = 'pending' | 'running' | 'passed' | 'failed'

const FINAL_NODE: Record<FinalState, NodeState> = { pending: 'pending', running: 'building', passed: 'merged', failed: 'blocked' }

const FINAL_LABEL: Record<FinalState, string> = { pending: 'pending', running: 'running', passed: 'passed', failed: 'failed, runs again after the next round' }

// Where the run's Final check stands, from its record: `final` while it runs, `standby` or a
// run that finished on it once it passed, and failed from the moment it fails until it runs
// again (a new round is planned, or it waits for the default branch's CI). A queue built with
// `start --queue` has no Final check.
export function finalStateOf(r: { phase: string; round: number; note?: string; finalCiSince?: number; buildOnly?: boolean }): FinalState | undefined {
  if (r.buildOnly === true) return undefined
  if (r.phase === 'final') return 'running'
  if (r.phase === 'standby') return 'passed'
  if (r.phase === 'done') return /final check passed/.test(r.note ?? '') ? 'passed' : 'pending'
  if (r.finalCiSince !== undefined || r.round > 1 || /final check still fails/.test(r.note ?? '')) return 'failed'
  return 'pending'
}

export type NodeCost = { ms?: number; tokens?: number; model?: string }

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

// `s` cut to `n` cells, the cut marked with an ellipsis.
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

// Marks a line as having more words after it: ` …` after a whole word (a cut word carries its
// own ellipsis). A full line gives up its last word for the mark, or is cut when it has one.
function more(line: string, inner: number): string {
  if (line.endsWith('…')) return line
  if (cells(line) + 2 <= inner) return `${line} …`
  const space = line.trimEnd().lastIndexOf(' ')
  const kept = space > 0 ? line.slice(0, space).trimEnd() : ''
  return kept.trim() !== '' && !/^\S+ \d+\.$/.test(kept.trim()) ? `${kept} …` : clip(`${line}…`, inner)
}

// A title after its head (`◐ 3. `), wrapped at spaces over at most two lines of `inner` cells.
// A first word too long for the head line leaves the head alone on its line; a word longer
// than a whole line is cut, never broken across lines, so the title reads back in order.
function wrapTitle(head: string, title: string, inner: number): string[] {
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
      // Alone on its line and still too long: flush left, cut at the edge.
      line = lead === head ? clip(`${head}${word}`, inner) : clip(word, inner)
      empty = false
      at++
      break
    }
    out.push(line)
  }
  if (at < words.length) out[out.length - 1] = more(out[out.length - 1]!, inner)
  return out
}

// A merged milestone on one line: its title cut to make room for what it took.
function mergedRow(n: GraphNode, width: number): string {
  const head = `${MARK.merged} ${n.id}. ${n.title.replace(/\s+/g, ' ').trim()}`
  const cost = costParts(n.cost)
  const tails = [[...(n.pr !== undefined ? [`#${n.pr}`] : []), ...cost], cost.slice(0, 2), cost.slice(0, 1), []].map(parts => (parts.length > 0 ? ` · ${parts.join(' · ')}` : ''))
  // The title keeps at least 16 cells after its number; a tail that leaves less is dropped.
  const tail = tails.find(t => width - cells(t) >= cells(`${MARK.merged} ${n.id}. `) + 16) ?? ''
  return `${clip(head, width - cells(tail))}${tail}`
}

// A run of merged milestones at the top longer than this folds into one row, the last few kept.
const FOLD_OVER = 6
const FOLD_KEEP = 3

const TALLY: readonly NodeState[] = ['building', 'push', 'ci', 'fixing', 'waiting', 'awaiting-human', 'held', 'blocked']

// The first line: how many milestones are merged, what the run took, what the others are doing.
function headerText(steps: readonly GraphNode[], width: number): string {
  const done = steps.filter(n => n.state === 'merged').length
  const tally = TALLY.flatMap(state => {
    const count = steps.filter(n => n.state === state).length
    return count > 0 ? [`${count} ${LABEL[state]}`] : []
  })
  const ms = steps.reduce((sum, n) => sum + (n.cost?.ms ?? 0), 0)
  const tokens = steps.reduce((sum, n) => sum + (n.cost?.tokens ?? 0), 0)
  const totals = [...(ms > 0 ? [shortDuration(ms)] : []), ...(tokens > 0 ? [`${shortCount(tokens)} tok`] : [])]
  return clip([`${done}/${steps.length} merged`, ...totals, ...tally].join(' · '), width)
}

function boxOf(n: GraphNode, width: number, isNext: boolean): string[] {
  const inner = width - 4
  const row = (text: string) => `│ ${pad(clip(text, inner), inner)} │`
  const tag = [LABEL[n.state], ...(n.pr !== undefined ? [`PR #${n.pr}`] : []), ...(n.adopted === true ? ['adopted'] : []), ...(isNext ? ['next'] : [])].join(' · ')
  const spent = costParts(n.cost).join(' · ')
  return [
    `┌${'─'.repeat(width - 2)}┐`,
    ...wrapTitle(`${MARK[n.state]} ${n.id}. `, n.title, inner).map(row),
    row(`  ${tag}`),
    ...(spent !== '' ? [row(`  ${spent}`)] : []),
    ...(n.waitsOn !== undefined ? [row(`  waits: ${n.waitsOn}`)] : []),
    ...(n.note !== undefined ? [row(`  ${n.note.replace(/\s+/g, ' ')}`)] : []),
    `└${'─'.repeat(width - 2)}┘`,
  ]
}

// Narrower than this nothing readable fits in a box; the text is drawn at this width instead.
const MIN_WIDTH = 16

// The run from the top: the header, merged milestones as rows, a box for each open one (the
// first pending one marked next), and the Final check.
export function graphText(nodes: readonly GraphNode[], width = 72): string {
  const steps = nodes.filter(n => n.final === undefined)
  if (steps.length === 0) return 'The queue is empty: no milestones to draw.'
  const w = Math.max(Math.floor(width), MIN_WIDTH)
  const next = steps.find(n => n.state === 'pending')?.id
  const out: string[] = [headerText(steps, w), '']
  const lead = steps.findIndex(n => n.state !== 'merged')
  const leading = lead < 0 ? steps.length : lead
  const folded = leading > FOLD_OVER ? leading - FOLD_KEEP : 0
  if (folded > 0) out.push(clip(`${MARK.merged} ${steps[0]!.id}-${steps[folded - 1]!.id} · ${folded} merged`, w))
  for (const n of steps.slice(folded)) {
    if (n.state === 'merged') out.push(mergedRow(n, w))
    else out.push(...boxOf(n, w, n.id === next))
  }
  const final = nodes.find(n => n.final !== undefined)
  if (final?.final !== undefined) out.push(clip(`${MARK[final.state]} ${final.title} · ${FINAL_LABEL[final.final]}`, w))
  return out.join('\n')
}
