// Created: 2027-01-01
// Purpose: Carry seeded histories of a milestone branch onto the default branch with the real git and
//   auto-claude/hooks/carry.ts, and compare every line with what it must hold by how the history was made.
//   A plugin test cannot start git, so this stands beside the tests of carry.ts.
//   Histories: built on a parent milestone (landed as one commit, landed with later fixes, or held) or on
//   the default branch; the default branch merged in or not, conflicts settled and fixes made inside that
//   merge; a commit that reached the default branch early and was changed again; a mistake and its undo.
//   In one of five both sides changed one line and nobody settled it: the
//   carry must refuse, leave the branch as it was, and the merge it names must settle it.
// Dependencies: bun, git
// Test Status: run by hand
//
// usage: bun scripts/carry-cases.ts [n] [--seed s] [--old-git]   --old-git: as with a git before 2.38; prints `carry-cases: <right>/<n>`, exits 1 on a wrong one
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { carry } from '../auto-claude/hooks/carry'

const n = Number(process.argv[2]?.match(/^\d+$/)?.[0] ?? 200)
const seedAt = process.argv.indexOf('--seed')
const seed = seedAt < 0 ? 1 : Number(process.argv[seedAt + 1])
const root = mkdtempSync(`${tmpdir()}/carry-cases-`)
const env = { PATH: process.env.PATH!, HOME: root, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@localhost', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@localhost', LC_ALL: 'C' }

const oldGit = process.argv.includes('--old-git')

async function run(argv: string[], cwd: string) {
  if (oldGit && argv[3] === 'merge-tree') return { exitCode: 129, stdout: '', stderr: 'usage: git merge-tree <base-tree> <branch1> <branch2>' }
  const p = Bun.spawn(argv, { cwd, env, stdout: 'pipe', stderr: 'pipe' })
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()])
  return { exitCode: await p.exited, stdout, stderr }
}

function random(from: number): () => number {
  let a = from >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SLOTS = 24
const inSeparateHunks = (slots: string[]) => slots.map((v, k) => `slot ${k}\n${v}\n\n`).join('')

async function history(i: number): Promise<string | undefined> {
  const next = random(seed * 1000 + i)
  const pick = (k: number) => Math.floor(next() * k)
  const chance = (p: number) => next() < p
  const dir = `${root}/h${i}`
  const file = `${dir}/f.txt`
  await run(['git', 'init', '-qb', 'main', dir], root)
  const git = async (...args: string[]) => {
    const r = await run(['git', '-C', dir, ...args], dir)
    if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${r.stdout}${r.stderr}`)
    return r.stdout.trim()
  }
  const commit = async (slots: string[], message: string) => {
    writeFileSync(file, inSeparateHunks(slots))
    await git('add', '-A')
    await git('commit', '-qm', message, '--allow-empty')
  }
  const free = Array.from({ length: SLOTS }, (_, k) => k).sort(() => next() - 0.5)
  const take = () => free.pop()!
  const base = Array.from({ length: SLOTS }, (_, k) => `base ${k}`)
  const main = [...base]
  await commit(main, 'start')

  const stacked = chance(0.75)
  const parent = [...base]
  const parents = stacked ? Array.from({ length: 1 + pick(3) }, take) : []
  await git('checkout', '-qb', 'parent')
  for (const k of parents) {
    parent[k] = `parent ${k}`
    await commit(parent, `parent ${k}`)
  }
  const onto = stacked ? await git('rev-parse', 'HEAD') : undefined
  const landed = stacked && chance(0.75)

  await git('checkout', '-qb', 'child')
  let child = [...parent]
  const mine = new Map<number, string>()
  const edit = async (k: number, v: string) => {
    child[k] = v
    mine.set(k, v)
    await commit(child, `child: ${v}`)
  }
  await edit(take(), 'child own')
  if (landed && chance(0.5)) await edit(parents[pick(parents.length)]!, 'child over the parent')
  if (chance(0.3)) {
    const k = take()
    child[k] = 'mistake'
    await commit(child, 'mistake')
    child[k] = base[k]!
    await commit(child, 'undo')
  }

  await git('checkout', '-q', 'main')
  const others = Array.from({ length: 1 + pick(3) }, take)
  for (const k of others) {
    main[k] = `other ${k}`
    await commit(main, `other ${k}`)
  }
  const takesMain = chance(0.55)
  if (!takesMain && chance(0.5)) {
    const k = take()
    await git('checkout', '-q', 'child')
    await edit(k, 'child, landed early')
    await edit(k, 'child on top of it')
    await git('checkout', '-q', 'main')
    main[k] = 'child, landed early'
    await commit(main, 'one commit of the child, landed early')
  }
  if (takesMain) {
    await git('checkout', '-q', 'child')
    const clash = chance(0.6) ? others[pick(others.length)]! : undefined
    if (clash !== undefined) await edit(clash, 'child first')
    await run(['git', '-C', dir, 'merge', '-q', '--no-commit', '--no-ff', 'main'], dir)
    child = child.map((v, k) => (others.includes(k) ? main[k]! : v))
    for (const [k, v] of [[clash, 'settled in the merge'], [chance(0.5) ? take() : undefined, 'made in the merge']] as const) {
      if (k === undefined) continue
      child[k] = v
      mine.set(k, v)
    }
    await commit(child, 'merge main')
    if (chance(0.6)) await edit(take(), 'child after the merge')
  }
  const open = chance(0.2) ? take() : undefined
  if (open !== undefined) {
    await git('checkout', '-q', 'child')
    await edit(open, 'child, unsettled')
  }
  await git('checkout', '-q', 'main')
  if (landed) {
    if (chance(0.4)) main[take()] = 'parent fix'
    for (const k of parents) main[k] = parent[k]!
    await commit(main, 'parent (#1)')
  }
  if (open !== undefined) {
    main[open] = 'other, unsettled'
    await commit(main, 'other, unsettled')
  }

  await git('checkout', '-q', 'child')
  const tip = await git('rev-parse', 'HEAD')
  const right = inSeparateHunks(main.map((v, k) => mine.get(k) ?? v))
  const clean = async () => (await git('status', '--porcelain')) === '' && (await git('symbolic-ref', '--short', 'HEAD')) === 'child'
  const first = await carry(run, { worktree: dir, ref: 'main', onto })
  if (open !== undefined) {
    if (first.ok) return 'carried over a conflict nobody settled'
    if (!(await clean()) || (await git('rev-parse', 'HEAD')) !== tip) return 'refused, and the branch is not as it was'
    if (first.merge === undefined || (await run(['git', '-C', dir, 'merge', '-q', first.merge], dir)).exitCode === 0) return 'the merge it names meets no conflict'
    await commit(main.map((v, k) => mine.get(k) ?? v), 'settled by hand')
    const second = await carry(run, { worktree: dir, ref: 'main' })
    if (!second.ok) return 'settled by hand, and refused again'
  } else if (!first.ok) return 'refused where nothing conflicts'
  if (readFileSync(file, 'utf8') !== right) return 'lines lost or brought back'
  if (!(await clean())) return 'the worktree is not clean'
  if ((await run(['git', '-C', dir, 'merge-base', '--is-ancestor', 'main', 'HEAD'], dir)).exitCode !== 0) return 'not on the default branch'
  if ((await git('rev-list', '--merges', 'main..HEAD')) !== '') return 'a merge commit came along'
  return undefined
}

const wrong = new Map<string, number[]>()
let started = 0
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (started < n) {
      const i = started++
      const why = await history(i).catch((e: unknown) => String(e).slice(0, 300))
      if (why !== undefined) wrong.set(why, [...(wrong.get(why) ?? []), i])
    }
  }),
)
rmSync(root, { recursive: true })
const missed = [...wrong.values()].reduce((a, b) => a + b.length, 0)
for (const [why, which] of wrong) console.log(`  ${which.length}x ${why} (${which.slice(0, 5).join(', ')})`)
console.log(`carry-cases: ${n - missed}/${n}`)
process.exit(missed === 0 ? 0 : 1)
