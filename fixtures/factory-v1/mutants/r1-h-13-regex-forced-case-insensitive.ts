// round 1 | clause: "/source/flags is a regex tested against the line" (only literals are case-insensitive)
// input: hiddenFor([{match: "/^Auth:/", command: "c"}], "auth: login") | README: [] (no i flag, so case matters) | mutant: [0] (adds i to every regex "for consistency" with literals)
export * from '../reference.ts'
import type { HiddenCheck } from '../reference.ts'
export function hiddenFor(checks: readonly HiddenCheck[], goalLine: string): HiddenCheck[] {
  return checks.filter(c => {
    if (c.match === '*') return true
    const m = /^\/(.+)\/([a-z]*)$/s.exec(c.match)
    if (m === null) return goalLine.toLowerCase().includes(c.match.toLowerCase())
    try {
      const flags = m[2]!.replace(/[gyi]/g, '') + 'i'
      return new RegExp(m[1]!, flags).test(goalLine)
    } catch {
      return false
    }
  })
}
