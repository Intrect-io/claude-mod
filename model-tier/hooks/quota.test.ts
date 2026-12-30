import { describe, expect, test } from 'claude-code/testing'

import type { Tier } from '../types'
import { bodyModel, forModel, isMessagesUrl, MAX_REFUSALS, Quota, retryAfterSeconds, sendWithinQuota, withBodyModel } from './quota'
import { DEFAULT_TIER_MODELS, tierOf } from './register'

const MIN = 60_000
const MESSAGES = 'http://localhost:3456/v1/messages?beta=true'
const FABLE = 'claude-fable-5-2'
const MYTHOS = 'claude-mythos-5-2'
const OPUS = 'claude-opus-5-6'

describe('Quota', () => {
  test('one long wait blocks the tier until it has passed; opus takes its requests', () => {
    const q = new Quota()
    expect(q.any).toBe(false)
    expect(q.refused('fable', 1_800, 0)).toBe(true)
    expect(q.running('fable', 0)).toBe('opus')
    expect(q.running('mythos', 0)).toBe('mythos')
    expect(q.running('fable', 30 * MIN - 1)).toBe('opus')
    expect(q.running('fable', 30 * MIN)).toBe('fable')
  })

  test('a block lasts between 5 minutes and an hour', () => {
    const q = new Quota()
    q.refused('fable', 61, 0)
    expect(q.until('fable', 0)).toBe(5 * MIN)
    q.refused('fable', 182_271, 0)
    expect(q.until('fable', 0)).toBe(60 * MIN)
  })

  test('a seat rotation (1 s waits, then an answer) blocks nothing', () => {
    const q = new Quota()
    for (const at of [0, 1, 2, 3]) expect(q.refused('fable', 1, at * 1000)).toBe(false)
    q.answered('fable')
    expect(q.refused('fable', 1, 5_000)).toBe(false)
    expect(q.any).toBe(false)
  })

  test('the second 60 s wait in a row, and the fifth refusal with none stated, block', () => {
    const q = new Quota()
    expect(q.refused('mythos', 60, 0)).toBe(false)
    expect(q.refused('mythos', 60, 70_000)).toBe(true)
    const bare = [0, 1, 2, 3, 4].map(at => q.refused('fable', 0, at * 10_000))
    expect(bare).toEqual([false, false, false, false, true])
  })

  test('after a block one more 60 s refusal blocks again; seat rotations do not', () => {
    const q = new Quota()
    q.refused('mythos', 61, 0)
    expect(q.running('mythos', 5 * MIN)).toBe('mythos')
    expect(q.refused('mythos', 60, 5 * MIN)).toBe(true)
    expect(q.running('mythos', 10 * MIN)).toBe('mythos')
    for (const at of [0, 1, 2, 3]) expect(q.refused('mythos', 1, 10 * MIN + at * 1000)).toBe(false)
  })

  test('refusals far apart are not in a row', () => {
    const q = new Quota()
    expect(q.refused('mythos', 60, 0)).toBe(false)
    expect(q.refused('mythos', 60, 60 * MIN)).toBe(false)
  })

  test('mythos falls to opus while fable is blocked too; opus and lower are never blocked', () => {
    const q = new Quota()
    q.refused('fable', 900, 0)
    q.refused('mythos', 900, 0)
    expect(q.running('mythos', 0)).toBe('opus')
    for (const t of ['opus', 'sonnet', 'haiku'] as const) expect(q.refused(t, 9_000, 0)).toBe(false)
    q.clear('mythos')
    expect(q.running('mythos', 0)).toBe('mythos')
  })
})

describe('the request', () => {
  test('Retry-After is read as seconds or as a date; anything else is no wait', () => {
    expect(retryAfterSeconds('4409', 0)).toBe(4409)
    expect(retryAfterSeconds(new Date(90_000).toUTCString(), 0)).toBe(90)
    for (const raw of [undefined, '', 'soon', '-3']) expect(retryAfterSeconds(raw, 0)).toBe(0)
  })

  test('only the model of the request itself is read and rewritten', () => {
    const body = JSON.stringify({ model: FABLE, messages: [{ role: 'user', content: `"model":"${FABLE}" $&` }], tools: [{ type: 'advisor', model: FABLE }] })
    expect(bodyModel(body)).toBe(FABLE)
    expect(JSON.parse(withBodyModel(body, OPUS))).toEqual({ ...JSON.parse(body), model: OPUS })
    expect(bodyModel(JSON.stringify({ messages: [], model: FABLE }))).toBeUndefined()
  })

  test('forModel renames a Messages request and leaves any other as it is', () => {
    const e = { url: MESSAGES, init: { method: 'POST', body: JSON.stringify({ model: OPUS, messages: [] }) } }
    expect(bodyModel(String(forModel(e, FABLE).init.body))).toBe(FABLE)
    expect(forModel(e, OPUS)).toBe(e)
    const other = { ...e, url: 'https://example.com/hook' }
    expect(forModel(other, FABLE)).toBe(other)
  })

  test('only the Messages endpoint is read', () => {
    expect(isMessagesUrl(MESSAGES)).toBe(true)
    expect(isMessagesUrl('https://api.anthropic.com/v1/messages')).toBe(true)
    expect(isMessagesUrl('https://api.anthropic.com/v1/messages/count_tokens?beta=true')).toBe(false)
  })
})

describe('sendWithinQuota', () => {
  type Api = Record<string, { status: number; retryAfter?: string }>

  /** An API that answers each model as `api` says, 200 unless named; `asked` lists the models sent. */
  function setup(api: Api) {
    const w = { now: 0, asked: [] as string[], demoted: [] as string[] }
    const quota = new Quota()
    const o = {
      quota,
      now: async () => w.now,
      tierOf,
      models: { ...DEFAULT_TIER_MODELS },
      onDemote: (d: { from: Tier; to: Tier; minutes: number }) => void w.demoted.push(`${d.from}>${d.to} ${d.minutes}m`),
    }
    const send = async (model: string, url = MESSAGES) => {
      const answer = await sendWithinQuota({ url, init: { method: 'POST', body: JSON.stringify({ model, messages: [] }) } }, async e => {
        const sent = bodyModel(String(e.init.body)) ?? '?'
        w.asked.push(sent)
        const a = api[sent] ?? { status: 200 }
        const headers: Record<string, string> = a.retryAfter === undefined ? {} : { 'retry-after': a.retryAfter }
        return { value: { status: a.status, ok: a.status === 200, headers, model: sent } }
      }, o)
      return `${answer.value.status} ${answer.value.model}`
    }
    return { w, quota, send }
  }

  test('a refused fable request goes out again as opus; the next start there until the wait is over', async () => {
    const api: Api = { [FABLE]: { status: 429, retryAfter: '1800' } }
    const { w, send } = setup(api)
    expect(await send(FABLE)).toBe(`200 ${OPUS}`)
    expect(w.asked).toEqual([FABLE, OPUS])
    expect(w.demoted).toEqual(['fable>opus 30m'])
    expect(await send(FABLE)).toBe(`200 ${OPUS}`)
    expect(w.asked).toEqual([FABLE, OPUS, OPUS])

    api[FABLE] = { status: 200 }
    w.now = 30 * MIN
    expect(await send(FABLE)).toBe(`200 ${FABLE}`)
    expect(w.demoted.length).toBe(1)
  })

  test('mythos takes fable, and opus when fable is refused too', async () => {
    const api: Api = { [MYTHOS]: { status: 429, retryAfter: '4409' } }
    expect(await setup(api).send(MYTHOS)).toBe(`200 ${FABLE}`)
    api[FABLE] = { status: 429, retryAfter: '4409' }
    const { w, send } = setup(api)
    expect(await send(MYTHOS)).toBe(`200 ${OPUS}`)
    expect(w.asked).toEqual([MYTHOS, FABLE, OPUS])
  })

  test('with opus refused as well its refusal goes to the engine, once per try', async () => {
    const all = { status: 429, retryAfter: '4409' }
    const { w, send } = setup({ [FABLE]: all, [OPUS]: all })
    expect(await send(FABLE)).toBe(`429 ${OPUS}`)
    expect(await send(FABLE)).toBe(`429 ${OPUS}`)
    expect(w.asked).toEqual([FABLE, OPUS, OPUS])
  })

  test('a short wait, another error, a refused opus and another endpoint are left to the engine', async () => {
    const { w, quota, send } = setup({ [FABLE]: { status: 429, retryAfter: '1' }, [MYTHOS]: { status: 529 }, [OPUS]: { status: 429, retryAfter: '4409' } })
    expect(await send(FABLE)).toBe(`429 ${FABLE}`)
    expect(await send(MYTHOS)).toBe(`529 ${MYTHOS}`)
    expect(await send(OPUS)).toBe(`429 ${OPUS}`)
    for (let i = 0; i < MAX_REFUSALS; i++) await send(FABLE, `${MESSAGES.split('?')[0]}/count_tokens`)
    expect(quota.any).toBe(false)
    expect(w.asked).not.toContain('claude-sonnet-5-6')
    expect(w.demoted).toEqual([])
  })
})
