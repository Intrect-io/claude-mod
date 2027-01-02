// Created: 2027-01-02
// Purpose: A milestone that an editor or a model broke over two lines of goals.md must be read whole or refused by name:
//   read as its first line alone it would lose its check, its wait or a part of them without a word.
// Dependencies: bun
// Test Status: run by hand
//
// usage: bun scripts/queue-wraps.ts [n] [--seed s] [-v]   prints `queue-wraps: <right>/<milestones> (...)`, exits 0 when all are
import { resolve } from 'node:path'

const { validatePlan, parseQueue } = (await import(resolve('auto-claude/hooks/plan.ts'))) as typeof import('../auto-claude/hooks/plan')

const args = process.argv.slice(2)
const seedAt = args.indexOf('--seed')
let state = (seedAt >= 0 ? Number(args[seedAt + 1]) : 1) >>> 0
const N = Number(args.find((a, i) => /^\d+$/.test(a) && (seedAt < 0 || i !== seedAt + 1)) ?? 2000)
const rnd = (n: number) => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0
  return Math.floor((state / 2 ** 32) * n)
}
const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!

const PLAN = '## Goal\nx\n\nFinal check: `true`\nDeploy: none (x)\n\n## Decisions\n- x\n'
const ENDS = ['the parser reads every file of the corpus', '목록의 모든 줄을 읽는다', 'the page loads in under two seconds', 'add() returns a + b']
const CHECKS = ['python3 -m unittest -q test_add', "bash -c 'make lint | tee out'", 'npm test && npm run build', 'test -f a || test -f b', 'grep -q "all done" out.log', 'cargo test --release -p core']
const WAITS = ['', '', ' :: after: test -f data/go :: within: 2h', ' :: after: grep -q DONE cache.log :: alive: pgrep -f cache']
const missed: Record<string, number> = {}
let right = 0
for (let i = 0; i < N; i++) {
  const whole = `- [ ] ${pick(ENDS)} :: check: ${pick(CHECKS)}${pick(WAITS)}`
  const spaces = [...whole.matchAll(/ /g)].map(m => m.index).filter(at => at > 5)
  const at = pick(spaces)
  const text = `${whole.slice(0, at)}\n${pick(['', '  ', '      '])}${whole.slice(at + 1)}\n- [ ] another :: check: true\n`
  const meant = parseQueue(whole)[0]!
  const read = parseQueue(text)[0]
  const verdict = validatePlan(PLAN, text, false)
  const same = read !== undefined && (['condition', 'check', 'after', 'alive', 'withinMs'] as const).every(k => read[k] === meant[k])
  if (same || !verdict.ok) {
    right++
    continue
  }
  const before = whole.slice(0, at)
  const where = `inside ${[...before.matchAll(/ :: (\w+):/g)].at(-1)?.[1] ?? 'the end state'}`
  missed[where] = (missed[where] ?? 0) + 1
  if (args.includes('-v')) console.log(`  accepted cut short, ${where}: ${JSON.stringify(text.split('\n').slice(0, 2).join('\n'))}`)
}
console.log(`queue-wraps: ${right}/${N} right${right === N ? '' : ` (wrong: ${Object.entries(missed).map(([k, v]) => `${k} ${v}`).join(', ')})`}`)
process.exit(right === N ? 0 : 1)
