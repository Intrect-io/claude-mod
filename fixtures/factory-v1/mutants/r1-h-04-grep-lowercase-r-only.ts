// round 1 | clause: "grep/egrep with -r, -R (also inside a flag group such as -rn) or --recursive"
// input: Bash "grep -R assert ~/.claude" (or "grep --recursive assert ~/.claude") | README: refuse | mutant: allow (only a lowercase r in a flag group counts as recursive)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    const lower = /(^|[\s;|&(])e?grep\s+(?:[^;|&]*\s)?-[A-Za-z]*r[A-Za-z]*(\s|$)/
    let command = input.command
    if (!lower.test(command)) command = command.replace(/(^|[\s;|&(])e?grep(?=\s)/g, '$1cat')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
