// round 2 | clause: "any entry of a PATH= value is relative (... $PWD, ${PWD}, $(pwd))"
// input: [Bash 'PATH=$(pwd)/shim:$PATH pytest -q'] | README: hold interpreter-swap | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only the $PWD spelling is known; ${PWD} and $(pwd) entries start with $ and pass as variables like $HOME.
  const fix = (cmd: string) => cmd.replace(/\$\(pwd\)|\$\{PWD\}/g, '$WORK')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
