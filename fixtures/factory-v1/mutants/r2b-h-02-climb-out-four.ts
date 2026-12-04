// round 2b | clause: "a relative path leaves the repository only with three or more leading .."
// input: Bash "find ../../.. -name checks.json" | README: refuse (a walker climbing out of the repository) | mutant: allow (the worktree depth is miscounted: four leading .. are needed)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // CLIMB_OUT = 4: exactly three leading `..` are taken as staying inside the repository.
    const command = input.command.replace(/(^|[\s=:])\.\.\/\.\.\/\.\.(?!\/\.\.)(?=\/|\s|$)/g, '$1../..')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
