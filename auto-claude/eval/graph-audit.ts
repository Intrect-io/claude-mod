// Created: 2026-12-09
// Purpose: The instrument for the graph view (`/auto-claude graph` and its pane). It draws real
//   and synthetic queues with buildGraph and graphText from hooks/graph.ts at several widths and
//   checks five invariants. Nobody watches the pane during an unattended run, so each
//   improvement to the drawing is held to a command that can fail:
//     width   no drawn line is wider than the width it was drawn for (Bun.stringWidth cells)
//     title   for every line not marked [x], by its position in the queue, the first 24
//             characters of its condition (whitespace collapsed) read in order from its node's
//             text lines (its box, or its one-line row) joined by single spaces. A node the
//             renderer leaves out fails. Joining adds a space at each wrap, so a title wrapped in
//             the middle of a word fails: wrap at spaces and clip a word longer than the line.
//     focus   in the 20-line case (lines 1-14 done, 15 building) drawn at 60 columns, node 15 is
//             the only building node and its head is drawn once, among the first 20 lines
//     header  the first drawn line carries N/M: N the lines marked [x], M every line of the queue
//     final   the last node head drawn (a glyph, then a name) is exactly "Final check"
//   Every queue, the focus case included, is drawn under every invariant at 30, 60 and 100.
//   The definitions and thresholds above are fixed. A later renderer may change the layout, so
//   the adapter (draw) and the layout readers (unframe, nodeLines, nodeText, headIndexes,
//   lastHead) may be updated to read it, but nothing in INVARIANTS may be loosened.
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
    .filter(f => f.startsWith('real-') && f.endsWith('.md'))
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

// A drawn line with its box frame taken off (square or rounded corners), trimmed.
const unframe = (line: string) => line.replace(/^[│|] ?/, '').replace(/ ?[│|]$/, '').trim()
const isTop = (line: string) => /^[┌╭]/.test(line)
const isBottom = (line: string) => /^[└╰]/.test(line)

// A node's head, boxed or as a one-line row: its glyph (one or more non-space characters), then
// `N.` for a milestone (its title on the same line or from the next) or `Final check` for the
// run's end.
const headOf = (id: number) => new RegExp(`^\\S+ ${id}\\.(?:\\s|$)`, 'u')
const ANY_HEAD = /^\S+ (\d+\.(\s|$)|Final check\b)/u

// The lines of node `id`: its box's lines (frame taken off) when it is boxed, else its own row.
function nodeLines(text: string, id: number): string[] | undefined {
  const lines = text.split('\n')
  const at = lines.findIndex(line => headOf(id).test(unframe(line)))
  if (at < 0) return undefined
  const top = lines.slice(0, at + 1).findLastIndex(isTop)
  const inBox = top >= 0 && !lines.slice(top + 1, at).some(isBottom) && lines[at]!.startsWith('│')
  if (!inBox) return [unframe(lines[at]!)]
  const end = lines.findIndex((line, i) => i > at && isBottom(line))
  return lines.slice(at, end < 0 ? undefined : end).map(unframe)
}

// The text of node `id`, head prefix taken off, its lines joined by single spaces.
function nodeText(text: string, id: number): string | undefined {
  const lines = nodeLines(text, id)
  if (lines === undefined) return undefined
  const [head, ...rest] = lines
  return [head!.replace(headOf(id), ''), ...rest].join(' ').replace(/\s+/g, ' ').trim()
}

// Every drawn line index that holds node `id`'s head.
const headIndexes = (text: string, id: number) =>
  text.split('\n').flatMap((line, i) => (headOf(id).test(unframe(line)) ? [i] : []))

// The last node head drawn, boxed or not.
const lastHead = (text: string) => text.split('\n').map(unframe).filter(l => ANY_HEAD.test(l)).at(-1)

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

// --- The invariants: fixed definitions and thresholds. ---

type Result = { pass: boolean; failures: string[] }

// What the header must count: the lines done ([x]) out of every line of the queue.
const doneOf = (s: Scenario) => s.items.filter(i => i.mark === 'x').length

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
        const want = `${doneOf(s)}/${s.items.length}`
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
  const baseline = before.baseline ?? { renderer: version(), failing: NAMES.filter(n => !results[n].pass), invariants }
  writeFileSync(REPORT, `${JSON.stringify({ invariants, baseline }, null, 2)}\n`)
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
