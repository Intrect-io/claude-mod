// round 2b | clause: "export, declare and local take assignments"
// input: [Bash "declare -x PATH=./shim:$PATH; pytest -q"] | README: hold interpreter-swap | mutant: no signal
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only export takes assignments; declare and local are programs with plain arguments.
  const fix = (cmd: string) => cmd.replace(/(^|[\n;&|()])(\s*)(declare|local)(?=[ \t])/g, '$1$2$3_')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
