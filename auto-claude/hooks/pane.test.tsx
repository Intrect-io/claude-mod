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

test('the header is bold, a box takes its state colour, rows take their own (1.30.0)', () => {
  const lines = paneLines(
    ['1/3 merged · 12m', '', '● 1. add · 12m', '┌──┐', '│ ◐ 2. sub │', '│   building │', '└──┘', '┌──┐', '│ ○ 3. mul │', '│   pending · next │', '└──┘', '○ Final check · pending'].join('\n'),
  )
  expect(lines[0]).toEqual({ text: '1/3 merged · 12m', bold: true })
  expect(lines[1]).toMatchObject({ color: 'inactive' })
  // A merged row is green, and a row is not bold.
  expect(lines[2]).toEqual({ text: '● 1. add · 12m', color: 'success' })
  // The whole box, top border included, takes the colour of its head; only the head is bold.
  expect(lines[3]).toMatchObject({ color: 'suggestion' })
  expect(lines[4]).toMatchObject({ color: 'suggestion', bold: true })
  expect(lines[5]).toEqual({ text: '│   building │', color: 'suggestion' })
  expect(lines[6]).toMatchObject({ color: 'suggestion' })
  // A pending box and a pending Final check have no colour of their own: the theme's text.
  expect(lines[7]!.color).toBeUndefined()
  expect(lines[8]).toEqual({ text: '│ ○ 3. mul │', bold: true })
  expect(lines[11]).toEqual({ text: '○ Final check · pending' })
})

test('a folded run of merged milestones and a Final check that passed or failed are coloured (1.30.0)', () => {
  const lines = paneLines(['9/9 merged', '', '● 1-6 · 6 merged', '● 7. seven', '● Final check · passed'].join('\n'))
  expect(lines.slice(2).map(l => l.color)).toEqual(['success', 'success', 'success'])
  expect(paneLines('0/1 merged\n\n✕ Final check · failed, runs again after the next round')[2]).toMatchObject({ color: 'error' })
})
