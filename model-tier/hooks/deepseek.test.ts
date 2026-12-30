import { describe, expect, test } from 'claude-code/testing'

import { BACKGROUND_REPORTS, FAILED, fitDeepseek, MIN_MAX_TOKENS } from './deepseek'
import { DEFAULT_TIER_MODELS } from './register'

const MESSAGES = 'http://localhost:3456/v1/messages?beta=true'
const DEEPSEEK = DEFAULT_TIER_MODELS.deepseek
const request = (body: object, url = MESSAGES) => ({ url, init: { method: 'POST', body: JSON.stringify(body) } })
const noPdf = async () => []
const fit = (e: ReturnType<typeof request>) => fitDeepseek(e, noPdf)
const sent = async (e: ReturnType<typeof request>) => JSON.parse((await fit(e)).init.body)

describe('room to think', () => {
  test('a small budget is raised to the floor and nothing else changes', async () => {
    const body = { model: DEEPSEEK, max_tokens: 1500, system: 'judge', messages: [{ role: 'user', content: '"max_tokens":5 $&' }], stream: true }
    expect(await sent(request(body))).toEqual({ ...body, max_tokens: MIN_MAX_TOKENS })
    expect((await sent(request({ ...body, max_tokens: 2 }))).max_tokens).toBe(MIN_MAX_TOKENS)
  })

  test('every DeepSeek model gets it, with a context flag or without', async () => {
    for (const model of ['claude-og/deepseek/deepseek-v4-pro', `${DEEPSEEK}[1m]`]) expect((await sent(request({ model, max_tokens: 300, messages: [] }))).max_tokens).toBe(MIN_MAX_TOKENS)
  })

  test('a budget at or over the floor, one token, or none stated stays', async () => {
    for (const max_tokens of [MIN_MAX_TOKENS, 64_000, 1, undefined]) {
      const e = request({ model: DEEPSEEK, max_tokens, messages: [] })
      expect(await fit(e)).toBe(e)
    }
  })

  test('a request for a Claude or another OpenGateway model, another endpoint and a broken body pass untouched', async () => {
    for (const model of ['claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-og/z-ai/glm-5.4']) {
      const e = request({ model, max_tokens: 300, messages: [{ role: 'user', content: DEEPSEEK }] })
      expect(await fit(e)).toBe(e)
    }
    const count = request({ model: DEEPSEEK, max_tokens: 300 }, 'http://localhost:3456/v1/messages/count_tokens')
    expect(await fit(count)).toBe(count)
    const broken = { url: MESSAGES, init: { method: 'POST', body: `{"model":"${DEEPSEEK}","max_tokens":3` } }
    expect(await fit(broken)).toBe(broken)
  })
})

describe('a failed tool call', () => {
  const PICTURE = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }
  const result = (content: unknown, is_error?: boolean) => ({ type: 'tool_result', tool_use_id: 't1', content, is_error })
  const body = (...blocks: object[]) => ({ model: DEEPSEEK, max_tokens: 64_000, messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'save', input: {} }] }, { role: 'user', content: blocks }] })
  const read = async (content: unknown) => (await sent(request(body(result(content, true))))).messages[2].content[0].content

  test('says so in its text, as a string, as blocks and when empty', async () => {
    expect(await read('record 5')).toBe(`${FAILED}\nrecord 5`)
    expect(await read('Exit code 1\nno match')).toBe(`${FAILED}\nExit code 1\nno match`)
    const REFERENCE = { type: 'tool_reference', tool_name: 'save' }
    expect(await read([{ type: 'text', text: 'record 5' }, REFERENCE])).toEqual([{ type: 'text', text: FAILED }, { type: 'text', text: 'record 5' }, REFERENCE])
    expect(await read([PICTURE])).toEqual([{ type: 'text', text: FAILED }, { type: 'text', text: '[Picture 1: shown after the tool results]' }])
    for (const empty of ['', ' \n', undefined]) expect(await read(empty)).toBe(FAILED)
    expect(await read([])).toEqual([{ type: 'text', text: FAILED }])
  })

  test('is not marked where the text already says so, and marking twice changes nothing', async () => {
    for (const said of ['<tool_use_error>No such tool</tool_use_error>', 'Error: ENOENT', `${FAILED}\nrecord 5`]) {
      expect(await read(said)).toBe(said)
      expect(await read([{ type: 'text', text: said }])).toEqual([{ type: 'text', text: said }])
    }
    const once = await fit(request(body(result('record 5', true), result([], true))))
    expect(JSON.parse((await fit(once)).init.body)).toEqual(JSON.parse(once.init.body))
  })

  test('changes nothing else: its flag, the blocks beside it, a call that succeeded', async () => {
    const b = body(result('record 5', true), result('Errors: 0', false), result('fine'), { type: 'text', text: 'and now?' })
    const out = await sent(request(b))
    expect(out).toEqual(JSON.parse(JSON.stringify({ ...b, messages: [...b.messages.slice(0, 2), { role: 'user', content: [result(`${FAILED}\nrecord 5`, true), ...b.messages[2]!.content.slice(1)] }] })))
    const ok = request(body(result('failed to fail', false), result('fine')))
    expect(await fit(ok)).toBe(ok)
  })

  test('a request for a Claude model is not touched', async () => {
    const e = request({ ...body(result('record 5', true)), model: 'claude-opus-5-6' })
    expect(await fit(e)).toBe(e)
  })
})

describe('background work', () => {
  const text = (line: string) => ({ type: 'text', text: line })
  const tools = [{ name: 'Bash', input_schema: { type: 'object' } }]
  const prompt = { role: 'user', content: 'start it' }
  const history = [prompt, { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'running in the background' }] }]
  const body = (messages: object[], more: object = {}) => ({ model: DEEPSEEK, max_tokens: 64_000, system: [text('You are an agent.')], tools, thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, messages, ...more })

  test('a request with tools ends its system prompt with the same text at every step, and nothing else changes', async () => {
    for (const messages of [[prompt], history, [...history, { role: 'assistant', content: 'It is running.' }, prompt]]) {
      expect(await sent(request(body(messages)))).toEqual(body(messages, { system: [text('You are an agent.'), text(BACKGROUND_REPORTS)] }))
    }
  })

  test('it follows a system prompt that is a string, and stands alone where there is none', async () => {
    expect((await sent(request(body([prompt], { system: 'You are an agent.' })))).system).toEqual([text('You are an agent.'), text(BACKGROUND_REPORTS)])
    expect((await sent(request(body([prompt], { system: undefined })))).system).toEqual([text(BACKGROUND_REPORTS)])
  })

  test('a request without tools and one for a Claude model are not touched', async () => {
    for (const more of [{ tools: undefined }, { tools: [] }, { model: 'claude-opus-5-6' }]) {
      const e = request(body(history, more))
      expect(await fit(e)).toBe(e)
    }
  })
})
