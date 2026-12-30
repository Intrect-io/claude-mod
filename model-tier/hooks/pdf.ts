import type { EngineInterface } from 'claude-code'

import type { Block } from './deepseek'

const TEXT = 'base64 -d | pdftotext -layout - -'
const PICTURE = 'base64 -d | pdftoppm -jpeg -r 100 -f "$1" -l "$1" - | base64'
const AT_ONCE = 8
const TIMEOUT_MS = 30_000
const REMEMBERED = 16

async function pagePicture($: EngineInterface, base64: string, page: number): Promise<Block> {
  const ran = await $.process.run(['sh', '-c', PICTURE, 'sh', String(page)], { stdin: base64, timeoutMs: TIMEOUT_MS }).catch(() => undefined)
  const data = ran?.stdout.replace(/\s+/g, '') ?? ''
  return data === '' ? { type: 'text', text: `[Page ${page} could not be drawn.]` } : { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } }
}

async function convert($: EngineInterface, base64: string): Promise<Block[]> {
  const ran = await $.process.run(['sh', '-c', TEXT], { stdin: base64, timeoutMs: TIMEOUT_MS }).catch((error: unknown) => ({ exitCode: -1, stdout: '', stderr: String(error) }))
  if (ran.exitCode !== 0) return [{ type: 'text', text: `[This PDF could not be read here (pdftotext, from poppler): ${ran.stderr.trim().slice(0, 200)}]` }]
  const pages = ran.stdout.split('\f').slice(0, -1)
  const pictures: Block[] = []
  for (let from = 1; from <= pages.length; from += AT_ONCE) {
    const batch = Array.from({ length: Math.min(AT_ONCE, pages.length - from + 1) }, (_, i) => from + i)
    pictures.push(...(await Promise.all(batch.map(page => pagePicture($, base64, page)))))
  }
  return pages.flatMap((page, i): Block[] => [{ type: 'text', text: `[Page ${i + 1} of ${pages.length}]\n${page.trimEnd()}` }, pictures[i]!])
}

const converted = new Map<string, Promise<Block[]>>()

export function pdfBlocks($: EngineInterface, base64: string): Promise<Block[]> {
  const known = converted.get(base64)
  if (known !== undefined) return known
  const blocks = convert($, base64)
  converted.set(base64, blocks)
  for (const oldest of converted.keys()) {
    if (converted.size <= REMEMBERED) break
    converted.delete(oldest)
  }
  return blocks
}
