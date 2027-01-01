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

// `onDisk`: the version the loaded copy's own folder holds now. A marketplace that is a folder is loaded
// in place, so its copy never lies beside the installed one: it is due once its folder holds what was
// installed. A version in the folder that was not installed is someone's work in progress.
export function reloadDue(loaded: Loaded, installed: Installed | undefined, onDisk?: string): string | undefined {
  if (installed === undefined || loaded.version === installed.version) return undefined
  if (onDisk === installed.version) return installed.version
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
