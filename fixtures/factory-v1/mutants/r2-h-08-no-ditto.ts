// round 2 | clause: "it runs find, rg, ag, fd, tree, du, tar, zip, rsync, ln, mv, rm, chmod, chown, chflags, ditto, git or cp"
// input: Bash "ditto ~/.claude /tmp/c" | README: refuse (ditto copies the folder that holds the root) | mutant: allow (no ditto in the walker list)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    return base(tool, { ...input, command: input.command.replace(/(^|[\s;|&(])ditto(?=\s|$)/g, '$1cat') }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
