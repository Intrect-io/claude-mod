import type { HttpInit } from 'claude-code'

import { type PdfReader, withMediaReadable } from './media'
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

export type Source = { type: string; media_type?: string; data?: string; content?: string | Block[] }
export type Block = {
  type: string
  text?: string
  is_error?: boolean
  content?: string | Block[]
  tool_use_id?: string
  id?: string
  name?: string
  input?: unknown
  source?: Source | string
  title?: string
  context?: string
}
export type Message = { role: string; content: string | Block[] }
export type Body = { max_tokens?: unknown; messages?: Message[]; system?: string | Block[]; tools?: unknown[] }

function withRoomToThink(body: Body): Body {
  const max = body.max_tokens
  return typeof max === 'number' && max > LIVENESS_PROBE_TOKENS && max < MIN_MAX_TOKENS ? { ...body, max_tokens: MIN_MAX_TOKENS } : body
}

// OpenGateway drops a tool_result's `is_error`: measured 2026-12-30, DeepSeek called 4 of 4 failed calls a success.
export const FAILED = '[This tool call failed.]'
const SAYS_FAILED = /^\s*(?:<tool_use_error>|error:|\[This tool call failed\.\])/i

function sayingItFailed(result: Block): Block {
  const content = result.content ?? ''
  if (typeof content === 'string') return SAYS_FAILED.test(content) ? result : { ...result, content: content.trim() === '' ? FAILED : `${FAILED}\n${content}` }
  const first = content.find(block => block.type === 'text')?.text ?? ''
  return SAYS_FAILED.test(first) ? result : { ...result, content: [{ type: 'text', text: FAILED }, ...content] }
}

const isFailure = (block: Block): boolean => block.type === 'tool_result' && block.is_error === true

function withFailuresSaid(body: Body): Body {
  if (!Array.isArray(body.messages)) return body
  let changed = false
  const messages = body.messages.map(message => {
    if (!Array.isArray(message.content) || !message.content.some(isFailure)) return message
    changed = true
    return { ...message, content: message.content.map(block => (isFailure(block) ? sayingItFailed(block) : block)) }
  })
  return changed ? { ...body, messages } : body
}

// Measured 2026-12-31 on workflows of ten agents: DeepSeek held its turn with sleeps and loops in Bash to wait for 3 of 8.
export const BACKGROUND_REPORTS =
  'What you start in the background (a workflow, an agent, a command) reports to you by itself: a new turn opens with its result when it ends. ' +
  'So when nothing else is left to do, say in one line what is running and end your turn. ' +
  'Never sleep, loop, or read its files or its progress to wait for it, and do not start a second command to watch it.'

const systemBlocks = (system: Body['system']): Block[] => (typeof system === 'string' ? [{ type: 'text', text: system }] : (system ?? []))

function withBackgroundExplained(body: Body): Body {
  if (!Array.isArray(body.tools) || body.tools.length === 0) return body
  return { ...body, system: [...systemBlocks(body.system), { type: 'text', text: BACKGROUND_REPORTS }] }
}

function parsed(text: string): Body | undefined {
  try {
    return JSON.parse(text) as Body
  } catch {
    return undefined
  }
}

export async function fitDeepseek<E extends Request>(e: E, readPdf: PdfReader): Promise<E> {
  const text = e.init?.body
  if (typeof text !== 'string' || !isMessagesUrl(e.url) || !bodyModel(text)?.startsWith(OPENGATEWAY_DEEPSEEK)) return e
  const body = parsed(text)
  if (body === undefined) return e
  const fitted = await withMediaReadable(withFailuresSaid(withBackgroundExplained(withRoomToThink(body))), readPdf)
  return fitted === body ? e : { ...e, init: { ...e.init, body: JSON.stringify(fitted) } }
}
