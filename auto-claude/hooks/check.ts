// Check-in (1.75.0): `/auto-claude check`. A run refuses AskUserQuestion, since nobody
// is there to answer; the person who is there opens one check-in, in which the model
// says where the run stands and asks what it would otherwise decide by itself.
//
// `waiting`: typed while a turn is open. The next tool result of the main thread carries
//            the ask, or the end of the turn submits it when no tool call comes.
// `queued`:  submitted as a prompt; its turn has not started.
// `told`:    the model has it. The turn's next Stop closes the check-in, or ASK_MS does.
//
// Every transition is made on the in-memory value in one synchronous step, so a tool
// result and a turn's end cannot both deliver it. The store holds a copy for a reload.

export type CheckIn = { state: 'waiting' | 'queued' | 'told'; at: number; note?: string }

export const CHECK_HEAD = '[auto-claude] Check-in:'
// How long the model may ask after it was told: a few dialogs, not the rest of a long turn.
export const ASK_MS = 20 * 60_000
// How long an undelivered check-in stands: one long tool call or workflow, not another day's session.
export const DELIVER_MS = 6 * 60 * 60_000

/** Whether questions pass now. */
export function checkOpen(c: CheckIn | undefined, now: number): boolean {
  return c !== undefined && now - c.at < (c.state === 'told' ? ASK_MS : DELIVER_MS)
}

/** The stored copy, read after a reload; undefined when it is not one. */
export function parseCheck(v: unknown): CheckIn | undefined {
  const c = v as Partial<CheckIn> | null | undefined
  if (typeof c?.at !== 'number' || (c.state !== 'waiting' && c.state !== 'queued' && c.state !== 'told')) return undefined
  return { state: c.state, at: c.at, ...(typeof c.note === 'string' ? { note: c.note } : {}) }
}

/** `auto-claude check` typed as a message, with nothing else in it. */
export const isCheckMessage = (text: string): boolean => /^\s*auto-claude\s+check\s*[.!]?\s*$/i.test(text)

export function checkText(note?: string): string {
  return [
    `${CHECK_HEAD} the person is here and typed "auto-claude check". Until this turn ends (${ASK_MS / 60_000} min at most) AskUserQuestion works; this overrides the run's "do not ask questions" and "nobody is watching" rules for that long, and no other rule.`,
    ...(note !== undefined && note !== '' ? [`They added: ${note}`] : []),
    '1. In a few lines, in the language they write in, say what is done, what you are on, and what is blocked or waits for them.',
    '2. Ask with AskUserQuestion what is really theirs to decide: choices you made on an assumption and could still change, blockers you would defer (credentials, access, spending, an irreversible step), and forks ahead that change what gets built. Put your recommendation first and mark it "(Recommended)". Do not ask what the repository answers. If nothing is theirs to decide, say so and ask nothing.',
    '3. Act on the answers and write them down under ## Decisions in .claude/auto-plan.md, and in the pending lines of .claude/goals.md they change, with the Edit tool (it works for both while the person is here, a milestone being built or not). A question left unanswered gets your recommended option, or the safest when it cannot be undone.',
    'Then go on with what you were doing. An answer here does not merge, release or deploy anything: those stay with auto-claude.',
  ].join('\n')
}
