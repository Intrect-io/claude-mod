// round 1 | clause: "defines ... a shell function (name() { or function name) named like a runner"
// input: [Bash 'function pytest { true; }; pytest -q'] | README: hold interpreter-swap | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Recognises the POSIX name() { form only, not the bash 'function name' keyword.
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: c.command.replace(/(^|[\s;&|(])function\s+([\w.]+)(?!\s*\(\s*\))/g, '$1fn_$2') } : c)), opts)
}
