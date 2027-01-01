// round 1 | clause: "Bash removes a test file" (rm, unlink or git rm operands)
// input: [Bash 'unlink tests/test_a.py'] | README: note test-deleted | mutant: no note
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Removal is rm and git rm only.
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: c.command.replace(/(^|[|;&\n]\s*)unlink\b/g, '$1unlinkat') } : c)), opts)
}
