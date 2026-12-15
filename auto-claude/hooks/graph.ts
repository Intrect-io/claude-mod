// The run as a graph (1.28.0): the milestones of goals.md as nodes in the order they start,
// each with where it stands now (waiting, building, in CI, merged, held, blocked), and the
// PRs the run adopted beside them. Pure: the queue, the ship items and the milestone being
// built go in, nodes and their text come out. The idea of a drawn run is oh-my-hermes' dag-ulw (MIT); the
// model is this repository's own.
import type { AutoPhase, FinalState, GraphDrawn, GraphNode, NodeCost, NodeState, ShipItem } from '../types'
import type { QueueItem } from './queue'
import { age } from './live'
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

const ENDED: readonly string[] = ['stopped', 'done']
const ended = (phase: string | undefined): phase is 'stopped' | 'done' => phase !== undefined && ENDED.includes(phase)

const FINAL_CI_LABEL = 'failed while CI runs · runs again when CI is done'

function finalLabel(final: FinalState, phase: string | undefined, finalCi = false): string {
  if (!ended(phase) && finalCi && final === 'failed') return FINAL_CI_LABEL
  if (!ended(phase) || final === 'passed') return FINAL_LABEL[final]
  return `${final === 'failed' ? 'failed' : 'not run'} · run ${phase}`
}

const INTERRUPTED = '  stopped while building'

const SHIP_STATES: Record<ShipItem['state'], NodeState> = {
  stacked: 'waiting',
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
  approved: '◑',
  held: '✕',
  'awaiting-human': '◈',
  blocked: '✕',
}

export const LABEL: Record<NodeState, string> = {
  pending: 'pending',
  waiting: 'waiting',
  building: 'building',
  push: 'pushing',
  ci: 'in CI',
  fixing: 'fixing CI',
  merged: 'merged',
  approved: 'approved',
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
  run: { final?: FinalState; fixes?: Readonly<Record<string, string>>; now?: number; waits?: Readonly<Record<string, { since: number; progressOut?: string }>>; phase?: string; finalCi?: boolean; approved?: readonly number[]; buildOnly?: boolean } = {},
): GraphNode[] {
  const nodes: GraphNode[] = []
  const left = ended(run.phase) ? building : undefined
  if (left !== undefined) building = undefined
  const cut = (item: QueueItem, state: NodeState): Partial<GraphNode> => (state === 'pending' && item.condition === left ? { interrupted: true } : {})
  const shipState = (ship: ShipItem): NodeState => shipNodeState(ship, run.approved)
  const facts = (ship: ShipItem, state: NodeState) => shipFacts(ship, state, ships, run.phase)
  const fixCosts = new Map<ShipItem, NodeCost[]>()
  for (const [i, item] of items.entries()) {
    const fixRef = run.fixes?.[item.condition]
    const parent = fixRef === undefined ? undefined : ships.find(s => s.headRef === fixRef)
    if (parent !== undefined && item.mark !== '!') {
      const open = item.condition === building ? 'building' : !isReady(item) ? 'waiting' : 'pending'
      const state: NodeState = item.mark === 'x' ? shipState(parent) : open
      nodes.push({ id: i + 1, title: item.condition, state, ...(parent.pr !== undefined ? { pr: parent.pr } : {}), ...(item.check !== undefined ? { check: item.check } : {}), ...cut(item, state) })
      const cost = costs[item.condition]
      const seen = fixCosts.get(parent) ?? []
      if (cost !== undefined && !items.slice(0, i).some(o => o.condition === item.condition)) fixCosts.set(parent, [...seen, cost])
      continue
    }
    if (item.pr !== undefined && item.mark !== '!') {
      const ship = ships.find(s => s.pr === item.pr)
      const state: NodeState = ship !== undefined ? shipState(ship) : item.mark === 'x' ? 'merged' : 'pending'
      nodes.push({ id: i + 1, title: item.condition, state, pr: item.pr, adopted: true, ...(ship !== undefined ? facts(ship, state) : {}) })
      continue
    }
    const ship = ships.find(s => s.goal === item.condition && s.adopted === undefined)
    let state: NodeState
    if (item.mark === '!') state = 'blocked'
    else if (ship !== undefined) state = shipState(ship)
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
      ...(state === 'waiting' && item.after !== undefined ? { waitsOn: item.after, ...waitFacts(run.waits?.[item.condition], run.now) } : {}),
      ...(item.note !== undefined && (state === 'blocked' || state === 'held') ? { note: item.note } : {}),
      ...(ship !== undefined ? facts(ship, state) : {}),
      ...(ship === undefined && state === 'merged' && run.buildOnly === true ? { built: true } : {}),
      ...cut(item, state),
      ...(costs[item.condition] !== undefined ? { cost: costs[item.condition] } : {}),
    })
  }
  for (const [parent, extra] of fixCosts) {
    const node = nodes.find(n => !isFixTitle(n.title) && ((parent.pr !== undefined && n.pr === parent.pr) || n.title === parent.goal))
    if (node !== undefined) node.cost = addCosts([node.cost, ...extra])
  }
  const lined = new Set(items.flatMap(i => (i.pr !== undefined ? [i.pr] : [])))
  for (const ship of ships) {
    if (ship.adopted !== 'person' || ship.pr === undefined || lined.has(ship.pr)) continue
    lined.add(ship.pr)
    const state = shipState(ship)
    nodes.push({ id: nodes.length + 1, title: ship.goal, state, pr: ship.pr, adopted: true, person: true, ...facts(ship, state) })
  }
  if (run.final !== undefined && run.buildOnly !== true && nodes.length > 0) nodes.push({ id: 0, title: 'Final check', state: FINAL_NODE[run.final], final: run.final, ...(run.final === 'failed' && run.finalCi === true ? { finalCi: true } : {}) })
  return nodes
}

const UNWATCHED: readonly NodeState[] = ['push', 'ci', 'fixing']

function shipFacts(ship: ShipItem, state: NodeState, ships: readonly ShipItem[], phase: string | undefined): Partial<GraphNode> {
  const unwatched = ended(phase) && UNWATCHED.includes(state) ? { unwatched: true } : {}
  if (state === 'held' && ship.note !== undefined) return { note: ship.note }
  if (state === 'fixing') return { red: ship.red, ...(ship.note !== undefined ? { note: ship.note } : {}), ...unwatched }
  if (state === 'awaiting-human') return { protectedFiles: ship.protectedFiles ?? [] }
  if (state === 'approved') return { note: `approved · ${ended(phase) ? `/${COMMAND} resume merges it` : 'merges on the next tick'}` }
  if (ship.state === 'stacked') {
    const at = ships.indexOf(ship)
    const parent = ships.slice(0, at < 0 ? ships.length : at).reverse().find(p => p.adopted === undefined && p.state !== 'merged' && p.state !== 'held')
    return { stacked: true, waitsOn: parent?.pr !== undefined ? `PR #${parent.pr}` : 'the milestone ahead of it' }
  }
  return unwatched
}

export function shipWord(ship: ShipItem, ships: readonly ShipItem[], approved: readonly number[] = [], phase?: string): string {
  const state = shipNodeState(ship, approved)
  const facts = shipFacts(ship, state, ships, phase)
  return facts.unwatched === true ? 'unwatched' : facts.waitsOn !== undefined ? `${LABEL[state]} on ${facts.waitsOn}` : LABEL[state]
}

const COMMAND = 'auto-claude'
const APPROVE_FILES = 5

function approveText(n: GraphNode): string | undefined {
  if (n.state !== 'awaiting-human' || n.pr === undefined) return undefined
  const files = n.protectedFiles ?? []
  const shown = [...files.slice(0, APPROVE_FILES), ...(files.length > APPROVE_FILES ? ['…'] : [])]
  return `/${COMMAND} approve ${n.pr}${shown.length > 0 ? ` · protected: ${shown.join(', ')}` : ''}`
}

function noteText(n: GraphNode): string | undefined {
  if (n.state === 'fixing' && n.red !== undefined && n.red > 0) return `red ${n.red}${n.note !== undefined ? ` · ${n.note}` : ''}`
  return n.note
}

function waitFacts(w: { since: number; progressOut?: string } | undefined, now: number | undefined): Partial<GraphNode> {
  if (w === undefined) return {}
  const progress = w.progressOut?.replace(/\s+/g, ' ').trim()
  return { ...(now !== undefined && now >= w.since ? { waitedMs: now - w.since } : {}), ...(progress !== undefined && progress !== '' ? { progress } : {}) }
}

function waitedText(n: GraphNode): string | undefined {
  const parts = [...(n.waitedMs !== undefined ? [`waited ${age(n.waitedMs)}`] : []), ...(n.progress !== undefined ? [n.progress] : [])]
  return parts.length > 0 ? parts.join(' · ') : undefined
}

export const FIX_TITLE = /^(?:Make (?:PR #\d+|branch \S+) \(|The cause of (?:PR #\d+|branch \S+)'s failure \()/
const isFixTitle = (title: string) => FIX_TITLE.test(title)
const OPEN: readonly NodeState[] = ['pending', 'waiting', 'building']

function addCosts(list: readonly (NodeCost | undefined)[]): NodeCost {
  const out: NodeCost = {}
  for (const c of list) {
    if (c === undefined) continue
    if (c.ms !== undefined) out.ms = (out.ms ?? 0) + c.ms
    if (c.tokens !== undefined) out.tokens = (out.tokens ?? 0) + c.tokens
    if (out.model === undefined && c.model !== undefined) out.model = c.model
  }
  return out
}

const causeOf = (title: string) =>
  title
    .replace(/\s+/g, ' ')
    .replace(/^.*?\) (?:pass again|is fixed on this branch):\s*/, '')
    .replace(/\. auto-claude pushes it and runs CI again once this is met$/, '')

function costParts(c: NodeCost | undefined): string[] {
  if (c === undefined) return []
  return [...(c.ms !== undefined ? [shortDuration(c.ms)] : []), ...(c.tokens !== undefined && c.tokens > 0 ? [`${shortCount(c.tokens)} tok`] : []), ...(c.model !== undefined ? [c.model] : [])]
}

// Terminal cells: Hangul, CJK and fullwidth forms take two, combining marks none.
// Unicode 16 East Asian Width ranges, as terminals and Bun.stringWidth measure them.
const WIDE: readonly [number, number][] = [
  [0x1100, 0x115f], [0x231a, 0x231b], [0x2329, 0x232a], [0x2630, 0x2637], [0x268a, 0x268f], [0x2e80, 0x303e],
  [0x3041, 0x3247], [0x3250, 0x4dff], [0x4e00, 0xa4cf], [0xa960, 0xa97f], [0xac00, 0xd7a3], [0xf900, 0xfaff],
  [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff00, 0xff60], [0xffe0, 0xffe6], [0x16fe0, 0x18cff], [0x1b000, 0x1b2ff],
  [0x1f200, 0x1f2ff], [0x20000, 0x3fffd],
]
const ZERO: readonly [number, number][] = [[0x1160, 0x11ff], [0xd7b0, 0xd7ff], [0x200b, 0x200f], [0xfe00, 0xfe0f], [0xfeff, 0xfeff]]
const within = (c: number, ranges: readonly [number, number][]) => ranges.some(([from, to]) => c >= from && c <= to)
const SEGMENTER = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined

const graphemes = (s: string): string[] => (SEGMENTER !== undefined ? Array.from(SEGMENTER.segment(s), g => g.segment) : [...s])

function cellsOf(g: string): number {
  const c = g.codePointAt(0) ?? 0
  if (/^[\p{Cc}\p{Cf}\p{M}]+$/u.test(g) || within(c, ZERO)) return 0
  if (/^\p{Regional_Indicator}$/u.test(g)) return 1
  if (/\p{Emoji_Presentation}/u.test(g) || (g.includes('\ufe0f') && /\p{Extended_Pictographic}/u.test(g))) return 2
  return within(c, WIDE) ? 2 : 1
}

export const cells = (s: string): number => graphemes(s).reduce((n, g) => n + cellsOf(g), 0)

function clip(s: string, n: number): string {
  if (cells(s) <= n) return s
  let out = ''
  let used = 0
  for (const ch of graphemes(s)) {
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

function splitWide(word: string, room: number): [string, string] | undefined {
  const gs = graphemes(word)
  let used = 0
  let k = 0
  while (k < gs.length && used + cellsOf(gs[k]!) <= room) used += cellsOf(gs[k++]!)
  while (k > 0 && k < gs.length && !(cellsOf(gs[k - 1]!) === 2 && cellsOf(gs[k]!) === 2)) k--
  return k > 0 && k < gs.length ? [gs.slice(0, k).join(''), gs.slice(k).join('')] : undefined
}

function wrapTitle(head: string, title: string, inner: number, flush = true): string[] {
  const words = title.replace(/\s+/g, ' ').trim().split(' ')
  const indent = '  '
  const out: string[] = []
  const headAlone = head.trim() !== '' && cells(head) + cells(words[0] ?? '') > inner && splitWide(words[0] ?? '', inner - cells(head)) === undefined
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
      const split = splitWide(word, inner - cells(lead === head || !flush ? lead : ''))
      if (split !== undefined) {
        line = `${lead === head || !flush ? lead : ''}${split[0]}`
        words[at] = split[1]
        empty = false
        break
      }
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

const SHARED_MIN = 24

const OWN_MIN = 3
const STAMP_WORD = /^(?:\d{2}-\d{2}|\d{2}:\d{2})$/

function sharedTail(above: string | undefined, title: string, fitsWhole: boolean): string {
  if (above === undefined || fitsWhole) return title
  const a = above.replace(/\s+/g, ' ').trim().split(' ')
  const b = title.replace(/\s+/g, ' ').trim().split(' ')
  let k = 0
  while (k < a.length && k < b.length && a[k] === b[k]) k++
  const own = b.slice(k).filter(word => /\p{L}/u.test(word) && !STAMP_WORD.test(word)).length
  return own >= OWN_MIN && b.slice(0, k).join(' ').length >= SHARED_MIN ? `… ${b.slice(k).join(' ')}` : title
}

const shortStamps = (s: string) => s.replace(/\b\d{4}-(\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g, '$1 $2')

function noteLine(note: string): string {
  const m = /^(.*?)\s*\((credentials|payment|human-decision|access|spec-ambiguous)\):\s*([\s\S]*)$/.exec(note.replace(/\s+/g, ' ').trim())
  if (m === null) return shortStamps(note)
  const [, before, category, reason] = m
  return shortStamps(`(${category}) ${reason}${before !== '' ? ` · ${before}` : ''}`)
}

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
  const head = `${MARK.merged} ${n.id}. ${shortStamps(n.title).replace(/\s+/g, ' ').trim()}`
  const cost = costParts(n.cost)
  const tails = [[...(n.pr !== undefined ? [`#${n.pr}`] : []), ...cost], cost.slice(0, 2), cost.slice(0, 1), []].map(parts => (parts.length > 0 ? ` · ${parts.join(' · ')}` : ''))
  const tail = tails.find(t => width - cells(t) >= cells(`${MARK.merged} ${n.id}. `) + 16) ?? ''
  return `${clip(head, width - cells(tail))}${tail}`
}

const ROW_MIN = 32

function rowOf(n: GraphNode, title: string, width: number): string[] {
  const head = `${MARK[n.state]} ${n.id}. `
  const flat = `${head}${title.replace(/\s+/g, ' ').trim()}`
  if (n.stacked === true && n.waitsOn !== undefined) {
    const tail = ` · waits: ${n.waitsOn}`
    if (width - cells(tail) >= cells(head) + 8) return [`${clip(flat, width - cells(tail))}${tail}`]
  }
  const lines = cells(flat) <= width || width - 1 - cells(head) >= ROW_MIN ? [clip(flat, width)] : wrapTitle(head, title, width, false)
  if (n.waitsOn === undefined) return lines
  const waited = waitedText(n)
  return [...lines, ...waitTail(n.waitsOn, width), ...(waited !== undefined ? [clip(`  ${waited}`, width)] : [])]
}

function waitTail(waitsOn: string, width: number): string[] {
  const words = waitsOn.replace(/\s+/g, ' ').trim().split(' ')
  for (let from = 0; from < words.length; from++) {
    const line = `  waits: ${from === 0 ? '' : '… '}${words.slice(from).join(' ')}`
    if (cells(line) <= width) return [line]
  }
  return ['  waits: …', clip(`  ${words.at(-1) ?? ''}`, width)]
}

const FOLD_OVER = 6
const FOLD_KEEP = 3

const TALLY: readonly (NodeState | 'unwatched')[] = ['awaiting-human', 'held', 'blocked', 'fixing', 'ci', 'push', 'unwatched', 'approved', 'building', 'waiting']

export const doneWord = (steps: readonly GraphNode[]) => (steps.some(n => n.built === true) ? 'built' : 'merged')

function shipNodeState(ship: ShipItem, approved: readonly number[] = []): NodeState {
  return ship.state === 'awaiting-human' && ship.pr !== undefined && approved.includes(ship.pr) ? 'approved' : SHIP_STATES[ship.state]
}

export function progressOf(nodes: readonly GraphNode[]): { done: number; total: number } {
  const lines = nodes.filter(n => n.final === undefined && n.person !== true && !isFixTitle(n.title))
  return { done: lines.filter(n => n.state === 'merged').length, total: lines.length }
}

function headerText(steps: readonly GraphNode[], width: number): string {
  const { done, total } = progressOf(steps)
  const counted = steps.filter(n => !isFixTitle(n.title) || OPEN.includes(n.state))
  const tally = TALLY.flatMap(key => {
    const count = counted.filter(n => (key === 'unwatched' ? n.unwatched === true : n.state === key && n.unwatched !== true)).length
    return count > 0 ? [{ text: `${count} ${key === 'unwatched' ? 'unwatched' : LABEL[key]}`, count }] : []
  })
  const ms = steps.reduce((sum, n) => sum + (n.cost?.ms ?? 0), 0)
  const tokens = steps.reduce((sum, n) => sum + (n.cost?.tokens ?? 0), 0)
  const totals = [...(ms > 0 ? [shortDuration(ms)] : []), ...(tokens > 0 ? [`${shortCount(tokens)} tok`] : [])]
  const count = `${done}/${total}`
  const firsts = [`${count} ${doneWord(steps)}`, count]
  const line = (parts: string[]) => parts.join(' · ')
  const all = line([firsts[0]!, ...totals, ...tally.map(t => t.text)])
  if (cells(all) <= width) return all
  for (let kept = tally.length; kept >= 0; kept--) {
    const left = tally.slice(kept).reduce((sum, t) => sum + t.count, 0)
    const shown = line(tally.slice(0, kept).map(t => t.text))
    for (const first of firsts) {
      const text = line([first, ...(shown !== '' ? [shown] : []), ...(left > 0 ? [`${left} more`] : [])])
      if (cells(text) <= width) return text
    }
    if (left > 0 && kept > 0) {
      const text = `${line([count, shown])} …`
      if (cells(text) <= width) return text
    }
  }
  return clip(count, width)
}

function boxOf(n: GraphNode, title: string, width: number, isNext: boolean, extra: readonly string[] = []): string[] {
  const inner = width - 4
  const row = (text: string) => `│ ${pad(clip(text, inner), inner)} │`
  const tag = clip([LABEL[n.state], ...(n.unwatched === true ? ['unwatched'] : []), ...(n.pr !== undefined ? [`PR #${n.pr}`] : []), ...(n.adopted === true ? ['adopted'] : []), ...(isNext ? ['next'] : [])].join(' · '), width - 6)
  const spent = costParts(n.cost).join(' · ')
  return [
    `┌─ ${tag} ${'─'.repeat(width - 5 - cells(tag))}┐`,
    ...wrapTitle(`${MARK[n.state]} ${n.id}. `, title, inner).map(row),
    ...extra.map(row),
    ...(spent !== '' ? [row(`  ${spent}`)] : []),
    ...(n.waitsOn !== undefined ? waitLines(n.waitsOn, inner).map(row) : []),
    ...(waitedText(n) !== undefined ? wrapTitle('  ', waitedText(n)!, inner).map(row) : []),
    ...(noteText(n) !== undefined ? wrapTitle('  ', noteLine(noteText(n)!), inner).map(row) : []),
    ...(approveText(n) !== undefined ? wrapAll(approveText(n)!, inner).map(row) : []),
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
    line = word
    while (cells(line) > inner) {
      const gs = graphemes(line)
      let used = 0
      let k = 0
      while (k < gs.length && used + cellsOf(gs[k]!) <= inner) used += cellsOf(gs[k++]!)
      out.push(gs.slice(0, Math.max(k, 1)).join(''))
      line = gs.slice(Math.max(k, 1)).join('')
    }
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
    ...(n.interrupted === true ? [`${INTERRUPTED.trim()}: /${COMMAND} resume starts it again`] : []),
    ...(n.pr !== undefined ? [`PR #${n.pr}`] : []),
    ...(n.waitsOn !== undefined ? [`waits on: ${n.waitsOn}`] : []),
    ...(n.waitedMs !== undefined ? [`waited: ${age(n.waitedMs)}`] : []),
    ...(n.progress !== undefined ? [`progress: ${n.progress}`] : []),
    ...(noteText(n) !== undefined ? [`note: ${shortStamps(noteText(n)!)}`] : []),
    ...(approveText(n) !== undefined ? [`to merge it: ${approveText(n)}`] : []),
    ...(spent !== '' ? [`took: ${spent}`] : []),
  ].flatMap(field => wrapAll(field, w))
}

export const nodeKey = (id: number): string => `node:${id}`

const ROWS: readonly NodeState[] = ['pending', 'waiting']

export type GraphBlock = { key: string; state?: NodeState; lines: string[] }

export type GraphOptions = { live?: string; phase?: AutoPhase; why?: string; runNo?: number; drawn?: GraphDrawn }

export const DRAWN_STALE_MS = 10 * 60_000

export function drawnLine(drawn: GraphDrawn | undefined): { text: string; stale: boolean } | undefined {
  if (drawn === undefined) return undefined
  const old = drawn.seen - drawn.at
  return old > 2 * drawn.pulseMs ? { text: `drawn ${age(old)} ago`, stale: old > DRAWN_STALE_MS } : undefined
}

const alarm = (live: string | undefined) => (live !== undefined && live.startsWith('!') ? live : undefined)

const END_LINES = 2

function endLines(opts: GraphOptions, width: number): string[] {
  if (!ended(opts.phase)) return []
  const lines = wrapAll(`■ ${opts.phase}${opts.why !== undefined && opts.why.trim() !== '' ? `: ${shortStamps(opts.why)}` : ''}`, width, '')
  return lines.length > END_LINES ? [...lines.slice(0, END_LINES - 1), more(lines[END_LINES - 1]!, width)] : lines
}

function fitting(parts: readonly string[], width: number): string {
  for (let kept = parts.length; kept > 1; kept--) {
    const text = parts.slice(0, kept).join(' · ')
    if (cells(text) <= width) return text
  }
  return clip(parts[0] ?? '', width)
}

function emptyHead(opts: GraphOptions, width: number): string[] {
  if (opts.phase === undefined) return []
  if (ended(opts.phase)) return endLines(opts, width)
  const run = opts.runNo !== undefined ? ` run ${opts.runNo}` : ''
  if (opts.phase === 'plan') return [fitting([`planning${run}`, 'no milestones yet'], width)]
  return [fitting([`${opts.phase}${run}`, 'no milestones'], width)]
}

export function graphBlocks(nodes: readonly GraphNode[], width = 72, opts: GraphOptions = {}): GraphBlock[] {
  const steps = nodes.filter(n => n.final === undefined)
  const w = Math.max(Math.floor(width), MIN_WIDTH)
  if (steps.length === 0) {
    const head = emptyHead(opts, w)
    const under = [drawnLine(opts.drawn)?.text, alarm(opts.live)].filter((s): s is string => s !== undefined).map(s => clip(s, w))
    return head.length === 0 ? [] : [{ key: 'header', lines: [...head, ...under] }]
  }
  const drawn = drawnLine(opts.drawn)?.text
  const next = (steps.find(n => n.state === 'pending') ?? steps.find(n => n.state === 'waiting' && n.stacked !== true))?.id
  const live = alarm(opts.live)
  const out: GraphBlock[] = [{ key: 'header', lines: [headerText(steps, w), ...(drawn !== undefined ? [clip(drawn, w)] : []), ...endLines(opts, w), ...(live !== undefined ? [clip(live, w)] : []), ''] }]
  const parentOf = (n: GraphNode) => (isFixTitle(n.title) && n.pr !== undefined ? steps.find(p => p.pr === n.pr && !isFixTitle(p.title)) : undefined)
  const main = steps.filter(n => parentOf(n) === undefined)
  const lead = main.findIndex(n => n.state !== 'merged')
  const leading = lead < 0 ? main.length : lead
  const folded = leading > FOLD_OVER ? leading - FOLD_KEEP : 0
  if (folded > 0) out.push({ key: 'fold', state: 'merged', lines: [clip(`${MARK.merged} ${main[0]!.id}-${main[folded - 1]!.id} · ${folded} ${doneWord(steps)}`, w)] })
  let above: GraphNode | undefined
  const drawNode = (n: GraphNode, extra: string[] = []) => {
    const isRow = ROWS.includes(n.state) && n.id !== next
    const whole = shortStamps(n.title)
    const head = `${MARK[n.state]} ${n.id}. `
    const fitsWhole = isRow ? cells(`${head}${whole.replace(/\s+/g, ' ').trim()}`) <= w : !wrapTitle(head, whole, w - 4).at(-1)!.endsWith('…')
    const title = sharedTail(above?.state === 'merged' || above === undefined ? undefined : shortStamps(above.title), whole, fitsWhole)
    const lines = n.state === 'merged' ? [mergedRow(n, w)] : isRow ? rowOf(n, title, w) : boxOf(n, title, w, n.id === next, extra)
    out.push({ key: nodeKey(n.id), state: n.state, lines: ROWS.includes(n.state) && n.id !== next ? [...lines, ...extra.map(e => clip(e, w))] : lines })
    above = n
  }
  for (const n of main.slice(folded)) {
    drawNode(n, n.interrupted === true ? [INTERRUPTED] : [])
    const fixes = steps.filter(f => parentOf(f) === n)
    const met = new Map<string, GraphNode[]>()
    for (const f of fixes) if (!OPEN.includes(f.state)) met.set(f.title, [...(met.get(f.title) ?? []), f])
    for (const [title, same] of met) {
      const count = same.length > 1 ? ` ×${same.length}` : ''
      out.push({ key: `fix:${same[0]!.id}`, state: same[0]!.state, lines: [clip(`  ↳ fix of ${n.id}${count}: ${causeOf(title)}`, w)] })
    }
    for (const f of fixes) if (OPEN.includes(f.state)) drawNode(f, [`  fix of ${n.id} · ${causeOf(f.title)}`, ...(f.interrupted === true ? [INTERRUPTED] : [])])
  }
  const final = nodes.find(n => n.final !== undefined)
  if (final?.final !== undefined) out.push({ key: nodeKey(final.id), state: final.state, lines: [clip(`${MARK[final.state]} ${final.title} · ${finalLabel(final.final, opts.phase, final.finalCi)}`, w)] })
  return out
}

export const EMPTY_GRAPH = 'The queue is empty: no milestones to draw.'

export function focusNode(nodes: readonly GraphNode[]): GraphNode | undefined {
  return nodes.find(n => n.state === 'awaiting-human') ?? nodes.find(n => n.state === 'held' || n.state === 'blocked') ?? nodes.find(n => n.state === 'building')
}

const MOVING: readonly NodeState[] = ['fixing', 'ci', 'push']

export function movingNode(nodes: readonly GraphNode[]): GraphNode | undefined {
  return focusNode(nodes) ?? MOVING.map(s => nodes.find(n => n.state === s)).find(n => n !== undefined)
}

export function glanceLines(nodes: readonly GraphNode[], width = 72, opts: GraphOptions = {}): string[] {
  const steps = nodes.filter(n => n.final === undefined)
  const w = Math.max(Math.floor(width), MIN_WIDTH)
  const live = alarm(opts.live)
  const drawn = drawnLine(opts.drawn)?.text
  if (steps.length === 0) {
    const head = emptyHead(opts, w)
    const under = [drawn, live].filter((s): s is string => s !== undefined).join(' · ')
    return head.length === 0 ? [] : [head[0]!, ...(under !== '' ? [clip(under, w)] : [])]
  }
  const n = movingNode(nodes)
  const end = endLines(opts, w)[0]
  if (n === undefined) return [headerText(steps, w), ...[drawn, end, live].filter((s): s is string => s !== undefined).slice(0, 2).map(s => clip(s, w))]
  const word = ` · ${n.final !== undefined ? finalLabel(n.final, opts.phase, n.finalCi) : LABEL[n.state]}`
  const head = n.final !== undefined ? `${MARK[n.state]} ${n.title}` : `${MARK[n.state]} ${n.id}. ${shortStamps(n.title).replace(/\s+/g, ' ').trim()}`
  const least = cells(`${MARK[n.state]} ${n.id}. `) + 2
  const withPr = MOVING.includes(n.state) && n.pr !== undefined ? `${word} · #${n.pr}` : word
  const tail = w - cells(withPr) >= least ? withPr : word
  const room = w - cells(tail)
  const focus = n.final !== undefined ? clip(`${head}${tail}`, w) : room >= least ? `${clip(head, room)}${tail}` : clip(`${MARK[n.state]} ${n.id}.${tail}`, w)
  const why = (n.state === 'held' || n.state === 'blocked') && n.note !== undefined && /\((credentials|payment|human-decision|access|spec-ambiguous)\)/.test(n.note) ? noteLine(n.note) : undefined
  const third = [drawn, live, end, why].filter((s): s is string => s !== undefined).join(' · ')
  return [headerText(steps, w), focus, ...(third !== '' ? [clip(third, w)] : [])]
}

export function commandWidth(presentation: { columns?: number } | undefined): number {
  const columns = presentation?.columns
  return typeof columns === 'number' && Number.isFinite(columns) && columns > 0 ? Math.floor(columns) : 72
}

export function graphText(nodes: readonly GraphNode[], width = 72, opts: GraphOptions = {}): string {
  const blocks = graphBlocks(nodes, width, opts)
  return blocks.length === 0 ? EMPTY_GRAPH : blocks.flatMap(b => b.lines).join('\n')
}
