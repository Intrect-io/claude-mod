import { expect, test } from 'claude-code/testing'

import type { GraphNode } from '../types'
import { cells, graphText } from './graph'
import { scrollTarget } from './pane'
import { buttonLabel, scrollArgs } from './pane'

type Placement = 'dock' | 'inline' | 'widget' | 'full'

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
  for (const id of [1, 2, 3, 4, 5]) expect((await ui.find({ type: 'Button', key: `node:${id}` }))?.type).toBe('Button')
  expect((await ui.find({ type: 'Button', key: 'node:2' }))?.text).toContain('◐ 2. the graph pane')
  // Since 1.34.0 the Final check is a row of text, not a Button: it has no detail to open.
  expect(await ui.find({ type: 'Button', key: 'node:0' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /Final check/ }))?.text).toBe('○ Final check · pending')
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
  expect(await text(/^┌─ building/)).toMatchObject({ color: 'suggestion' })
  expect((await text(/^┌─ building/)).bold).toBeUndefined()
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
  // Nothing held or blocked: since 1.34.0 those come before the node being built.
  const at = (building: number | undefined): GraphNode[] => NODES.map(n => ({ ...n, state: n.id === building ? 'building' : n.state === 'building' || n.state === 'blocked' ? 'merged' : n.state }))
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

const HELD: GraphNode[] = NODES.map(n => (n.id === 3 ? { ...n, state: 'held', note: 'the PR touches a protected path' } : n.id === 4 ? { ...n, state: 'pending', note: undefined } : n))

const mount = ($: Parameters<Parameters<typeof test>[1]>[0], surface: 'terminal' | 'desktop', placement: string, bodyColumns: number, isFocused = false) =>
  $.ui.mount({ ...PANE, surface, props: { ...PANE.props, placement: placement as Placement, bodyColumns, isFocused } })

test('as a widget the pane draws a glance of at most 3 Text lines and no Button, on terminal and desktop at 40 and 100 (1.34.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: HELD } })
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const bodyColumns of [40, 100]) {
      const ui = await mount($, surface, 'widget', bodyColumns, true)
      const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
      expect(texts.length).toBeLessThanOrEqual(3)
      expect(await ui.findAll({ type: 'Button' })).toEqual([])
      expect(texts[0]).toMatch(/^1\/5 merged( · 13m · 88.0k tok)? · 1 held · 1 building$/)
      // The held milestone comes before the one being built, as one row with its state.
      expect(texts[1]).toMatch(/^✕ 3\. sub\(\) returns a-b · held$/)
      for (const t of texts) expect(cells(t)).toBeLessThanOrEqual(bodyColumns)
      await ui.unmount()
    }
  }
})

test('a widget with nothing waiting on a person shows the milestone being built, and one waiting for a person comes first (1.34.0)', async ($, on) => {
  let nodes: GraphNode[] = NODES.map(n => (n.id === 4 ? { ...n, state: 'pending', note: undefined } : n))
  on('state.get', () => ({ value: { value: { shape: 'graph-2', value: { nodes } }, version: 1 } }) as never)
  let ui = await mount($, 'desktop', 'widget', 60)
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)[1]).toMatch(/^◐ 2\. the graph pane draws from the node model.*· building$/)
  await ui.unmount()
  nodes = HELD.map(n => (n.id === 5 ? { ...n, state: 'awaiting-human' } : n))
  ui = await mount($, 'desktop', 'widget', 60)
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)[1]).toMatch(/^◈ 5\. .*· waits for a person$/)
  await ui.unmount()
})

test('docked, inline or in a seat it does not know, the pane draws the whole graph, its Final check a row of text (1.34.0)', { timeoutMs: 180_000 }, async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: NODES } })
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const placement of ['dock', 'inline', 'full', 'sidecar']) {
      for (const bodyColumns of [40, 100]) {
        const ui = await mount($, surface, placement, bodyColumns)
        expect((await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')).toBe(graphText(NODES, bodyColumns))
        expect((await ui.findAll({ type: 'Button' })).map(b => b.key)).toEqual(['node:1', 'node:2', 'node:3', 'node:4', 'node:5'])
        await ui.unmount()
      }
    }
  }
})

test('the details Button is drawn only while the pane has the keyboard (1.34.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: NODES } })
  for (const placement of ['dock', 'inline']) {
    const unfocused = await mount($, 'terminal', placement, 60, false)
    expect(await unfocused.find({ type: 'Button', key: 'details' })).toBeUndefined()
    await unfocused.unmount()
    const focused = await mount($, 'terminal', placement, 60, true)
    expect((await focused.find({ type: 'Button', key: 'details' }))?.props).toMatchObject({ hotkey: 'd' })
    await focused.unmount()
  }
})

test('every Box and Button the pane draws has its own key, and no Box is inside a Button (1.34.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: HELD } })
  for (const placement of ['dock', 'inline', 'widget']) {
    for (const bodyColumns of [40, 100]) {
      const ui = await mount($, 'desktop', placement, bodyColumns, true)
      const keyed = [...(await ui.findAll({ type: 'Box' })), ...(await ui.findAll({ type: 'Button' }))]
      expect(keyed.length).toBeGreaterThan(0)
      for (const el of keyed) expect(typeof el.key).toBe('string')
      expect(new Set(keyed.map(el => el.key)).size).toBe(keyed.length)
      for (const button of await ui.findAll({ type: 'Button' })) expect(JSON.stringify(button.children)).not.toContain('"Box"')
      await ui.unmount()
    }
  }
})

test('the pane scrolls to a node waiting for a person first, then a held or blocked one, then the one being built, once per change (1.34.0)', () => {
  const nodes = (states: Record<number, GraphNode['state']>): GraphNode[] => NODES.map(n => ({ ...n, state: states[n.id] ?? (n.final !== undefined ? 'pending' : 'merged') }))
  expect(scrollTarget(nodes({ 2: 'building', 4: 'blocked', 5: 'awaiting-human' }), undefined)).toBe(5)
  expect(scrollTarget(nodes({ 2: 'building', 3: 'held', 4: 'blocked' }), undefined)).toBe(3)
  expect(scrollTarget(nodes({ 2: 'building' }), undefined)).toBe(2)
  let last: number | undefined
  const scrolled: number[] = []
  for (const states of [{ 2: 'building' }, { 2: 'building', 4: 'blocked' }, { 2: 'building', 4: 'blocked' }, { 3: 'building', 4: 'blocked', 5: 'awaiting-human' }, { 3: 'building', 4: 'blocked' }, { 3: 'building' }] as Record<number, GraphNode['state']>[]) {
    const to = scrollTarget(nodes(states), last)
    if (to === undefined) continue
    last = to
    scrolled.push(to)
  }
  expect(scrolled).toEqual([2, 4, 5, 4, 3])
})

test('a live alarm kept with the nodes is drawn in the widget glance and under the graph header (1.39.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: HELD, live: '!stalled: CI stuck #97 45m' } })
  const widget = await mount($, 'terminal', 'widget', 60)
  const glance = (await widget.findAll({ type: 'Text' })).map(t => t.text)
  expect(glance).toHaveLength(3)
  expect(glance[2]).toBe('!stalled: CI stuck #97 45m')
  await widget.unmount()
  const dock = await mount($, 'terminal', 'dock', 60)
  const texts = (await dock.findAll({ type: 'Text' })).map(t => t.text)
  expect(texts.slice(0, 2)).toEqual([graphText(HELD, 60).split('\n')[0], '!stalled: CI stuck #97 45m'])
  await dock.unmount()
})

// The run of NODES after the person stopped it while milestone 2 was being built (1.40.0).
const STOPPED: GraphNode[] = NODES.map(n => (n.id === 2 ? { ...n, state: 'pending', interrupted: true, cost: { tokens: 4_000 } } : n))
const STOP_WHY = 'stopped by /auto-claude stop at 2026-12-10T09:14:00Z'

test('a stopped run draws the milestone it left pending with no clock, says how it stopped, and its Final check did not run (1.40.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: STOPPED, phase: 'stopped', why: STOP_WHY } })
  for (const bodyColumns of [40, 60, 100]) {
    const ui = await mount($, 'terminal', 'dock', bodyColumns)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(texts.join('\n')).toBe(graphText(STOPPED, bodyColumns, { phase: 'stopped', why: STOP_WHY }))
    expect(texts.some(t => t.includes('◐') || t.startsWith('┌─ building'))).toBe(false)
    expect(texts[0]).toMatch(/^1\/5 merged/)
    expect(texts[1]).toMatch(/^■ stopped: stopped by/)
    expect(texts.some(t => t.includes('stopped while building'))).toBe(true)
    expect(texts.at(-1)).toBe('○ Final check · not run · run stopped')
    expect(texts).not.toContain('○ Final check · pending')
    for (const t of texts) expect(cells(t)).toBeLessThanOrEqual(bodyColumns)
    await ui.unmount()
  }
  const ui = await mount($, 'terminal', 'dock', 40)
  expect((await ui.find({ type: 'Text', text: /^■ stopped/ }))?.props).toMatchObject({ color: 'inactive' })
  expect((await ui.find({ type: 'Text', text: /^at 12-10 09:14$/ }))?.props).toMatchObject({ color: 'inactive' })
  expect((await ui.find({ type: 'Button', key: 'node:2' }))?.text).toContain('○ 2. the graph pane')
  await ui.unmount()
})

test('a stopped or done run in the widget names how it ended on the glance, in at most 3 lines (1.40.0)', async ($, on) => {
  let view: Record<string, unknown> = { nodes: STOPPED, phase: 'stopped', why: STOP_WHY }
  on('state.get', () => ({ value: { value: { shape: 'graph-2', value: view }, version: 1 } }) as never)
  for (const bodyColumns of [30, 60]) {
    const ui = await mount($, 'desktop', 'widget', bodyColumns)
    const glance = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(glance.length).toBeLessThanOrEqual(3)
    expect(glance.some(t => t.startsWith('■ stopped') || t.includes(' · ■ stopped'))).toBe(true)
    for (const t of glance) expect(cells(t)).toBeLessThanOrEqual(bodyColumns)
    await ui.unmount()
  }
  const merged: GraphNode[] = NODES.map(n => (n.final !== undefined ? { ...n, state: 'merged', final: 'passed' } : { ...n, state: 'merged', note: undefined }))
  view = { nodes: merged, phase: 'done', why: 'the final check passed after 1 round(s)' }
  const ui = await mount($, 'desktop', 'widget', 60)
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['5/5 merged · 13m · 88.0k tok', '■ done: the final check passed after 1 round(s)'])
  await ui.unmount()
  const dock = await mount($, 'terminal', 'dock', 60)
  expect((await dock.findAll({ type: 'Text' })).map(t => t.text).at(-1)).toBe('● Final check · passed')
  await dock.unmount()
})

test('a standby run keeps the header an active run draws: no end line, the Final check as it was (1.40.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: NODES, phase: 'standby' } })
  for (const placement of ['dock', 'widget']) {
    const ui = await mount($, 'terminal', placement, 60)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(texts.some(t => t.includes('■'))).toBe(false)
    if (placement === 'dock') expect(texts.join('\n')).toBe(graphText(NODES, 60))
    await ui.unmount()
  }
})

test('a pane for a run planned with no milestones draws its header and alarm, not the text for no run (1.41.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: [], phase: 'plan', runNo: 3, live: '!stalled: idle 12m' } })
  for (const placement of ['dock', 'widget']) {
    const ui = await mount($, 'terminal', placement, 60)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(texts).toEqual(['planning run 3 · no milestones yet', '!stalled: idle 12m'])
    await ui.unmount()
  }
})

test('an approved PR in the pane is drawn in the warning colour and leaves the glance to what needs a person (1.42.0)', async ($, on) => {
  const nodes: GraphNode[] = HELD.map(n => (n.id === 3 ? { ...n, state: 'approved', note: 'approved · merges on the next tick' } : n))
  seeded(on, { shape: 'graph-2', value: { nodes } })
  const dock = await mount($, 'terminal', 'dock', 60)
  expect((await dock.find({ type: 'Text', text: /^┌─ approved · PR #97/ }))?.props).toMatchObject({ color: 'warning' })
  expect((await dock.find({ type: 'Text', text: /approved · merges on the next tick/ }))?.props).toMatchObject({ color: 'warning' })
  await dock.unmount()
  const widget = await mount($, 'terminal', 'widget', 60)
  expect((await widget.findAll({ type: 'Text' })).map(t => t.text)[1]).toMatch(/^◐ 2\. .*· building$/)
  await widget.unmount()
})

// NODES with nothing building or held: PR 97 fixes CI and PR 98 is in CI (1.44.0).
const SHIPPING: GraphNode[] = NODES.map(n => (n.id === 2 ? { ...n, state: 'merged' } : n.id === 3 ? { ...n, state: 'fixing', red: 1, note: 'typecheck failed' } : n.id === 4 ? { ...n, state: 'ci', pr: 98, note: undefined } : n))

test('the scroll names the whole box block:node:N, the Final check included, and falls back to the PR fixing CI (1.44.0)', async ($, on) => {
  expect(scrollArgs(2)).toEqual({ in: 'auto-claude-graph', to: { key: 'block:node:2' } })
  expect(scrollArgs(0)).toEqual({ in: 'auto-claude-graph', to: { key: 'block:node:0' } })
  seeded(on, { shape: 'graph-2', value: { nodes: NODES } })
  const ui = await mount($, 'terminal', 'dock', 60)
  const boxes = (await ui.findAll({ type: 'Box' })).map(b => b.key)
  for (const id of [1, 2, 3, 4, 5, 0]) expect(boxes).toContain(scrollArgs(id).to.key)
  await ui.unmount()
  expect(scrollTarget(SHIPPING, undefined)).toBe(3)
  expect(scrollTarget(SHIPPING, 2)).toBe(3)
  const inCi = SHIPPING.map(n => (n.id === 3 ? { ...n, state: 'merged' as const, note: undefined } : n))
  expect(scrollTarget(inCi, undefined)).toBe(4)
  expect(scrollTarget(inCi, 3)).toBeUndefined()
})

test('the widget draws a ! alarm in the error colour, a ■ end line inactive, and names the PR fixing CI when nothing is built (1.44.0)', async ($, on) => {
  let view: Record<string, unknown> = { nodes: HELD, live: '!stalled: CI stuck #97 45m' }
  on('state.get', () => ({ value: { value: { shape: 'graph-2', value: view }, version: 1 } }) as never)
  let ui = await mount($, 'terminal', 'widget', 60)
  expect((await ui.find({ type: 'Text', text: /^!stalled/ }))?.props).toMatchObject({ color: 'error' })
  expect((await ui.find({ type: 'Text', text: /^✕ 3\./ }))?.props).toMatchObject({ color: 'error' })
  await ui.unmount()
  view = { nodes: STOPPED, phase: 'stopped', why: STOP_WHY }
  ui = await mount($, 'terminal', 'widget', 60)
  expect((await ui.find({ type: 'Text', text: /^■ stopped/ }))?.props).toMatchObject({ color: 'inactive' })
  await ui.unmount()
  view = { nodes: SHIPPING }
  for (const surface of ['terminal', 'desktop'] as const) {
    ui = await mount($, surface, 'widget', 60)
    const glance = await ui.findAll({ type: 'Text' })
    expect(glance[1]?.text).toBe('◑ 3. sub() returns a-b · fixing CI · #97')
    expect(glance[1]?.props).toMatchObject({ color: 'warning' })
    await ui.unmount()
  }
})

test('each node button carries a label with its id, title, state word, PR and whether its details are open (1.44.0)', async ($, on) => {
  seeded(on, { shape: 'graph-2', value: { nodes: SHIPPING } })
  const ui = await mount($, 'desktop', 'dock', 60)
  expect((await ui.find({ type: 'Button', key: 'node:3' }))?.props).toMatchObject({ label: '3. sub() returns a-b · fixing CI · PR #97 · details closed' })
  expect((await ui.find({ type: 'Button', key: 'node:5' }))?.props).toMatchObject({ label: `5. ${NODES[4]!.title} · pending · details closed` })
  for (const button of await ui.findAll({ type: 'Button' })) expect(button.props.label).toMatch(/^\d+\. .+ · details closed$/)
  await ui.unmount()
  expect(buttonLabel(SHIPPING[3]!, true)).toBe('4. mul() returns a*b · in CI · PR #98 · details open')
})

const drawnAt = (seenMs: number) => ({ at: 0, seen: seenMs, by: 'here', owner: 'there', pulseMs: 30_000 })

test('a snapshot pane draws drawn Nm ago under the header past two pulses, in the error colour past the stale limit (1.46.0)', async ($, on) => {
  let view: Record<string, unknown> = { nodes: NODES, drawn: drawnAt(60_000) }
  on('state.get', () => ({ value: { value: { shape: 'graph-2', value: view }, version: 1 } }) as never)
  let ui = await mount($, 'terminal', 'dock', 60)
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text).join('\n')).toBe(graphText(NODES, 60))
  await ui.unmount()
  view = { nodes: NODES, drawn: drawnAt(5 * 60_000) }
  ui = await mount($, 'terminal', 'dock', 60)
  let texts = await ui.findAll({ type: 'Text' })
  expect(texts[1]?.text).toBe('drawn 5m ago')
  expect(texts[1]?.props).toMatchObject({ color: 'inactive' })
  await ui.unmount()
  view = { nodes: NODES, drawn: drawnAt(12 * 60_000), live: '!stalled: orphaned 12m' }
  ui = await mount($, 'terminal', 'dock', 60)
  texts = await ui.findAll({ type: 'Text' })
  expect(texts.slice(1, 3).map(t => t.text)).toEqual(['drawn 12m ago', '!stalled: orphaned 12m'])
  expect(texts[1]?.props).toMatchObject({ color: 'error' })
  await ui.unmount()
})

test('the widget of a session that does not own the run names how old its snapshot is, in at most 3 lines (1.46.0)', async ($, on) => {
  let view: Record<string, unknown> = { nodes: NODES, drawn: drawnAt(12 * 60_000) }
  on('state.get', () => ({ value: { value: { shape: 'graph-2', value: view }, version: 1 } }) as never)
  for (const bodyColumns of [30, 60]) {
    const ui = await mount($, 'desktop', 'widget', bodyColumns)
    const glance = await ui.findAll({ type: 'Text' })
    expect(glance.length).toBeLessThanOrEqual(3)
    const line = glance.find(t => t.text.startsWith('drawn 12m ago'))
    expect(line?.props).toMatchObject({ color: 'error' })
    for (const t of glance) expect(cells(t.text)).toBeLessThanOrEqual(bodyColumns)
    await ui.unmount()
  }
  view = { nodes: NODES, drawn: drawnAt(0) }
  const ui = await mount($, 'desktop', 'widget', 60)
  expect((await ui.findAll({ type: 'Text' })).some(t => t.text.includes('drawn '))).toBe(false)
  await ui.unmount()
})
