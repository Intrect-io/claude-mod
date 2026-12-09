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

// The glyph of a node's head: in a box (`│ ◐ 3. …`) or as a row (`● 1. …`, `● 1-9 · …`,
// `○ Final check · …`).
const glyphOf = (line: string): string | undefined => line.match(/^(?:│ )?(\S) (?:\d+[.-]|Final check)/)?.[1]

// The header is bold; a box takes the colour of its head's glyph, the head line bold; a row
// (a merged milestone, the Final check) takes its own glyph's colour; the rest is dim.
export function paneLines(text: string): PaneLine[] {
  const lines = text.split('\n')
  let color: string | undefined
  let inBox = false
  return lines.map((line, i) => {
    const tinted = (extra: Partial<PaneLine> = {}): PaneLine => ({ text: line, ...(color !== undefined ? { color } : {}), ...extra })
    if (line.startsWith('┌')) {
      inBox = true
      color = GLYPH_COLOR[glyphOf(lines[i + 1] ?? '') ?? '']
      return tinted()
    }
    if (line.startsWith('└')) {
      inBox = false
      return tinted()
    }
    if (inBox) return tinted(lines[i - 1]?.startsWith('┌') === true ? { bold: true } : {})
    const glyph = glyphOf(line)
    if (glyph !== undefined) return { text: line, ...(GLYPH_COLOR[glyph] !== undefined ? { color: GLYPH_COLOR[glyph] } : {}) }
    return i === 0 ? { text: line, bold: true } : { text: line, color: 'inactive' }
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
