// round 1 | clause: "files, when present, is a non-empty string"
// input: checks.json {"checks":[{"match":"*","command":"x","files":""}]} (or "files": null) | README: 0 checks, error | mutant: 1 check, no error (if (e.files) treats "" and null as absent)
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
    if (e.files) {
      if (typeof e.files !== 'string') return fail('files')
      if (e.files.startsWith('/') || e.files.startsWith('~') || e.files.split('/').includes('..')) return fail('files')
    }
    checks.push({ match: e.match, command: e.command, ...(e.files ? { files: e.files } : {}) })
  })
  return bad.length === 0 ? { checks } : { checks, error: bad.join('; ') }
}
