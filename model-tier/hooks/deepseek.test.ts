import { describe, expect, test } from 'claude-code/testing'

import { FAILED, fitDeepseek, MIN_MAX_TOKENS } from './deepseek'
import { DEFAULT_TIER_MODELS } from './register'

const MESSAGES = 'http://localhost:3456/v1/messages?beta=true'
const DEEPSEEK = DEFAULT_TIER_MODELS.deepseek
const request = (body: object, url = MESSAGES) => ({ url, init: { method: 'POST', body: JSON.stringify(body) } })
const sent = (e: ReturnType<typeof request>) => JSON.parse(fitDeepseek(e).init.body)

describe('room to think', () => {
  test('a small budget is raised to the floor and nothing else changes', () => {
    const body = { model: DEEPSEEK, max_tokens: 1500, system: 'judge', messages: [{ role: 'user', content: '"max_tokens":5 $&' }], stream: true }
    expect(sent(request(body))).toEqual({ ...body, max_tokens: MIN_MAX_TOKENS })
    expect(sent(request({ ...body, max_tokens: 2 })).max_tokens).toBe(MIN_MAX_TOKENS)
  })

  test('every DeepSeek model gets it, with a context flag or without', () => {
    for (const model of ['claude-og/deepseek/deepseek-v4-pro', `${DEEPSEEK}[1m]`]) expect(sent(request({ model, max_tokens: 300, messages: [] })).max_tokens).toBe(MIN_MAX_TOKENS)
  })

  test('a budget at or over the floor, one token, or none stated stays', () => {
    for (const max_tokens of [MIN_MAX_TOKENS, 64_000, 1, undefined]) {
      const e = request({ model: DEEPSEEK, max_tokens, messages: [] })
      expect(fitDeepseek(e)).toBe(e)
    }
  })

  test('a request for a Claude or another OpenGateway model, another endpoint and a broken body pass untouched', () => {
    for (const model of ['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-og/z-ai/glm-5.4']) {
      const e = request({ model, max_tokens: 300, messages: [{ role: 'user', content: DEEPSEEK }] })
      expect(fitDeepseek(e)).toBe(e)
    }
    const count = request({ model: DEEPSEEK, max_tokens: 300 }, 'http://localhost:3456/v1/messages/count_tokens')
    expect(fitDeepseek(count)).toBe(count)
    const broken = { url: MESSAGES, init: { method: 'POST', body: `{"model":"${DEEPSEEK}","max_tokens":3` } }
    expect(fitDeepseek(broken)).toBe(broken)
  })
})

describe('a failed tool call', () => {
  const PICTURE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }
  const result = (content: unknown, is_error?: boolean) => ({ type: 'tool_result', tool_use_id: 't1', content, is_error })
  const body = (...blocks: object[]) => ({ model: DEEPSEEK, max_tokens: 64_000, messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'save', input: {} }] }, { role: 'user', content: blocks }] })
  const read = (content: unknown) => sent(request(body(result(content, true)))).messages[2].content[0].content

  test('says so in its text, as a string, as blocks and when empty', () => {
    expect(read('record 5')).toBe(`${FAILED}\nrecord 5`)
    expect(read('Exit code 1\nno match')).toBe(`${FAILED}\nExit code 1\nno match`)
    expect(read([{ type: 'text', text: 'record 5' }, PICTURE])).toEqual([{ type: 'text', text: FAILED }, { type: 'text', text: 'record 5' }, PICTURE])
    expect(read([PICTURE])).toEqual([{ type: 'text', text: FAILED }, PICTURE])
    for (const empty of ['', ' \n', undefined]) expect(read(empty)).toBe(FAILED)
    expect(read([])).toEqual([{ type: 'text', text: FAILED }])
  })

  test('is not marked where the text already says so, and marking twice changes nothing', () => {
    for (const said of ['<tool_use_error>No such tool</tool_use_error>', 'Error: ENOENT', `${FAILED}\nrecord 5`]) {
      expect(read(said)).toBe(said)
      expect(read([{ type: 'text', text: said }])).toEqual([{ type: 'text', text: said }])
    }
    const once = fitDeepseek(request(body(result('record 5', true), result([], true))))
    expect(JSON.parse(fitDeepseek(once).init.body)).toEqual(JSON.parse(once.init.body))
  })

  test('changes nothing else: its flag, the blocks beside it, a call that succeeded', () => {
    const b = body(result('record 5', true), result('Errors: 0', false), result('fine'), { type: 'text', text: 'and now?' })
    const out = sent(request(b))
    expect(out).toEqual(JSON.parse(JSON.stringify({ ...b, messages: [...b.messages.slice(0, 2), { role: 'user', content: [result(`${FAILED}\nrecord 5`, true), ...b.messages[2]!.content.slice(1)] }] })))
    const ok = request(body(result('failed to fail', false), result('fine')))
    expect(fitDeepseek(ok)).toBe(ok)
  })

  test('a request for a Claude model is not touched', () => {
    const e = request({ ...body(result('record 5', true)), model: 'claude-opus-5-6' })
    expect(fitDeepseek(e)).toBe(e)
  })
})
