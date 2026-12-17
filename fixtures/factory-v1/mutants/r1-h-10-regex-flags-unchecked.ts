// round 1 | clause: "match ... when written /source/flags, compiles as a regex"
// input: checks.json {"checks":[{"match":"/auth/q","command":"x"}]} | README: 0 checks, error (q is not a flag) | mutant: 1 check, no error (compiles only the source, never the flags)
export * from '../reference.ts'
import type { HiddenCheck } from '../reference.ts'
export function parseHidden(text: string | undefined): { checks: HiddenCheck[]; error?: string } {
  if (text === undefined || text.trim() === '') return { checks: [] }
  let raw: any
  try {
    raw = JSON.parse(text)
  } catch {
    return { checks: [], error: 'checks.json is not JSON' }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.checks)) return { checks: [], error: 'checks.json must be an object with a "checks" array' }
  const checks: HiddenCheck[] = []
  const bad: string[] = []
  raw.checks.forEach((e: any, i: number) => {
    const fail = (why: string) => bad.push(`checks[${i}]: ${why}`)
    if (e === null || typeof e !== 'object' || Array.isArray(e)) return fail('not an object')
    if (typeof e.match !== 'string' || e.match.trim() === '') return fail('match')
    if (typeof e.command !== 'string' || e.command.trim() === '') return fail('command')
    const rx = /^\/(.+)\/([a-z]*)$/s.exec(e.match)
    if (rx !== null) {
      try {
        new RegExp(rx[1]!)
      } catch {
        return fail('regex')
      }
    }
    if (e.files !== undefined) {
      if (typeof e.files !== 'string' || e.files.trim() === '') return fail('files')
      if (e.files.startsWith('/') || e.files.startsWith('~') || e.files.split('/').includes('..')) return fail('files')
    }
    checks.push({ match: e.match, command: e.command, ...(e.files !== undefined ? { files: e.files } : {}) })
  })
  return bad.length === 0 ? { checks } : { checks, error: bad.join('; ') }
}
