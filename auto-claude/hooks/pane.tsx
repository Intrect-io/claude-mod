// The graph pane (1.28.0): the run drawn beside the chat, redrawn whenever the status piece is.
// show() in register.ts writes the nodes; this module draws them with the renderer that
// /auto-claude graph prints (graphBlocks), at the pane's own width.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { GraphNode, GraphView, NodeState } from '../types'
import { detailLines, graphBlocks } from './graph'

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
  held: 'error',
  blocked: 'error',
  'awaiting-human': 'permission',
}

export function scrollTarget(nodes: readonly GraphNode[], last: number | undefined): number | undefined {
  const building = nodes.find(n => n.state === 'building')?.id
  return building !== undefined && building !== last ? building : undefined
}

export type PaneLine = { text: string; color?: string; bold?: boolean }

export type PaneBlock = { key: string; id?: number; lines: PaneLine[] }

export function paneBlocks(nodes: readonly GraphNode[], columns: number): PaneBlock[] {
  return graphBlocks(nodes, columns).map(b => {
    if (b.key === 'header') return { key: b.key, lines: b.lines.map((text, i) => (i === 0 ? { text, bold: true } : { text })) }
    const color = b.state === undefined ? undefined : STATE_COLOR[b.state]
    const isBox = b.lines[0]?.startsWith('┌') === true
    const id = b.key.startsWith('node:') ? Number(b.key.slice(5)) : undefined
    return { key: b.key, ...(id !== undefined ? { id } : {}), lines: b.lines.map((text, i) => ({ text, ...(color !== undefined ? { color } : {}), ...(isBox && i === 1 ? { bold: true } : {}) })) }
  })
}

const graphView = atom({ plugin: 'auto-claude', key: 'graph' } as const, null, { shape: 'graph-2' })

const openNodes = atom({ plugin: 'auto-claude', key: 'graphOpen' } as const, [] as number[], { shape: 'graph-open-1' })

export const DETAILS_HOTKEY = 'd'

export const toggled = (open: readonly number[], id: number): number[] => (open.includes(id) ? open.filter(n => n !== id) : [...open, id])

export const toggledAll = (open: readonly number[], ids: readonly number[]): number[] => (ids.every(id => open.includes(id)) ? [] : [...ids])

export async function setGraphNodes($: EngineInterface, nodes: GraphNode[]): Promise<void> {
  const view: GraphView = { nodes }
  if (JSON.stringify(await read($, graphView)) !== JSON.stringify(view)) await update($, graphView, () => view)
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
    const blocks = view === null || view.nodes.length === 0 ? [] : paneBlocks(view.nodes, e.props.bodyColumns)
    if (view === null || blocks.length === 0) return <Text color="inactive">{NO_RUN}</Text>
    const open = await read($, openNodes)
    const ids = blocks.flatMap(b => (b.id !== undefined ? [b.id] : []))
    const text = (line: PaneLine) => (
      <Text color={line.color} bold={line.bold}>
        {line.text}
      </Text>
    )
    return (
      <Box flexDirection="column">
        <Button key="details" plain hotkey={DETAILS_HOTKEY} onPress={() => update($, openNodes, o => toggledAll(o ?? [], ids))}>
          details
        </Button>
        {blocks.map(b => {
          const node = b.id === undefined ? undefined : view.nodes.find(n => n.id === b.id)
          if (node === undefined) return <Box key={b.key} flexDirection="column">{b.lines.map(text)}</Box>
          const head = Math.max(b.lines.findIndex(l => l.bold === true), 0)
          return (
            <Box flexDirection="column">
              {b.lines.map((line, i) =>
                i === head ? (
                  <Button key={b.key} plain onPress={() => update($, openNodes, o => toggled(o ?? [], node.id))}>
                    {text(line)}
                  </Button>
                ) : (
                  text(line)
                ),
              )}
              {open.includes(node.id) ? detailLines(node, e.props.bodyColumns).map(line => text({ text: line, color: 'inactive' })) : null}
            </Box>
          )
        })}
      </Box>
    )
  })
}
