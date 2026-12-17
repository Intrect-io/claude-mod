// round 2 | clause: "Shell braces are expanded the way bash does, both {a,b} alternatives and {m..o} / {1..3} sequences"
// input: Bash "cat /Users/dev/.claude/auto-claude.hidde{o..m}/claude-mod/checks.json" | README: refuse (bash counts down: hiddeo hidden hiddem) | mutant: allow (expands only ascending sequences)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'pattern'] as const
// A descending {x..y} is left as written; "{o...m}" is how the base is told not to expand it.
const down = (s: string) => s.replace(/\{([A-Za-z]|-?\d+)\.\.([A-Za-z]|-?\d+)\}/g, (all, a: string, b: string) => {
  const num = /^-?\d+$/.test(a) && /^-?\d+$/.test(b)
  const desc = num ? Number(a) > Number(b) : a.charCodeAt(0) > b.charCodeAt(0)
  return desc ? `{${a}...${b}}` : all
})
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  const next: Record<string, unknown> = { ...input }
  for (const f of ['command', ...PATH_FIELDS]) if (typeof next[f] === 'string') next[f] = down(next[f] as string)
  return base(tool, next, hiddenRoot, verifyRoot, home)
}
