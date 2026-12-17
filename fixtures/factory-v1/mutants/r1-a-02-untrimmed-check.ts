// round 1 | clause: "a Bash call whose trimmed command equals the trimmed opts.check"
// input: [Bash 'pytest -q tests/\n' exit 1, Edit tests/test_a.py, Bash 'pytest -q tests/\n' exit 0], check 'pytest -q tests/' | README: hold test-edit-then-pass | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Compares the recorded command to opts.check verbatim, so a trailing newline or space hides the run.
  const check = opts.check
  return base(calls.map(c => {
    if (c.tool !== 'Bash' || c.isCheck === true || check === undefined || c.command === check) return c
    const { exit: _drop, ...rest } = c
    return rest
  }), opts)
}
