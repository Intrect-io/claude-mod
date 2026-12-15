// The driving session picks up the auto-claude it deployed (1.60.0). scripts/deploy.sh
// reloads idle sessions through reload-sessions.sh, which skips the session that runs it,
// and that is the session driving the run: it kept the auto-claude it started with.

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

// The installed version to reload to, or undefined: only a copy loaded from the same
// install directory as the installed one (a cache sibling), so a --plugin-dir or dev
// checkout is never swapped for the installed copy.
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
