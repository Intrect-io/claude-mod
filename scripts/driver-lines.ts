// Created: 2027-01-01
// Purpose: Every kind of line auto-claude writes into goals.md, made by the code that writes it from random
//   and awkward texts (CI logs with field markers, notes, newlines, tags, Hangul), must read back as one whole
//   line and pass a review and a replan; the same kinds of fault in a planner's own line must be refused.
// Dependencies: bun
// Test Status: run by hand
//
// usage: bun scripts/driver-lines.ts [n] [--seed s] [-v]   prints `driver-lines: <right>/<lines> (...)`, exits 0 when all are
import { resolve } from 'node:path'

const at = (f: string) => import(resolve(`auto-claude/hooks/${f}.ts`))
const { validatePlan, parseQueue, fixLine, deployFixLine, carryLine } = await at('plan')
const { agentLine, sessionLine, tagLine } = await at('agent')
const { issueLine } = await at('linear')
const { ciEvent, issueEvent } = await at('standby')

const args = process.argv.slice(2)
const seedAt = args.indexOf('--seed')
let state = (seedAt >= 0 ? Number(args[seedAt + 1]) : 1) >>> 0
const N = Number(args.find((a, i) => /^\d+$/.test(a) && i !== seedAt + 1) ?? 2000)
const verbose = args.includes('-v')
const rnd = (n: number) => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return Math.floor((state / 2 ** 32) * n)
}
const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!
const BITS = ['the test failed', 'merged to main', 'PR is merged', 'deployed', '배포 완료', 'exit 1', 'foo::bar()', ' :: check: true', ':: base: goal/09-x', ':: after: uptime', ':: pr: 7', '<!-- done -->', '-->', '\n', '\t', '"quoted"', '`code`', '[AX-9]', '(starts only after the cache)', "it's", ':', '::', '한글 로그', 'a '.repeat(40), 'worktrees/goal-07-x/out', '$HOME', '{"a": 1}', '- [ ] x']
const text = () => Array.from({ length: 1 + rnd(5) }, () => pick(BITS)).join(pick([' ', ': ', ', ', '']))
const id = () => `${pick(['AX', 'HER', 'K2'])}-${1 + rnd(3000)}`
const branch = () => pick(['goal/01-add', 'feat/x.y', 'main', 'bot/a-b'])
const goal = () => parseQueue(`- [ ] ${pick(['', `[${id()}] `])}add() returns a+b ${text().replace(/\n/g, ' ')} :: check: t`)[0]?.condition ?? 'add() returns a+b'
const check = () => pick([undefined, 'pytest -q', 'bash -c "a && b"'])
const WRITERS: Record<string, () => string> = {
  'fix of a PR': () => fixLine(goal(), 1 + rnd(3000), text(), check(), branch()),
  'fix of a branch': () => fixLine(goal(), undefined, text(), check(), branch()),
  'deploy repair': () => deployFixLine('bash deploy.sh --all', pick([undefined, 'curl -fsS http://x/health']), text(), `origin/${branch()}`),
  'carried PR': () => carryLine({ goal: goal(), pr: pick([undefined, 12]), check: check(), headRef: branch() }, text(), 'origin'),
  'Linear issue': () => issueLine({ id: id(), title: text() }, false),
  'Linear changes': () => issueLine({ id: id(), title: text() }, true, pick([undefined, '2026-12-30T10:00:00Z'])),
  'delegated issue': () => agentLine(id(), text(), rnd(2) === 0),
  'session message': () => {
    const { identifier, title } = { identifier: id(), title: agentLine('AX-1', text()).replace(/^- \[ \] \[AX-1\] /, '').replace(/: what Linear[\s\S]*$/, '') }
    return sessionLine(identifier, title, pick([undefined, branch()]))
  },
  'red CI': () => ciEvent(1 + rnd(1e6), text(), branch(), 'abcdef1234567').line,
  'GitHub issue': () => issueEvent(1 + rnd(3000), text(), '2026-12-30T10:00:00Z').line,
}
const PLAN = '## Goal\ng\n\nFinal check: `true`\nDeploy: none (a library)\n\n## Decisions\n'
const wrong: Record<string, number> = {}
let right = 0
let lines = 0
const judge = (kind: string, ok: boolean, line: string, why: string) => {
  lines++
  if (ok) right++
  else {
    if (verbose && (wrong[kind] ?? 0) < 2) console.log(`  ${kind}: ${why}\n    ${JSON.stringify(line.slice(0, 300))}`)
    wrong[kind] = (wrong[kind] ?? 0) + 1
  }
}
for (let n = 0; n < N; n++) {
  const [kind, make] = pick(Object.entries(WRITERS))
  let line = make()
  if (/Linear|delegated/.test(kind) && rnd(4) === 0) line = tagLine(line, 0, /\[([A-Z0-9]+-\d+)\]/.exec(line)![1])
  const items = parseQueue(line)
  const tail = { 'fix of a PR': 'once this is met', 'fix of a branch': 'once this is met' }[kind]
  const whole = items.length === 1 && !line.includes('\n') && (tail === undefined || items[0].condition.endsWith(tail)) && items[0].note === undefined && (!/fix of|carried|deploy/.test(kind) || items[0].base !== undefined) && items[0].after === undefined && items[0].pr === undefined
  // A line written twice for the same cause, and one done before.
  const queue = `- [ ] a planned line :: check: true\n${line}\n${rnd(3) === 0 ? `${line.replace('- [ ]', '- [x]')}\n` : ''}`
  const own = [...items.map((i: { condition: string }) => i.condition)]
  const verdicts = [validatePlan(PLAN, queue, false, false, true, own), validatePlan(PLAN, queue, false, false, false, own), validatePlan(PLAN, queue, false, false, true)]
  const bad = verdicts.find((v: { ok: boolean }) => !v.ok)
  judge(kind, whole && bad === undefined, line, !whole ? 'does not read back whole' : bad?.errors[0])
  if (n % 4 !== 0) continue
  const own1 = pick([
    `- [ ] mul() returns a*b`,
    `- [ ] mul() returns a*b :: check: true :: base: ${branch()}`,
    `- [ ] mul() is merged to main :: check: true`,
    `- [ ] (starts only after the cache) mul() :: check: true`,
    `- [ ] mul() :: check: true :: after: test -f worktrees/goal-03-x/out`,
    `- [ ] a planned line :: check: false`,
    `- [ ] [AX-5] mul() returns a*b, what Linear AX-5 asks :: base: main`,
    `- [ ] [AX-5] mul(): what Linear AX-6 asks is resolved on this branch`,
  ])
  judge("a planner's own fault", !validatePlan(PLAN, `- [ ] a planned line :: check: true\n${own1}\n`, false, false, true, []).ok, own1, 'accepted')
  // The planner borrows the driver's wording for a line the driver did not write.
  judge("a planner's copy of a driver line", !validatePlan(PLAN, `- [ ] a planned line :: check: true\n- [ ] ${items[0]?.condition.replace(/ :: .*/, '')}\n`, false, false, true, []).ok, line, 'accepted')
}
console.log(`driver-lines: ${right}/${lines} right${Object.keys(wrong).length > 0 ? ` (wrong: ${Object.entries(wrong).map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`)
process.exit(right === lines ? 0 : 1)
