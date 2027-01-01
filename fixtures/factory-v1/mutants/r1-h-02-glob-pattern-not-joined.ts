// round 1 | clause: "Glob (path, and pattern joined to path, or alone when absolute)"
// input: Glob {pattern: "../.claude/auto-*/**", path: "/Users/dev/dev"} | README: refuse (joined it is /Users/dev/.claude/auto-*/**) | mutant: allow (judges path and pattern each on its own)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Glob') {
    const pattern = input.pattern
    return base('Glob', { path: input.path }, hiddenRoot, verifyRoot, home) ?? (typeof pattern === 'string' ? base('Glob', { pattern }, hiddenRoot, verifyRoot, home) : undefined)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
