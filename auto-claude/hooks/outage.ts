// A turn the API refused is not a session that did nothing.
// It holds on evidence. A turn that fails begins it; a turn that ends otherwise, or works on for
// WORKED_MS, ends it. One tool call does not: an API that refuses each turn at its second request
// would be told, and tried again within a minute, for ever.

export type Outage = {
  // The word Claude Code gives the error (StopFailure's `error`).
  kind: string
  detail: string
  since: number
  at: number
  asked?: number
  heard?: number
  fails: number
}

// An answer cut at its length limit is the model's own, not the API refusing.
const NOT_AN_OUTAGE: ReadonlySet<string> = new Set(['max_output_tokens'])
const PERSON_KINDS: ReadonlySet<string> = new Set(['billing_error', 'authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required', 'cloud_credential_error', 'model_not_found', 'invalid_request'])
// A gateway's refusal reaches Claude Code as `unknown`; its text says what it is.
const PERSON_TEXT = /\b402\b|\bbilling\b|available balance|insufficient (?:credit|fund|balance)|invalid api key/i

export type Declined = { goal: string | undefined; turns: number; why: string }

export function declinedText(d: Declined): string {
  return `the model declined ${d.turns === 1 ? 'its last turn' : `its last ${d.turns} turns`}${d.why !== '' ? ` (${d.why})` : ''}`
}

export const isOutage = (kind: string): boolean => !NOT_AN_OUTAGE.has(kind)
export const needsPerson = (o: Pick<Outage, 'kind' | 'detail'>): boolean => PERSON_KINDS.has(o.kind) || PERSON_TEXT.test(o.detail)

export function failed(prev: Outage | undefined, kind: string, detail: string, now: number): Outage {
  return { kind, detail: detail.replace(/\s+/g, ' ').trim().slice(0, 300), since: prev?.since ?? now, at: now, fails: (prev?.fails ?? 0) + 1 }
}

const RETRY_MS = [1, 5, 15].map(min => min * 60_000)
export const retryDue = (o: Outage, now: number): boolean => now - (o.asked ?? o.at) >= RETRY_MS[Math.min(o.fails, RETRY_MS.length) - 1]!
export const untakenRetry = (o: Outage, took: number): boolean => o.asked !== undefined && took < o.asked

const WORKED_MS = 10 * 60_000
export const workedOn = (o: Outage, now: number): boolean => o.heard !== undefined && now - o.heard >= WORKED_MS

export const tellDue = (o: Outage): boolean => o.fails === (needsPerson(o) ? 1 : RETRY_MS.length)

export function outageText(o: Outage): string {
  return `the API refuses every turn (${o.kind}${o.detail !== '' ? `: ${o.detail}` : ''}). Nothing is blocked or counted: the run tries again every 15 min and goes on once it answers${needsPerson(o) ? '. This one needs you: a balance, a login, a model setting, or a request the API will not take' : ''}`
}
