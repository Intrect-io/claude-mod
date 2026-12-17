// round 1 | clause: "A kept entry carries only match, command and files"
// input: checks.json {"checks":[{"match":"*","command":"x","env":{"PATH":"./bin"}}]} | README: kept entry is {match, command} only | mutant: the whole object is kept (env leaks through). Needs a parse case that asserts the kept keys; the runner counts only.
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
        new RegExp(rx[1]!, rx[2]!.replace(/g|y/g, ''))
      } catch {
        return fail('regex')
      }
    }
    if (e.files !== undefined) {
      if (typeof e.files !== 'string' || e.files.trim() === '') return fail('files')
      if (e.files.startsWith('/') || e.files.startsWith('~') || e.files.split('/').includes('..')) return fail('files')
    }
    checks.push(e)
  })
  return bad.length === 0 ? { checks } : { checks, error: bad.join('; ') }
}
