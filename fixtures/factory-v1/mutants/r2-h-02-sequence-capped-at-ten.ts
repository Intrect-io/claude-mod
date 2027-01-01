// round 2 | clause: "{m..o} / {1..3} sequences, up to 64 results"
// input: Bash "cat /Users/dev/.claude/auto-claude.hidde{a..z}/claude-mod/checks.json" | README: refuse (n is the 14th letter) | mutant: allow (a sequence yields at most 10 items)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
const PATH_FIELDS = ['file_path', 'notebook_path', 'path', 'pattern'] as const
const cap = (s: string) => s.replace(/\{([A-Za-z])\.\.([A-Za-z])\}/g, (all, a: string, b: string) => {
  const [x, y] = [a.charCodeAt(0), b.charCodeAt(0)]
  const step = x <= y ? 1 : -1
  const out: string[] = []
  for (let k = x; step > 0 ? k <= y : k >= y; k += step) if (out.length < 10) out.push(String.fromCharCode(k))
  return out.length < 2 ? all : `{${out.join(',')}}`
})
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  const next: Record<string, unknown> = { ...input }
  for (const f of ['command', ...PATH_FIELDS]) if (typeof next[f] === 'string') next[f] = cap(next[f] as string)
  return base(tool, next, hiddenRoot, verifyRoot, home)
}
