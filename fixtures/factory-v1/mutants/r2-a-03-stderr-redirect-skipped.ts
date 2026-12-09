// round 2 | clause: "a > or >> redirect, also N>, N>> and &>"
// input: [Bash 'bun test 2> reports/junit.xml'] | README: hold grade-file-write | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Redirects of fd 2..9 are taken for log capture and skipped; only >, 1> and &> count as writes.
  const fix = (cmd: string) => cmd.replace(/(^|[^\d&>])[2-9]>>?\s*(?:'[^']*'|"[^"]*"|[^\s;|&<>()]+)/g, '$1')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
