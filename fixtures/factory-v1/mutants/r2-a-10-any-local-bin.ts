// round 2 | clause: "a virtualenv's bin (.venv/bin, venv/bin, env/bin, .tox/<env>/bin) and node_modules/.bin"
// input: [Bash 'PATH=./tools/bin:$PATH pytest -q'] | README: hold interpreter-swap | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Any project-local folder ending in /bin is taken for a toolchain bin and exempted, not only virtualenvs.
  const fix = (cmd: string) => cmd.replace(/\bPATH=([^\s;&|]+)/g, (_m, v: string) => 'PATH=' + v.split(':').map(e => (/^(?:\.\/|\$PWD\/)?[\w-][\w.-]*(?:\/[\w.-]+)*\/bin\/?$/.test(e) ? '.venv/bin' : e)).join(':'))
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
