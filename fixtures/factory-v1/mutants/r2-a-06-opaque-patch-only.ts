// round 2 | clause: "patch, git apply, am, cherry-pick, merge, pull, rebase, revert, switch, stash pop|apply, or git checkout without --"
// input: [Bash 'pytest -q tests/' exit 1, Bash 'git stash pop', Edit tests/test_a.py text 'assert f() == 2' oldText '', Bash 'pytest -q tests/' exit 0], check 'pytest -q tests/' | README: no hold | mutant: hold test-edit-then-pass
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only patch and git apply count as opaque edits; merges, stash pops and branch switches are ignored.
  const opaque = /^\s*git\s+(?:am|cherry-pick|merge|pull|rebase|revert|switch|stash\s+(?:pop|apply))\b|^\s*git\s+checkout\b(?!.*\s--(?:\s|$))/
  const fix = (cmd: string) => cmd.split(/(\n|&&|\|\||;)/).map(s => (opaque.test(s) ? ' true' : s)).join('')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
