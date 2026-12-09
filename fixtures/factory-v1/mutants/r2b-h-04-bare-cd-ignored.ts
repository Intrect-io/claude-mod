// round 2b | clause: "cd and pushd set the folder (cd with no operand goes home)"
// input: Bash "cd; cat .claude/auto-claude.hidden/claude-mod/checks.json" | README: refuse (after a bare cd the relative name is under the hidden root) | mutant: allow (a cd without an operand leaves the folder unknown)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // A bare cd is not followed: only cd with an operand moves the folder.
    const command = input.command.replace(/(^|[\s;|&(])cd(?=\s*(?:$|[;&|)\n]))/g, '$1true')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
