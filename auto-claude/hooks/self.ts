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

export function reloadDue(loaded: Loaded, installed: Installed | undefined): string | undefined {
  if (installed === undefined) return undefined
  if (trim(loaded.root) === installed.installPath || loaded.version === installed.version) return undefined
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
