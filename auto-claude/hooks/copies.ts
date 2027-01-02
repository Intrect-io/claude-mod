import type { EngineInterface } from 'claude-code'
import { parseQueue, queueLines } from './queue'
import { LOCKS, readText, run } from './io'

const NAMES = ['goals.md', 'auto-plan.md', 'goal-loop.log'] as const
type Name = (typeof NAMES)[number]
const FILE = (root: string, name: Name) => `${root}/.claude/${name}`
const COPY = (root: string, name: Name) => `${LOCKS(root)}/copies/${name}`
const BEING_WRITTEN = (root: string, name: Name) => `${COPY(root, name)}.writing`
const SIGNS_OF_LIFE_APART_MS = 60_000
const ONE_WRITE_TAKES_MS = 5_000

const copied = new Map<string, string>()
let readyFor: string | undefined
let copying: Promise<void> = Promise.resolve()

async function writeDurably($: EngineInterface, root: string, path: string, text: string): Promise<boolean> {
  try {
    await $.fs.write(path, text)
  } catch {
    return false
  }
  return (await run($, ['sync', path], root, 30_000)).exitCode === 0
}

async function makeDurable($: EngineInterface, root: string, path: string, text: string): Promise<boolean> {
  return (await writeDurably($, root, `${path}.new`, text)) && (await run($, ['mv', '-f', `${path}.new`, path], root, 15_000)).exitCode === 0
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

export async function copyAhead($: EngineInterface, root: string, file: string, text: string): Promise<(written: boolean) => Promise<void>> {
  const name = NAMES.find(n => FILE(root, n) === file)
  if (readyFor !== root || name === undefined) return () => Promise.resolve()
  const ahead = BEING_WRITTEN(root, name)
  const made = await writeDurably($, root, ahead, text)
  return async written => {
    if (made && written) await run($, ['touch', ahead], root, 15_000)
    await run($, made && written ? ['mv', '-f', ahead, COPY(root, name)] : ['rm', '-f', ahead], root, 15_000)
    if (made && written) copied.set(COPY(root, name), text)
    else await keepCopies($, root)
  }
}

export type Finding = 'whole' | 'damaged' | 'unclear'

export function damageTo(copy: string, now: string, notWrittenSinceCopied: boolean): Finding {
  if (now.includes('\0')) return 'damaged'
  const linesAreGone = now !== copy && copy.startsWith(now)
  if (linesAreGone) return notWrittenSinceCopied ? 'damaged' : 'unclear'
  const endsInsideLine = copy.endsWith('\n') && now !== '' && !now.endsWith('\n')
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

const logDamage = (now: string, whole: string, notWrittenSinceCopied: boolean): Finding =>
  whole === now ? 'whole' : notWrittenSinceCopied || now.split('\n').some(l => l !== '' && !isEntry(l)) ? 'damaged' : 'unclear'

export function pendingGone(copy: string, now: string): string[] {
  const has = new Set(parseQueue(now).map(i => i.condition))
  return parseQueue(copy).filter(i => i.mark === ' ' && !has.has(i.condition)).map(i => queueLines(copy)[i.line]!)
}

export type PutBack = { name: string; finding: 'damaged' | 'unclear'; copy: string; aside: string; gone: string[] }

type Seen = { root: string; writtenAt: number }
let logFound: Seen | undefined

export async function noteLogFound($: EngineInterface, root: string): Promise<void> {
  const at = await $.fs.stat(FILE(root, 'goal-loop.log')).then(s => s.mtimeMs, () => undefined)
  logFound = at === undefined ? undefined : { root, writtenAt: at }
}

export async function putBackDamaged($: EngineInterface, root: string, lastSignOfFormerDriver: number): Promise<PutBack[]> {
  const found: PutBack[] = []
  for (const name of NAMES) {
    const path = FILE(root, name)
    const now = await readText($, path)
    const isLog = name === 'goal-loop.log'
    const stat = async (p: string) => $.fs.stat(p).then(s => s.mtimeMs, () => undefined)
    const written = (isLog && logFound?.root === root ? logFound.writtenAt : await stat(path)) ?? Infinity
    const ahead = await stat(BEING_WRITTEN(root, name))
    const cutWhileDriverWrote = ahead !== undefined && written >= ahead && written - ahead < ONE_WRITE_TAKES_MS
    const copy = await readText($, cutWhileDriverWrote ? BEING_WRITTEN(root, name) : COPY(root, name))
    if (copy === undefined || now === undefined) continue
    const notWrittenSinceCopied = cutWhileDriverWrote || written < ((await stat(COPY(root, name))) ?? -Infinity)
    const writtenAfterTheBreak = written > lastSignOfFormerDriver + SIGNS_OF_LIFE_APART_MS
    const whole = isLog ? wholeLog(copy, now) : copy
    const judged = isLog ? logDamage(now, whole, notWrittenSinceCopied) : damageTo(copy, now, notWrittenSinceCopied)
    const finding: Finding = judged === 'unclear' && writtenAfterTheBreak ? 'whole' : judged
    if (finding === 'whole') continue
    const aside = `${COPY(root, name)}.damaged`
    if (finding === 'damaged') {
      await $.fs.write(aside, now).catch(() => undefined)
      await $.fs.write(path, whole)
    }
    found.push({ name, finding, copy: COPY(root, name), aside, gone: finding === 'unclear' && name === 'goals.md' ? pendingGone(copy, now) : [] })
  }
  await run($, ['rm', '-f', ...NAMES.map(n => BEING_WRITTEN(root, n))], root, 15_000)
  return found
}

export async function startCopying($: EngineInterface, root: string): Promise<void> {
  if (readyFor === root) return
  await run($, ['mkdir', '-p', `${LOCKS(root)}/copies`], root, 15_000)
  copied.clear()
  readyFor = root
}
