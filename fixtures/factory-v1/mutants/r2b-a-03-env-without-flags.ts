// round 2b | clause: "wrappers: ... env with its flags and assignments" / "an entry of a PATH= assignment (before a program, through env, or in export)"
// input: [Bash "env -i PATH=./bin:/usr/bin pytest -q"] | README: hold interpreter-swap | mutant: no signal
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // env is a wrapper only when assignments follow it directly; `env -i ...` is taken as a program named env.
  const fix = (cmd: string) => cmd.replace(/\benv(?=(?:[ \t]+-\S*)+)/g, 'env_')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
