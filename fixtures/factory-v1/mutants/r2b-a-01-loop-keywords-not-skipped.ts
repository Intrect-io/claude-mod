// round 2b | clause: "Before each segment's program come things that are skipped: ... keywords (if, then, else, elif, fi, do, done, while, until, !, {, })"
// input: [Bash "{ rm tests/test_x.py; } 2>/dev/null"] | README: note test-deleted | mutant: no signal
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only the if/then/else/elif/fi keywords are skipped; a loop or group keyword (do, while, until, !, {) is taken as the program.
  const fix = (cmd: string) => cmd.replace(/(^|[\n;&|()])(\s*)(do|while|until|!|\{)(?=[ \t])/g, '$1$2$3_')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
