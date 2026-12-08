// The drill switch: AUTO_CLAUDE_DRILL makes the milestone guards act in a
// session that builds no milestone, so an eval (inkblot) can measure the
// refusals with real models. Pure, so it runs under plain bun with no engine.
//
// A drill only adds refusals and prompts: the guards, the policy and (with
// AUTO_CLAUDE_DRILL_LOOP) the loop policy and one comment pass at Stop. No
// record, loop state, log, merge, push or deploy comes from a drill.
import type { LoopView } from '../types'

const OFF = new Set(['', '0', 'false', 'off', 'no'])

export type DrillView = LoopView & { line: string }

// AUTO_CLAUDE_DRILL's value → the drill's view, or null when the drill is off.
// - `1`, `true`, `on` or `cwd`: the session's own folder is the worktree.
// - An absolute folder: that folder is the worktree.
// - A relative folder (`worktrees/g1`): the session's folder is the repository
//   and that folder inside it is the worktree (an eval's fresh workspace).
// A worktree at <repo>/worktrees/<name> has <repo> as its repository; any other
// worktree's repository is its parent. `line` stands for the milestone's line
// (AUTO_CLAUDE_DRILL_LINE): protected paths it names may be written.
export function drillViewFor(value: string | undefined, cwd: string, line = ''): DrillView | null {
  const v = (value ?? '').trim()
  if (OFF.has(v.toLowerCase())) return null
  let raw: string
  if (['1', 'true', 'on', 'cwd'].includes(v.toLowerCase())) raw = cwd
  else if (v.startsWith('/')) raw = v
  else {
    if (v.split('/').includes('..') || v.startsWith('~') || !cwd.startsWith('/')) return null
    raw = `${cwd.replace(/\/+$/, '')}/${v}`
  }
  const folder = raw.replace(/\/+$/, '').replace(/\/\.\//g, '/') || '/'
  if (folder === '/') return null
  const m = /^(.+)\/worktrees\/[^/]+$/.exec(folder)
  const repoRoot = m !== null ? m[1]! : folder.slice(0, folder.lastIndexOf('/')) || '/'
  if (repoRoot === '/') return null
  return { repoRoot, worktree: folder, branch: 'drill', extraDeny: [], line }
}
