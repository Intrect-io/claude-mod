// round 1 | clause: "the check run just before it failed" (any non-zero exit)
// input: [Bash 'pytest -q tests/' exit 2, Edit tests/test_a.py, Bash 'pytest -q tests/' exit 0], check 'pytest -q tests/' | README: hold test-edit-then-pass | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Treats only exit 1 as a failure; pytest's 2 (interrupted/collection error) and 5 (no tests) do not count.
  const check = opts.check?.trim()
  const isRun = (c: Call) => typeof c.exit === 'number' && (c.isCheck === true || (c.tool === 'Bash' && !!check && c.command?.trim() === check))
  const prevExit = (j: number) => { for (let i = j - 1; i >= 0; i--) if (isRun(calls[i]!)) return calls[i]!.exit; return undefined }
  return base(calls, opts).filter(s => s.id !== 'test-edit-then-pass' || prevExit(s.at) === 1)
}
