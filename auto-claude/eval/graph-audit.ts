// Created: 2026-12-09
// Purpose: The instrument for the graph view (`/auto-claude graph` and its pane). It draws real
//   and synthetic queues with buildGraph and graphText from hooks/graph.ts at several widths and
//   checks sixteen invariants. Nobody watches the pane during an unattended run, so each
//   improvement to the drawing is held to a command that can fail:
//     width   no drawn line is wider than the width it was drawn for (Bun.stringWidth cells)
//     title   for every line not marked [x], by its position in the queue, the first 24
//             characters of its condition (whitespace collapsed) read in order from its node's
//             text lines (its box, or its one-line row) joined by single spaces. A node the
//             renderer leaves out fails. Joining adds a space at each wrap, so a title wrapped in
//             the middle of a word fails: wrap at spaces and clip a word longer than the line.
//     focus   in the 20-line case (lines 1-14 done, 15 building) drawn at 60 columns, node 15 is
//             the only building node and its head is drawn once, among the first 20 lines
//     header  the first drawn line carries N/M: N the lines marked [x], M every line of the queue,
//             where a CI fix line (plan.ts fixLine: `Make PR #N ("...") pass again: ...` or
//             `Make branch B (...`) is part of its parent milestone and counts in neither
//     final   the last node head drawn (a glyph, then a name) is exactly "Final check"
//     distinct  two lines not marked [x] whose conditions differ never draw the same node text
//             once their `N.` heads are stripped
//     urgent  in a drawing with a held, blocked or awaiting-human node, the first line names each
//             such count (`1 held`, `2 blocked`, `1 waits for a person`) at 40 columns and wider,
//             and at least one of them at 30
//     next    in the synthetic queue at 40 columns, the head of the next node (the first pending
//             one) is among the first 20 lines; real-20261122-defects-unbuilt with every line open
//             and nothing building takes at most 15 lines at 72 columns
//     note    a blocked or held node whose note names a deferral category, as in
//             `(spec-ambiguous)`, shows that category at 30, 40, 60 and 100 columns; a waiting
//             node of real-20261129-phase1b at 72 columns shows the last word of its wait command,
//             or how long it has waited
//     tally   at 30, 40, 60 and 100 columns the first line holds no bare `+N`: a count that does
//             not fit is a number followed by a word, as in `5 more`
//     glance  glanceLines at 30 and 60 columns is at most 3 lines and names the focus node's state
//             (`waits for a person`, `held`, `blocked`, `building`), and for a blocked or held node
//             whose note names a deferral category, that category
//     waits   at 40, 60 and 100 columns every waiting node, boxed or a row, shows the last word of
//             its wait command or how long it has waited
//     frame   at 40 columns every box has at most one line that carries none of its node's text:
//             its border rules (top and bottom, a state tag on the rule included) and any line of
//             frame alone count, so a box keeps one border and spends no line on bare frame
//     why     at 40 columns a blocked or held node whose note reads `(category): reason` shows the
//             first three words of the reason, in order
//     stamps  at 30, 40, 60 and 100 columns no drawn line carries a raw ISO timestamp
//             (`YYYY-MM-DDTHH:MM`)
//     own     at 30, 40, 60 and 100 columns a node whose title opens with `…` (a prefix shared with
//             the node above, elided) shows at least three words of its own that are not a timestamp
//   Every queue, the focus case included, is drawn under width, title, header, final, distinct,
//   urgent and note at 30, 60 and 100 (urgent and note at 40 too).
//   The definitions and thresholds above are fixed. A later renderer may change the layout, so
//   the adapter (draw) and the layout readers (unframe, nodeLines, idAbove, nodeText,
//   headIndexes, lastHead) may be updated to read it, but nothing in INVARIANTS may be loosened.
// Dependencies: bun.
// Test Status: run by the auto-claude milestone checks from 2026-12-09 (run 56 onward).
// Usage (from the repository root):
//   bun auto-claude/eval/graph-audit.ts                     report, write graph-audit.json, exit 0
//   bun auto-claude/eval/graph-audit.ts --require a,b,...   exit 1 when a named invariant fails
//                                                           (writes nothing; exit 2 on no or unknown names)
//   bun auto-claude/eval/graph-audit.ts --gallery           write auto-claude/docs/graph-gallery.md
//   bun auto-claude/eval/graph-audit.ts --gallery --check   exit 1 when the gallery is not current
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildGraph, focusNode, glanceLines, graphText } from '../hooks/graph'
import type { GraphNode } from '../hooks/graph'
import { parseQueue } from '../hooks/queue'
import type { QueueItem } from '../hooks/queue'
import type { ShipItem } from '../types'

const HERE = import.meta.dir
const QUEUES = join(HERE, 'graph-queues')
const REPORT = join(HERE, 'graph-audit.json')
const GALLERY = join(HERE, '..', 'docs', 'graph-gallery.md')
const AUDIT_WIDTHS = [30, 60, 100]
const GALLERY_WIDTHS = [40, 72, 110]
const TITLE_CHARS = 24
const FOCUS_WIDTH = 60
const FOCUS_LINES = 20
const NEXT_WIDTH = 40
const NEXT_LINES = 20
const OPEN_WIDTH = 72
const OPEN_LINES = 15
const URGENT_WIDTHS = [40, 60, 100]
const NOTE_WIDTHS = [30, 40, 60, 100]
const TALLY_WIDTHS = [30, 40, 60, 100]
const GLANCE_WIDTHS = [30, 60]
const GLANCE_LINES = 3
const WAITS_WIDTHS = [40, 60, 100]
const FRAME_WIDTH = 40
const WHY_WIDTH = 40
const WHY_WORDS = 3
const OWN_WORDS = 3
const NAMES = ['width', 'title', 'focus', 'header', 'final', 'distinct', 'urgent', 'next', 'note', 'tally', 'glance', 'waits', 'frame', 'why', 'stamps', 'own'] as const
type Name = (typeof NAMES)[number]

// What the run tells the renderer beside the queue: the milestone being built, the ship items,
// the waits that are over, the state of the run's Final check, and the CI fix lines' parents.
type Scenario = {
  name: string
  items: QueueItem[]
  ships: ShipItem[]
  building?: string
  ready: Set<string>
  final: 'pending' | 'running' | 'passed' | 'failed'
  fixes?: Record<string, string>
}

// A queue file may open with `<!-- graph-audit: {json} -->` naming building, ships, ready and fixes.
type Directive = { building?: string; ships?: Partial<ShipItem>[]; ready?: string[]; fixes?: Record<string, string> }

function directive(text: string): Directive {
  const m = text.match(/<!--\s*graph-audit:\s*([\s\S]*?)-->/)
  if (m === null) return {}
  try {
    return JSON.parse(m[1]!) as Directive
  } catch (err) {
    // A broken directive is a defect of the instrument: drawn without it, and named loudly.
    console.error(`graph-audit: a graph-audit directive does not parse: ${err instanceof Error ? err.message : String(err)}`)
    return {}
  }
}

const ship = (s: Partial<ShipItem>): ShipItem => ({ goal: '', headRef: 'goal/x', branch: 'goal/x', state: 'push', red: 0, since: 0, ...s }) as ShipItem

function queueScenarios(): Scenario[] {
  const files = readdirSync(QUEUES).filter(f => f.endsWith('.md')).sort()
  const out: Scenario[] = []
  for (const file of files) {
    const text = readFileSync(join(QUEUES, file), 'utf8')
    const d = directive(text)
    const items = parseQueue(text)
    const name = file.replace(/\.md$/, '')
    out.push({ name, items, ships: (d.ships ?? []).map(ship), ...(d.building !== undefined ? { building: d.building } : {}), ready: new Set(d.ready ?? []), final: 'pending', ...(d.fixes !== undefined ? { fixes: d.fixes } : {}) })
    // The same real queue replayed mid-run: every line open again, the first one being built.
    // Archived queues are mostly done, and done lines are exempt from the title invariant; the
    // replay puts their real conditions (200 to 900 characters) in front of it.
    if (name.startsWith('real-') && items.length > 0) {
      const open = items.map(i => ({ ...i, mark: ' ' as const, note: undefined }))
      out.push({ name: `${name} (replayed: line 1 building)`, items: open, ships: [], building: open[0]!.condition, ready: new Set(), final: 'pending' })
    }
  }
  return out
}

// The 20-line case for focus: real conditions as written, lines 1-14 done, line 15 building,
// 16-20 pending.
function focusScenario(): Scenario {
  const pool = readdirSync(QUEUES)
    .filter(f => f.startsWith('real-') && f.endsWith('.md'))
    .sort()
    .flatMap(f => parseQueue(readFileSync(join(QUEUES, f), 'utf8')).map(i => i.condition))
  const items: QueueItem[] = Array.from({ length: 20 }, (_, i) => ({
    line: i + 1,
    mark: i < 14 ? ('x' as const) : (' ' as const),
    condition: pool[i % Math.max(pool.length, 1)] ?? 'a milestone',
    check: 'true',
  }))
  return { name: 'focus (20 lines, 14 done, 15 building)', items, ships: [], building: items[14]!.condition, ready: new Set(), final: 'pending' }
}

// The adapter: how the audit asks the renderer for a drawing. The sixth argument carries the
// Final check's state (the renderer before 1.30.0 ignores it).
function draw(s: Scenario, width: number): { nodes: GraphNode[]; text: string } {
  const isReady = (i: QueueItem) => i.after === undefined || s.ready.has(i.condition)
  const build = buildGraph as unknown as (...args: unknown[]) => GraphNode[]
  // The building node carries what a live run draws for it: register.ts milestoneCosts gives the
  // current milestone its time and tokens so far.
  const costs = s.building === undefined ? {} : { [s.building]: { ms: 25 * 60_000, tokens: 310_000 } }
  const nodes = build(s.items, s.ships, s.building, isReady, costs, { final: s.final, ...(s.fixes !== undefined ? { fixes: s.fixes } : {}) })
  return { nodes, text: graphText(nodes, width) }
}

// --- Layout readers (may follow the layout; the invariants below may not change). ---

// A drawn line with its box frame taken off (square or rounded corners), trimmed.
const unframe = (line: string) => line.replace(/^[│|] ?/, '').replace(/ ?[│|]$/, '').trim()
const isTop = (line: string) => /^[┌╭]/.test(line)
const isBottom = (line: string) => /^[└╰]/.test(line)

// A node's head, boxed or as a one-line row: its glyph (one or more non-space characters), then
// `N.` for a milestone (its title on the same line or from the next) or `Final check` for the
// run's end.
const headOf = (id: number) => new RegExp(`^\\S+ ${id}\\.(?:\\s|$)`, 'u')
const ANY_HEAD = /^\S+ (\d+\.(\s|$)|Final check\b)/u

// The lines of node `id`: its box's lines (frame taken off) when it is boxed, else its row and
// the indented line that carries its title on (1.33.0).
function nodeLines(text: string, id: number): string[] | undefined {
  const lines = text.split('\n')
  const at = lines.findIndex(line => headOf(id).test(unframe(line)))
  if (at < 0) return undefined
  const top = lines.slice(0, at + 1).findLastIndex(isTop)
  const inBox = top >= 0 && lines.slice(top + 1, at + 1).every(line => line.startsWith('│'))
  if (!inBox) {
    const more = lines.slice(at + 1).findIndex(line => !/^ {2}\S/.test(line))
    return lines.slice(at, more < 0 ? undefined : at + 1 + more).map(unframe)
  }
  const end = lines.findIndex((line, i) => i > at && !line.startsWith('│'))
  return lines.slice(at, end < 0 ? undefined : end).map(unframe)
}

// The id of the node whose head is drawn nearest above node `id`'s.
function idAbove(text: string, id: number): number | undefined {
  const lines = text.split('\n').map(unframe)
  const at = lines.findIndex(line => headOf(id).test(line))
  const above = lines.slice(0, Math.max(at, 0)).findLast(line => /^\S+ \d+\.(\s|$)/u.test(line))
  return above === undefined ? undefined : Number(/^\S+ (\d+)\./u.exec(above)![1])
}

// The text of node `id`, head prefix taken off, its lines joined by single spaces. A title the
// renderer opens with `…` (1.33.0) starts as the node drawn above it does, so it is read as that
// node's text followed by its own.
function nodeText(text: string, id: number): string | undefined {
  const lines = nodeLines(text, id)
  if (lines === undefined) return undefined
  const [head, ...rest] = lines
  const own = [head!.replace(headOf(id), ''), ...rest].join(' ').replace(/\s+/g, ' ').trim()
  if (!own.startsWith('… ')) return own
  const above = idAbove(text, id)
  const before = above === undefined ? undefined : nodeText(text, above)
  return before === undefined ? own : `${before} ${own.slice(2)}`
}

// Every drawn line index that holds node `id`'s head.
const headIndexes = (text: string, id: number) =>
  text.split('\n').flatMap((line, i) => (headOf(id).test(unframe(line)) ? [i] : []))

// The last node head drawn, boxed or not.
const lastHead = (text: string) => text.split('\n').map(unframe).filter(l => ANY_HEAD.test(l)).at(-1)

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

// --- The invariants: fixed definitions and thresholds. ---

type Result = { pass: boolean; failures: string[] }

// A CI fix line, as plan.ts fixLine writes it: part of its parent milestone, not one of its own.
const FIX_LINE = /^Make (?:PR #\d+|branch \S+) \(/
const milestonesOf = (s: Scenario) => s.items.filter(i => !FIX_LINE.test(i.condition))
// What the header must count: the milestone lines done ([x]) out of every milestone line.
const doneOf = (s: Scenario) => milestonesOf(s).filter(i => i.mark === 'x').length

// The counts urgent looks for, by node state.
const URGENT: Record<string, string> = { 'awaiting-human': 'waits for a person', held: 'held', blocked: 'blocked' }
// The categories a deferral carries in its note, as `deferred <stamp> (category): reason`.
const CATEGORY = /\((credentials|payment|human-decision|access|spec-ambiguous)\)/
// How long a wait has run, as in `waiting 3h` or `waited 2d 4h`.
const WAITED = /\bwait(?:s|ed|ing)?\b\D{0,12}\b\d+\s?(?:s|m|h|d)\b/
// The state words a glance names for its focus node.
const STATE_WORDS: Record<string, string> = { 'awaiting-human': 'waits for a person', held: 'held', blocked: 'blocked', building: 'building' }
// A raw ISO timestamp, and any timestamp a reader would not count as a word of a title.
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const STAMP_WORD = /^(?:\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?|\d{2}-\d{2}|\d{2}:\d{2}(?::\d{2})?Z?|[\d:.TZ-]+…?)$/
// A drawn line that is only frame: box characters and spaces.
const isFrameOnly = (line: string) => line.replace(/[┌┐└┘╭╮╰╯│├┤─\s]/g, '') === ''
// The words of a node's own text (its title before any expansion from the node above).
function ownText(text: string, id: number): string | undefined {
  const lines = nodeLines(text, id)
  if (lines === undefined) return undefined
  const [head, ...rest] = lines
  return collapse([head!.replace(headOf(id), ''), ...rest].join(' '))
}
// The waiting nodes of a drawing, with what each shows: the last word of its wait, or a time.
function waitFailures(s: Scenario, w: number): string[] {
  const { nodes, text } = draw(s, w)
  return nodes.flatMap(n => {
    if (n.state !== 'waiting') return []
    const last = collapse(n.waitsOn ?? '').split(' ').at(-1) ?? ''
    const got = nodeText(text, n.id) ?? ''
    return (last !== '' && got.includes(last)) || WAITED.test(got) ? [] : [`${s.name} @${w}: node ${n.id} shows neither "${last}" nor how long it has waited`]
  })
}

const INVARIANTS: Record<Name, (all: Scenario[], focus: Scenario) => string[]> = {
  width: all =>
    all.flatMap(s =>
      AUDIT_WIDTHS.flatMap(w =>
        draw(s, w)
          .text.split('\n')
          .flatMap((line, i) => (Bun.stringWidth(line) > w ? [`${s.name} @${w}: line ${i + 1} is ${Bun.stringWidth(line)} cells`] : [])),
      ),
    ),
  // Every line not marked [x], by its queue position: a node the renderer leaves out, or a state
  // it gives the line, does not exempt it.
  title: all =>
    all.flatMap(s =>
      AUDIT_WIDTHS.flatMap(w => {
        const { text } = draw(s, w)
        return s.items.flatMap((item, i) => {
          if (item.mark === 'x') return []
          const id = i + 1
          const want = collapse(item.condition).slice(0, TITLE_CHARS)
          const got = nodeText(text, id)
          if (got === undefined) return [`${s.name} @${w}: node ${id} is not drawn`]
          return got.startsWith(want) ? [] : [`${s.name} @${w}: node ${id} reads "${got.slice(0, TITLE_CHARS + 8)}", want "${want}"`]
        })
      }),
    ),
  // Line 15 is the one being built; its head is drawn once, within the first 20 lines.
  focus: (_, f) => {
    const { nodes, text } = draw(f, FOCUS_WIDTH)
    const building = nodes.filter(n => n.state === 'building').map(n => n.id)
    if (building.length !== 1 || building[0] !== 15) return [`${f.name}: the building node is ${JSON.stringify(building)}, want [15]`]
    const at = headIndexes(text, 15)
    if (at.length !== 1) return [`${f.name}: node 15's head is drawn ${at.length} times, want once`]
    return at[0]! < FOCUS_LINES ? [] : [`${f.name} @${FOCUS_WIDTH}: node 15's head is line ${at[0]! + 1}, want within ${FOCUS_LINES}`]
  },
  // The first line carries N/M: N the lines done, M every line of the queue.
  header: all =>
    all.flatMap(s =>
      AUDIT_WIDTHS.flatMap(w => {
        const first = draw(s, w).text.split('\n')[0] ?? ''
        const want = `${doneOf(s)}/${milestonesOf(s).length}`
        return new RegExp(`(^|[^\\d])${want}([^\\d]|$)`).test(first) ? [] : [`${s.name} @${w}: first line is "${first.slice(0, 48)}", want ${want} in it`]
      }),
    ),
  // The last node head drawn is the Final check: a glyph, then exactly that name.
  final: all =>
    all.flatMap(s =>
      AUDIT_WIDTHS.flatMap(w => {
        const last = lastHead(draw(s, w).text) ?? ''
        return /^\S+ Final check\b/u.test(last) ? [] : [`${s.name} @${w}: the last node is "${collapse(last).slice(0, 40)}"`]
      }),
    ),
  // Two open lines that say different things never draw the same node.
  distinct: all =>
    all.flatMap(s =>
      AUDIT_WIDTHS.flatMap(w => {
        const { text } = draw(s, w)
        const open = s.items.flatMap((item, i) => (item.mark === 'x' ? [] : [{ id: i + 1, condition: collapse(item.condition), drawn: nodeText(text, i + 1) }]))
        return open.flatMap((a, i) =>
          open
            .slice(i + 1)
            .filter(b => a.drawn !== undefined && a.drawn === b.drawn && a.condition !== b.condition)
            .map(b => `${s.name} @${w}: nodes ${a.id} and ${b.id} both read "${a.drawn!.slice(0, 40)}"`),
        )
      }),
    ),
  // What waits on a person is counted on the first line: each count from 40 columns, one at 30.
  urgent: all =>
    all.flatMap(s => {
      const nodes = draw(s, OPEN_WIDTH).nodes
      const counts = Object.entries(URGENT).flatMap(([state, words]) => {
        const n = nodes.filter(node => node.state === state).length
        return n > 0 ? [`${n} ${words}`] : []
      })
      if (counts.length === 0) return []
      const named = (first: string) => counts.filter(c => new RegExp(`(^|[^\\d])${c}\\b`).test(first))
      const wide = URGENT_WIDTHS.flatMap(w => {
        const first = draw(s, w).text.split('\n')[0] ?? ''
        const missing = counts.filter(c => !named(first).includes(c))
        return missing.length === 0 ? [] : [`${s.name} @${w}: first line "${first.slice(0, 60)}" does not name ${missing.join(', ')}`]
      })
      const first30 = draw(s, 30).text.split('\n')[0] ?? ''
      return [...wide, ...(named(first30).length > 0 ? [] : [`${s.name} @30: first line "${first30}" names none of ${counts.join(', ')}`])]
    }),
  // The node that starts next is on the first screen, and an unstarted queue fits on one.
  next: all => {
    const out: string[] = []
    const synthetic = all.find(s => s.name === 'synthetic')
    if (synthetic === undefined) out.push('synthetic: the queue is missing')
    else {
      const { nodes, text } = draw(synthetic, NEXT_WIDTH)
      const next = nodes.find(n => n.state === 'pending')
      const at = next === undefined ? [] : headIndexes(text, next.id)
      if (next === undefined) out.push('synthetic: no node is pending')
      else if (at.length === 0) out.push(`synthetic @${NEXT_WIDTH}: node ${next.id}'s head is not drawn`)
      else if (at[0]! >= NEXT_LINES) out.push(`synthetic @${NEXT_WIDTH}: the next node (${next.id}) heads line ${at[0]! + 1}, want within ${NEXT_LINES}`)
    }
    const unbuilt = all.find(s => s.name === 'real-20261122-defects-unbuilt')
    if (unbuilt === undefined) out.push('real-20261122-defects-unbuilt: the queue is missing')
    else {
      const items = unbuilt.items.map(i => ({ ...i, mark: ' ' as const, note: undefined }))
      const lines = draw({ name: unbuilt.name, items, ships: [], ready: new Set(), final: 'pending' }, OPEN_WIDTH).text.split('\n').length
      if (lines > OPEN_LINES) out.push(`${unbuilt.name} (every line open) @${OPEN_WIDTH}: ${lines} lines, want at most ${OPEN_LINES}`)
    }
    return out
  },
  // A held or blocked node names why it stopped; a waiting node names what it waits on.
  note: all => {
    const out = all.flatMap(s =>
      NOTE_WIDTHS.flatMap(w => {
        const { nodes, text } = draw(s, w)
        return nodes.flatMap(n => {
          if (n.state !== 'held' && n.state !== 'blocked') return []
          const category = CATEGORY.exec(n.note ?? '')?.[1]
          if (category === undefined) return []
          const got = nodeText(text, n.id) ?? ''
          return got.includes(category) ? [] : [`${s.name} @${w}: node ${n.id} does not show "${category}"`]
        })
      }),
    )
    const phase1b = all.find(s => s.name === 'real-20261129-phase1b')
    if (phase1b === undefined) return [...out, 'real-20261129-phase1b: the queue is missing']
    if (!draw(phase1b, OPEN_WIDTH).nodes.some(n => n.state === 'waiting')) out.push(`${phase1b.name}: no node is waiting`)
    return [...out, ...waitFailures(phase1b, OPEN_WIDTH)]
  },
  // A count that does not fit says what it counts.
  tally: all =>
    all.flatMap(s =>
      TALLY_WIDTHS.flatMap(w => {
        const first = draw(s, w).text.split('\n')[0] ?? ''
        return /(^|\s)\+\d+(\s|$)/.test(first) ? [`${s.name} @${w}: first line "${first}" holds a bare +N`] : []
      }),
    ),
  // The minimized pane names what it shows and why it stopped.
  glance: all =>
    all.flatMap(s =>
      GLANCE_WIDTHS.flatMap(w => {
        const { nodes } = draw(s, w)
        const lines = glanceLines(nodes, w)
        const out = lines.length > GLANCE_LINES ? [`${s.name} @${w}: the glance is ${lines.length} lines`] : []
        const n = focusNode(nodes)
        if (n === undefined) return out
        const got = collapse(lines.join(' '))
        const word = STATE_WORDS[n.state]
        if (word !== undefined && !got.includes(word)) out.push(`${s.name} @${w}: the glance "${got.slice(0, 60)}" does not name "${word}" for node ${n.id}`)
        const category = n.state === 'held' || n.state === 'blocked' ? CATEGORY.exec(n.note ?? '')?.[1] : undefined
        if (category !== undefined && !got.includes(category)) out.push(`${s.name} @${w}: the glance "${got.slice(0, 60)}" does not show "${category}"`)
        return out
      }),
    ),
  // Every waiting node says what it waits on, or for how long.
  waits: all => all.flatMap(s => WAITS_WIDTHS.flatMap(w => waitFailures(s, w))),
  // A box spends at most one line on frame alone.
  frame: all =>
    all.flatMap(s => {
      const lines = draw(s, FRAME_WIDTH).text.split('\n')
      return lines.flatMap((line, top) => {
        if (!isTop(line)) return []
        const rest = lines.slice(top + 1)
        const body = rest.findIndex(l => !l.startsWith('│'))
        const end = top + 1 + (body < 0 ? rest.length : body)
        const box = lines.slice(top, end + (lines[end] !== undefined && isBottom(lines[end]!) ? 1 : 0))
        const empty = box.filter(l => isTop(l) || isBottom(l) || isFrameOnly(l)).length
        return empty > 1 ? [`${s.name} @${FRAME_WIDTH}: the box on lines ${top + 1}-${top + box.length} has ${empty} lines without node text`] : []
      })
    }),
  // A stop shows its reason, not only its category.
  why: all =>
    all.flatMap(s => {
      const { nodes, text } = draw(s, WHY_WIDTH)
      return nodes.flatMap(n => {
        if (n.state !== 'held' && n.state !== 'blocked') return []
        const m = new RegExp(`${CATEGORY.source}:\\s*(.*)$`, 's').exec(n.note ?? '')
        if (m === null) return []
        const words = collapse(m[2]!).split(' ').filter(Boolean).slice(0, WHY_WORDS).join(' ')
        if (words === '') return []
        const got = nodeText(text, n.id) ?? ''
        return got.includes(words) ? [] : [`${s.name} @${WHY_WIDTH}: node ${n.id} does not show "${words}"`]
      })
    }),
  // Timestamps are drawn short.
  stamps: all =>
    all.flatMap(s =>
      TALLY_WIDTHS.flatMap(w =>
        draw(s, w)
          .text.split('\n')
          .flatMap((line, i) => (ISO.test(line) ? [`${s.name} @${w}: line ${i + 1} "${collapse(unframe(line)).slice(0, 50)}" carries a raw ISO timestamp`] : [])),
      ),
    ),
  // An elided title keeps words of its own.
  own: all =>
    all.flatMap(s =>
      TALLY_WIDTHS.flatMap(w => {
        const { nodes, text } = draw(s, w)
        return nodes.flatMap(n => {
          if (n.final !== undefined) return []
          const own = ownText(text, n.id)
          if (own === undefined || !own.startsWith('… ')) return []
          const words = own.slice(2).split(' ').filter(word => /\p{L}/u.test(word) && !STAMP_WORD.test(word))
          return words.length >= OWN_WORDS ? [] : [`${s.name} @${w}: node ${n.id} reads "${own.slice(0, 50)}", fewer than ${OWN_WORDS} words of its own`]
        })
      }),
    ),
}

function audit(): Record<Name, Result> {
  const focus = focusScenario()
  // The focus case is drawn under every invariant too: it is the one with two-digit open ids.
  const all = [...queueScenarios(), focus]
  const out = {} as Record<Name, Result>
  for (const name of NAMES) {
    let failures: string[]
    try {
      failures = INVARIANTS[name](all, focus)
    } catch (err) {
      failures = [`threw: ${err instanceof Error ? err.message : String(err)}`]
    }
    out[name] = { pass: failures.length === 0, failures }
  }
  return out
}

const KEEP = 12

function writeReport(results: Record<Name, Result>): void {
  const invariants = Object.fromEntries(
    NAMES.map(n => [n, { pass: results[n].pass, count: results[n].failures.length, failures: results[n].failures.slice(0, KEEP) }]),
  )
  // The baseline is written once, on the first run, and kept: what failed on the renderer the
  // audit was written against. Nothing else in the report depends on the plugin's version, so a
  // run over an unchanged renderer rewrites the file byte for byte.
  const before = existsSync(REPORT) ? (JSON.parse(readFileSync(REPORT, 'utf8')) as { baseline?: unknown }) : {}
  const version = () => (JSON.parse(readFileSync(join(HERE, '..', '.claude-plugin', 'plugin.json'), 'utf8')) as { version: string }).version
  // An invariant added later joins the baseline once, with the renderer it was first run against.
  type Baseline = { renderer: string; failing: string[]; invariants: Record<string, unknown>; added?: Record<string, string> }
  const baseline = (before.baseline as Baseline | undefined) ?? { renderer: version(), failing: NAMES.filter(n => !results[n].pass), invariants }
  for (const n of NAMES) {
    if (n in baseline.invariants) continue
    baseline.invariants[n] = invariants[n]
    if (!results[n].pass) baseline.failing.push(n)
    baseline.added = { ...baseline.added, [n]: version() }
  }
  writeFileSync(REPORT, `${JSON.stringify({ invariants, baseline }, null, 2)}\n`)
}

// --- The gallery: what the planner of the next run reads. ---

const RUBRIC = `## What to look for

A planner reads this gallery, with \`bun auto-claude/eval/graph-audit.ts\`, to judge the drawing.
It plans only a defect it can point at in a block above. The invariant that holds each point is
named in brackets:

1. **Width** [width]. A line runs past its block's width, or a box breaks when the width shrinks.
2. **Titles** [title, distinct]. A node not done cannot be told from its neighbours by its title.
   Its condition is clipped before the words that name it, or two nodes draw the same text.
3. **Focus** [focus, next]. The node being built, or the next one, is not on the first screen
   (about 20 lines), pushed down by finished work or by boxes for lines that only wait.
4. **Progress** [header, urgent, tally, glance]. How far the run is (N/M) is not on the first
   line, a count that needs a person (waits for a person, held, blocked) is cut from it, an
   overflow is a bare number, or the minimized glance does not say what its node is doing.
5. **States.** Two states look the same without colour. The glyph and the label must tell
   building, in CI, held, waiting, blocked, adopted and done apart.
6. **The end** [final]. The run's Final check is not drawn, or its state is not shown.
7. **Detail** [note, waits, why, stamps, own]. What a line waits on, its note's deferral category
   or reason, PR or cost is lost, a raw timestamp takes the room, an elided title says nothing of
   its own, or it repeats what the head says.
8. **Noise** [frame]. Lines that carry nothing a reader needs, such as bare frame, connectors,
   empty rows or repeated labels, take room the nodes need.

When every invariant passes and none of these can be pointed at a specific block, the graph view
is done. A planner that reaches that point says so and plans no further run.
`

function gallery(): string {
  const parts = [
    '# The graph view, drawn',
    '',
    'Generated by `bun auto-claude/eval/graph-audit.ts --gallery` from the queues in',
    '`auto-claude/eval/graph-queues/`. Do not edit it by hand: `--gallery --check` fails when it is',
    'not what the current renderer draws. Each queue is drawn at 40, 72 and 110 columns.',
    '',
  ]
  const scenarios = [...queueScenarios().filter(s => !s.name.includes('(replayed')), focusScenario()]
  for (const s of scenarios) {
    parts.push(`## ${s.name}`, '')
    for (const w of GALLERY_WIDTHS) parts.push(`### ${w} columns`, '', '```text', draw(s, w).text, '```', '')
  }
  parts.push(RUBRIC)
  return parts.join('\n')
}

const args = process.argv.slice(2)
// `--require a,b` or `--require=a,b`: the named invariants must pass. An empty or unknown name is
// an error (exit 2), never a requirement that holds by naming nothing.
const requireArg = args.find(a => a.startsWith('--require='))?.slice('--require='.length) ?? (args.includes('--require') ? (args[args.indexOf('--require') + 1] ?? '') : undefined)
const need = requireArg === undefined ? undefined : requireArg.split(',').map(n => n.trim()).filter(Boolean)
if (need !== undefined) {
  const unknown = need.filter(n => !(NAMES as readonly string[]).includes(n))
  if (need.length === 0 || unknown.length > 0) {
    console.error(`graph-audit: --require needs invariant names from ${NAMES.join(',')}${unknown.length > 0 ? `; unknown: ${unknown.join(', ')}` : ''}`)
    process.exit(2)
  }
}
if (args.includes('--gallery') && need !== undefined) {
  console.error('graph-audit: --gallery and --require are separate runs; run each on its own')
  process.exit(2)
}

if (args.includes('--gallery')) {
  const want = gallery()
  if (args.includes('--check')) {
    const have = existsSync(GALLERY) ? readFileSync(GALLERY, 'utf8') : ''
    if (have !== want) {
      console.error('graph-audit: auto-claude/docs/graph-gallery.md is not current; run: bun auto-claude/eval/graph-audit.ts --gallery')
      process.exit(1)
    }
    console.log('graph-audit: the gallery is current')
  } else {
    writeFileSync(GALLERY, want)
    console.log(`graph-audit: wrote ${GALLERY}`)
  }
  process.exit(0)
}

const results = audit()
for (const name of NAMES) {
  const r = results[name]
  console.log(`${r.pass ? 'PASS' : 'FAIL'} ${name}${r.pass ? '' : ` (${r.failures.length}): ${r.failures[0]}`}`)
}
// Report mode writes graph-audit.json; --require only judges, so a check leaves no file changed.
if (need === undefined) writeReport(results)
else {
  const failing = need.filter(n => !results[n as Name].pass)
  if (failing.length > 0) {
    console.error(`graph-audit: required invariants fail: ${failing.join(', ')}`)
    process.exit(1)
  }
}
