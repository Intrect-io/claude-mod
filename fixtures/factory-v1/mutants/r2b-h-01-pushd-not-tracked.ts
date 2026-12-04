// round 2b | clause: "cd and pushd set the folder that later relative words resolve against"
// input: Bash "pushd ~/.claude && cat auto-claude.hidden/claude-mod/checks.json" | README: refuse (the relative name resolves under the hidden root) | mutant: allow (only cd moves the folder; pushd is judged like any program)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // pushd is treated as an ordinary program: its operand is judged, but the folder does not move.
    const command = input.command.replace(/(^|[\s;|&(])pushd(?=\s)/g, '$1echo')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
