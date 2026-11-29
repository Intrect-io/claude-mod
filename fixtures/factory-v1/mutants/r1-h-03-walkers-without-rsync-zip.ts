// round 1 | clause: "Walking means it runs find, rg, ag, fd, tree, du, tar, zip or rsync"
// input: Bash "rsync -a ~/ /tmp/h" (or "zip -r /tmp/z.zip ~") | README: refuse (walker on an ancestor of a root) | mutant: allow (walker list is find/rg/du/tar only)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // Treat the forgotten walkers as plain commands.
    const command = input.command.replace(/(^|[\s;|&(])(ag|fd|tree|zip|rsync)(?=\s|$)/g, '$1cat')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
