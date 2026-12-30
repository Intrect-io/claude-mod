import type { EngineInterface } from 'claude-code'
import { describe, expect, test } from 'claude-code/testing'

import { pdfBlocks } from './pdf'

type Ran = { exitCode: number; stdout: string; stderr: string }

// The host's shell as the converter calls it: `pages` is what pdftotext prints, `draw` what pdftoppm does for a page.
function host(pages: string[] | Ran, draw: (page: number) => string = page => `UE${page}\nFH\n`) {
  const w = { texts: 0, drawn: [] as number[], stdin: new Set<string | undefined>(), busy: 0, most: 0 }
  const run = async (argv: readonly string[], init?: { stdin?: string }): Promise<Ran> => {
    w.stdin.add(init?.stdin)
    if (argv[2]!.includes('pdftotext')) {
      w.texts++
      return Array.isArray(pages) ? { exitCode: 0, stdout: pages.map(p => `${p}\n\f`).join(''), stderr: '' } : pages
    }
    const page = Number(argv[4])
    w.drawn.push(page)
    w.most = Math.max(w.most, ++w.busy)
    await Promise.resolve()
    w.busy--
    return { exitCode: 0, stdout: draw(page), stderr: '' }
  }
  return { w, $: { process: { run } } as unknown as EngineInterface }
}
const text = (line: string) => ({ type: 'text', text: line })
const jpeg = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })

describe('pdfBlocks', () => {
  test('gives each page its text and its picture, in order, from the document it was handed', async () => {
    const { w, $ } = host(['heron', '', 'stork'])
    expect(await pdfBlocks($, 'three pages')).toEqual([
      text('[Page 1 of 3]\nheron'), jpeg('UE1FH'), text('[Page 2 of 3]\n'), jpeg('UE2FH'), text('[Page 3 of 3]\nstork'), jpeg('UE3FH'),
    ])
    expect([...w.stdin]).toEqual(['three pages'])
  })

  test('a document is converted once, and gives the same blocks again', async () => {
    const { w, $ } = host(['heron'])
    const [first, second] = await Promise.all([pdfBlocks($, 'twice'), pdfBlocks($, 'twice')])
    expect(second).toEqual(first)
    expect(await pdfBlocks($, 'twice')).toEqual(first)
    expect([w.texts, w.drawn.length]).toEqual([1, 1])
  })

  test('every page of a long document is drawn, a few at a time', async () => {
    const pages = Array.from({ length: 123 }, (_, i) => `p${i + 1}`)
    const { w, $ } = host(pages)
    const blocks = await pdfBlocks($, 'long')
    expect(blocks).toEqual(pages.flatMap((page, i) => [text(`[Page ${i + 1} of 123]\n${page}`), jpeg(`UE${i + 1}FH`)]))
    expect(w.most).toBe(8)
  })

  test('a page that cannot be drawn keeps its text; a document that cannot be read says why', async () => {
    const { $ } = host(['heron'], () => '')
    expect(await pdfBlocks($, 'undrawable')).toEqual([text('[Page 1 of 1]\nheron'), text('[Page 1 could not be drawn.]')])
    const missing = host({ exitCode: 127, stdout: '', stderr: 'sh: 1: pdftotext: not found\n' })
    expect(await pdfBlocks(missing.$, 'no poppler')).toEqual([text('[This PDF could not be read here (pdftotext, from poppler): sh: 1: pdftotext: not found]')])
    const stuck = { process: { run: async () => { throw new Error('timed out') } } } as unknown as EngineInterface
    expect((await pdfBlocks(stuck, 'stuck'))[0]!.text).toContain('timed out')
  })
})
