import type { HttpInit } from 'claude-code'

import type { Tier } from '../types'

// The tiers with a rate limit of their own, tighter than the plan's: while one is
// refused for quota its requests go to the tier below. Opus and lower share the
// plan's own windows, so a refusal there is left to the engine's wait.
const BELOW: Partial<Record<Tier, Tier>> = { mythos: 'fable', fable: 'opus' }

/** The tier a refused one falls to; undefined for a tier that is never demoted. */
export const tierBelow = (tier: Tier): Tier | undefined => BELOW[tier]

// A router that moves a session to another seat answers 429 with a 1 s wait, once
// per seat, and a seat's short cooldown with at most 60 s: neither is an empty quota.
// Refusals in a row that asked for more than this in all are one.
export const MAX_WAIT_SECONDS = 60
// So are this many in a row, whatever wait they state: a 429 for missing usage
// credits states none and never clears.
export const MAX_REFUSALS = 5
// How long a tier stays demoted. The floor keeps a refusal that states 60 s again
// and again (measured 2026-12-28 on mythos) from rewriting the prompt cache every
// minute; the ceiling tries a tier refused for days again, since a window can be
// reset early. That try costs one refused request.
export const MIN_BLOCK_MS = 5 * 60_000
export const MAX_BLOCK_MS = 60 * 60_000
// Refusals further apart than the wait they asked for plus this are not in a row.
const STREAK_GAP_MS = 2 * 60_000

/** The seconds a Retry-After header asks for (a number or an HTTP date); 0 when it states none. */
export function retryAfterSeconds(raw: string | undefined, now: number): number {
  if (raw === undefined || raw.trim() === '') return 0
  const n = Number(raw)
  const seconds = Number.isFinite(n) ? n : (Date.parse(raw) - now) / 1000
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 0
}

type Streak = { count: number; waited: number; freshUntil: number }

/** Which tiers are out of quota now, read from the answers to this session's own requests. */
export class Quota {
  private blocked = new Map<Tier, number>()
  private streaks = new Map<Tier, Streak>()

  /** Whether any tier may be blocked: false lets a caller skip reading the clock. */
  get any(): boolean {
    return this.blocked.size > 0
  }

  /** When the tier is tried again (epoch ms); undefined when it is not blocked. */
  until(tier: Tier, now: number): number | undefined {
    const until = this.blocked.get(tier)
    if (until === undefined) return undefined
    if (now < until) return until
    this.blocked.delete(tier)
    // The next request is the try: a 60 s refusal of it blocks again at once, while a
    // router's 1 s seat rotations still pass.
    this.streaks.set(tier, { count: 0, waited: MAX_WAIT_SECONDS / 2, freshUntil: Infinity })
    return undefined
  }

  /** The tier requests for `tier` go to now: itself, or the first one below that is not blocked. */
  running(tier: Tier, now: number): Tier {
    let t = tier
    for (;;) {
      const below = tierBelow(t)
      if (below === undefined || this.until(t, now) === undefined) return t
      t = below
    }
  }

  /** Counts one 429 for the tier; true when it means the quota is empty, and the tier is now blocked. */
  refused(tier: Tier, waitSeconds: number, now: number): boolean {
    if (tierBelow(tier) === undefined) return false
    const last = this.streaks.get(tier)
    const run = last !== undefined && now <= last.freshUntil ? last : { count: 0, waited: 0 }
    const count = run.count + 1
    const waited = run.waited + waitSeconds
    if (waited <= MAX_WAIT_SECONDS && count < MAX_REFUSALS) {
      this.streaks.set(tier, { count, waited, freshUntil: now + waitSeconds * 1000 + STREAK_GAP_MS })
      return false
    }
    this.streaks.delete(tier)
    this.blocked.set(tier, now + Math.min(MAX_BLOCK_MS, Math.max(MIN_BLOCK_MS, waitSeconds * 1000)))
    return true
  }

  /** The tier answered: its refusals so far were passing ones. */
  answered(tier: Tier): void {
    this.streaks.delete(tier)
  }

  /** Forgets what is known of the tier, so its next request is tried (/tier <tier>). */
  clear(tier: Tier): void {
    this.blocked.delete(tier)
    this.streaks.delete(tier)
  }
}

/** Whether a URL is the Messages endpoint itself (not count_tokens or batches), behind a router's prefix or not. */
export const isMessagesUrl = (url: string): boolean => /\/v1\/messages\/?(\?|$)/.test(url)

// The engine writes `model` first. Anchored there, a model named inside a message or a
// tool (the advisor's) is never taken for the request's, and a body of megabytes is
// neither parsed nor written again.
const MODEL_FIRST = /^\s*\{\s*"model"\s*:\s*"([^"\\]+)"/

/** The model a Messages request body names; undefined when `model` is not its first key. */
export const bodyModel = (body: string): string | undefined => MODEL_FIRST.exec(body)?.[1]

/** The same body for another model; nothing else in it changes. */
export function withBodyModel(body: string, model: string): string {
  return body.replace(MODEL_FIRST, head => head.replace(/"[^"]*"$/, () => JSON.stringify(model)))
}

/** The request with its Messages body naming `model`; any other request, or one that names it already, as it is. */
export function forModel<E extends Request>(e: E, model: string): E {
  const body = e.init?.body
  if (typeof body !== 'string' || !isMessagesUrl(e.url)) return e
  const asked = bodyModel(body)
  return asked === undefined || asked === model ? e : { ...e, init: { ...e.init, body: withBodyModel(body, model) } }
}

/** What the resend loop reads of an answer to `http.fetch`. */
type Answer = { value?: { status: number; ok: boolean; headers: Record<string, string> } }
type Request = { url: string; init?: HttpInit }
type Demotion = { from: Tier; to: Tier; retryAfter: number; minutes: number }

/**
 * Sends one Messages request for the tier it asks for or, while that one is out of
 * quota, for the tier below: at once when that is known, else again on the refusal that
 * shows it. Any other request and any other answer passes as it is.
 */
export async function sendWithinQuota<E extends Request, A extends Answer>(
  e: E,
  send: (e: E) => Promise<A>,
  o: {
    quota: Quota
    now: () => Promise<number>
    tierOf: (model: string) => Tier | undefined
    models: Record<Tier, string>
    onDemote: (d: Demotion) => void
  },
): Promise<A> {
  const body = e.init?.body
  if (typeof body !== 'string' || !isMessagesUrl(e.url)) return send(e)
  const asked = o.tierOf(bodyModel(body) ?? '')
  if (asked === undefined || tierBelow(asked) === undefined) return send(e)
  let tier = o.quota.any ? o.quota.running(asked, await o.now()) : asked
  for (;;) {
    const answer = await send(tier === asked ? e : { ...e, init: { ...e.init, body: withBodyModel(body, o.models[tier]) } })
    const below = tierBelow(tier)
    if (answer.value === undefined || below === undefined) return answer
    if (answer.value.ok) o.quota.answered(tier)
    if (answer.value.status !== 429) return answer
    const now = await o.now()
    const retryAfter = retryAfterSeconds(answer.value.headers['retry-after'], now)
    if (!o.quota.refused(tier, retryAfter, now)) return answer
    const from = tier
    tier = o.quota.running(below, now)
    o.onDemote({ from, to: tier, retryAfter, minutes: Math.ceil(((o.quota.until(from, now) ?? now) - now) / 60_000) })
  }
}
