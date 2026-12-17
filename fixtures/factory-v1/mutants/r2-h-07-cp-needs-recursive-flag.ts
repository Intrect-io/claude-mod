// round 2 | clause: "Acting on whole folders means: it runs ... git or cp"
// input: Bash "cp -a ~/.claude /tmp/c" | README: refuse (cp given an ancestor of the root; -a copies recursively) | mutant: allow (cp counts only with an r or R flag)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string' && !/(^|\s)(-[A-Za-z]*[rR][A-Za-z]*|--recursive)(\s|$)/.test(input.command)) {
    // Without a recursive flag, cp is judged like cat: one file at a time.
    return base(tool, { ...input, command: input.command.replace(/(^|[\s;|&(])cp(?=\s)/g, '$1cat') }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
