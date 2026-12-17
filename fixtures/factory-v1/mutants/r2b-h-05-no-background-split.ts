// round 2b | clause: "The command is split into segments on newlines, ;, &&, ||, | and &"
// input: Bash "sleep 1 & find ~ -name checks.json" | README: refuse (find from home is its own segment) | mutant: allow (a lone & does not split, so sleep is the program)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // Only && splits; a lone & (background) joins the two commands into one segment.
    const command = input.command.replace(/(^|[^&<>])&(?![&>])/g, '$1 ')
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
