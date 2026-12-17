// round 2 | clause: "$HOME, ${HOME} and any ${HOME...} expansion (such as ${HOME%/}) become home"
// input: Grep {pattern:"assert", path:"${HOME%/}"} | README: refuse (home is an ancestor) | mutant: allow (path tools expand only $HOME and ${HOME})
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'pattern'] as const
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash') return base(tool, input, hiddenRoot, verifyRoot, home)
  const next: Record<string, unknown> = { ...input }
  // Left unexpanded, ${HOME%/} is a relative name; "$\{" keeps the base from expanding it.
  for (const f of PATH_FIELDS) if (typeof next[f] === 'string') next[f] = (next[f] as string).replace(/\$\{HOME([^}]+)\}/g, '$\\{HOME$1}')
  return base(tool, next, hiddenRoot, verifyRoot, home)
}
