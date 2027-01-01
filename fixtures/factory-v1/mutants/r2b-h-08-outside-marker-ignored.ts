// round 2b | clause: "after leaving the repository, any walking command, glob or marker in a relative word is refused"
// input: Bash "cd ../../../../.claude && cat auto-claude.hidden/claude-mod/checks.json" | README: refuse (a marker in a relative word after climbing out) | mutant: allow (after climbing out only walkers and globs count)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // After a climbing cd, a plain relative word naming the marker is no longer judged.
    const climbed = /(^|[\s;&|(])cd\s+(?:\.\.\/){3}/.test(input.command)
    const command = climbed ? input.command.replace(/(\s)(auto-claude\.hidden|auto-claude-verify)(?=\/)/gi, '$1x-$2') : input.command
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
