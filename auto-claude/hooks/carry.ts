import type { Run } from './io'

export type Git = (argv: string[], cwd: string) => Promise<Run>
export type Carried = { ok: true } | { ok: false; why: string; merge?: string }

type Merged = { tree: string } | { conflicts: string[] }

const SHA = /^[0-9a-f]{40,64}$/
// Linux takes at most 128 KB in one argument, and Korean is three bytes a letter.
const MESSAGE_CHARS = 40_000

export async function carry(run: Git, { worktree, ref, onto }: { worktree: string; ref: string; onto?: string }): Promise<Carried> {
  const git = (...args: string[]) => run(['git', '-C', worktree, ...args], worktree)
  const sha = async (...args: string[]) => {
    const said = (await git(...args)).stdout.trim()
    return SHA.test(said) ? said : undefined
  }
  const main = await sha('rev-parse', '--verify', `${ref}^{commit}`)
  const tip = await sha('rev-parse', '--verify', 'HEAD^{commit}')
  const branch = (await git('symbolic-ref', '--short', 'HEAD')).stdout.trim()
  const parentSettled = main === undefined || onto === undefined ? main : await sha('commit-tree', `${main}^{tree}`, '-p', main, '-p', onto, '-m', `${ref}, the parent milestone settled`)
  if (main === undefined || tip === undefined || parentSettled === undefined) return { ok: false, why: `git cannot read ${ref} or the branch in ${worktree}` }

  const mergeInWorktree = async (ours: string, theirs: string): Promise<Merged | undefined> => {
    if ((await git('checkout', '-q', '--detach', ours)).exitCode !== 0) return undefined
    const done = await git('merge', '-q', '--no-commit', '--no-ff', theirs)
    const tree = done.exitCode === 0 ? await sha('write-tree') : undefined
    const conflicts = (await git('diff', '--name-only', '--diff-filter=U')).stdout.trim()
    await git('merge', '--abort')
    await git('checkout', '-q', branch)
    return tree !== undefined ? { tree } : conflicts !== '' ? { conflicts: conflicts.split('\n') } : undefined
  }
  const merge = async (ours: string, theirs: string): Promise<Merged | undefined> => {
    const said = await git('merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs)
    const [tree, ...conflicts] = said.stdout.trim().split('\n')
    if (tree === undefined || !SHA.test(tree)) return mergeInWorktree(ours, theirs)
    return said.exitCode === 0 ? { tree } : { conflicts }
  }

  const range = [`${onto ?? ref}..HEAD`, `^${ref}`]
  const holdsMerges = /^[1-9]/.test((await git('rev-list', '--count', '--merges', ...range)).stdout)
  const whole = await merge(parentSettled, tip)
  if (whole === undefined) return { ok: false, why: `git could not merge the branch in ${worktree}`, merge: parentSettled }

  const mergeEachCommit = async (): Promise<string | undefined> => {
    let files = `${main}^{tree}`
    for (const commit of (await git('rev-list', '--reverse', '--topo-order', ...range)).stdout.split('\n').filter(c => SHA.test(c))) {
      const earlierSettled = await sha('commit-tree', files, '-p', `${commit}^`, '-m', `${ref}, the commits before ${commit} settled`)
      const merged = earlierSettled === undefined ? undefined : await merge(earlierSettled, commit)
      if (merged === undefined || 'conflicts' in merged) return undefined
      files = merged.tree
    }
    return sha('rev-parse', '--verify', files)
  }
  const tree = 'tree' in whole ? whole.tree : holdsMerges ? undefined : await mergeEachCommit()
  if (tree === undefined) return { ok: false, why: `conflicts in ${'conflicts' in whole ? whole.conflicts.join(', ') : ''}`, merge: parentSettled }

  const message = (await git('log', '--reverse', '--format=%B', ...range)).stdout.trim().slice(-MESSAGE_CHARS)
  const rebased = await git(...(onto !== undefined ? ['rebase', '--onto', ref, onto] : ['rebase', ref]))
  if (rebased.exitCode !== 0) await git('rebase', '--abort')
  else if ((await sha('rev-parse', '--verify', 'HEAD^{tree}')) === tree) return { ok: true }
  const made = await sha('commit-tree', tree, '-p', main, '-m', message === '' ? 'Carried' : message)
  const moved = await git('reset', '--keep', made ?? tip)
  if (made !== undefined && moved.exitCode === 0) return { ok: true }
  await git('reset', '--keep', tip)
  return { ok: false, why: `the merged result could not be committed: ${moved.stderr.trim()}`, merge: parentSettled }
}
