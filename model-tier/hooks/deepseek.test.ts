import { describe, expect, test } from 'claude-code/testing'

import { fitDeepseek, MIN_MAX_TOKENS } from './deepseek'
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
