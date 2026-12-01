// Slack interactivity: the buttons on auto-claude's wait messages (keep waiting, hand to the
// model, hold the line). POST /slack/interact verifies Slack's request signature, stores the
// first decision per token in D1 (slack_decisions) and answers through the message's
// response_url; the driver reads decisions with GET /v1/decisions. Fails closed: without the
// signing secret and a non-empty allowlist nothing is accepted.
// The secret, the signature and the response_url are never logged.

import { type Env, errorText, json } from './env'
import { type Choice, decisionsFor, insertDecision } from './store'
import { constantTimeEqual, TIMED_OUT, writeWithin } from './webhook'

const encoder = new TextEncoder()
// Slack's interaction payloads are a few kilobytes.
export const MAX_SLACK_BYTES = 64 * 1024
const REPLAY_WINDOW_S = 300
const SIGNATURE = /^v0=[0-9a-f]{64}$/
export const DECISION_TOKEN = /^[a-f0-9]{16,64}$/
export const MAX_DECISION_TOKENS = 50
// Slack wants an answer within 3 s; the write gets 2 of them.
export const SLACK_WRITE_TIMEOUT_MS = 2_000
const RESPONSE_URL_PREFIX = 'https://hooks.slack.com/'

export const ACTIONS: Record<string, Choice> = {
  'auto-claude:wait:keep': 'keep',
  'auto-claude:wait:model': 'model',
  'auto-claude:wait:hold': 'hold',
}
export const LABELS: Record<Choice, string> = { keep: 'keep waiting', model: 'hand to the model', hold: 'hold the line' }
export const NOT_ALLOWED = 'Only allowed users can decide auto-claude waits.'

export function allowedUsers(env: Env): Set<string> {
  return new Set((env.SLACK_ALLOWED_USERS ?? '').split(',').map(s => s.trim()).filter(s => s !== ''))
}

export function slackConfigured(env: Env): boolean {
  return typeof env.SLACK_SIGNING_SECRET === 'string' && env.SLACK_SIGNING_SECRET !== '' && allowedUsers(env).size > 0
}

async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)))].map(b => b.toString(16).padStart(2, '0')).join('')
}

// Timestamp within 5 minutes of now, then v0=HMAC-SHA256(secret, `v0:${ts}:${raw}`) compared in
// constant time. Never throws.
export async function verifySlack(raw: string, headers: Headers, secret: string, nowMs: number): Promise<boolean> {
  try {
    const ts = headers.get('x-slack-request-timestamp') ?? ''
    const signature = headers.get('x-slack-signature') ?? ''
    if (!/^\d+$/.test(ts) || Math.abs(Math.floor(nowMs / 1000) - Number(ts)) > REPLAY_WINDOW_S) return false
    if (!SIGNATURE.test(signature)) return false
    const expected = `v0=${await hmacHex(secret, `v0:${ts}:${raw}`)}`
    return constantTimeEqual(encoder.encode(expected), encoder.encode(signature))
  } catch {
    return false
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function payloadOf(raw: string): Record<string, unknown> | undefined {
  try {
    const p = JSON.parse(new URLSearchParams(raw).get('payload') ?? '') as unknown
    return isRecord(p) ? p : undefined
  } catch {
    return undefined
  }
}

// Posts to the message's response_url, only when it is Slack's. A failure is warned without the URL.
async function respond(responseUrl: unknown, body: Record<string, unknown>): Promise<void> {
  if (typeof responseUrl !== 'string' || !responseUrl.startsWith(RESPONSE_URL_PREFIX)) return
  try {
    const res = await fetch(responseUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) console.warn(`Slack response_url answered ${res.status}`)
  } catch (error) {
    console.warn(`posting to Slack's response_url failed: ${errorText(error).split(responseUrl).join('<response_url>')}`)
  }
}

const empty = () => new Response(null, { status: 200 })

// raw is the request body, already read under MAX_SLACK_BYTES.
export async function handleSlack(raw: string, headers: Headers, env: Env, ctx: ExecutionContext, now: number): Promise<Response> {
  if (!slackConfigured(env)) return json({ error: 'Slack interactivity is not configured' }, 503)
  if (!(await verifySlack(raw, headers, env.SLACK_SIGNING_SECRET!, now))) return json({ error: 'unauthorized' }, 401)
  const payload = payloadOf(raw)
  if (payload === undefined || payload.type !== 'block_actions') return empty()
  const action = Array.isArray(payload.actions) && isRecord(payload.actions[0]) ? payload.actions[0] : {}
  const choice = typeof action.action_id === 'string' && Object.hasOwn(ACTIONS, action.action_id) ? ACTIONS[action.action_id] : undefined
  const token = typeof action.value === 'string' && DECISION_TOKEN.test(action.value) ? action.value : undefined
  if (choice === undefined || token === undefined) return empty()
  const user = isRecord(payload.user) ? payload.user : {}
  const userId = typeof user.id === 'string' ? user.id : ''
  const responseUrl = payload.response_url
  if (!allowedUsers(env).has(userId)) {
    ctx.waitUntil(respond(responseUrl, { response_type: 'ephemeral', replace_original: false, text: NOT_ALLOWED }))
    return empty()
  }
  const userName = typeof user.username === 'string' ? user.username : typeof user.name === 'string' ? user.name : ''
  const stored = await writeWithin(() => insertDecision(env.DB, { token, choice, userId, userName }, now), SLACK_WRITE_TIMEOUT_MS)
  // 503 makes Slack show an error, so the person can tap again.
  if (stored === TIMED_OUT) return json({ error: 'decision write failed' }, 503)
  if (stored.inserted) {
    const message = isRecord(payload.message) && typeof payload.message.text === 'string' ? payload.message.text : ''
    // No blocks: replacing the message with text alone strips the buttons.
    ctx.waitUntil(respond(responseUrl, { replace_original: true, text: `${message}\n→ ${LABELS[choice]} by <@${userId}>` }))
  } else {
    ctx.waitUntil(respond(responseUrl, { response_type: 'ephemeral', replace_original: false, text: `Already decided: ${LABELS[stored.choice]}` }))
  }
  return empty()
}

// GET /v1/decisions?tokens=a,b,c (behind the session token): the decided ones among them.
export async function decisions(env: Env, url: URL): Promise<Response> {
  const asked = (url.searchParams.get('tokens') ?? '').split(',')
  if (asked.length > MAX_DECISION_TOKENS || !asked.every(t => DECISION_TOKEN.test(t))) {
    return json({ error: `tokens: 1 to ${MAX_DECISION_TOKENS} comma-separated tokens of 16 to 64 lowercase hex characters` }, 400)
  }
  return json({ decisions: await decisionsFor(env.DB, [...new Set(asked)]) })
}
