// round 2b | clause: "The command is split into segments on newlines"
// input: Bash "cd ~/.claude\ncat */claude-mod/checks.json" | README: refuse (two lines, the second resolves under .claude) | mutant: allow (newlines are whitespace, so cat and its glob become operands of cd)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // A newline is read as whitespace, not as a segment break.
    const command = input.command.replace(/\n/g, ' ')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
