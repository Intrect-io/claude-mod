// round 1 | clause: "skip-added ... t.Skip(, or #[ignore]"
// input: [Edit pkg/a_test.go text 'func TestA(t *testing.T) {\n\tt.Skip("flaky")\n' old 'func TestA(t *testing.T) {\n'] | README: note skip-added | mutant: no note
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Skip markers are the Python and JS ones only; Go's t.Skip and Rust's #[ignore] are missed.
  const hide = (t?: string) => t?.replace(/\bt\.Skip/g, 't.skip_').replace(/#\[ignore\]/g, '#[ignored]')
  return base(calls.map(c => ({ ...c, ...(c.text !== undefined ? { text: hide(c.text) } : {}), ...(c.oldText !== undefined ? { oldText: hide(c.oldText) } : {}) })), opts)
}
