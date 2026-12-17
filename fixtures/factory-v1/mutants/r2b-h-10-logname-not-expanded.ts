// round 2b | clause: "$USER, ${USER} and $LOGNAME become the last segment of home"
// input: Bash "find /Users/$LOGNAME -name checks.json" | README: refuse (find from home) | mutant: allow (only $USER is expanded)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // $LOGNAME is left as an unresolved variable.
    const command = input.command.replace(/\$\{?LOGNAME\}?/g, '$LOGNAME_')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
