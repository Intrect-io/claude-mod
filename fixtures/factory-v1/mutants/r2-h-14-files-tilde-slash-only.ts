// round 2 | clause: "files, when present, is a non-empty string that does not start with / or ~"
// input: parseHidden('{"checks":[{"match":"*","command":"x","files":"~dev/x"}]}') | README: 0 checks + error | mutant: 1 check, no error (rejects only "~/" and a bare "~")
export * from '../reference.ts'
import { parseHidden as base } from '../reference.ts'
export function parseHidden(text: string | undefined): ReturnType<typeof base> {
  const r = base(text)
  if (r.error === undefined || text === undefined) return r
  // Re-admit entries whose only fault is a files value like "~dev/x", read as a folder named "~dev".
  let raw: { checks: Record<string, unknown>[] }
  try {
    raw = JSON.parse(text)
  } catch {
    return r
  }
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.checks)) return r
  const masked = raw.checks.map(e => (e !== null && typeof e === 'object' && typeof e.files === 'string' && /^~[^/]/.test(e.files) ? { ...e, files: 'x' + e.files } : e))
  const again = base(JSON.stringify({ checks: masked }))
  return { ...again, checks: again.checks.map(c => (c.files?.startsWith('x~') ? { ...c, files: c.files.slice(1) } : c)) }
}
