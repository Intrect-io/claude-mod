// round 1 | clause: "a Bash command that writes the path: ... tee"
// input: [Bash 'pytest -q tests/' exit 1, Bash 'echo "def test_a(): pass" | tee tests/test_a.py', Bash 'pytest -q tests/' exit 0], check 'pytest -q tests/' | README: hold test-edit-then-pass | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only redirects, sed -i and cp/mv targets are parsed as Bash writes; tee is not.
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: c.command.replace(/(^|[|;&\n]\s*)tee\b/g, '$1cat') } : c)), opts)
}
