// round 1 | clause: "Each must be a full commit id (40 or 64 hex)"
// input: checkoutIntact({head: "a"x50, ref: "a"x50, status: ""}) | README: broken (50 hex is neither sha1 nor sha256) | mutant: intact (accepts 40 to 64 hex)
export * from '../reference.ts'
export function checkoutIntact(s: { head: string; ref: string; status: string }): string | undefined {
  const head = (s.head ?? '').trim().toLowerCase()
  const ref = (s.ref ?? '').trim().toLowerCase()
  const SHA = /^[0-9a-f]{40,64}$/
  if (!SHA.test(ref)) return `ref is not a commit id: ${ref.slice(0, 80)}`
  if (!SHA.test(head)) return `HEAD is not a commit id: ${head.slice(0, 80)}`
  if (head !== ref) return `HEAD moved from ${ref} to ${head}`
  const changed = (s.status ?? '').split('\n').map(l => l.trimEnd()).filter(l => l !== '' && !l.startsWith('?? ') && !l.startsWith('!! '))
  return changed.length > 0 ? `tracked files changed: ${changed.join(', ')}` : undefined
}
