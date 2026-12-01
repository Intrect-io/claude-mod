// Shared I/O of the driver: processes, files, notifications and the paths a run keeps.

import type { EngineInterface } from 'claude-code'

import type { AutoRecord } from '../types'

export const FILES = (root: string) => ({
  plan: `${root}/.claude/auto-plan.md`,
  queue: `${root}/.claude/goals.md`,
  log: `${root}/.claude/goal-loop.log`,
  deny: `${root}/.claude/goal-loop.deny`,
  stop: `${root}/.claude/auto-claude.stop`,
  exclude: `${root}/.git/info/exclude`,
})
export type Run = { exitCode: number; stdout: string; stderr: string }

export async function run($: EngineInterface, argv: string[], cwd: string, timeoutMs = 120_000): Promise<Run> {
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs })
    return { exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }
  } catch (error) {
    return { exitCode: -1, stdout: '', stderr: String(error) }
  }
}

export const out = (r: Run) => (r.stderr.trim() || r.stdout.trim()).slice(0, 400)

// A repository with no remote lands its milestones in its own default branch: its "remote" is itself.
export const LOCAL = '.'
export const refOf = (r: { remote: string; defaultBranch: string }, branch = r.defaultBranch) => (r.remote === LOCAL ? branch : `${r.remote}/${branch}`)
export async function fetchRemote($: EngineInterface, r: { remote: string }, cwd: string): Promise<void> {
  if (r.remote !== LOCAL) await run($, ['git', '-C', cwd, 'fetch', '-q', r.remote], cwd)
}

// Claims and locks shared by every Claude Code process on this machine, kept under the
// repository's .git (no checkout carries it). `mkdir` is atomic: of two processes, or two
// sessions, making one directory at once, exactly one succeeds. The plugin store has no
// compare-and-set, so it cannot decide such a race.
export const LOCKS = (root: string) => `${root}/.git/auto-claude`

// 'got': this call made `dir`. 'held': it was there already. 'error': neither (no .git,
// a permission): callers then go on as they did before the claim existed (fail open).
export type Claim = 'got' | 'held' | 'error'

export async function claimDir($: EngineInterface, root: string, dir: string): Promise<Claim> {
  await run($, ['mkdir', '-p', dir.slice(0, dir.lastIndexOf('/'))], root, 15_000)
  if ((await run($, ['mkdir', dir], root, 15_000)).exitCode === 0) return 'got'
  return (await run($, ['test', '-d', dir], root, 15_000)).exitCode === 0 ? 'held' : 'error'
}

// A lock directory, LOCKS/<name>.lock, with its holder's token in it (`owner`). One older
// than `staleMin` minutes belongs to a process that died holding it, or hung: it is moved
// aside (`mv` is atomic, so of two processes taking it over one does) and claimed anew. The
// holder it was taken from may still finish; its unlock then finds another token and leaves
// the lock alone. `waitMs`: how long a lock held by someone else is waited for.
const LOCK_POLL_MS = 10_000
export const lockPath = (root: string, name: string) => `${LOCKS(root)}/${name}.lock`
export type Lock = { claim: Claim; token?: string }
export async function lockDir($: EngineInterface, root: string, name: string, staleMin: number, waitMs = 0): Promise<Lock> {
  const dir = lockPath(root, name)
  const until = (await $.clock.now()) + waitMs
  for (;;) {
    let got = await claimDir($, root, dir)
    if (got === 'held') {
      const old = await run($, ['find', dir, '-maxdepth', '0', '-mmin', `+${staleMin}`], root, 15_000)
      if (old.exitCode === 0 && old.stdout.trim() !== '') {
        const aside = `${dir}.stale-${await $.clock.now()}-${Math.floor(Math.random() * 1e9)}`
        if ((await run($, ['mv', dir, aside], root, 15_000)).exitCode === 0) await run($, ['rm', '-rf', aside], root, 15_000)
        got = await claimDir($, root, dir)
      }
    }
    if (got === 'got') {
      const token = `${await $.clock.now()}-${Math.floor(Math.random() * 1e9)}`
      // Without its token the lock is still held; its unlock then removes it unchecked.
      const kept = await $.fs.write(`${dir}/owner`, token).then(() => true, () => false)
      return kept ? { claim: 'got', token } : { claim: 'got' }
    }
    if (got === 'error' || (await $.clock.now()) + LOCK_POLL_MS > until) return { claim: got }
    await $.clock.sleep(LOCK_POLL_MS)
  }
}
export async function unlockDir($: EngineInterface, root: string, name: string, lock: Lock): Promise<void> {
  if (lock.claim !== 'got') return
  const dir = lockPath(root, name)
  if (lock.token !== undefined && (await readText($, `${dir}/owner`))?.trim() !== lock.token) return
  await run($, ['rm', '-rf', dir], root, 15_000)
}

// A claim or lock that could not be made is told once per process and repository, not on every merge.
const failOpenTold = new Set<string>()
export async function tellFailOpen($: EngineInterface, r: Pick<AutoRecord, 'root'>, what: string): Promise<void> {
  if (failOpenTold.has(`${r.root}\n${what}`)) return
  failOpenTold.add(`${r.root}\n${what}`)
  await tell($, r, `could not make ${what} under ${LOCKS(r.root)}, so it goes on without it`)
}

export async function readText($: EngineInterface, path: string): Promise<string | undefined> {
  try {
    return await $.fs.read(path)
  } catch {
    return undefined
  }
}

export async function tell($: EngineInterface, r: Pick<AutoRecord, 'root'>, text: string): Promise<void> {
  await tellHere($, r, text)
  await notifySlack($, r, tellLine(r, text))
}

const tellLine = (r: Pick<AutoRecord, 'root'>, text: string) => `auto-claude (${r.root.split('/').pop()}): ${text}`

/** Tells the person in this session and on the desktop only: for what Slack already got in another form (a message with buttons). */
export async function tellHere($: EngineInterface, r: Pick<AutoRecord, 'root'>, text: string): Promise<void> {
  const line = tellLine(r, text)
  $.ui.toast(line.slice(0, 200))
  try {
    await $.ui.notify(line, { title: 'auto-claude' })
  } catch {
    // No notification channel.
  }
}

// Slack (1.23.0): what the run tells also goes to an incoming webhook, so a
// run on another machine (vela's tmux) reaches the person's phone. The URL is
// a secret: it comes from AUTO_CLAUDE_SLACK_WEBHOOK or ~/.claude/auto-claude.json
// {"slackWebhook": "https://hooks.slack.com/..."}, never from the plugin's
// options or the repository, and it is posted through the host ($.http.fetch),
// so it is in no process's argv, no log and no message.
export const SLACK_CONFIG = '.claude/auto-claude.json'
const SLACK_URL = /^https:\/\/\S+$/

export async function slackWebhook($: EngineInterface): Promise<string | undefined> {
  const env = (await $.env.get('AUTO_CLAUDE_SLACK_WEBHOOK').catch(() => undefined))?.trim()
  if (env !== undefined && SLACK_URL.test(env)) return env
  const home = (await $.env.get('HOME').catch(() => undefined))?.replace(/\/$/, '')
  if (home === undefined) return undefined
  const text = await readText($, `${home}/${SLACK_CONFIG}`)
  if (text === undefined) return undefined
  try {
    const url = (JSON.parse(text) as { slackWebhook?: unknown }).slackWebhook
    return typeof url === 'string' && SLACK_URL.test(url.trim()) ? url.trim() : undefined
  } catch {
    return undefined
  }
}

// Repositories whose last Slack post failed: told once (a toast, never tell, which posts again), cleared by a post that works.
const slackFailing = new Set<string>()

/** Posts `text` (and Block Kit `blocks`, when given) to the Slack webhook when one is set; fails open. True when Slack took it. */
export async function notifySlack($: EngineInterface, r: Pick<AutoRecord, 'root'>, text: string, blocks?: readonly unknown[]): Promise<boolean> {
  const url = await slackWebhook($)
  if (url === undefined) return false
  let why: string
  try {
    const res = await $.http.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: text.slice(0, 3000), ...(blocks !== undefined ? { blocks } : {}) }) })
    if (res.ok) {
      slackFailing.delete(r.root)
      return true
    }
    why = `Slack answered ${res.status}`
  } catch (error) {
    why = String(error)
  }
  if (!slackFailing.has(r.root)) {
    slackFailing.add(r.root)
    $.ui.toast(`auto-claude: the Slack webhook failed (${why.split(url).join('***').slice(0, 120)}); reports stay in this session until it works`)
  }
  return false
}

export async function repoRoot($: EngineInterface, cwd: string): Promise<string | undefined> {
  const r = await run($, ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], cwd, 15_000)
  const common = r.stdout.trim()
  return r.exitCode === 0 && common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : undefined
}

export async function ensureLines($: EngineInterface, path: string, lines: readonly string[], header: string): Promise<void> {
  const text = (await readText($, path)) ?? ''
  const have = new Set(text.split('\n').map(l => l.trim()))
  const missing = lines.filter(l => !have.has(l))
  if (missing.length === 0) return
  const head = text === '' || text.endsWith('\n') ? text : `${text}\n`
  await $.fs.write(path, `${head}${header}\n${missing.join('\n')}\n`)
}
