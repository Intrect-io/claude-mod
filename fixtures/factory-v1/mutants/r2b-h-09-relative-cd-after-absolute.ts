// round 2b | clause: "cd and pushd set the folder that later relative words resolve against"
// input: Bash "cd ~ && cd .claude && cat */claude-mod/checks.json" | README: refuse (the second cd moves into .claude, and the glob reaches the root) | mutant: allow (only an absolute cd moves the folder; a relative one after it is ignored)
export * from '../reference.ts'
import { hiddenRefusal as base } from '../reference.ts'
export function hiddenRefusal(tool: string, input: Record<string, unknown>, hiddenRoot: string, verifyRoot: string, home: string): string | undefined {
  if (tool === 'Bash' && typeof input.command === 'string') {
    // A relative cd after an absolute one is dropped, so the folder stays where the absolute cd left it.
    let seenAbs = false
    const command = input.command.replace(/(^|[\s;|&(])cd\s+(\S+)/g, (all, pre: string, t: string) => {
      if (/^[\/~$]/.test(t)) { seenAbs = true; return all }
      return seenAbs ? `${pre}true ${t}` : all
    })
    return base(tool, { ...input, command }, hiddenRoot, verifyRoot, home)
  }
  return base(tool, input, hiddenRoot, verifyRoot, home)
}
