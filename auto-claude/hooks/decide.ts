// Slack decisions (1.24.0): a wait that would ask the model (its job looks
// dead, stalled, anomalous or late) is first offered to the person as a Slack
// message with three buttons: keep waiting, hand it to the model, hold the
// line. A click goes to the linear-agent Worker (POST /slack/interact, signed
// by Slack, allowlisted users only), and the driver reads it back with the
// session token (GET /v1/decisions) on its next wait poll. Unanswered for
// DECIDE_MS, the model is asked as before, so an unattended run never sits on
// a dead job waiting for a tap.
//
// Buttons are posted only when all of these hold: a Slack webhook is set and
// slackLevel is not `off`, the Worker is configured (~/.claude/linear-agent.json),
// and the Worker says its Slack side is set up (GET /health {slack: true}).
// Otherwise nothing changes. Under the default slackLevel (`decisions`) these
// buttons are the only thing the run posts to Slack.

import type { EngineInterface } from 'claude-code'

import type { AutoRecord, WaitState } from '../types'
import { sha256Hex } from './agent'
import { agentCall, readAgentConfig } from './bridge'
import { notifySlack, slackLevel, slackWebhook } from './io'

export type WaitWhy = NonNullable<WaitState['pending']>['why']
export type Choice = 'keep' | 'model' | 'hold'
export type Decision = { choice: Choice; user: string; at: number }

// How long an offer waits for a tap before the model is asked.
export const DECIDE_MS = 30 * 60_000
// How long its buttons take a tap: one wait poll (3 min) less, so every tap the Worker accepts
// is stored before the poll that would settle the offer by timeout reads the decisions. The
// deadline rides in each button's value (`<token>.<epoch s>`), which Slack signs back to the
// Worker, and the Worker refuses a later tap (the message then says the offer expired).
export const TAP_MS = DECIDE_MS - 3 * 60_000
export const ACTION_PREFIX = 'auto-claude:wait:'
const CHOICES: readonly Choice[] = ['keep', 'model', 'hold']
const TOKEN = /^[a-f0-9]{16,64}$/
const MAX_TOKENS = 50

/**
 * Whether a wait's ask may be offered on Slack: webhook, Worker config, and a Worker that takes
 * clicks. Asked at each offer (offers are rare), so a Worker set up or torn down is seen at once.
 */
export async function slackActionsOn($: EngineInterface, cwd: string): Promise<boolean> {
  if ((await slackWebhook($)) === undefined || (await slackLevel($)) === 'off') return false
  const cfg = await readAgentConfig($)
  if (cfg === undefined) return false
  const reply = await agentCall($, cfg, cwd, { method: 'GET', path: '/health' })
  return reply.ok && (reply.json as { slack?: unknown } | null)?.slack === true
}

const LABEL: Record<Choice, string> = { keep: 'Keep waiting', model: 'Hand to the model', hold: 'Hold the line' }

/** The Block Kit message for an offer: the text, then one button per choice carrying the token. */
export function offerBlocks(text: string, token: string, expiresAt: number): unknown[] {
  return [
    { type: 'section', text: { type: 'mrkdwn', text: text.slice(0, 2900) } },
    {
      type: 'actions',
      block_id: `auto-claude-wait-${token.slice(0, 16)}`,
      elements: CHOICES.map(c => ({
        type: 'button',
        action_id: `${ACTION_PREFIX}${c}`,
        value: `${token}.${Math.floor(expiresAt / 1000)}`,
        text: { type: 'plain_text', text: LABEL[c] },
        ...(c === 'model' ? { style: 'primary' } : c === 'hold' ? { style: 'danger' } : {}),
      })),
    },
  ]
}

/** A token for one offer: unique per repository, line, reason and time. */
export function offerToken(root: string, condition: string, why: WaitWhy, now: number): string {
  return sha256Hex(`${root}\n${condition}\n${why}\n${now}`).slice(0, 32)
}

/** Posts the offer; true when Slack took it, else false (the caller asks the model at once). */
export async function postOffer($: EngineInterface, r: Pick<AutoRecord, 'root'>, text: string, token: string, expiresAt: number): Promise<boolean> {
  const line = `auto-claude (${r.root.split('/').pop()}): ${text}`
  return notifySlack($, r, line, offerBlocks(line, token, expiresAt))
}

/** The decisions made for these tokens; empty when there are none or the Worker cannot be reached. */
export async function readDecisions($: EngineInterface, cwd: string, tokens: readonly string[]): Promise<Record<string, Decision>> {
  const asked = [...new Set(tokens)].filter(t => TOKEN.test(t)).slice(0, MAX_TOKENS)
  if (asked.length === 0) return {}
  const cfg = await readAgentConfig($)
  if (cfg === undefined) return {}
  const reply = await agentCall($, cfg, cwd, { method: 'GET', path: `/v1/decisions?tokens=${asked.join(',')}` })
  if (!reply.ok) return {}
  const raw = (reply.json as { decisions?: unknown } | null)?.decisions
  if (raw === null || typeof raw !== 'object') return {}
  const out: Record<string, Decision> = {}
  for (const t of asked) {
    const d = (raw as Record<string, unknown>)[t] as { choice?: unknown; user?: unknown; at?: unknown } | undefined
    if (d !== undefined && CHOICES.includes(d.choice as Choice)) out[t] = { choice: d.choice as Choice, user: typeof d.user === 'string' ? d.user : '?', at: typeof d.at === 'number' ? d.at : 0 }
  }
  return out
}
