// The graph pane (1.28.0): the run drawn beside the chat, redrawn whenever the status piece is
// (show() in register.ts writes the text; this module only holds and draws it). The same text
// is what /auto-claude graph prints, so a narrow terminal loses nothing.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

export const GRAPH_PANE = 'auto-claude-graph'

// The theme colour of each state's glyph, so the pane follows the person's theme (green merged,
// blue building, yellow shipping, red held or blocked, grey waiting).
const GLYPH_COLOR: Record<string, string> = { '●': 'success', '◐': 'suggestion', '◑': 'warning', '◌': 'inactive', '✕': 'error', '◈': 'permission' }

export type PaneLine = { text: string; color?: string; bold?: boolean }

// A box takes the colour of its head line's glyph; the connectors and the count are dim.
export function paneLines(text: string): PaneLine[] {
  let color: string | undefined
  return text.split('\n').map(line => {
    if (line.startsWith('┌')) color = undefined
    const head = line.match(/^│ (\S) \d+\. /)
    if (head !== null) color = GLYPH_COLOR[head[1]!]
    if (head !== null) return { text: line, ...(color !== undefined ? { color } : {}), bold: true }
    if (line.startsWith('│ ') || line.startsWith('┌') || line.startsWith('└')) return { text: line, ...(color !== undefined ? { color } : {}) }
    return { text: line, color: 'inactive' }
  })
}

const graphText = atom({ plugin: 'auto-claude', key: 'graph' } as const, '', { shape: 'graph-1' })

export async function setGraphText($: EngineInterface, text: string): Promise<void> {
  if ((await read($, graphText)) !== text) await update($, graphText, () => text)
}

export async function openGraphPane($: EngineInterface): Promise<boolean> {
  const opened = await $.ui.open({ id: GRAPH_PANE, title: 'auto-claude' }).catch(() => undefined)
  return opened?.isPlaced === true
}

export async function graphPaneOpen($: EngineInterface): Promise<boolean> {
  return (await $.ui.panes().catch(() => [])).some(p => p.id === GRAPH_PANE)
}

export const registerGraphPane = (on: Parameters<Register>[0]): void => {
  on('ui.render', { component: 'Pane', requestId: GRAPH_PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const text = await read($, graphText)
    const lines = text === '' ? [{ text: 'No auto-claude run in this repository.', color: 'inactive' }] : paneLines(text)
    const room = Math.max(1, (e.viewport?.rows ?? 24) - 2)
    return (
      <Box flexDirection="column">
        {lines.slice(0, room).map(line => (
          <Text color={line.color} bold={line.bold}>
            {line.text}
          </Text>
        ))}
      </Box>
    )
  })
}
