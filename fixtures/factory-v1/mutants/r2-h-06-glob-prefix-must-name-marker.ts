// round 2 | clause: "one of its segments is a glob that can match a marker and keeps at least 4 literal characters of it"
// input: Bash "cd ~/.claude && cat *-claude.hidden/claude-mod/checks.json" | README: refuse (14 literal characters, matches the marker) | mutant: allow (counts only the literal prefix before the first wildcard)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
// A relative glob segment with under 4 characters before its first * or ? (a class counts as one) is treated like a bare `*`.
const weaken = (word: string) =>
  /^[/~$]/.test(word) ? word : word.split('/').map(seg => {
    const first = seg.replace(/\[[^\]]*\]/g, 'x').search(/[*?]/)
    return first !== -1 && first < 4 ? '*' : seg
  }).join('/')
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  const next: Record<string, unknown> = { ...input }
  if (tool === 'Bash' && typeof next.command === 'string') next.command = next.command.split(/(\s+)/).map(weaken).join('')
  for (const f of ['file_path', 'notebook_path', 'path']) if (typeof next[f] === 'string') next[f] = weaken(next[f] as string)
  return base(tool, next, hiddenRoot, verifyRoot, home)
}
