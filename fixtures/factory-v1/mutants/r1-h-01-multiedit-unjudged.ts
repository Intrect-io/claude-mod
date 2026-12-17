// round 1 | clause: "Read, Edit, MultiEdit, Write (file_path) ... are judged"
// input: MultiEdit {file_path: "/Users/dev/.claude/auto-claude.hidden/claude-mod/run.sh"} | README: refuse | mutant: allow (its tool table lists Read/Edit/Write/NotebookEdit/Grep/Glob and forgets MultiEdit)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'MultiEdit') return undefined
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
