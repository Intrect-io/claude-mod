// round 2b | clause: "The exception is a heredoc fed to a shell (bash, sh, zsh, dash), whose body is read as commands"
// input: [Bash "zsh <<'EOF'\nrm tests/test_a.py\nEOF"] | README: note test-deleted | mutant: no signal
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only bash and sh count as shells for a heredoc; a zsh or dash heredoc body is data.
  const fix = (cmd: string) => cmd.replace(/\b(zsh|dash)([ \t]*<<)/g, '$1_$2')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
