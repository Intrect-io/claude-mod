import type { EngineInterface } from 'claude-code'
import { parseQueue, queueLines } from './queue'
import { LOCKS, readText, run } from './io'

const NAMES = ['goals.md', 'auto-plan.md', 'goal-loop.log'] as const
type Name = (typeof NAMES)[number]
const FILE = (root: string, name: Name) => `${root}/.claude/${name}`
const COPY = (root: string, name: Name) => `${LOCKS(root)}/copies/${name}`
const WRITTEN_WITHIN_MS = 60_000

const copied = new Map<string, string>()
let readyFor: string | undefined
let copying: Promise<void> = Promise.resolve()

async function makeDurable($: EngineInterface, root: string, path: string, text: string): Promise<boolean> {
  try {
    await $.fs.write(`${path}.new`, text)
  } catch {
    return false
  }
  if ((await run($, ['sync', `${path}.new`], root, 30_000)).exitCode !== 0) return false
  return (await run($, ['mv', '-f', `${path}.new`, path], root, 15_000)).exitCode === 0
}

async function copyChanged($: EngineInterface, root: string): Promise<void> {
  for (const name of NAMES) {
    const path = COPY(root, name)
    const text = await readText($, FILE(root, name))
    if (text === copied.get(path)) continue
    if (text === undefined) await run($, ['rm', '-f', path], root, 15_000)
    else if (!(await makeDurable($, root, path, text))) continue
    if (text === undefined) copied.delete(path)
    else copied.set(path, text)
  }
}

export function keepCopies($: EngineInterface, root: string): Promise<void> {
  if (readyFor !== root) return Promise.resolve()
  copying = copying.then(() => copyChanged($, root)).catch(() => undefined)
  return copying
}

export type Finding = 'whole' | 'damaged' | 'unclear'

export function damageTo(copy: string, now: string, notWrittenSinceCopied = false): Finding {
  if (now.includes('\0')) return 'damaged'
  if (copy === '' || now === copy) return 'whole'
  if (now === '') return 'damaged'
  const endsInsideLine = copy.endsWith('\n') && !now.endsWith('\n')
  if (copy.startsWith(now)) return endsInsideLine || notWrittenSinceCopied ? 'damaged' : 'unclear'
  return endsInsideLine ? 'unclear' : 'whole'
}

const isEntry = (line: string): boolean => {
  try {
    return typeof JSON.parse(line) === 'object'
  } catch {
    return false
  }
}

export function wholeLog(copy: string, now: string): string {
  const had = copy.split('\n').filter(l => l !== '')
  const has = now.split('\n').filter(l => l !== '')
  const last = had.at(-1)
  if (last === undefined || has.includes(last)) return now
  const known = new Set(had)
  return `${[...had, ...has.filter(l => !known.has(l) && isEntry(l))].join('\n')}\n`
}

export function pendingGone(copy: string, now: string): string[] {
  const has = new Set(parseQueue(now).map(i => i.condition))
  return parseQueue(copy).filter(i => i.mark === ' ' && !has.has(i.condition)).map(i => queueLines(copy)[i.line]!)
}

export type PutBack = { name: string; finding: 'damaged' | 'unclear'; copy: string; aside: string; gone: string[] }

export async function putBackDamaged($: EngineInterface, root: string, lastSignOfFormerDriver: number): Promise<PutBack[]> {
  const found: PutBack[] = []
  for (const name of NAMES) {
    const path = FILE(root, name)
    const [copy, now] = [await readText($, COPY(root, name)), await readText($, path)]
    if (copy === undefined || now === undefined) continue
    const isLog = name === 'goal-loop.log'
    const changedAt = (p: string) => $.fs.stat(p).then(s => s.mtimeMs, () => undefined)
    const [written = Infinity, copiedAt = -Infinity] = [await changedAt(path), await changedAt(COPY(root, name))]
    const sinceChangedByHand = !isLog && written > lastSignOfFormerDriver + WRITTEN_WITHIN_MS
    const whole = isLog ? wholeLog(copy, now) : copy
    const finding: Finding = sinceChangedByHand ? 'whole' : isLog ? (whole === now ? 'whole' : 'damaged') : damageTo(copy, now, written < copiedAt)
    if (finding === 'whole') continue
    const aside = `${COPY(root, name)}.damaged`
    if (finding === 'damaged') {
      await $.fs.write(aside, now).catch(() => undefined)
      await $.fs.write(path, whole)
    }
    found.push({ name, finding, copy: COPY(root, name), aside, gone: finding === 'unclear' && name === 'goals.md' ? pendingGone(copy, now) : [] })
  }
  return found
}

export async function startCopying($: EngineInterface, root: string): Promise<void> {
  if (readyFor === root) return
  await run($, ['mkdir', '-p', `${LOCKS(root)}/copies`], root, 15_000)
  copied.clear()
  readyFor = root
}
