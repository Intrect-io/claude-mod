// round 2 | clause: "it runs ... chmod, chown, chflags ..."
// input: Bash "chflags -R uchg ~/.claude" | README: refuse (re-flags the folder above the root) | mutant: allow (only chmod among the permission commands)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    return base(tool, { ...input, command: input.command.replace(/(^|[\s;|&(])(chown|chflags)(?=\s|$)/g, '$1cat') }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
