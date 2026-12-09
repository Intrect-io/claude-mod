import { expect, test } from 'claude-code/testing'

import type { GraphNode } from '../types'
import { cells, graphText } from './graph'
import { scrollTarget } from './pane'

const PANE = {
  plugin: 'auto-claude',
  component: 'Pane',
  requestId: 'auto-claude-graph',
  props: { title: 'auto-claude', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
} as const

const NODES: GraphNode[] = [
  { id: 1, title: 'add() returns a+b', state: 'merged', pr: 96, cost: { ms: 720_000, tokens: 84_000, model: 'opus·high' } },
  { id: 2, title: 'the graph pane draws from the node model, not from drawn text, at the width the pane is given', state: 'building', cost: { ms: 60_000, tokens: 4_000 } },
  { id: 3, title: 'sub() returns a-b', state: 'ci', pr: 97 },
  { id: 4, title: 'mul() returns a*b', state: 'blocked', note: 'the check never passed' },
  { id: 5, title: '그래프 뷰가 좁은 패널에서도 박스를 깨뜨리지 않고 제목을 두 줄까지 감싼다', state: 'pending' },
  { id: 0, title: 'Final check', state: 'pending', final: 'pending' },
]

const seeded = (on: Parameters<Parameters<typeof test>[1]>[1], value: unknown) => on('state.get', () => ({ value: { value, version: 1 } }) as never)

test('terminal and desktop mounts at 40 and 100 columns draw no line wider than the pane (1.31.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: NODES } })
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const bodyColumns of [40, 100]) {
      const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns } })
      const texts = await ui.findAll({ type: 'Text' })
      expect(texts.length).toBeGreaterThan(6)
      for (const t of texts) expect(cells(t.text)).toBeLessThanOrEqual(bodyColumns)
      await ui.unmount()
    }
  }
})

test('the pane draws what /auto-claude graph prints at the pane width, nothing cut by the viewport (1.31.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: NODES } })
  for (const bodyColumns of [40, 100]) {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns, scroll: { offset: 0, bodyRows: 3 } }, viewport: { rows: 5, columns: bodyColumns } } as never)
    const drawn = (await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')
    expect(drawn).toBe(graphText(NODES, bodyColumns))
    await ui.unmount()
  }
})

test('each node is drawn under the key node:<id>, the Final check node:0 (1.31.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: NODES } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const id of [1, 2, 3, 4, 5, 0]) expect((await ui.find({ type: 'Button', key: `node:${id}` }))?.type).toBe('Button')
  expect((await ui.find({ type: 'Button', key: 'node:2' }))?.text).toContain('◐ 2. the graph pane')
  expect((await ui.find({ type: 'Button', key: 'node:0' }))?.text).toBe('○ Final check · pending')
  await ui.unmount()
})

test('each node takes the colour of its state, the header and a head line bold (1.31.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: NODES } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns: 100 } })
  const text = async (pattern: RegExp) => (await ui.find({ type: 'Text', text: pattern }))!.props
  expect(await text(/^1\/5 merged/)).toMatchObject({ bold: true })
  expect(await text(/^● 1\. add/)).toMatchObject({ color: 'success' })
  expect((await text(/^● 1\. add/)).bold).toBeUndefined()
  expect(await text(/◐ 2\. the graph pane/)).toMatchObject({ color: 'suggestion', bold: true })
  expect(await text(/^│ {3}building/)).toMatchObject({ color: 'suggestion' })
  expect((await text(/^│ {3}building/)).bold).toBeUndefined()
  expect(await text(/◑ 3\. sub/)).toMatchObject({ color: 'warning' })
  expect(await text(/✕ 4\. mul/)).toMatchObject({ color: 'error' })
  // Pending has no colour of its own: the theme's text.
  expect((await text(/○ 5\. 그래프/)).color).toBeUndefined()
  expect((await text(/Final check/)).color).toBeUndefined()
  await ui.unmount()
})

test('what 1.30.0 stored as drawn text (graph-1) is declined: the pane says there is no run (1.31.0)', async ($, on) => {
  seeded(on, { shape: 'graph-1', value: '● 1. add\n○ 2. sub\n\n1/2 merged' })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const texts = await ui.findAll({ type: 'Text' })
    expect(texts.map(t => t.text)).toEqual(['No auto-claude run in this repository.'])
    await ui.unmount()
  }
})

test('with no run written, or a run with no milestones, the pane says there is no run', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: [] } })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toContain('No auto-claude run')
  await ui.unmount()
})

test('the pane is scrolled to the node being built once each time it changes, never twice for one node (1.31.0)', () => {
  const at = (building: number | undefined): GraphNode[] => NODES.map(n => ({ ...n, state: n.id === building ? 'building' : n.state === 'building' ? 'merged' : n.state }))
  let last: number | undefined
  const scrolled: number[] = []
  for (const building of [2, 2, 2, undefined, 2, 3, 3, 0, 0]) {
    const to = scrollTarget(at(building), last)
    if (to === undefined) continue
    last = to
    scrolled.push(to)
  }
  expect(scrolled).toEqual([2, 3, 0])
})
