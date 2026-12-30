import type { HttpInit } from 'claude-code'

import { bodyModel, isMessagesUrl } from './quota'

const OPENGATEWAY_DEEPSEEK = 'claude-og/deepseek/'

/**
 * DeepSeek counts its thinking in `max_tokens`, and OpenGateway ignores effort and
 * `budget_tokens`, so nothing else bounds the thinking. Measured 2026-12-30 on auto-claude's
 * two judges, 78 labelled cases: with their own budgets 11 to 14 got no verdict, most of them
 * an empty reply that was all thinking; with this floor, 0 and 1.
 */
export const MIN_MAX_TOKENS = 16_000
const LIVENESS_PROBE_TOKENS = 1

type Request = { url: string; init?: HttpInit }

type Body = { max_tokens?: unknown }

function withRoomToThink(body: Body): Body {
  const max = body.max_tokens
  return typeof max === 'number' && max > LIVENESS_PROBE_TOKENS && max < MIN_MAX_TOKENS ? { ...body, max_tokens: MIN_MAX_TOKENS } : body
}

function parsed(text: string): Body | undefined {
  try {
    return JSON.parse(text) as Body
  } catch {
    return undefined
  }
}

export function fitDeepseek<E extends Request>(e: E): E {
  const text = e.init?.body
  if (typeof text !== 'string' || !isMessagesUrl(e.url) || !bodyModel(text)?.startsWith(OPENGATEWAY_DEEPSEEK)) return e
  const body = parsed(text)
  if (body === undefined) return e
  const fitted = withRoomToThink(body)
  return fitted === body ? e : { ...e, init: { ...e.init, body: JSON.stringify(fitted) } }
}
