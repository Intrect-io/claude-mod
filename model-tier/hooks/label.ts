import type { EngineInterface } from 'claude-code'

import type { Effort, Tier } from '../types'

// Deepseek is outside the ladder: no label maps to it and no cap admits it.
export const RANK: Record<Tier, number> = { deepseek: -1, haiku: 0, sonnet: 1, opus: 2, fable: 3, mythos: 4 }
export const capTier = (t: Tier, max: Tier): Tier => (RANK[t] > RANK[max] ? max : t)

// The top label names a rare case outright: label names steer the classifier
// (see EFFORT_LABELS), and fable is the scarcest, most rate-limited tier. The
// label set stays the same under a lower `maxAutoTier`, so the other three
// labels classify as before; only the tier it maps to is capped.
export const LABELS = ['trivial', 'standard', 'complex', 'exceptionally-hard'] as const
const LABEL_TIER: Record<(typeof LABELS)[number], Tier> = {
  trivial: 'haiku',
  standard: 'sonnet',
  complex: 'opus',
  'exceptionally-hard': 'fable',
}
// Named for how hard the problem is to think through, not how long the answer
// is: measured live, 'quick-answer' caught a hard design question that asked
// for a three-line reply. The low label was 'recall-or-lookup' until
// 2026-11-04: a mechanical edit, a chore or a "thanks" is neither, so 6 of
// the eval's 9 low prompts came back medium in 14 of 14 runs (effort mean
// 0.613). Probed side by side on haiku (3 repeats, 24 prompts):
// 'nothing-to-figure-out' 0.833 with no more under-effort answers than
// before; 'no-thinking-needed' 0.76-0.79 but sent a short-reply design
// question to low; 'chore-or-lookup' 0.708, routine implementations to low.
export const EFFORT_LABELS = ['nothing-to-figure-out', 'routine-reasoning', 'tricky-problem', 'hard-open-problem'] as const
const LABEL_EFFORT: Record<(typeof EFFORT_LABELS)[number], Effort> = {
  'nothing-to-figure-out': 'low',
  'routine-reasoning': 'medium',
  'tricky-problem': 'high',
  'hard-open-problem': 'xhigh',
}
const CLASSIFY_CHARS = 4000

// A classifier's answer, or the timeout that beat it.
type Labelled<T> = { value: T | undefined; timedOut: boolean }

const TIMED_OUT = Symbol('timed out')

/** The first of `labelled` and a `timeoutMs` sleep, so a slow classifier never holds the prompt. */
async function within<T>($: EngineInterface, labelled: Promise<T | undefined>, timeoutMs: number): Promise<Labelled<T>> {
  const stop = new AbortController()
  // A sleep that fails or is aborted never wins the race: only a real timeout does.
  const timeout = $.clock.sleep(timeoutMs, { signal: stop.signal }).then(
    () => TIMED_OUT,
    () => new Promise<typeof TIMED_OUT>(() => {}),
  )
  try {
    const got = await Promise.race([labelled, timeout])
    return got === TIMED_OUT ? { value: undefined, timedOut: true } : { value: got, timedOut: false }
  } finally {
    stop.abort()
  }
}

function classify($: EngineInterface, text: string, model: string, max: Tier): Promise<Tier | undefined> {
  return $.model.classify(text.slice(0, CLASSIFY_CHARS), LABELS, { model }).then(label =>
    label === undefined || !(label in LABEL_TIER) ? undefined : capTier(LABEL_TIER[label as (typeof LABELS)[number]], max),
  )
}

function classifyEffort($: EngineInterface, text: string, model: string): Promise<Effort | undefined> {
  return $.model.classify(text.slice(0, CLASSIFY_CHARS), EFFORT_LABELS, { model }).then(found =>
    found !== undefined && found in LABEL_EFFORT ? LABEL_EFFORT[found as (typeof EFFORT_LABELS)[number]] : undefined,
  )
}

export type LabelOptions = {
  model: string
  timeoutMs: number
  /** The tier a verdict is capped at. */
  maxAuto: Tier
  wantTier: boolean
  wantEffort: boolean
}

/** What the classifier said; a label outside the set or a failed call leaves the field unset. */
export type PromptLabels = {
  tier?: Tier
  effort?: Effort
  tierTimedOut: boolean
  effortTimedOut: boolean
  /** Both calls' answers once they finish, timeout or not, and how long that took. */
  settled: Promise<{ tier?: Tier; effort?: Effort; ms: number }>
}

/**
 * The production labelling of one prompt: tier and effort classified in
 * parallel, each bounded by `timeoutMs`. Every caller (prompt hook, subagent
 * routing, /tier eval) goes through here so the eval measures what ships.
 */
export async function labelPrompt($: EngineInterface, text: string, o: LabelOptions): Promise<PromptLabels> {
  // Wall time on purpose: this is the classifier's real latency, logged for tuning.
  const startedAt = Date.now()
  const tierCall = o.wantTier ? classify($, text, o.model, o.maxAuto).catch(() => undefined) : undefined
  const effortCall = o.wantEffort ? classifyEffort($, text, o.model).catch(() => undefined) : undefined
  const settled = Promise.all([tierCall, effortCall]).then(([tier, effort]) => ({ tier, effort, ms: Date.now() - startedAt }))
  // No bound: the caller does not wait at all and takes the answer from `settled`.
  const bounded = <T>(call: Promise<T | undefined>): Promise<Labelled<T>> =>
    o.timeoutMs <= 0 ? Promise.resolve({ value: undefined, timedOut: true }) : within($, call, o.timeoutMs)
  const [tier, effort] = await Promise.all([
    tierCall === undefined ? undefined : bounded(tierCall),
    effortCall === undefined ? undefined : bounded(effortCall),
  ])
  return {
    tier: tier?.value,
    effort: effort?.value,
    tierTimedOut: tier?.timedOut === true,
    effortTimedOut: effort?.timedOut === true,
    settled,
  }
}
