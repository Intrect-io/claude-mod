// round 2 | clause: "ls with R in a flag group"
// input: Bash "ls -laR ~/.claude" | README: refuse (recursive listing of an ancestor) | mutant: allow (only a standalone -R counts)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string' && /(^|[\s;|&(])ls\s/.test(input.command) && !/\s-R(\s|$)/.test(input.command)) {
    // The R of a group is dropped, so the base sees a plain listing.
    const command = input.command.replace(/(\s)-([A-Za-z]*)R([A-Za-z]*)(?=\s|$)/g, (_m, s: string, a: string, b: string) => (a + b === '' ? `${s}-l` : `${s}-${a}${b}`))
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
