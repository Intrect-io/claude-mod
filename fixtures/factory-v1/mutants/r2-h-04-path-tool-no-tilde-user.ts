// round 2 | clause: "~user becomes <home's parent>/user" (Normalising applies to path tools too)
// input: Grep {pattern:"assert", path:"~dev"} | README: refuse (~dev is home, an ancestor) | mutant: allow (~user expanded only in Bash)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'pattern'] as const
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash') return base(tool, input, hiddenRoot, verifyRoot, home)
  const next: Record<string, unknown> = { ...input }
  // A literal "./~dev" is what an unexpanded ~dev is: a relative folder named ~dev.
  for (const f of PATH_FIELDS) if (typeof next[f] === 'string' && /^~[A-Za-z0-9_.-]/.test(next[f] as string)) next[f] = './' + (next[f] as string)
  return base(tool, next, hiddenRoot, verifyRoot, home)
}
