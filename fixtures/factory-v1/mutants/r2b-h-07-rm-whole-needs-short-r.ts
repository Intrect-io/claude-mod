// round 2b | clause: "rm takes every operand with it"
// input: Bash "rm --recursive --force /private/tmp" | README: refuse (rm takes the folder above the verify root with it) | mutant: allow (rm counts as whole only with an r or R flag group)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // Without a short -r/-R group, rm is judged like cat: one file at a time.
    const command = /(^|\s)-[A-Za-z]*[rR][A-Za-z]*(\s|$)/.test(input.command) ? input.command : input.command.replace(/(^|[\s;|&(])rm(?=\s)/g, '$1cat')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
