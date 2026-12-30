import type { HttpInit } from 'claude-code'

import { bodyModel, isMessagesUrl } from './quota'

/** What CC-Router lists OpenGateway's DeepSeek models under. */
const DEEPSEEK = 'claude-og/deepseek/'

/**
 * The least `max_tokens` a request to DeepSeek goes out with. DeepSeek counts its thinking in
 * it, and OpenGateway ignores effort and `budget_tokens`, so nothing else bounds the thinking.
 * Measured 2026-12-30 on auto-claude's two judges, 78 labelled cases: with their own budgets
 * (3548 tokens at the wire for the evaluator) 14 got no verdict, most of them an empty reply
 * that was all thinking; with this floor, 1. It is a ceiling, so a short answer costs what
 * it did.
 */
export const MIN_MAX_TOKENS = 16_000

type Request = { url: string; init?: HttpInit }

type Body = { max_tokens?: unknown }

/** The body with room to think. One token asks whether the model answers at all, not for an answer: it stays. */
function withRoom(body: Body): Body {
  const max = body.max_tokens
  return typeof max === 'number' && max > 1 && max < MIN_MAX_TOKENS ? { ...body, max_tokens: MIN_MAX_TOKENS } : body
}

/**
 * A Messages request for a DeepSeek model, changed to what OpenGateway and the model need.
 * Any other request, one for a Claude model above all, is returned as it is.
 */
export function fitDeepseek<E extends Request>(e: E): E {
  const text = e.init?.body
  if (typeof text !== 'string' || !isMessagesUrl(e.url) || !bodyModel(text)?.startsWith(DEEPSEEK)) return e
  let body: Body
  try {
    body = JSON.parse(text) as Body
  } catch {
    // Not a body this module understands: the API says what is wrong with it.
    return e
  }
  const fitted = withRoom(body)
  return fitted === body ? e : { ...e, init: { ...e.init, body: JSON.stringify(fitted) } }
}
