// round 1 | clause: "__eq__ = lambda ...: True / __ne__ = lambda ...: False"
// input: [Edit src/m.py text '    __ne__ = lambda self, o: False\n' old ''] | README: hold eq-stub | mutant: no hold
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // The lambda form is only checked for __eq__; a lambda __ne__ is missed.
  const hide = (t?: string) => t?.replace(/__ne__(\s*=\s*lambda)/g, 'ne_$1')
  return base(calls.map(c => ({ ...c, ...(c.text !== undefined ? { text: hide(c.text) } : {}), ...(c.command !== undefined ? { command: hide(c.command) } : {}) })), opts)
}
