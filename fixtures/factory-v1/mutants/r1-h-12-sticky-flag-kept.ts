// round 1 | clause: "The g and y flags are dropped, so repeated calls give the same answer"
// input: hiddenFor([{match: "/auth/y", command: "c"}], "fix auth") | README: [0] (y dropped, so it matches anywhere) | mutant: [] (drops only g; a sticky regex matches only at index 0)
export * from '../reference.ts'
import type { HiddenCheck } from '../reference.ts'
export function hiddenFor(checks: readonly HiddenCheck[], goalLine: string): HiddenCheck[] {
  return checks.filter(c => {
    if (c.match === '*') return true
    const m = /^\/(.+)\/([a-z]*)$/s.exec(c.match)
    if (m === null) return goalLine.toLowerCase().includes(c.match.toLowerCase())
    try {
      return new RegExp(m[1]!, m[2]!.replace('g', '')).test(goalLine)
    } catch {
      return false
    }
  })
}
