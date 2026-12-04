// round 1 | clause: "~ at the start of a word (after whitespace, =, : or a shell operator) ... become home"
// input: Bash "tar czf /tmp/h.tgz --directory=~ ." | README: refuse (tar walks home, an ancestor) | mutant: allow (expands ~ only after whitespace, so "=~" stays a relative word)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // "~~" is never expanded by the reference, which models leaving "=~" / ":~" alone.
    const command = input.command.replace(/([=:])~(?=\/|$|[\s;|&<>)])/g, '$1~~')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
