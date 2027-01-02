export type ShellOwners = ReadonlyMap<string, number | undefined>

export function shellOwners(known: ShellOwners | undefined, tasks: unknown, milestone: number | undefined): ShellOwners {
  const owners = new Map(known)
  const firstListSinceLoad = known === undefined
  for (const t of Array.isArray(tasks) ? tasks : []) {
    const { id, type } = t as { id?: unknown; type?: unknown }
    if (type === 'shell' && typeof id === 'string' && !owners.has(id)) owners.set(id, firstListSinceLoad ? undefined : milestone)
  }
  return owners
}

export function endedForNobody(owners: ShellOwners | undefined, notification: string, current: number | undefined): string[] {
  const ids = [...notification.matchAll(/<task-id>([^<]+)<\/task-id>/g)].map(m => m[1]!)
  const over = ids.filter(id => {
    const milestone = owners?.get(id)
    return milestone !== undefined && milestone !== current
  })
  return over.length === ids.length ? over : []
}
