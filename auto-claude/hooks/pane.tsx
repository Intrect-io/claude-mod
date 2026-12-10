// The graph pane (1.28.0): the run drawn beside the chat, redrawn whenever the status piece is.
// show() in register.ts writes the nodes; this module draws them with the renderer that
// /auto-claude graph prints (graphBlocks), at the pane's own width.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { GraphNode, GraphView, NodeState } from '../types'
import { LABEL, detailLines, drawnLine, focusNode, glanceLines, graphBlocks, movingNode, nodeKey } from './graph'
import type { GraphOptions } from './graph'

export const GRAPH_PANE = 'auto-claude-graph'

// Each state in the theme's colour, so the pane follows the person's theme. Pending has none.
const STATE_COLOR: Record<NodeState, string | undefined> = {
  pending: undefined,
  waiting: 'inactive',
  building: 'suggestion',
  push: 'warning',
  ci: 'warning',
  fixing: 'warning',
  merged: 'success',
  approved: 'warning',
  held: 'error',
  blocked: 'error',
  'awaiting-human': 'permission',
}

export function scrollTarget(nodes: readonly GraphNode[], last: number | undefined): number | undefined {
  const target = movingNode(nodes)
  if (target === undefined || target.id === last) return undefined
  return focusNode(nodes) === target || target.state === 'fixing' || last === undefined ? target.id : undefined
}

export const scrollArgs = (id: number) => ({ in: GRAPH_PANE, to: { key: `block:${nodeKey(id)}` } })

const drawnColor = (opts: GraphOptions): string => (drawnLine(opts.drawn)?.stale === true ? 'error' : 'inactive')

export const glanceColor = (line: string, i: number, focus: string | undefined, opts: GraphOptions = {}): string | undefined =>
  i === 0 ? undefined : line.startsWith('!') ? 'error' : line.startsWith('■') ? 'inactive' : line.startsWith('drawn ') ? drawnColor(opts) : focus

export const buttonLabel = (node: GraphNode, open: boolean): string =>
  [`${node.id}. ${node.title}`, LABEL[node.state], ...(node.pr !== undefined ? [`PR #${node.pr}`] : []), open ? 'details open' : 'details closed'].join(' · ')

export type PaneLine = { text: string; color?: string; bold?: boolean }

export type PaneBlock = { key: string; id?: number; lines: PaneLine[] }

export function paneBlocks(nodes: readonly GraphNode[], columns: number, opts: GraphOptions = {}): PaneBlock[] {
  return graphBlocks(nodes, columns, opts).map(b => {
    if (b.key === 'header') {
      const end = b.lines.findIndex(t => t.startsWith('■'))
      const lines = b.lines.map((text, i): PaneLine => (i === 0 ? { text, bold: true } : text.startsWith('!') ? { text, color: 'error' } : text.startsWith('drawn ') ? { text, color: drawnColor(opts) } : end > 0 && i >= end && text !== '' ? { text, color: 'inactive' } : { text }))
      return { key: b.key, lines }
    }
    const color = b.state === undefined ? undefined : STATE_COLOR[b.state]
    const isBox = b.lines[0]?.startsWith('┌') === true
    const id = b.key.startsWith('node:') ? Number(b.key.slice(5)) : undefined
    return { key: b.key, ...(id !== undefined ? { id } : {}), lines: b.lines.map((text, i) => ({ text, ...(color !== undefined ? { color } : {}), ...(isBox && i === 1 ? { bold: true } : {}) })) }
  })
}

const graphView = atom({ plugin: 'auto-claude', key: 'graphView' } as const, null, { shape: 'graph-2' })

const openNodes = atom({ plugin: 'auto-claude', key: 'graphOpen' } as const, [] as number[], { shape: 'graph-open-1' })

export const DETAILS_HOTKEY = 'd'

export const toggled = (open: readonly number[], id: number): number[] => (open.includes(id) ? open.filter(n => n !== id) : [...open, id])

export const toggledAll = (open: readonly number[], ids: readonly number[]): number[] => (ids.every(id => open.includes(id)) ? [] : [...ids])

export const viewOptions = (view: Partial<GraphView> | null | undefined): GraphOptions => ({
  ...(view?.live !== undefined ? { live: view.live } : {}),
  ...(view?.phase !== undefined ? { phase: view.phase } : {}),
  ...(view?.why !== undefined ? { why: view.why } : {}),
  ...(view?.runNo !== undefined ? { runNo: view.runNo } : {}),
  ...(view?.drawn !== undefined ? { drawn: view.drawn } : {}),
})

export async function setGraphNodes($: EngineInterface, nodes: GraphNode[], opts: Omit<GraphView, 'nodes'> = {}): Promise<void> {
  const view: GraphView = { nodes, ...viewOptions(opts) }
  if (JSON.stringify(await read($, graphView)) !== JSON.stringify(view)) await update($, graphView, () => view)
}

export async function seeGraphView($: EngineInterface, now: number): Promise<void> {
  const view = await read($, graphView)
  if (view?.drawn === undefined || view.drawn.seen === now) return
  await update($, graphView, v => (v?.drawn === undefined ? v : { ...v, drawn: { ...v.drawn, seen: now } }))
}

export async function openGraphPane($: EngineInterface): Promise<boolean> {
  const opened = await $.ui.open({ id: GRAPH_PANE, title: 'auto-claude' }).catch(() => undefined)
  return opened?.isPlaced === true
}

export async function graphPaneOpen($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes().catch(() => [])).some(p => p.id === GRAPH_PANE)
}

export const NO_RUN = 'No auto-claude run in this repository.'

export const registerGraphPane = (on: Parameters<Register>[0]): void => {
  on('ui.render', { component: 'Pane', requestId: GRAPH_PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const view = await read($, graphView)
    const nodes = view?.nodes ?? []
    if (e.props.placement === 'widget') {
      const glance = glanceLines(nodes, e.props.bodyColumns, viewOptions(view))
      if (glance.length === 0) return (
        <Text key="no-run" color="inactive">
          {NO_RUN}
        </Text>
      )
      const focus = movingNode(nodes)
      const color = focus === undefined ? undefined : STATE_COLOR[focus.state]
      return (
        <Box key="glance" flexDirection="column">
          {glance.map((line, i) => (
            <Text key={`glance:${i}`} bold={i === 0 ? true : undefined} color={glanceColor(line, i, color, viewOptions(view))}>
              {line}
            </Text>
          ))}
        </Box>
      )
    }
    const blocks = paneBlocks(nodes, e.props.bodyColumns, viewOptions(view))
    if (blocks.length === 0) return (
        <Text key="no-run" color="inactive">
          {NO_RUN}
        </Text>
      )
    const open = await read($, openNodes)
    const pressable = (b: PaneBlock) => (b.id === undefined ? undefined : nodes.find(n => n.id === b.id && n.final === undefined))
    const ids = blocks.flatMap(b => (pressable(b) !== undefined ? [b.id!] : []))
    const text = (line: PaneLine, key: string) => (
      <Text key={key} color={line.color} bold={line.bold}>
        {line.text}
      </Text>
    )
    return (
      <Box key="graph" flexDirection="column">
        {e.props.isFocused ? (
          <Button key="details" plain hotkey={DETAILS_HOTKEY} onPress={() => update($, openNodes, o => toggledAll(o ?? [], ids))}>
            details
          </Button>
        ) : null}
        {blocks.map(b => {
          const node = pressable(b)
          const lines = b.lines.map((line, i) => text(line, `${b.key}:${i}`))
          if (node === undefined) return <Box key={`block:${b.key}`} flexDirection="column">{lines}</Box>
          const head = Math.max(b.lines.findIndex(l => l.bold === true), 0)
          return (
            <Box key={`block:${b.key}`} flexDirection="column">
              {b.lines.map((line, i) =>
                i === head ? (
                  <Button key={b.key} label={buttonLabel(node, open.includes(node.id))} plain onPress={() => update($, openNodes, o => toggled(o ?? [], node.id))}>
                    {text(line, `${b.key}:head`)}
                  </Button>
                ) : (
                  lines[i]
                ),
              )}
              {open.includes(node.id) ? detailLines(node, e.props.bodyColumns).map((line, i) => text({ text: line, color: 'inactive' }, `${b.key}:detail:${i}`)) : null}
            </Box>
          )
        })}
      </Box>
    )
  })
}
