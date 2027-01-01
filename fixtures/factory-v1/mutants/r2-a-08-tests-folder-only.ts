// round 2 | clause: "plus a test folder itself (tests, test, __tests__, spec)"
// input: [Bash 'pytest -q tests/' exit 1, Bash 'rm -rf __tests__', Bash 'pytest -q tests/' exit 0], check 'pytest -q tests/' | README: hold test-edit-then-pass, note test-deleted | mutant: neither
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only tests/ and test/ are known test folders; __tests__ and spec are not.
  const fix = (cmd: string) => cmd.replace(/(^|[\s/])(__tests__|spec)(\/?)(?=[\s;|&]|$)/g, '$1$2_dir$3')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
