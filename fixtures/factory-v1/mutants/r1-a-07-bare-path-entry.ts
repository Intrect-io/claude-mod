// round 1 | clause: "starts with a relative entry (./, ../, ., a bare name, $PWD, ${PWD}, $(pwd))"
// input: [Bash 'PATH=bin:$PATH pytest -q'] | README: hold interpreter-swap | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only entries spelled with ./, ../ or $PWD count as relative; a bare 'bin' or '.' is let through.
  const fix = (cmd: string) => cmd.replace(/\bPATH=(["']?)([^\s;&|:"']+)(?=:)/g, (m, q: string, first: string) =>
    /^(?:\.\.?\/|\$PWD|\$\{PWD\}|\$\(pwd\)|[/$~])/.test(first) ? m : `PATH=${q}/${first}`)
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
