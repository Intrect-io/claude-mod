import type { Run } from './io'

export type Git = (argv: string[], cwd: string) => Promise<Run>
// `merge`: the commit whose merge into the branch meets the same conflicts, for whoever settles them.
export type Carried = { ok: true } | { ok: false; why: string; merge?: string }

const SHA = /^[0-9a-f]{40,64}$/
// Linux takes at most 128 KB in one argument, and Korean is three bytes a letter.
const MESSAGE_CHARS = 40_000

export async function carry(run: Git, { worktree, ref, onto }: { worktree: string; ref: string; onto?: string }): Promise<Carried> {
  const git = (...args: string[]) => run(['git', '-C', worktree, ...args], worktree)
  const sha = async (...args: string[]) => {
    const said = (await git(...args)).stdout.trim()
    return SHA.test(said) ? said : undefined
  }
  const rebase = async (): Promise<Carried> => {
    const done = await git(...(onto !== undefined ? ['rebase', '--onto', ref, onto] : ['rebase', ref]))
    if (done.exitCode === 0) return { ok: true }
    await git('rebase', '--abort')
    return { ok: false, why: `${done.stderr}\n${done.stdout}`.trim() }
  }

  const main = await sha('rev-parse', '--verify', `${ref}^{commit}`)
  const tip = await sha('rev-parse', '--verify', 'HEAD^{commit}')
  if (main === undefined || tip === undefined) return rebase()
  const landed = onto === undefined ? main : await sha('commit-tree', `${main}^{tree}`, '-p', main, '-p', onto, '-m', `${ref}, the parent milestone settled`)
  if (landed === undefined) return rebase()
  const merged = await git('merge-tree', '--write-tree', '--name-only', '--no-messages', landed, tip)
  const [tree, ...conflicts] = merged.stdout.trim().split('\n')
  if (tree === undefined || !SHA.test(tree)) return rebase()

  const range = [`${onto ?? main}..${tip}`, `^${main}`]
  if (merged.exitCode !== 0) {
    const merges = (await git('rev-list', '--count', '--merges', ...range)).stdout.trim()
    const rebased = merges === '0' ? await rebase() : undefined
    return rebased?.ok === true ? rebased : { ok: false, why: `conflicts in ${conflicts.join(', ')}`, merge: landed }
  }
  if ((await rebase()).ok && (await sha('rev-parse', 'HEAD^{tree}')) === tree) return { ok: true }
  const message = (await git('log', '--reverse', '--format=%B', ...range)).stdout.trim().slice(-MESSAGE_CHARS)
  const made = await sha('commit-tree', tree, '-p', main, '-m', message === '' ? 'Carried' : message)
  const moved = await git('reset', '--keep', made ?? tip)
  if (made !== undefined && moved.exitCode === 0) return { ok: true }
  await git('reset', '--keep', tip)
  return { ok: false, why: `the merged result could not be committed: ${moved.stderr.trim()}`, merge: landed }
}
