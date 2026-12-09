// The run as a graph (1.28.0): the milestones of goals.md as nodes in the order they start,
// each with where it stands now (waiting, building, in CI, merged, held, blocked), and the
// PRs the run adopted beside them. Pure: the queue, the ship items and the milestone being
// built go in, text comes out. The idea of a drawn run is oh-my-hermes' dag-ulw (MIT); the
// model is this repository's own.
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
export function buildGraph(items: readonly QueueItem[], ships: readonly ShipItem[], building: string | undefined, isReady: (item: QueueItem) => boolean = i => i.after === undefined, costs: Readonly<Record<string, NodeCost>> = {}): GraphNode[] {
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
  return nodes
}

function costText(c: NodeCost | undefined): string | undefined {
  if (c === undefined) return undefined
  const parts = [...(c.ms !== undefined ? [shortDuration(c.ms)] : []), ...(c.tokens !== undefined && c.tokens > 0 ? [`${shortCount(c.tokens)} tok`] : []), ...(c.model !== undefined ? [c.model] : [])]
  return parts.length > 0 ? parts.join(' · ') : undefined
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, Math.max(n - 1, 1))}…`)

// A vertical graph: one box per node, a line between, the first pending node marked next.
export function graphText(nodes: readonly GraphNode[], width = 72): string {
  if (nodes.length === 0) return 'The queue is empty: no milestones to draw.'
  const inner = Math.max(width - 4, 30)
  const next = nodes.find(n => n.state === 'pending')?.id
  const out: string[] = []
  for (const [i, n] of nodes.entries()) {
    const tag = [LABEL[n.state], ...(n.pr !== undefined ? [`PR #${n.pr}`] : []), ...(n.adopted === true ? ['adopted'] : []), ...(n.id === next ? ['next'] : [])].join(' · ')
    const head = `${MARK[n.state]} ${n.id}. ${n.title}`
    out.push(`┌${'─'.repeat(inner + 2)}┐`)
    out.push(`│ ${clip(head, inner).padEnd(inner)} │`)
    out.push(`│ ${clip(`  ${tag}`, inner).padEnd(inner)} │`)
    const spent = costText(n.cost)
    if (spent !== undefined) out.push(`│ ${clip(`  ${spent}`, inner).padEnd(inner)} │`)
    if (n.waitsOn !== undefined) out.push(`│ ${clip(`  waits: ${n.waitsOn}`, inner).padEnd(inner)} │`)
    if (n.note !== undefined) out.push(`│ ${clip(`  ${n.note.replace(/\s+/g, ' ')}`, inner).padEnd(inner)} │`)
    out.push(`└${'─'.repeat(inner + 2)}┘`)
    if (i < nodes.length - 1) out.push(`${' '.repeat(2)}│`)
  }
  const done = nodes.filter(n => n.state === 'merged').length
  out.push('', `${done}/${nodes.length} merged`)
  return out.join('\n')
}
