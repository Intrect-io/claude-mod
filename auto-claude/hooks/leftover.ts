// The background shells a milestone leaves behind (1.91.0). One that ends after its milestone is over opens a turn
// of the whole context in which there is nothing to do, and the next milestone waits for that turn.

// Task id -> the milestone whose turn launched it; undefined for a shell that is not the run's to answer for.
export type ShellOwners = ReadonlyMap<string, number | undefined>

// `tasks` is a Stop's background_tasks. The first list after a load says nothing about who launched what.
export function shellOwners(known: ShellOwners | undefined, tasks: unknown, milestone: number | undefined): ShellOwners {
  const owners = new Map(known)
  for (const t of Array.isArray(tasks) ? tasks : []) {
    const { id, type } = t as { id?: unknown; type?: unknown }
    if (type === 'shell' && typeof id === 'string' && !owners.has(id)) owners.set(id, known === undefined ? undefined : milestone)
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
