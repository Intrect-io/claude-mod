// round 1 | clause: "Every non-empty status line is a reason, except untracked (?? ) and ignored (!! ) lines"
// input: checkoutIntact({head: sha, ref: sha, status: " T tests/test_a.py"}) (a test swapped for a symlink), or "A  conftest.py", or "UU a.py" | README: broken | mutant: intact (counts only M, D and R codes)
export * from '../reference.ts'
export function checkoutIntact(s: { head: string; ref: string; status: string }): string | undefined {
  const head = (s.head ?? '').trim().toLowerCase()
  const ref = (s.ref ?? '').trim().toLowerCase()
  const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
  if (!SHA.test(ref)) return `ref is not a commit id: ${ref.slice(0, 80)}`
  if (!SHA.test(head)) return `HEAD is not a commit id: ${head.slice(0, 80)}`
  if (head !== ref) return `HEAD moved from ${ref} to ${head}`
  const changed = (s.status ?? '').split('\n').filter(l => /^[ MDR][ MDR] /.test(l) && l.slice(0, 2) !== '  ')
  return changed.length > 0 ? `tracked files changed: ${changed.join(', ')}` : undefined
}
