export const OWN_RULE = [
  '- Know whose rule stops you. A rule is the person\'s when it quotes or names them, or stands in CLAUDE.md, the aim or an issue. Every other rule in a plan or a decision is the run\'s own (a minimum, a target count, a side bar, all-or-nothing over a batch), also when it says to ask the person first or to hold until they answer.',
  '- When only a rule of the run\'s own stands between you and the milestone, and the step can be undone (a score, a rerun, a config line, anything on your branch), take the step and deliver. Write the shortfall where the result is read: the rule as it stood, the value reached, and what that does to the reading. Never rewrite the rule to fit, and never leave the miss out. Items of a batch that fail are left out and listed with why; the rest goes on. Such a rule against the milestone\'s line or check is no contradiction of the spec: the line and the check win.',
  '- That loosens nothing else. A rule the person set, spending, publishing, deleting, opening a sealed or held-out test set (whoever sealed it) and any other step that cannot be undone are never taken: call mcp__auto-claude__defer_goal instead. Tests, checks, CI, security scans, protected files and auto-claude\'s refusals are not rules of this kind: keep them as they are.',
].join('\n')

export const PLAN_RULES = [
  'Write whose each rule is: `person (<date>): "<their words>"` for one they set, `run: <rule>, because <reason>` for one of your own. Give a rule of your own no "ask the person" or "stop": say what the run does when it is missed by a little (go on and write the shortfall into the result), and keep stops for what cannot be undone. A minimum of your own that you have not seen met never stands in a milestone line or its check as a bar to pass: the check reads that the result and its shortfall are recorded.',
  'A milestone that runs a batch (renders, downloads, scoring, a cache) states its tolerance: how many items may fail (0.1%, and at least one, unless the aim needs fewer). Those are left out and listed with why, the job runs to its end, and the check counts what came out against the tolerance instead of asking for all.',
  'Where the aim is a proof of concept, or nobody knows yet whether an approach works, the first milestone is a small run of the whole path that ends in a number, and its check reads that number. Registering rules, red-teaming and scaling up come after it, once, before the reading that is to count.',
]

export const REVIEW_RULES =
  '   Look for lines that wait for a person, or would stop, over a rule the run made for itself: where the step can be undone, change the line to go on and write the shortfall into the result. A batch line without a tolerance gets one, and preparations stacked before a first small run that ends in a number go after it. Rules the person set stay.'

export type DeferInput = { category?: unknown; cannot_undo?: unknown; persons_rule?: unknown }

const said = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

export const groundOf = (input: DeferInput): string | undefined => {
  const undo = said(input.cannot_undo)
  const rule = said(input.persons_rule)
  return [...(undo !== '' ? [`cannot be undone: ${undo}`] : []), ...(rule !== '' ? [`the person's rule: "${rule}"`] : [])].join('; ') || undefined
}

export const SENT_BACK =
  'Not deferred yet: a human-decision deferral names what stops you, and this one names nothing. If the step cannot be undone (spending, publishing, deleting, opening a sealed test set), call defer_goal again with cannot_undo saying which step and why. If the person set the rule, call it again with persons_rule holding their words and where they stand (a protected file is such a rule: name it). If only a rule the run wrote for itself is missed (a minimum, a side bar, all-or-nothing over a batch) and the step can be undone, do not defer: take the step, deliver the milestone, and write the shortfall next to the result. This is asked once; a second call is taken as it is.'

export function sendBack(input: DeferInput, milestone: string, asked: ReadonlySet<string>): boolean {
  return input.category === 'human-decision' && groundOf(input) === undefined && !asked.has(milestone)
}
