// auto-claude's pure part for planning: plan validation and the prompts that
// start a run and replan it. The queue grammar is generated into ./queue.ts
// from shared/queue.ts.

import { OWN_RULE, PLAN_RULES, REVIEW_RULES } from './caution'
import { driverLine, inLine, repairLine, untaggedCondition } from './driver-line'
import { parseQueue, unreadableLines } from './queue'
import type { QueueItem } from './queue'

export { parseQueue }
export type { QueueItem }

// `Final check: <command>` in auto-plan.md, backticks optional.
export function finalCheckOf(plan: string): string | undefined {
  const m = plan.match(/^\s*(?:[-*]\s*)?\**final check\**\s*:\s*`?([^`\n]+?)`?\s*$/im)
  return m?.[1]?.trim() || undefined
}

// `<Label>: <value>` in auto-plan.md, backticks optional.
function lineOf(plan: string, label: string): string | undefined {
  const m = plan.match(new RegExp(`^\\s*(?:[-*]\\s*)?\\**${label}\\**\\s*:\\s*\`?([^\`\\n]+?)\`?\\s*$`, 'im'))
  return m?.[1]?.trim() || undefined
}

// What the run deploys, as the plan states it: a command the driver runs after
// each merge, with the smoke check that proves the deploy is live and the
// local scan command run first (or none); or no deploy, with the reason.
export type PlanDeploy = { kind: 'command'; command: string; smoke: string; scan?: string } | { kind: 'none'; reason: string }

const NONE = /^none\s*(?:\((.*)\))?\s*$/i

export function deployOf(plan: string): { deploy?: PlanDeploy; errors: string[] } {
  const errors: string[] = []
  const deploy = lineOf(plan, 'deploy')
  if (deploy === undefined) return { errors: ['auto-plan.md has no "Deploy: `<command>`" line (or "Deploy: none (<why nothing is deployed>)").'] }
  const none = deploy.match(NONE)
  if (none !== null) {
    const reason = (none[1] ?? '').trim()
    if (reason === '') return { errors: ['"Deploy: none" needs its reason: "Deploy: none (<why this repository has nothing to deploy>)".'] }
    return { deploy: { kind: 'none', reason }, errors }
  }
  const smoke = lineOf(plan, 'smoke check')
  if (smoke === undefined) errors.push('a Deploy command needs a "Smoke check: `<command>`" line that passes only when the deployed service works.')
  const scanText = lineOf(plan, 'scan')
  let scan: string | undefined
  if (scanText === undefined) {
    // A plan written before 1.10.0 names CodeQL languages; CodeQL is no longer run, so that line stands for no scan.
    if (lineOf(plan, 'codeql') === undefined) errors.push('a Deploy command needs a "Scan: `<command>`" line (a local tool such as `bandit -q -r src`, `cargo audit`, `gitleaks detect`) or "Scan: none (<reason>)", run before each deploy.')
  } else {
    const snone = scanText.match(NONE)
    if (snone !== null) {
      if ((snone[1] ?? '').trim() === '') errors.push('"Scan: none" needs its reason: "Scan: none (<reason>)".')
    } else scan = scanText
  }
  if (errors.length > 0 || smoke === undefined) return { errors }
  return { deploy: { kind: 'command', command: deploy, smoke, ...(scan !== undefined ? { scan } : {}) }, errors }
}

export type PlanVerdict = { ok: true; finalCheck: string; pending: QueueItem[]; deploy?: PlanDeploy } | { ok: false; errors: string[] }

export const MIN_MILESTONES = 2

// Words that put shipping into a milestone's end state, which the loop judges
// before anything is pushed (measured: "…, merged to main" stayed unmet).
// A start condition in prose ("(start only after X shows DONE)"): the driver
// cannot read it, so it started the line at once and the model deferred it,
// which spent the run's rounds while the awaited job still ran (measured in
// ArtifactNet, 2026-11-09 and 11-15). It belongs in `:: after: <command>`.
// Only the parenthesised prefix seen there: an end state that merely says
// "the server starts only after migrations" is not a wait.
const PROSE_WAIT = /^\([^)]*\bstarts? only (after|when|once)\b/i

// Paths into a milestone worktree (`worktrees/goal-77-...`): such a worktree is
// removed once its branch merges, so a wait that tests or cds into it fails for
// good. Measured in kyte-portal on 2026-11-17: two `:: after: cd .../worktrees/
// goal-77-... && test ...` lines sat 3.5 h and 4 h after their milestones merged.
const WORKTREE_PATH = /(?:[^\s'"`;&|()<>]*\/)?worktrees\/goal-[^\s'"`;&|()<>]+/g

export function worktreeRefs(command: string): string[] {
  return [...new Set(command.match(WORKTREE_PATH) ?? [])]
}

// A wait on the host's load average never passes while the person's own jobs run
// there. Measured 2026-11-19 (intrect-plugin on the Mac): `test "$(sysctl -n
// vm.loadavg | ...)" -lt 8` held a milestone from 01:13 to 11:27 with the load
// at 50-88 from a Python job, CodeQL and Ableton; the same night CC-Router waited
// on `-lt 20` for 19 min. Nothing else may be waiting on it.
const HOST_LOAD = /\b(?:vm\.loadavg|loadavg|uptime)\b|load average/i

export function hostLoadWait(command: string): boolean {
  return HOST_LOAD.test(command)
}

export const HOST_LOAD_HINT = 'the host runs the person\'s own jobs, so a load or uptime test may stay false all night; wait on the awaited job itself (a CI run, a file, a commit on origin/main) and give the line a `:: within:`'

export const WORKTREE_WAIT_HINT = 'milestone worktrees are removed once their branch merges, so test the default branch instead: `git cat-file -e origin/main:<path>` for a file that lands, `git merge-base --is-ancestor <sha> origin/main` for a commit'

const SHIPPING = /\b(merged|merge[sd]? (in)?to|pushed|push(ed)? to|pull request|PR (is )?(open|opened|created|merged)|deployed|is live)\b|머지|병합|푸시|배포(됨|되었|된|완료)/i

// The plan Claude wrote is the contract the run holds it to: a final check,
// and pending milestones that each carry their own runnable check.
// `deployFixed`: .claude/auto-deploy.json decides what is deployed, so the plan need not.
// `review`: a plan review may find nothing left to build, so it needs no pending line.
const READABLE = 'write it as "- [ ] <end state> :: check: <command>" on one line, or as plain text without bullet and box if it is no milestone'

export function validatePlan(plan: string | undefined, queue: string | undefined, firstRound: boolean, deployFixed = false, review = false, own?: readonly string[]): PlanVerdict {
  const errors: string[] = []
  if (plan === undefined) errors.push('.claude/auto-plan.md is missing.')
  const finalCheck = plan === undefined ? undefined : finalCheckOf(plan)
  if (plan !== undefined && finalCheck === undefined) errors.push('auto-plan.md has no "Final check: `<command>`" line.')
  const deployed = plan === undefined || deployFixed ? undefined : deployOf(plan)
  if (deployed !== undefined) errors.push(...deployed.errors)
  if (queue === undefined) errors.push('.claude/goals.md is missing.')
  const items = queue === undefined ? [] : parseQueue(queue)
  for (const line of unreadableLines(queue ?? '')) errors.push(`a line of goals.md looks like a milestone and cannot be read; ${READABLE}: "${line.slice(0, 120)}"`)
  const known = own === undefined ? undefined : new Set(own.map(untaggedCondition))
  const drivers = (condition: string) => driverLine(condition) && (known === undefined || known.has(untaggedCondition(condition)))
  const pending = items.filter(i => i.mark === ' ')
  const need = review ? 0 : firstRound ? MIN_MILESTONES : 1
  if (queue !== undefined && pending.length < need) errors.push(`goals.md needs at least ${need} pending milestone line(s) "- [ ] <end state> :: check: <command>"; it has ${pending.length}.`)
  for (const item of pending) {
    if (drivers(item.condition)) continue
    if (SHIPPING.test(item.condition)) errors.push(`a milestone says what is true on its own branch; merging, pushing, PRs and deploying happen after it is met: "${item.condition.slice(0, 80)}"`)
    if (item.check === undefined) errors.push(`milestone without a check: "${item.condition.slice(0, 80)}"`)
    // A line put back to wait (wait_until) keeps the branch it was built on.
    if (item.base !== undefined && item.after === undefined) errors.push(`milestones take no ":: base:" (auto-claude sets the base): "${item.condition.slice(0, 80)}"`)
    const refs = [item.after, item.alive, item.progress].flatMap(c => (c === undefined ? [] : worktreeRefs(c)))
    if (refs.length > 0) errors.push(`a wait that reads ${refs[0]} never passes after that worktree is removed; ${WORKTREE_WAIT_HINT}: "${item.condition.slice(0, 80)}"`)
    if (hostLoadWait(`${item.after ?? ''} ${item.alive ?? ''}`)) errors.push(`a wait on the host's load never passes while the person works there; ${HOST_LOAD_HINT}: "${item.condition.slice(0, 80)}"`)
    if ((item.progress !== undefined || item.everyMs !== undefined) && item.after === undefined) errors.push(`":: progress:" and ":: every:" report a wait: the line needs ":: after:" too: "${item.condition.slice(0, 80)}"`)
    if (item.after === undefined && PROSE_WAIT.test(item.condition)) {
      errors.push(`a start condition in prose is never checked, so the line starts at once: write it as ":: after: <shell command that exits 0 once it holds>" after the check (e.g. :: after: grep -q DONE ~/data/x/cache.log): "${item.condition.slice(0, 80)}"`)
    }
  }
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(item.condition) && !drivers(item.condition)) errors.push(`duplicate milestone: "${item.condition.slice(0, 80)}"`)
    seen.add(item.condition)
  }
  if (errors.length > 0 || finalCheck === undefined) return { ok: false, errors }

  return { ok: true, finalCheck, pending, ...(deployed?.deploy !== undefined ? { deploy: deployed.deploy } : {}) }
}

export const READY_TOOL = 'auto_plan_ready'
// A run being planned that finds nothing worth a run left ends with this instead.
export const RUN_DONE_TOOL = 'auto_run_done'

// The advisor is a server tool: $.tool.list() does not name it, so its presence is read from the
// advisorModel setting and from a step that called it (claude 2.1.347, probed 2026-12-15).
export const ADVISOR_RULE =
  'Advisor: this session has an advisor tool. Call it twice: first once you have read the situation and before you commit to an approach, that is before your first edit, however clear the fix looks (when planning: before auto_plan_ready), and again once your work is committed, before you end the turn. Weigh its advice: follow it, or write why not in the commit message (when planning: under ## Decisions).'
let advisorOn = false
export function setAdvisor(on: boolean): void {
  advisorOn = on
}
export function advisorEnabled(): boolean {
  return advisorOn
}

export const AMBITION_LADDER = [
  'Set the bar by climbing, never by settling. A plan that merely satisfies the aim is the first rung, not the answer:',
  '1. Draft the end state that fully meets the aim, and name the measure the aim cares about: the one it states (a speed, an error rate, a size), or, where it states none, all-or-none over the cases its own words imply. Never invent a metric the aim does not imply; the options, modes, input sizes and failures of the thing the aim names are inside the aim, not beyond it. With no aim given, write the measure you inferred under ## Decisions.',
  '2. Look for the next rung by trying to break the last one: a case the aim\'s own words imply (an input shape, a scale, a failure, an interface) and one shell command that runs that case against the real thing (the real program, service or data, not a mock). The case stands for its class: the command runs many inputs of that class (a seeded generator, a corpus, a differential run against a reference implementation), not one hand-picked input, so a rung is correct in the general case, not only the checked one. Where the aim has a measure, the rung is a value: the command prints today\'s value, and the rung names the value it must reach. Not more features beside the aim: those are drift, not ambition.',
  '3. Run that command on the default branch first and read what it prints. A case the default branch already survives (or a value it already reaches) is not a rung but a failed candidate, and so is a case no command can run against the real thing. A case it fails is the next rung: make it the Goal and ask the same question of it. Repeat. Hold each rung with that same command: copy it character for character into the milestone check that proves the rung (or the Final check), as the whole check or one of its `&&` parts, so its reading can be taken again. That command is the floor of the check, not all of it: the check also runs, beside it, the broader tests the end state needs. A paraphrase does not stand in for the command.',
  '4. Stop climbing only where the next rung needs the person (credentials, money, hardware, an irreversible step), or by saturation, never by judgment: after 3 candidates in a row failed, each tried by a different approach. A candidate is an attempt above the top rung from a class the rungs have not covered yet (an input shape, a scale, a failure, an interface); an easy case is not one. One or two failed candidates are not saturation: try a third case before you stop. The highest rung with a command is the ## Goal; its command is in the Final check, which finishes inside ten minutes; every milestone check is held to that rung, never to the first draft.',
  '5. A number in a rung or a check comes from a command run against the real thing: never one typed into the plan, echoed, or read from a file only the branch wrote.',
  'Under ## Decisions write the rungs you climbed, one line each, then the failed candidates that stopped the climb, one line each, last. Put the command in backticks, exactly as it stands in the Final check or the milestone check that holds it, and write what it printed on the default branch:',
  '- Rung N: <the case> - `<the command, copied from its check>` prints <value, or exits N> on the default branch; the rung needs <value>.',
  '- Candidate (not a rung): <the case> - `<the command you ran>` prints <value, or exits N> on the default branch: <already survives | cannot run the case against the real thing>. A candidate is a case the rungs you climbed do not already cover; one they cover, or one the default branch fails, is part of a rung, not a candidate. Every candidate line has a command you ran and its reading: the value it printed or its exit code (`exits 1`), never a description of the error; a case you could not run names the command you tried and how it exited. Write at least 3 candidate lines, after the rungs.',
].join('\n')

// The run before a continued one: its number, its archived plan and queue, its Result line.
export type PreviousRun = { runNo: number; plan: string; queue: string; result: string }

// How the plan states its deploy; `fixed` names the command .claude/auto-deploy.json already set.
function deployRules(fixed: string | undefined): string[] {
  if (fixed !== undefined) {
    return [`Deploying: .claude/auto-deploy.json is committed, so auto-claude deploys with \`${fixed}\` after each merge. Plan no Deploy line; never deploy yourself.`]
  }
  return [
    'The run ends with what it built LIVE: merged, deployed and smoke-checked. Never plan "the person deploys / cuts the release / merges"; that is this run\'s job.',
    'Find how this repository deploys (scripts/deploy*, Makefile targets, wrangler.toml, fly.toml, Dockerfile + k8s manifests, a CI deploy workflow, README) and add to auto-plan.md:',
    '- `Deploy: <one shell command>`: auto-claude runs it after each merge, from a fresh checkout of the default branch (you never deploy yourself; your deploy commands are refused).',
    '- `Smoke check: <one shell command>`: run right after each deploy; it passes only when the deployed service really works (a health endpoint, a version string).',
    '- `Scan: <one shell command>`: a local security tool run before each deploy from the same checkout (python: `bandit -q -r <src>`; rust: `cargo audit`; secrets: `gitleaks detect --no-git`; chain them with &&), or `Scan: none (<reason>)`. It passes on exit 0; a failure only blocks the deploy when its output holds lines the run brought in. CodeQL is not used.',
    'If there is no way to deploy yet, plan the milestone that builds it (the script, its config) before the others need it; deploys start once the command exists on the default branch.',
    'Only a repository with nothing to run anywhere (a library, a document set) writes `Deploy: none (<why>)`. A deploy that needs credentials you do not have is still planned; the milestone that needs them calls defer_goal.',
  ]
}

export function kickoffText(hint: string, base: string, noRemote = false, fixedDeploy?: string, linearBrief?: string, previous?: PreviousRun, advisor = advisorOn): string {
  const opening =
    previous === undefined
      ? [
          '[auto-claude] The person started an autonomous run of this repository. Plan it now; build nothing yet.',
          hint !== '' ? `Their aim: ${hint}` : 'No aim was given: finish what this repository is evidently for.',
        ]
      : [
          `[auto-claude] Run ${previous.runNo - 1} finished, so auto-claude goes on by itself: plan run ${previous.runNo} now; build nothing yet. Nobody restarts runs by hand overnight; this is that restart.`,
          `Run ${previous.runNo - 1}: ${previous.result}`,
          `Its plan and milestones are archived in ${previous.plan} and ${previous.queue}. Read its ## Goal, ## Decisions and ## Result first; never plan again what it met.`,
          hint !== '' ? `The person's aim for these runs: ${hint}.` : 'No aim was given: the aim is what this repository is evidently for.',
          `Run ${previous.runNo - 1}'s Result is the floor of this run, not its target: start the climb below from what it met and plan the highest rung above it.`,
          `Call mcp__auto-claude__${RUN_DONE_TOOL} only when the climb finds no rung above run ${previous.runNo - 1}'s Result that can be built and checked without the person (what remains needs credentials, a decision, hardware or money), and name the rungs you tried in the reason. Busywork is not a rung: polishing what already met its check without a measure it now beats is not ambition.`,
        ]
  return [
    ...opening,
    'Read the situation: README and docs, plan.md / IMPROVEMENTS.md / TODO notes, git log and status, open PRs and issues (Linear too if this repo maps to a project), and failing tests.',
    'An open PR of this repository (not from a fork) that already does a milestone\'s work is adopted, not rebuilt: end that line with ` :: pr: <number>`. auto-claude then ships the PR as it is (its CI, the line\'s check in a fresh checkout, the diff judge) and squash-merges it, keeping its branch; if it cannot land, its work is carried onto a goal branch by itself.',
    'Aim at the long-term end state of the whole work, not a first step, and above the aim, not at it.',
    AMBITION_LADDER,
    ...(advisor ? [ADVISOR_RULE] : []),
    'Then write two files in the repository root:',
    '1. .claude/auto-plan.md: ## Goal (the top rung, with its quality bar), a line `Final check: <one shell command that passes only when the whole goal is met>`, the deploy lines below, ## Milestones (ordered, why each), ## Decisions (empty for now).',
    `2. .claude/goals.md: one line per milestone, in order: \`- [ ] <milestone end state> :: check: <shell command that proves it>\`. Each milestone is one reviewable PR, built in its own worktree from ${base} after the earlier milestones are merged, so each check must pass from such a checkout. State only what is true on the milestone's own branch: never \"merged\", \"pushed\", \"PR opened\" or \"deployed\" (that happens after it is met).`,
    'A milestone that needs something with its own clock first (a training run, a cache build, a file an earlier milestone lands on the default branch) adds, after its check, `:: after: <shell command that exits 0 once it is done>` and optionally `:: alive: <command that fails if the job died>` and `:: within: <12h>`, and for a training run or any job over an hour `:: progress: <command whose last line says how far it is>` (exit 2 when it looks wrong) with an optional `:: every: <1h>`. Examples: `:: after: grep -q "CACHE DONE" ~/data/m21/cache.log :: alive: tmux has-session -t m21cache :: progress: tail -1 ~/data/m21/cache.log :: within: 8h`, `:: after: git cat-file -e origin/main:docs/m22/final.json`. auto-claude polls it, reports the progress to the person, builds other milestones meanwhile and starts the line when it passes; the run does not end while lines wait. Never write such a condition in prose, and never test the host\'s load or uptime (the person\'s own jobs keep it busy all night).',
    ...deployRules(fixedDeploy),
    ...(linearBrief !== undefined ? [linearBrief] : []),
    `Then call mcp__auto-claude__${READY_TOOL}. It checks the files and starts the run: auto-claude builds each milestone in a worktree, pushes it, opens a PR, waits for CI, merges when green and deploys.`,
    ...PLAN_RULES,
    'Nobody is watching: decide every choice yourself (the recommended or safest option), write each decision with its reason under ## Decisions, and ask only for credentials, payment or an irreversible step.',
    ...(noRemote ? [`This repository has no remote: each milestone lands in ${base} in this checkout, judged by its own check, with no PR and no CI. If the repository is empty or nearly so, make the first milestone its scaffold (README, manifest, test setup, one passing test) with a check that proves it runs.`] : []),
  ].join('\n')
}

export function replanText(round: number, finalCheck: string, output: string, linearBrief?: string, advisor = advisorOn, cutOff = false): string {
  return [
    cutOff
      ? `[auto-claude] Round ${round}: the final check was cut off at its time limit; it did not pass.`
      : `[auto-claude] Round ${round}: the queue is done, but the final check still fails.`,
    `Final check: ${finalCheck}`,
    cutOff ? 'It was stopped at the driver\'s limit, not by a failing command. Its output so far:' : 'Its output:',
    '```',
    output.slice(-3000),
    '```',
    ...(linearBrief !== undefined ? [linearBrief] : []),
    cutOff
      ? 'Find what makes the check outlast the limit in .claude/auto-plan.md and append new milestone lines to .claude/goals.md (leave done and blocked lines as they are): split the work, make it faster, or raise the limit only where the engine allows it. Do not plan lines that only scrape the output past the check. Note the reason under ## Decisions. Keep the Deploy, Smoke check and CodeQL lines (change them only with a decision that says why).'
      : 'Find what is still missing for the goal in .claude/auto-plan.md and append new milestone lines to .claude/goals.md (leave done and blocked lines as they are). Do not plan lines that only scrape the failing output past the check: find why the plan fell short, plan each line to clear its gap with margin (the general case, not the one failing case), and hold its check to the Goal\'s top rung. Note the reason under ## Decisions. Keep the Deploy, Smoke check and CodeQL lines (change them only with a decision that says why).',
    ...PLAN_RULES,
    `When no line can honestly be written without the person (what is missing needs credentials, a decision, hardware or money), call mcp__auto-claude__${RUN_DONE_TOOL} with what is left and why instead: the run stops with that reason.`,
    ...(advisor ? [ADVISOR_RULE] : []),
    `Then call mcp__auto-claude__${READY_TOOL}; the run continues with them. Decide yourself; nobody is watching.`,
  ].join('\n')
}

// A plan review (1.27.0): a long run checks its plan again before the next
// milestone, once planReviewHours have passed or planReviewMerges milestones
// have merged since the plan was last accepted, whichever comes first. A run
// started with a one-word aim otherwise builds its first guess for a day.
export type ReviewCfg = { hours: number; merges: number }

export function reviewDue(cfg: ReviewCfg, now: number, planAt: number, mergesSince: number): string | undefined {
  const hours = (now - planAt) / 3_600_000
  if (cfg.hours > 0 && hours >= cfg.hours) return `${Math.floor(hours)} h since the plan was last accepted`
  if (cfg.merges > 0 && mergesSince >= cfg.merges) return `${mergesSince} milestone(s) merged since the plan was last accepted`
  return undefined
}

// What a review may not change: the Goal section, the final check, and the done and blocked lines.
export type ReviewSnapshot = { goal: string; finalCheck: string; kept: string[]; repairs?: string[] }

export function goalSection(plan: string): string {
  const m = plan.match(/^##\s+Goal\b[^\n]*\n([\s\S]*?)(?=^##\s|(?![\s\S]))/m)
  // The run's command lines sit in the section too; reviewChanges compares the final check on its own.
  return (m?.[1] ?? '').split('\n').filter(l => !/^\W*(final check|deploy|smoke check|scan|codeql)\b/i.test(l)).join('\n').trim()
}

const keptLines = (queue: string): string[] => parseQueue(queue).filter(i => i.mark !== ' ').map(i => `[${i.mark}] ${i.condition}`)

export function reviewSnapshot(plan: string, queue: string): ReviewSnapshot {
  return { goal: goalSection(plan), finalCheck: finalCheckOf(plan) ?? '', kept: keptLines(queue), repairs: parseQueue(queue).filter(i => i.mark === ' ' && repairLine(i.condition)).map(i => i.condition) }
}

export function reviewChanges(snap: ReviewSnapshot, plan: string | undefined, queue: string | undefined): string[] {
  const errors: string[] = []
  if (plan !== undefined && goalSection(plan) !== snap.goal) errors.push('the review changed ## Goal in auto-plan.md: put it back as it was; a review changes only pending milestone lines')
  if (plan !== undefined && (finalCheckOf(plan) ?? '') !== snap.finalCheck) errors.push(`the review changed the Final check line: put back \`${snap.finalCheck}\``)
  const now = new Set(queue === undefined ? [] : keptLines(queue))
  for (const line of snap.kept) if (!now.has(line)) errors.push(`the review changed or removed a done or blocked line in goals.md; put it back: "- ${line.slice(0, 100)}"`)
  const conditions = new Set(queue === undefined ? [] : parseQueue(queue).map(i => i.condition))
  for (const condition of snap.repairs ?? []) if (!conditions.has(condition)) errors.push(`the review changed or removed a repair line auto-claude wrote, which a PR or the deploy waits for; put it back: "${condition.slice(0, 100)}"`)
  return errors
}

export function reviewText(why: string, merged: readonly string[], defaultRef: string, advisor = advisorOn, unreadable: readonly string[] = [], gone: readonly string[] = []): string {
  return [
    `[auto-claude] Plan review: ${why}. Before the next milestone starts, check that the run still heads for its aim.`,
    `1. Read ## Goal and ## Decisions in .claude/auto-plan.md, .claude/goals.md, and what landed since (\`git log --oneline -20 ${defaultRef}\`).`,
    ...(merged.length > 0 ? [`   Merged since the last plan: ${merged.slice(-10).join('; ')}`] : []),
    ...(unreadable.length > 0 ? [`   These lines of goals.md look like milestones and cannot be read, so nothing would build them. Put each one right (${READABLE}), and say under ## Decisions how you read it:`, ...unreadable.map(l => `   > ${l.slice(0, 400)}`)] : []),
    ...(gone.length > 0 ? ['   The run broke off, and these pending lines of goals.md are gone since: cut off with the file, or taken out by the person. What a person took out stays out: put a line back only where the rest of the file, the plan or the log shows that it was cut off, and say under ## Decisions what you found for each:', ...gone.map(l => `   > ${l.slice(0, 400)}`)] : []),
    '2. Attack the premise of the pending lines: do they still lead to the Goal? Did what merged change what the rest needs? Is a line drifting from the aim, now unneeded, or missing something the Goal needs?',
    '   Then climb: is a pending line aimed lower than the Goal\'s top rung, or below what the merged work showed is possible (read the "next rung" notes in the commit messages)? Raise it the way the plan climbed: name a case the Goal\'s own words imply and the command that runs it against the real thing, run that command on the default branch first, and raise the line\'s end state and check only for a case it fails (one the default branch already survives is no raise). Ask the same of the raised line, and stop only where the next rise needs the person, or after 3 candidates in a row failed. Higher means further toward the Goal, never features it did not ask for: those you remove as drift.',
    REVIEW_RULES,
    '3. Change only the pending lines in goals.md (edit, reorder, remove, add). Leave ## Goal where it stands, the Final check, Deploy, Smoke check and CodeQL lines, every done or blocked line, and every line auto-claude wrote (a fix line for a PR or a deploy) word for word and in its place; auto_plan_ready refuses a review that changes them.',
    '4. Under ## Decisions write one dated line: what you checked and what you changed, or "no change" and why; for a raised line, the command and what it printed on the default branch.',
    ...(advisor ? [ADVISOR_RULE] : []),
    `Then call mcp__auto-claude__${READY_TOOL}; the run goes on. Decide yourself; nobody is watching.`,
  ].join('\n')
}

export const POLICY = [
  'auto-claude is running this repository unattended (CLAUDE.md §6.5 rules for an unanswered question apply at once: nobody will answer).',
  '- The one exception is a check-in: when auto-claude tells you "[auto-claude] Check-in: ...", the person is here, and you may ask them with AskUserQuestion until that turn ends.',
  '- Decide every choice yourself: the recommended option, or the safest when it is plainly wrong; write it with its reason under ## Decisions in .claude/auto-plan.md.',
  '- What the person tells you in their own message goes at once, in that same turn, under ## Decisions in .claude/auto-plan.md and into the pending lines of .claude/goals.md it changes, with the Edit tool; it overrides what stands there. While a milestone is built those files take no other edit.',
  '- Starting milestones, pushing, PRs, merging and deploying are auto-claude\'s: never run gh pr merge, a release or a deploy yourself, and never ask the person to run /auto-claude, /goal or merge anything, except for a PR the "waiting on the person" section names. Commit your milestone on its goal/* branch.',
  '- When the person, in their own message, asks you to merge a PR (any open PR of this repository, one the run did not build included), call mcp__auto-claude__merge_pr with its number: auto-claude merges it once its required checks are green. Never answer that you cannot merge during a run. Never call it when nobody asked.',
  '- When you are waiting on something (CI, the next milestone, a merge), just end the turn: auto-claude carries on by itself and prompts you when there is work. Never end a turn asking the person to check status.',
  '- Waiting on compute (training, a cache build, a job you launched) is not a blocker and never a reason to defer: inside a milestone call mcp__auto-claude__wait_until with a shell command that exits 0 once it is done; in goals.md write `:: after: <command>` on the line. auto-claude polls it and resumes the work itself.',
  '- auto-claude sets each milestone as the goal itself: never call ProposeGoal or /goal during the run (a session goal would hold the loop).',
  OWN_RULE,
  '- Linear issues named at the start of a milestone ("[AX-12] ...") are the driver\'s to move and comment on: read them, never change their state or comment on them, and never create Linear issues during a run (a new issue in the project becomes a milestone of this run).',
].join('\n')

// The reminder for a run still waiting on its plan, with what the files lack.
export function planNudgeText(nudge: number, max: number, errors: readonly string[]): string {
  return [
    `[auto-claude] Reminder ${nudge}/${max}: the run is still waiting for its plan; nothing is built until mcp__auto-claude__${READY_TOOL} accepts it.`,
    errors.length > 0 ? `What the files lack now:\n- ${errors.join('\n- ')}` : 'The files look ready: call it now.',
    `Write .claude/auto-plan.md and .claude/goals.md as the first prompt of this run asked, then call mcp__auto-claude__${READY_TOOL}. Decide yourself; nobody is watching. After ${max} reminders the run stops.`,
  ].join('\n')
}

// The queue line for repairing a deploy that failed after a merge: built from
// the default branch (the milestone's branch is merged and gone). It states
// what is true on its own branch, the cause found and fixed; the deploy itself
// is the driver's to run again after the merge, and that is the proof. No
// check the branch could pass stands for it (the final check passes only once
// the whole goal is met), so the evaluator judges it from the transcript.
export function deployFixLine(command: string, smoke: string | undefined, failure: string, base: string): string {
  const cause = inLine(failure).slice(0, 200)
  const proof = smoke !== undefined ? `\`${command}\` and its smoke check \`${smoke}\`` : `\`${command}\``
  return `- [ ] The cause of the failed deploy is found and fixed on this branch, with real command output showing both (auto-claude runs ${proof} again after the merge); it failed with: ${cause} :: base: ${base}`
}

// The queue line for repairing a PR whose CI failed or that no longer merges.
export function fixLine(goal: string, pr: number | undefined, reason: string, check: string | undefined, branch: string): string {
  const what = pr !== undefined ? `PR #${pr}` : `branch ${branch}`
  const cause = inLine(reason).slice(0, 160)

  return `- [ ] The cause of ${what}'s failure ("${inLine(goal).slice(0, 60)}") is fixed on this branch: ${cause}. auto-claude pushes it and runs CI again once this is met :: check: ${check ?? 'true'} :: base: ${branch}`
}

export function carryLine(item: { goal: string; pr?: number; check?: string; headRef: string }, why: string, remote: string): string {
  const cause = inLine(why).slice(0, 160)
  return `- [ ] Carry PR #${item.pr ?? '?'}'s work onto this branch and make it pass (${cause}): ${inLine(item.goal).slice(0, 200)} :: check: ${item.check ?? 'true'} :: base: ${remote}/${item.headRef}`
}
