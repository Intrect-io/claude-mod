import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import worker, { route } from '../src/index'
import { MAX_SLACK_BYTES, NOT_ALLOWED } from '../src/slack'
import { DECISION_TTL_MS } from '../src/store'
import { type Call, fakeCtx, makeEnv, mockFetch, SECRETS, SLACK, slackSign } from './fakes'

const NOW = 1_795_000_000_000
const TS = String(Math.floor(NOW / 1000))
const TOKEN = '0123456789abcdef0123'
// Each button's value carries its offer's deadline (epoch s); the helper appends one 10 min ahead.
const EXP = String(Math.floor(NOW / 1000) + 600)
const RESPONSE_URL = 'https://hooks.slack.com/actions/T1/123/fixture'
let restore = () => {}
afterEach(() => restore())

type Env = ReturnType<typeof makeEnv>['env']

function slackEnv(over: Record<string, string> = {}, options: Parameters<typeof makeEnv>[0] = {}) {
  const made = makeEnv(options)
  Object.assign(made.env, SLACK, over)
  return made
}

const click = (over: { action_id?: string; value?: string; exp?: string; user?: Record<string, unknown>; type?: string; response_url?: string; text?: string } = {}) => ({
  type: over.type ?? 'block_actions',
  user: over.user ?? { id: 'U012AB3CD', username: 'heewon', name: 'heewon.o' },
  response_url: over.response_url ?? RESPONSE_URL,
  message: { text: over.text ?? 'AGT-12 has waited 2 h on the cache build' },
  actions: [{ action_id: over.action_id ?? 'auto-claude:wait:model', value: `${over.value ?? TOKEN}.${over.exp ?? EXP}`, type: 'button' }],
})

const form = (payload: unknown) => `payload=${encodeURIComponent(JSON.stringify(payload))}`

async function interact(env: Env, raw: string, headers?: Record<string, string>) {
  const h = headers ?? { 'X-Slack-Request-Timestamp': TS, 'X-Slack-Signature': await slackSign(TS, raw) }
  const req = new Request('https://linear-agent.intrect.io/slack/interact', { method: 'POST', headers: { ...h, 'content-type': 'application/x-www-form-urlencoded' }, body: raw })
  const ctx = fakeCtx()
  const res = await route(req, env, ctx.ctx as never, NOW)
  await ctx.settle()
  return res
}

const slackOk = (call: Call) => (call.url.startsWith('https://hooks.slack.com/') ? { json: { ok: true } } : undefined)
const rows = (db: ReturnType<typeof makeEnv>['db']) => db.query('SELECT token, choice, user_id, user_name, decided_at FROM slack_decisions').all()

describe('POST /slack/interact', () => {
  test('a signed click from an allowed user is stored and replaces the message without its buttons', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    const res = await interact(env, form(click()))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    expect(rows(db)).toEqual([{ token: TOKEN, choice: 'model', user_id: 'U012AB3CD', user_name: 'heewon', decided_at: NOW }])
    expect(m.calls).toHaveLength(1)
    expect(m.calls[0]!.url).toBe(RESPONSE_URL)
    const body = JSON.parse(m.calls[0]!.body)
    expect(body).toEqual({ replace_original: true, text: 'AGT-12 has waited 2 h on the cache build\n→ hand to the model by <@U012AB3CD>' })
    expect(body.blocks).toBeUndefined()
  })

  test('user_name falls back to user.name, then to the empty string', async () => {
    const { env, db } = slackEnv()
    restore = mockFetch(slackOk).restore
    await interact(env, form(click({ value: 'a'.repeat(16), action_id: 'auto-claude:wait:keep', user: { id: 'U999', name: 'only-name' } })))
    await interact(env, form(click({ value: 'b'.repeat(64), action_id: 'auto-claude:wait:hold', user: { id: 'U999' } })))
    expect(db.query('SELECT token, choice, user_name FROM slack_decisions ORDER BY token').all()).toEqual([
      { token: 'a'.repeat(16), choice: 'keep', user_name: 'only-name' },
      { token: 'b'.repeat(64), choice: 'hold', user_name: '' },
    ])
  })

  test('a bad signature is refused with 401 and nothing is stored', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    const raw = form(click())
    expect((await interact(env, raw, { 'X-Slack-Request-Timestamp': TS, 'X-Slack-Signature': `v0=${'0'.repeat(64)}` })).status).toBe(401)
    expect((await interact(env, raw, { 'X-Slack-Request-Timestamp': TS, 'X-Slack-Signature': await slackSign(TS, raw, 'other-secret') })).status).toBe(401)
    expect((await interact(env, raw, { 'X-Slack-Request-Timestamp': TS })).status).toBe(401)
    // Signed over a different body.
    expect((await interact(env, raw, { 'X-Slack-Request-Timestamp': TS, 'X-Slack-Signature': await slackSign(TS, `${raw}x`) })).status).toBe(401)
    expect(rows(db)).toEqual([])
    expect(m.calls).toHaveLength(0)
  })

  test('a stale or malformed timestamp is refused with 401, even when signed', async () => {
    const { env, db } = slackEnv()
    restore = mockFetch(slackOk).restore
    const raw = form(click())
    for (const ts of [String(Number(TS) - 301), String(Number(TS) + 301), '1.5e9', 'abc', '']) {
      expect((await interact(env, raw, { 'X-Slack-Request-Timestamp': ts, 'X-Slack-Signature': await slackSign(ts, raw) })).status).toBe(401)
    }
    const edge = String(Number(TS) - 300)
    expect((await interact(env, raw, { 'X-Slack-Request-Timestamp': edge, 'X-Slack-Signature': await slackSign(edge, raw) })).status).toBe(200)
    expect(rows(db)).toHaveLength(1)
  })

  test('the header names are case-insensitive', async () => {
    const { env, db } = slackEnv()
    restore = mockFetch(slackOk).restore
    const raw = form(click())
    expect((await interact(env, raw, { 'x-slack-request-timestamp': TS, 'x-slack-signature': await slackSign(TS, raw) })).status).toBe(200)
    expect(rows(db)).toHaveLength(1)
  })

  test('without the signing secret it fails closed with 503', async () => {
    for (const secret of ['', undefined]) {
      const { env, db } = slackEnv()
      ;(env as { SLACK_SIGNING_SECRET?: string }).SLACK_SIGNING_SECRET = secret
      const raw = form(click())
      const res = await interact(env, raw, { 'X-Slack-Request-Timestamp': TS, 'X-Slack-Signature': await slackSign(TS, raw) })
      expect(res.status).toBe(503)
      expect(await res.json()).toHaveProperty('error')
      expect(rows(db)).toEqual([])
    }
  })

  test('an empty allowlist fails closed with 503', async () => {
    for (const list of ['', ' , ,', undefined]) {
      const { env, db } = slackEnv()
      ;(env as { SLACK_ALLOWED_USERS?: string }).SLACK_ALLOWED_USERS = list
      expect((await interact(env, form(click()))).status).toBe(503)
      expect(rows(db)).toEqual([])
    }
  })

  test('a user outside the allowlist stores nothing and gets an ephemeral note', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    const res = await interact(env, form(click({ user: { id: 'U-STRANGER', username: 'x' } })))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    expect(rows(db)).toEqual([])
    expect(m.calls.map(c => [c.url, JSON.parse(c.body)])).toEqual([[RESPONSE_URL, { response_type: 'ephemeral', replace_original: false, text: NOT_ALLOWED }]])
  })

  test('a second click on the same token keeps the first choice and says it was already decided', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    expect((await interact(env, form(click({ action_id: 'auto-claude:wait:keep' })))).status).toBe(200)
    const second = await interact(env, form(click({ action_id: 'auto-claude:wait:hold', user: { id: 'U999', username: 'other' } })))
    expect(second.status).toBe(200)
    expect(rows(db)).toEqual([{ token: TOKEN, choice: 'keep', user_id: 'U012AB3CD', user_name: 'heewon', decided_at: NOW }])
    expect(m.calls).toHaveLength(2)
    expect(JSON.parse(m.calls[1]!.body)).toEqual({ response_type: 'ephemeral', replace_original: false, text: 'Already decided: keep waiting' })
  })

  test('an unknown action_id or a malformed token answers 200 and stores nothing', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    for (const c of [
      click({ action_id: 'auto-claude:wait:other' }),
      click({ action_id: 'toString' }),
      click({ value: 'ABCDEF0123456789' }),
      click({ value: 'abc123' }),
      click({ value: 'a'.repeat(65) }),
      click({ value: `${TOKEN}\n` }),
      { ...click(), actions: [] },
    ]) {
      const res = await interact(env, form(c))
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('')
    }
    expect(rows(db)).toEqual([])
    expect(m.calls).toHaveLength(0)
  })

  test('a tap past its offer\'s deadline is not stored, and the message says the offer expired', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    expect((await interact(env, form(click({ exp: TS, action_id: 'auto-claude:wait:hold' })))).status).toBe(200)
    expect(rows(db)).toEqual([])
    expect(m.calls).toHaveLength(1)
    const body = JSON.parse(m.calls[0]!.body)
    expect(body.replace_original).toBe(true)
    expect(body.text).toContain('→ expired')
    expect(body.blocks).toBeUndefined()
    // A value without a deadline, or with a malformed one, is ignored.
    for (const exp of ['', 'soon', '1']) expect((await interact(env, form(click({ exp }))).then(r => r.status))).toBe(200)
    expect(rows(db)).toEqual([])
  })

  test('a payload that is not block_actions, or not JSON, answers 200 and stores nothing', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    expect((await interact(env, form(click({ type: 'view_submission' })))).status).toBe(200)
    expect((await interact(env, 'payload=%7Bnot-json')).status).toBe(200)
    expect((await interact(env, 'other=1')).status).toBe(200)
    expect(rows(db)).toEqual([])
    expect(m.calls).toHaveLength(0)
  })

  test('a body over 64 KiB is refused with 413 before it is hashed', async () => {
    const { env, db } = slackEnv()
    restore = mockFetch(slackOk).restore
    const big = `payload=${'x'.repeat(MAX_SLACK_BYTES)}`
    expect((await interact(env, big, { 'X-Slack-Request-Timestamp': TS, 'X-Slack-Signature': await slackSign(TS, big), 'content-length': String(big.length) })).status).toBe(413)
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(big)); c.close() } })
    const req = new Request('https://linear-agent.intrect.io/slack/interact', { method: 'POST', headers: { 'X-Slack-Request-Timestamp': TS, 'X-Slack-Signature': await slackSign(TS, big) }, body: stream, duplex: 'half' } as RequestInit)
    expect((await route(req, env, fakeCtx().ctx as never, NOW)).status).toBe(413)
    expect(rows(db)).toEqual([])
  })

  test('a failing D1 write answers 503 so the person can tap again', async () => {
    const { env } = slackEnv({}, { failWrites: true })
    const m = mockFetch(slackOk)
    restore = m.restore
    expect((await interact(env, form(click()))).status).toBe(503)
    expect(m.calls).toHaveLength(0)
  })

  test('a response_url that is not Slack\'s is never posted to; a failing post is warned without the URL', async () => {
    const { env, db } = slackEnv()
    const m = mockFetch(slackOk)
    restore = m.restore
    expect((await interact(env, form(click({ response_url: 'https://evil.example/hooks.slack.com/' })))).status).toBe(200)
    expect(rows(db)).toHaveLength(1)
    expect(m.calls).toHaveLength(0)
    restore()
    const failing = mockFetch(() => ({ status: 500, json: {} }))
    restore = failing.restore
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect((await interact(env, form(click({ value: 'f'.repeat(16) })))).status).toBe(200)
      const logged = warn.mock.calls.map(c => c.join(' ')).join('\n')
      expect(logged).toContain('500')
      expect(logged).not.toContain(RESPONSE_URL)
      expect(logged).not.toContain(SLACK.SLACK_SIGNING_SECRET)
    } finally {
      warn.mockRestore()
    }
  })

  test('only POST is accepted', async () => {
    const { env } = slackEnv()
    expect((await route(new Request('https://linear-agent.intrect.io/slack/interact'), env, fakeCtx().ctx as never, NOW)).status).toBe(405)
  })
})

describe('GET /v1/decisions', () => {
  const auth = { authorization: `Bearer ${SECRETS.SESSION_TOKEN}` }
  const get = (env: Env, path: string, headers: Record<string, string> = auth) => route(new Request(`https://linear-agent.intrect.io${path}`, { headers }), env, fakeCtx().ctx as never, NOW)
  const insert = (db: ReturnType<typeof makeEnv>['db'], token: string, choice: string, at = NOW) =>
    db.query('INSERT INTO slack_decisions (token, choice, user_id, user_name, decided_at) VALUES (?, ?, ?, ?, ?)').run(token, choice, 'U012AB3CD', 'heewon', at)

  test('needs the session token', async () => {
    const { env } = makeEnv()
    expect((await get(env, `/v1/decisions?tokens=${TOKEN}`, {})).status).toBe(401)
    expect((await get(env, `/v1/decisions?tokens=${TOKEN}`, { authorization: 'Bearer wrong' })).status).toBe(401)
  })

  test('returns only the decided tokens', async () => {
    const { env, db } = makeEnv()
    insert(db, TOKEN, 'model', NOW - 5_000)
    insert(db, 'c'.repeat(16), 'hold')
    const res = await get(env, `/v1/decisions?tokens=${TOKEN},${'d'.repeat(16)},${'c'.repeat(16)}`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      decisions: {
        [TOKEN]: { choice: 'model', user: 'U012AB3CD', at: NOW - 5_000 },
        ['c'.repeat(16)]: { choice: 'hold', user: 'U012AB3CD', at: NOW },
      },
    })
    expect(await (await get(env, `/v1/decisions?tokens=${'e'.repeat(16)}`)).json()).toEqual({ decisions: {} })
  })

  test('works without the Linear install or the Slack secrets', async () => {
    const { env, db } = makeEnv()
    insert(db, TOKEN, 'keep')
    expect((await (await get(env, `/v1/decisions?tokens=${TOKEN}`)).json()).decisions[TOKEN].choice).toBe('keep')
  })

  test('more than 50 tokens, or a malformed one, answers 400', async () => {
    const { env } = makeEnv()
    const many = Array.from({ length: 51 }, (_, i) => i.toString(16).padStart(16, '0'))
    expect((await get(env, `/v1/decisions?tokens=${many.slice(0, 50).join(',')}`)).status).toBe(200)
    expect((await get(env, `/v1/decisions?tokens=${many.join(',')}`)).status).toBe(400)
    expect((await get(env, `/v1/decisions?tokens=${TOKEN},XYZ`)).status).toBe(400)
    expect((await get(env, `/v1/decisions?tokens=${TOKEN},`)).status).toBe(400)
    expect((await get(env, '/v1/decisions?tokens=')).status).toBe(400)
    expect((await get(env, '/v1/decisions')).status).toBe(400)
  })
})

describe('health and cron', () => {
  test('/health says slack: true only when the secret and a non-empty allowlist are set', async () => {
    const health = async (env: Env) => (await (await route(new Request('https://linear-agent.intrect.io/health'), env, fakeCtx().ctx as never, NOW)).json()).slack
    expect(await health(makeEnv().env)).toBe(false)
    expect(await health(slackEnv().env)).toBe(true)
    expect(await health(slackEnv({ SLACK_ALLOWED_USERS: ' , ' }).env)).toBe(false)
    expect(await health(slackEnv({ SLACK_SIGNING_SECRET: '' }).env)).toBe(false)
    const text = await (await route(new Request('https://linear-agent.intrect.io/health'), slackEnv().env, fakeCtx().ctx as never, NOW)).text()
    expect(text).not.toContain(SLACK.SLACK_SIGNING_SECRET)
  })

  test('the scheduled handler deletes decisions older than 30 days', async () => {
    const { env, db } = makeEnv()
    restore = mockFetch().restore
    const now = Date.now()
    db.query('INSERT INTO slack_decisions (token, choice, user_id, decided_at) VALUES (?, ?, ?, ?)').run('a'.repeat(16), 'keep', 'U1', now - DECISION_TTL_MS - 60_000)
    db.query('INSERT INTO slack_decisions (token, choice, user_id, decided_at) VALUES (?, ?, ?, ?)').run('b'.repeat(16), 'hold', 'U1', now - DECISION_TTL_MS + 60_000)
    const ctx = fakeCtx()
    worker.scheduled({} as never, env, ctx.ctx as never)
    await ctx.settle()
    expect(db.query('SELECT token FROM slack_decisions').all()).toEqual([{ token: 'b'.repeat(16) }])
  })

  test('a failing prune is warned and does not stop the token refresh', async () => {
    const { env } = makeEnv({ failWrites: true })
    restore = mockFetch().restore
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const ctx = fakeCtx()
      worker.scheduled({} as never, env, ctx.ctx as never)
      const settled = await ctx.settle()
      expect(settled.every(s => s.status === 'fulfilled')).toBe(true)
      expect(ctx.waits).toHaveLength(2)
      expect(warn.mock.calls.map(c => c.join(' ')).join('\n')).toContain('pruning Slack decisions failed')
    } finally {
      warn.mockRestore()
    }
  })
})
