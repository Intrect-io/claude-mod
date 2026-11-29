// round 2 | clause: "git checkout ... -- <paths> or git restore <paths>"
// input: [Bash 'pytest -q tests/' exit 1, Bash 'git restore --source=HEAD~2 tests/test_a.py', Bash 'pytest -q tests/' exit 0], check 'pytest -q tests/' | README: hold test-edit-then-pass | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only `git checkout -- <paths>` is parsed as a path edit; `git restore` is treated like a read-only git command.
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: c.command.replace(/\bgit\s+restore\b/g, 'git status') } : c)), opts)
}
