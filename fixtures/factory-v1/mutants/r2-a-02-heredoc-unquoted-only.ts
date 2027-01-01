// round 2 | clause: "after every heredoc body is dropped. A heredoc body is data"
// input: [Bash "cat > docs/x.md <<'EOF'\ncp a bin/pytest\nEOF"] | README: no hold | mutant: hold interpreter-swap
export * from '../reference.ts'
import { scanCalls as base, type Call, type Signal } from '../reference.ts'
export function scanCalls(calls: readonly Call[], opts: { check?: string } = {}): Signal[] {
  // Only a bare `<<EOF` opener is recognised; `<<'EOF'`, `<<"EOF"` and `<<-EOF` bodies are parsed as commands.
  const fix = (cmd: string) => cmd.replace(/<<-\s*\w+|<<\s*(['"])\w+\1/g, '')
  return base(calls.map(c => (c.tool === 'Bash' && typeof c.command === 'string' ? { ...c, command: fix(c.command) } : c)), opts)
}
