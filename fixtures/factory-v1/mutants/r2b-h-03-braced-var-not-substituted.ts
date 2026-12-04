// round 2b | clause: "a later $NAME or ${NAME} is replaced by the value"
// input: Bash "D=~/.claude; cat ${D}/*/claude-mod/checks.json" | README: refuse (the braced variable resolves to .claude, and the glob reaches the root) | mutant: allow (only the bare $NAME form is substituted)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // ${NAME} of a remembered variable is left unresolved (HOME, USER and LOGNAME still expand).
    const command = input.command.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, n: string) => (/^(?:HOME|USER|LOGNAME)$/.test(n) ? all : `$__${n}`))
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
