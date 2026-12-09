// Created: 2026-12-09
// Purpose: The instrument for the graph view (`/auto-claude graph` and its pane). It draws real
//   and synthetic queues with buildGraph and graphText from hooks/graph.ts at several widths and
//   checks five invariants. Nobody watches the pane during an unattended run, so each
//   improvement to the drawing is held to a command that can fail:
//     width   no drawn line is wider than the width it was drawn for (Bun.stringWidth cells)
//     title   for every node whose line is not done, the first 24 characters of its condition
//             (whitespace collapsed) read in order from its box's text lines joined by spaces
//     focus   in the 20-line case (lines 1-14 done, 15 building) drawn at 60 columns, the head
//             line of the node being built is among the first 20 lines
//     header  the first drawn line carries the N/M count (the count 1.29.0 prints last)
//     final   the last node drawn is named "Final check"
//   The definitions and thresholds above are fixed. A later renderer may change the layout, so
//   the adapter (draw) and the layout readers (boxes, nodeText, headIndex) may be updated to read
//   it, but nothing in INVARIANTS may be loosened.
// Dependencies: bun.
// Test Status: run by the auto-claude milestone checks from 2026-12-09 (run 56 onward).
// Usage (from the repository root):
//   bun auto-claude/eval/graph-audit.ts                     report, write graph-audit.json, exit 0
//   bun auto-claude/eval/graph-audit.ts --require a,b,...   exit 1 when a named invariant fails
//   bun auto-claude/eval/graph-audit.ts --gallery           write auto-claude/docs/graph-gallery.md
//   bun auto-claude/eval/graph-audit.ts --gallery --check   exit 1 when the gallery is not current
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildGraph, graphText } from '../hooks/graph'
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
const NAMES = ['width', 'title', 'focus', 'header', 'final'] as const
type Name = (typeof NAMES)[number]

// What the run tells the renderer beside the queue: the milestone being built, the ship items,
// the waits that are over, and the state of the run's Final check.
type Scenario = {
  name: string
  items: QueueItem[]
  ships: ShipItem[]
  building?: string
  ready: Set<string>
  final: 'pending' | 'running' | 'passed' | 'failed'
}

// A queue file may open with `<!-- graph-audit: {json} -->` naming building, ships and ready.
type Directive = { building?: string; ships?: Partial<ShipItem>[]; ready?: string[] }

function directive(text: string): Directive {
  const m = text.match(/<!--\s*graph-audit:\s*([\s\S]*?)-->/)
  return m === null ? {} : (JSON.parse(m[1]!) as Directive)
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
    out.push({ name, items, ships: (d.ships ?? []).map(ship), ...(d.building !== undefined ? { building: d.building } : {}), ready: new Set(d.ready ?? []), final: 'pending' })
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

// The 20-line case for focus: real conditions, lines 1-14 done, line 15 building, 16-20 pending.
function focusScenario(): Scenario {
  const pool = readdirSync(QUEUES)
    .filter(f => f.startsWith('real-'))
    .sort()
    .flatMap(f => parseQueue(readFileSync(join(QUEUES, f), 'utf8')).map(i => i.condition))
  const items: QueueItem[] = Array.from({ length: 20 }, (_, i) => ({
    line: i + 1,
    mark: i < 14 ? ('x' as const) : (' ' as const),
    condition: `${i + 1 < 10 ? '0' : ''}${i + 1}: ${pool[i % Math.max(pool.length, 1)] ?? 'a milestone'}`,
    check: 'true',
  }))
  return { name: 'focus (20 lines, 14 done, 15 building)', items, ships: [], building: items[14]!.condition, ready: new Set(), final: 'pending' }
}

// The adapter: how the audit asks the renderer for a drawing. The sixth argument carries the
// Final check's state (the renderer before 1.30.0 ignores it).
function draw(s: Scenario, width: number): { nodes: GraphNode[]; text: string } {
  const isReady = (i: QueueItem) => i.after === undefined || s.ready.has(i.condition)
  const build = buildGraph as unknown as (...args: unknown[]) => GraphNode[]
  const nodes = build(s.items, s.ships, s.building, isReady, {}, { final: s.final })
  return { nodes, text: graphText(nodes, width) }
}

// --- Layout readers (may follow the layout; the invariants below may not change). ---

// Each box as its lines with the frame taken off: from a `┌` line to its `└` line.
function boxes(text: string): { start: number; lines: string[] }[] {
  const lines = text.split('\n')
  const out: { start: number; lines: string[] }[] = []
  let open: { start: number; lines: string[] } | undefined
  for (const [i, line] of lines.entries()) {
    if (line.startsWith('┌')) open = { start: i, lines: [] }
    else if (line.startsWith('└')) {
      if (open !== undefined) out.push(open)
      open = undefined
    } else if (open !== undefined) open.lines.push(line.replace(/^│ ?/, '').replace(/ ?│$/, ''))
  }
  return out
}

// A node's head: its glyph, then `N. `.
const headOf = (id: number) => new RegExp(`^\\S ${id}\\. `)

// The text of node `id`'s box, head prefix taken off, lines joined by single spaces.
function nodeText(text: string, id: number): string | undefined {
  const box = boxes(text).find(b => headOf(id).test(b.lines[0]?.trim() ?? ''))
  if (box === undefined) return undefined
  const [head, ...rest] = box.lines.map(l => l.trim())
  return [head!.replace(headOf(id), ''), ...rest].join(' ').replace(/\s+/g, ' ').trim()
}

// The index of the drawn line that holds node `id`'s head, boxed or not.
function headIndex(text: string, id: number): number {
  return text.split('\n').findIndex(line => headOf(id).test(line.replace(/^│ ?/, '').trim()))
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

// --- The invariants: fixed definitions and thresholds. ---

type Result = { pass: boolean; failures: string[] }

const INVARIANTS: Record<Name, (scenarios: Scenario[], focus: Scenario) => string[]> = {
  width: scenarios =>
    scenarios.flatMap(s =>
      AUDIT_WIDTHS.flatMap(w =>
        draw(s, w)
          .text.split('\n')
          .flatMap((line, i) => (Bun.stringWidth(line) > w ? [`${s.name} @${w}: line ${i + 1} is ${Bun.stringWidth(line)} cells`] : [])),
      ),
    ),
  title: scenarios =>
    scenarios.flatMap(s =>
      AUDIT_WIDTHS.flatMap(w => {
        const { nodes, text } = draw(s, w)
        return nodes.flatMap(n => {
          const item = s.items[n.id - 1]
          if (item === undefined || item.mark === 'x' || n.state === 'merged') return []
          const want = collapse(item.condition).slice(0, TITLE_CHARS)
          const got = nodeText(text, n.id)
          if (got === undefined) return [`${s.name} @${w}: node ${n.id} has no box`]
          return got.startsWith(want) ? [] : [`${s.name} @${w}: node ${n.id} reads "${got.slice(0, TITLE_CHARS + 8)}", want "${want}"`]
        })
      }),
    ),
  focus: (_, f) => {
    const { nodes, text } = draw(f, FOCUS_WIDTH)
    const building = nodes.find(n => n.state === 'building')
    if (building === undefined) return [`${f.name}: no node is building`]
    const at = headIndex(text, building.id)
    if (at < 0) return [`${f.name}: node ${building.id}'s head is not drawn`]
    return at < FOCUS_LINES ? [] : [`${f.name} @${FOCUS_WIDTH}: node ${building.id}'s head is line ${at + 1}, want within ${FOCUS_LINES}`]
  },
  header: (scenarios, f) =>
    [...scenarios, f].flatMap(s =>
      AUDIT_WIDTHS.flatMap(w => {
        const first = draw(s, w).text.split('\n')[0] ?? ''
        return /\d+\/\d+ merged/.test(first) ? [] : [`${s.name} @${w}: first line is "${first.slice(0, 40)}"`]
      }),
    ),
  final: (scenarios, f) =>
    [...scenarios, f].flatMap(s =>
      AUDIT_WIDTHS.flatMap(w => {
        const last = boxes(draw(s, w).text).at(-1)?.lines[0] ?? ''
        return last.includes('Final check') ? [] : [`${s.name} @${w}: the last node is "${collapse(last).slice(0, 40)}"`]
      }),
    ),
}

function audit(): Record<Name, Result> {
  const scenarios = queueScenarios()
  const focus = focusScenario()
  const out = {} as Record<Name, Result>
  for (const name of NAMES) {
    let failures: string[]
    try {
      failures = INVARIANTS[name](scenarios, focus)
    } catch (err) {
      failures = [`threw: ${err instanceof Error ? err.message : String(err)}`]
    }
    out[name] = { pass: failures.length === 0, failures }
  }
  return out
}

const KEEP = 12

function writeReport(results: Record<Name, Result>): void {
  const version = (JSON.parse(readFileSync(join(HERE, '..', '.claude-plugin', 'plugin.json'), 'utf8')) as { version: string }).version
  const invariants = Object.fromEntries(
    NAMES.map(n => [n, { pass: results[n].pass, count: results[n].failures.length, failures: results[n].failures.slice(0, KEEP) }]),
  )
  // The baseline is written once, on the first run, and kept: what failed on the renderer the
  // audit was written against.
  const before = existsSync(REPORT) ? (JSON.parse(readFileSync(REPORT, 'utf8')) as { baseline?: unknown }) : {}
  const baseline = before.baseline ?? { renderer: version, failing: NAMES.filter(n => !results[n].pass), invariants }
  writeFileSync(REPORT, `${JSON.stringify({ renderer: version, invariants, baseline }, null, 2)}\n`)
}

// --- The gallery: what the planner of the next run reads. ---

const RUBRIC = `## What to look for

A planner reads this gallery, with \`bun auto-claude/eval/graph-audit.ts\`, to judge the drawing.
It plans only a defect it can point at in a block above:

1. **Width.** A line runs past its block's width, or a box breaks when the width shrinks.
2. **Titles.** A node not done cannot be told from its neighbours by its title. Its condition is
   clipped before the words that name it.
3. **Focus.** The node being built, or the next one, is not on the first screen (about 20 lines),
   pushed down by finished work.
4. **Progress.** How far the run is (N/M) is not on the first line.
5. **States.** Two states look the same without colour. The glyph and the label must tell
   building, in CI, held, waiting, blocked, adopted and done apart.
6. **The end.** The run's Final check is not drawn, or its state is not shown.
7. **Detail.** What a line waits on, its note, PR or cost is lost, or it repeats what the head says.
8. **Noise.** Lines that carry nothing a reader needs, such as connectors, empty rows or
   repeated labels, take room the nodes need.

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
writeReport(results)
const at = args.indexOf('--require')
if (at >= 0) {
  const need = (args[at + 1] ?? '').split(',').filter(Boolean)
  const unknown = need.filter(n => !(NAMES as readonly string[]).includes(n))
  if (unknown.length > 0) {
    console.error(`graph-audit: unknown invariant ${unknown.join(', ')}`)
    process.exit(2)
  }
  const failing = need.filter(n => !results[n as Name].pass)
  if (failing.length > 0) {
    console.error(`graph-audit: required invariants fail: ${failing.join(', ')}`)
    process.exit(1)
  }
}
