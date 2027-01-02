import type { EngineInterface } from 'claude-code'
import { readText, run } from './io'
import { parseQueue, queueLines, replaceLine } from './queue'

export type Unwritten = { base: string; text: string }
type Held = Record<string, Unwritten>
type Kept = { root: string; held: Held }

const KEY = (root: string) => `unwritten:${root}`
const LOG = (root: string) => `${root}/.claude/goal-loop.log`
const QUEUE = (root: string) => `${root}/.claude/goals.md`
const ROOM = (root: string) => `${root}/.claude/auto-claude.room`
const ROOM_BYTES = 64 * 1024

let kept: Kept | undefined

export const isRunFile = (root: string, path: string): boolean => path === LOG(root) || path === QUEUE(root)

export const heldText = (root: string, path: string): string | undefined => (kept?.root === root ? kept.held[path]?.text : undefined)

export async function keepUnwritten($: EngineInterface, root: string, path: string, text: string): Promise<void> {
  if (kept?.root !== root) kept = { root, held: {} }
  const base = kept.held[path]?.base ?? (await readText($, path)) ?? ''
  kept.held[path] = { base, text }
  await $.store.set(KEY(root), kept.held).catch(() => undefined)
}

export async function keepLogLine($: EngineInterface, root: string, entry: Record<string, unknown>): Promise<void> {
  const text = heldText(root, LOG(root)) ?? (await readText($, LOG(root))) ?? ''
  const line = JSON.stringify({ ts: new Date(await $.clock.now()).toISOString(), ...entry })
  await keepUnwritten($, root, LOG(root), `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${line}\n`)
}

export function mergeLog(disk: string, { base, text }: Unwritten): string {
  const cutShort = base.startsWith(disk) || text.startsWith(disk)
  if (cutShort) return text
  const known = new Set([...disk.split('\n'), ...base.split('\n'), ''])
  const added = text.split('\n').filter(l => !known.has(l))
  return added.length === 0 ? disk : `${disk}${disk.endsWith('\n') ? '' : '\n'}${added.join('\n')}\n`
}

export function mergeQueue(disk: string, { base, text }: Unwritten): string {
  const cutShort = base.startsWith(disk) || text.startsWith(disk)
  if (cutShort) return text
  const was = new Map(parseQueue(base).map(i => [i.condition, queueLines(base)[i.line]!]))
  let merged = disk
  for (const item of parseQueue(text)) {
    const line = queueLines(text)[item.line]!
    if (was.get(item.condition) === line) continue
    const there = parseQueue(merged).find(i => i.condition === item.condition && i.mark === ' ')
    if (there !== undefined) merged = replaceLine(merged, there.line, () => line)
  }
  return merged
}

async function roomToWrite($: EngineInterface, root: string): Promise<string | undefined> {
  try {
    await $.fs.write(ROOM(root), ' '.repeat(ROOM_BYTES))
  } catch (error) {
    return String(error instanceof Error ? error.message : error)
  }
  await run($, ['rm', '-f', ROOM(root)], root, 15_000).catch(() => undefined)
  return undefined
}

// Writes what could not be written. `why`: writing still fails; `written`: how many files were put right.
export async function writeHeld($: EngineInterface, root: string): Promise<{ why: string } | { written: number }> {
  const why = await roomToWrite($, root)
  if (why !== undefined) return { why }
  if (kept?.root !== root) {
    const stored = await $.store.get(KEY(root)).catch(() => undefined)
    kept = { root, held: stored !== null && typeof stored === 'object' ? { ...(stored as Held) } : {} }
  }
  let written = 0
  for (const [path, held] of Object.entries(kept.held)) {
    const disk = (await readText($, path)) ?? ''
    try {
      await $.fs.write(path, path === LOG(root) ? mergeLog(disk, held) : mergeQueue(disk, held))
    } catch (error) {
      return { why: String(error instanceof Error ? error.message : error) }
    }
    delete kept.held[path]
    written++
  }
  if (written > 0) await $.store.set(KEY(root), null).catch(() => undefined)
  return { written }
}
