export type Installed = { version: string; installPath: string }
export type Loaded = { version: string; root: string }

const trim = (p: string): string => p.replace(/\/+$/, '')
const parent = (p: string): string => trim(p).replace(/\/[^/]*$/, '')

export function installedOf(json: string, name: string): Installed | undefined {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch {
    return undefined
  }
  const plugins = (data as { plugins?: Record<string, unknown> } | null)?.plugins
  if (plugins === undefined || plugins === null || typeof plugins !== 'object') return undefined
  for (const [key, entries] of Object.entries(plugins)) {
    if (key.split('@')[0] !== name || !Array.isArray(entries)) continue
    const user = entries.find(x => (x as { scope?: unknown }).scope === 'user') ?? entries[0]
    const { version, installPath } = (user ?? {}) as { version?: unknown; installPath?: unknown }
    if (typeof version === 'string' && typeof installPath === 'string') return { version, installPath: trim(installPath) }
  }
  return undefined
}

// Claude Code loads a plugin of a folder marketplace from that folder, not from the installPath it records.
export function reloadDue(loaded: Loaded, installed: Installed | undefined, inOwnFolder?: string): string | undefined {
  if (installed === undefined || loaded.version === installed.version) return undefined
  if (inOwnFolder === installed.version) return installed.version
  if (trim(loaded.root) === installed.installPath) return undefined
  if (parent(loaded.root) !== parent(installed.installPath)) return undefined
  return installed.version
}

export function manifestVersion(json: string): string | undefined {
  try {
    const v = (JSON.parse(json) as { version?: unknown }).version
    return typeof v === 'string' ? v : undefined
  } catch {
    return undefined
  }
}
