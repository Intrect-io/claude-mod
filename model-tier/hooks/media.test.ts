import { describe, expect, test } from 'claude-code/testing'

import type { Block } from './deepseek'
import { fitDeepseek } from './deepseek'
import { DEFAULT_TIER_MODELS } from './register'

const MESSAGES = 'http://localhost:3456/v1/messages?beta=true'
const text = (line: string) => ({ type: 'text', text: line })
const picture = (data: string) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } })
const pdf = (data: string, more: object = {}) => ({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data }, ...more })
const use = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input })
const result = (id: string, content: unknown, more: object = {}) => ({ type: 'tool_result', tool_use_id: id, content, ...more })
const readPdf = async (data: string): Promise<Block[]> => [text(`[Page 1 of 1]\n${data} text`), picture(`${data} page`)]

const request = (messages: object[], model = DEFAULT_TIER_MODELS.deepseek) => ({ url: MESSAGES, init: { method: 'POST', body: JSON.stringify({ model, max_tokens: 64_000, messages }) } })
const converted = async (messages: object[]) => JSON.parse((await fitDeepseek(request(messages), readPdf)).init.body).messages
const asked = [{ role: 'user', content: 'look' }, { role: 'assistant', content: [use('a', 'Read', { file_path: 'a.png' }), use('b', 'mcp__cam__shot', {})] }]

describe('pictures in tool results', () => {
  test('follow the results, numbered in both places and named by their call; the rest keeps its order', async () => {
    const out = await converted([...asked, { role: 'user', content: [result('a', [picture('A')]), result('b', [text('two:'), picture('B'), picture('C')]), text('and now?')] }])
    expect(out.slice(0, 2)).toEqual(asked)
    expect(out[2].content).toEqual([
      result('a', [text('[Picture 1: shown after the tool results]')]),
      result('b', [text('two:'), text('[Picture 2: shown after the tool results]'), text('[Picture 3: shown after the tool results]')]),
      text('[Picture 1, from Read {"file_path":"a.png"}]'), picture('A'),
      text('[Picture 2, from mcp__cam__shot {}]'), picture('B'),
      text('[Picture 3, from mcp__cam__shot {}]'), picture('C'),
      text('and now?'),
    ])
  })

  test('a failed call keeps its flag and says so; a result with no picture and one that is a string stay', async () => {
    const plain = [result('a', 'fine'), result('b', [text('fine'), { type: 'tool_reference', tool_name: 'x' }])]
    const out = await converted([...asked, { role: 'user', content: [...plain, result('a', [picture('A')], { is_error: true })] }])
    expect(out[2].content.slice(0, 2)).toEqual(plain)
    expect(out[2].content[2]).toEqual(result('a', [text('[This tool call failed.]'), text('[Picture 1: shown after the tool results]')], { is_error: true }))
  })
})

describe('documents', () => {
  test('a PDF a tool read is text in its result and pictures behind it', async () => {
    const out = await converted([...asked, { role: 'user', content: [result('a', [text('PDF file read: d.pdf'), pdf('D')])] }])
    expect(out[2].content).toEqual([
      result('a', [text('PDF file read: d.pdf'), text('[Document]'), text('[Page 1 of 1]\nD text'), text('[Picture 1: shown after the tool results]')]),
      text('[Picture 1, from Read {"file_path":"a.png"}]'), picture('D page'),
    ])
  })

  test('attached ones are converted where they stand, beside a picture that already arrives', async () => {
    const [message] = await converted([{ role: 'user', content: [
      picture('A'), pdf('D', { title: 'plan', context: 'draft' }),
      { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'heron' } },
      { type: 'document', title: 'mix', source: { type: 'content', content: [text('stork'), picture('S')] } },
      { type: 'document', source: { type: 'content', content: 'crane' } },
      { type: 'search_result', source: 'https://x.y', title: 'Birds', content: [text('egret')] },
      text('which?'),
    ] }])
    expect(message.content).toEqual([
      picture('A'), text('[Document "plan" (draft)]'), text('[Page 1 of 1]\nD text'), picture('D page'),
      text('[Document]\nheron'), text('[Document "mix"]'), text('stork'), picture('S'), text('[Document]'), text('crane'),
      text('[Search result "Birds" from https://x.y]'), text('egret'), text('which?'),
    ])
  })

  test('one that cannot be sent leaves a line that says so', async () => {
    const [message] = await converted([{ role: 'user', content: [{ type: 'document', title: 'far', source: { type: 'url', url: 'https://x.y/z.pdf' } }] }])
    expect(message.content).toEqual([text('[Document "far": not shown. This model cannot be sent a document of source url.]')])
  })
})

describe('the rest of the history', () => {
  const history = [...asked, { role: 'user', content: [result('a', [picture('A')]), result('b', [pdf('D')])] }, { role: 'assistant', content: [text('seen')] }]

  test('converts the same on every request, however long it has grown', async () => {
    const first = await converted(history)
    const later = await converted([...history, { role: 'user', content: [picture('Z'), pdf('E')] }])
    expect(JSON.stringify(later.slice(0, history.length))).toBe(JSON.stringify(first))
  })

  test('is not touched without media, nor for a Claude model with it', async () => {
    const none = request([...asked, { role: 'user', content: [result('a', 'fine'), result('b', undefined), picture('A')] }])
    expect(await fitDeepseek(none, readPdf)).toBe(none)
    const claude = request(history, 'claude-opus-5-6')
    expect(await fitDeepseek(claude, readPdf)).toBe(claude)
  })
})
