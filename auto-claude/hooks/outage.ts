// A turn the API refused is not a session that did nothing.
//
// On 2026-12-31 a prepaid balance ran out: every turn ended in "402 ... no available
// balance". The watchdog counted those turns as idleness, prompted each milestone three
// times and blocked it, nine in a row over 4 h, and a planning run stopped after three
// reminders. Nothing was wrong with any of them. So a turn that ended in an API error
// uses up no wake and no reminder: the same milestone is tried again on a slower clock
// until the API answers.
//
// It holds on evidence. A turn that fails begins it; a turn that ends otherwise, or works on for
// WORKED_MS, ends it. One tool call does not: an API that refuses each turn at its second request
// would be told, and tried again within a minute, for ever.
// While it lasts each retry is a prompt, and a prompt that opens no turn says nothing of the API:
// the session takes none, and that is counted as it is without an outage.

export type Outage = {
  // The word Claude Code gives the error (StopFailure's `error`).
  kind: string
  detail: string
  since: number
  // When the last turn failed.
  at: number
  // When the run last prompted again since then.
  asked?: number
  // When a turn since then first got an answer (it called a tool).
  heard?: number
  // Turns that failed in a row.
  fails: number
}

// An answer cut at its length limit is the model's own, not the API refusing.
const NOT_AN_OUTAGE: ReadonlySet<string> = new Set(['max_output_tokens'])
// These clear only when a person pays, logs in or changes a setting.
const PERSON_KINDS: ReadonlySet<string> = new Set(['billing_error', 'authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required', 'cloud_credential_error', 'model_not_found', 'invalid_request'])
// A gateway's refusal reaches Claude Code as `unknown`; its text says what it is.
const PERSON_TEXT = /\b402\b|\bbilling\b|available balance|insufficient (?:credit|fund|balance)|invalid api key/i

export const isOutage = (kind: string): boolean => !NOT_AN_OUTAGE.has(kind)
export const needsPerson = (o: Pick<Outage, 'kind' | 'detail'>): boolean => PERSON_KINDS.has(o.kind) || PERSON_TEXT.test(o.detail)

export function failed(prev: Outage | undefined, kind: string, detail: string, now: number): Outage {
  return { kind, detail: detail.replace(/\s+/g, ' ').trim().slice(0, 300), since: prev?.since ?? now, at: now, fails: (prev?.fails ?? 0) + 1 }
}

// A passing error is tried again soon, a lasting one every 15 min.
const RETRY_MS = [1, 5, 15].map(min => min * 60_000)
export const retryDue = (o: Outage, now: number): boolean => now - (o.asked ?? o.at) >= RETRY_MS[Math.min(o.fails, RETRY_MS.length) - 1]!
// Whether the last retry is a prompt no turn has opened for; `took` is when a turn last began.
export const untakenRetry = (o: Outage, took: number): boolean => o.asked !== undefined && took < o.asked

const WORKED_MS = 10 * 60_000
export const workedOn = (o: Outage, now: number): boolean => o.heard !== undefined && now - o.heard >= WORKED_MS

// Told once: at the first failure when only a person can end it, else once it has lasted.
export const tellDue = (o: Outage): boolean => o.fails === (needsPerson(o) ? 1 : RETRY_MS.length)

export function outageText(o: Outage): string {
  return `the API refuses every turn (${o.kind}${o.detail !== '' ? `: ${o.detail}` : ''}). Nothing is blocked or counted: the run tries again every 15 min and goes on once it answers${needsPerson(o) ? '. This one needs you: a balance, a login, a model setting, or a request the API will not take' : ''}`
}
