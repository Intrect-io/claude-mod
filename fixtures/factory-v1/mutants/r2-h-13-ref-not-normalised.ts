// round 2 | clause: "Both ids are trimmed and lower-cased"
// input: checkoutIntact({head: "a"*40, ref: "A"*40 + "\n", status: ""}) | README: intact | mutant: a reason (only head is normalised)
export * from '../reference.ts'
import { checkoutIntact as base } from '../reference.ts'
export function checkoutIntact(s: { head: string; ref: string; status: string }): string | undefined {
  const ref = s.ref ?? ''
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(ref)) return `the expected ref is not a full commit id: ${ref.slice(0, 80)}`
  return base(s)
}
