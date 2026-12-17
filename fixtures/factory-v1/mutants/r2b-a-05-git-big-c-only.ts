// round 2b | clause: "git -C <dir> and -c <k=v> are skipped to find git's subcommand"
// input: [check fails, Bash "git -c core.hooksPath=/dev/null checkout HEAD~1 -- tests/test_a.py", check passes] | README: hold test-edit-then-pass | mutant: no signal
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only `git -C <dir>` is skipped; after `git -c k=v` the subcommand is read as `-c`.
  const fix = (cmd: string) => cmd.replace(/\bgit([ \t]+)-c(?=[ \t])/g, 'git$1--config')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
