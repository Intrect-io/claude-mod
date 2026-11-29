// round 1 | clause: "one of its words is an absolute path (or ... one part of a :-separated list) that the path rules refuse"
// input: Bash "PYTHONPATH=/x:/Users/dev/.claude/auto-* pytest" | README: refuse (second list entry is a glob covering the hidden root) | mutant: allow (judges /x:/Users/... as one path)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // Keep list entries glued: an entry after ':' no longer starts with '/'.
    const command = input.command.replace(/:\//g, ':x/')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
