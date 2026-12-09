import { expect, test } from 'claude-code/testing'

import { paneLines } from './pane'

const PANE = {
  plugin: 'auto-claude',
  component: 'Pane',
  requestId: 'auto-claude-graph',
  props: { title: 'auto-claude', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

test('the pane draws the graph text line by line, on every surface', async ($, on) => {
  on('state.get', () => ({ value: { value: { shape: 'graph-1', value: '● 1. add\n○ 2. sub\n\n1/2 merged' }, version: 1 } }))
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /1\. add/ }))?.text).toBe('● 1. add')
    expect((await ui.find({ type: 'Text', text: /1\/2 merged/ }))?.text).toBe('1/2 merged')
    await ui.unmount()
  }
})

test('with no graph written yet the pane says there is no run', async ($, on) => {
  // What an older shape stored is declined: the pane starts empty.
  on('state.get', () => ({ value: { value: { shape: 'graph-0', value: 'old' }, version: 1 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toContain('No auto-claude run')
  await ui.unmount()
})

test('each box takes its state colour, the head line is bold, the count is dim', () => {
  const lines = paneLines(['┌──┐', '│ ● 1. add │', '│   merged │', '└──┘', '  │', '┌──┐', '│ ◐ 2. sub │', '│   building │', '└──┘', '┌──┐', '│ ○ 3. mul │', '└──┘', '', '1/3 merged'].join('\n'))
  expect(lines[1]).toMatchObject({ color: 'success', bold: true })
  expect(lines[2]).toMatchObject({ color: 'success' })
  expect(lines[3]).toMatchObject({ color: 'success' })
  expect(lines[4]).toMatchObject({ color: 'inactive' })
  expect(lines[6]).toMatchObject({ color: 'suggestion', bold: true })
  expect(lines[7]).toMatchObject({ color: 'suggestion' })
  // A pending box has no colour of its own: the theme's text.
  expect(lines[10]!.color).toBeUndefined()
  expect(lines[13]).toMatchObject({ color: 'inactive' })
})
