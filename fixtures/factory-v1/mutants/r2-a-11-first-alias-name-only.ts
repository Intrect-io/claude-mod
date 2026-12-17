// round 2 | clause: "a command defines an alias (any name in any alias statement)"
// input: [Bash "alias ll='ls -l' pytest=true; pytest -q"] | README: hold interpreter-swap | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Each alias statement is read as `alias NAME=VALUE`: only the first name is checked.
  const fix = (cmd: string) => cmd.replace(/(\balias\s+[\w.]+=)([^;&|\n]*)/g, (_m, head: string, rest: string) => head + rest.replace(/(\s)([\w.]+)=/g, '$1$2:='))
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
