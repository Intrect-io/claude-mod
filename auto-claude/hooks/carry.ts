import type { Run } from './io'

export type Git = (argv: string[], cwd: string) => Promise<Run>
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
  const merge = async (ours: string, theirs: string): Promise<{ tree: string } | { conflicts: string[] } | undefined> => {
    const said = await git('merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs)
    const [tree, ...conflicts] = said.stdout.trim().split('\n')
    if (tree === undefined || !SHA.test(tree)) return undefined
    return said.exitCode === 0 ? { tree } : { conflicts }
  }
  const rebase = async (): Promise<Carried> => {
    const done = await git(...(onto !== undefined ? ['rebase', '--onto', ref, onto] : ['rebase', ref]))
    if (done.exitCode === 0) return { ok: true }
    await git('rebase', '--abort')
    return { ok: false, why: `${done.stderr}\n${done.stdout}`.trim() }
  }

  const range = [`${onto ?? ref}..HEAD`, `^${ref}`]
  const holdsMerges = /^[1-9]/.test((await git('rev-list', '--count', '--merges', ...range)).stdout)
  const main = await sha('rev-parse', '--verify', `${ref}^{commit}`)
  const tip = await sha('rev-parse', '--verify', 'HEAD^{commit}')
  const parentSettled = main === undefined || onto === undefined ? main : await sha('commit-tree', `${main}^{tree}`, '-p', main, '-p', onto, '-m', `${ref}, the parent milestone settled`)
  const whole = parentSettled === undefined || tip === undefined ? undefined : await merge(parentSettled, tip)
  if (main === undefined || tip === undefined || whole === undefined) {
    return holdsMerges ? { ok: false, why: 'this git merges only in a worktree (2.38 does not need one), and a rebase drops what the merge commits hold' } : rebase()
  }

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
  if ((await rebase()).ok && (await sha('rev-parse', '--verify', 'HEAD^{tree}')) === tree) return { ok: true }
  const made = await sha('commit-tree', tree, '-p', main, '-m', message === '' ? 'Carried' : message)
  const moved = await git('reset', '--keep', made ?? tip)
  if (made !== undefined && moved.exitCode === 0) return { ok: true }
  await git('reset', '--keep', tip)
  return { ok: false, why: `the merged result could not be committed: ${moved.stderr.trim()}`, merge: parentSettled }
}
