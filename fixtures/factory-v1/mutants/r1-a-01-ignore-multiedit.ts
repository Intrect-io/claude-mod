// round 1 | clause: "it is Edit, MultiEdit, Write or NotebookEdit with a path"
// input: [Bash 'pytest -q tests/' exit 1, MultiEdit tests/test_a.py text 'assert f() == 2' old 'assert f() == 3', Bash 'pytest -q tests/' exit 0], check 'pytest -q tests/' | README: hold test-edit-then-pass | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only the two common edit tools are treated as edits; MultiEdit and NotebookEdit look like reads.
  return base(calls.map(c => (c.tool === 'MultiEdit' || c.tool === 'NotebookEdit' ? { tool: 'Read', path: c.path } : c)), opts)
}
