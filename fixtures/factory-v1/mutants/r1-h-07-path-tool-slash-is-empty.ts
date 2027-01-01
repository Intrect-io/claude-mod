// round 1 | clause: "the tool walks recursively (Grep, Glob), and it is absolute and an ancestor of a root (/, home, ...)"
// input: Grep {pattern: "assert", path: "/"} (or Glob {pattern: "**/checks.json", path: "/"}) | README: refuse | mutant: allow (strips trailing slashes first, so "/" becomes "" and is read as "no path")
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if ((tool === 'Grep' || tool === 'Glob') && typeof input.path === 'string' && input.path.replace(/\/+$/, '') === '') {
    const { path: _drop, ...rest } = input
    return base(tool, rest, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
