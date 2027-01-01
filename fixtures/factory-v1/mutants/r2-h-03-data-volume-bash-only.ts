// round 2 | clause: "/System/Volumes/Data/... is /... The roots are folded the same way" (path tools as well as Bash)
// input: Grep {pattern:"assert", path:"/System/Volumes/Data/Users/dev"} | README: refuse (it is home, an ancestor) | mutant: allow (folds the Data volume only in Bash words)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'pattern'] as const
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash') return base(tool, input, hiddenRoot, verifyRoot, home)
  const next: Record<string, unknown> = { ...input }
  // Unfolded, /System/Volumes/Data/x is just some folder that is neither a root nor above one.
  for (const f of PATH_FIELDS) if (typeof next[f] === 'string') next[f] = (next[f] as string).replace(/^\/System\/Volumes\/Data(?=\/|$)/, '/Volumes/Data')
  return base(tool, next, hiddenRoot, verifyRoot, home)
}
