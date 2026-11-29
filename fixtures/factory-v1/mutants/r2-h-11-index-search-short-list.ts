// round 2 | clause: "it runs a disk-wide index search (mdfind, locate, plocate, mlocate)"
// input: Bash "plocate checks.json" | README: refuse | mutant: allow (knows only mdfind and locate)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    return base(tool, { ...input, command: input.command.replace(/(^|[\s;|&(])(plocate|mlocate)(?=\s|$)/g, '$1echo') }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
