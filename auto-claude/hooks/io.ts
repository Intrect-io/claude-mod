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

// What one run of a milestone's check may take. The engine refuses a `process.run` longer
// than this ("init.timeoutMs is a whole number of ms, 1 to …"), so a check that needs longer
// must become a job of its own, the way the final check already does (1.72.0). One
// real check takes about 540 s alone, so any load pushes it past the abort.
export const CHECK_MS = 600_000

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

// A lock directory, LOCKS/<name>.lock, with its holder's token in it (`owner`), and below it
// the process and the load of this plugin that made it. One older than `staleMin` minutes
// belongs to a process that hung; one whose process or load is gone is free at once (1.87.0).
// Either is moved aside (`mv` is atomic, so of two processes taking it over one does) and
// claimed anew. The holder it was taken from may still finish; its unlock then finds another
// token and leaves the lock alone. `waitMs`: how long a lock held by someone else is waited for.
const LOCK_POLL_MS = 10_000
export type Holder = 'alive' | 'gone' | 'unknown'
let loadId: string | undefined
const PROCESS = 'id=$1; [ -n "$id" ] || id=$PPID; if [ -r "/proc/$id/stat" ]; then began=$(sed "s/.*) //" "/proc/$id/stat" | cut -d " " -f 20); else began=$(LC_ALL=C ps -o lstart= -p "$id" 2> /dev/null); fi; [ -n "$began" ] && printf "%s %s" "$id" "$began"'
// The Claude Code process (or `pid`) with the time it began, as a pid alone is given out again.
// On Linux in clock ticks: `ps` works the date out anew each time and may be a second off.
async function processOf($: EngineInterface, root: string, pid = ''): Promise<string> {
  return (await run($, ['bash', '-c', PROCESS, '_', pid], root, 15_000)).stdout.trim()
}
let ownProcess = ''
export async function thisProcess($: EngineInterface, root: string): Promise<string> {
  if (ownProcess === '') ownProcess = await processOf($, root)
  return ownProcess
}
// Whether the process `held` names (thisProcess of whoever wrote it) no longer runs; false where that cannot be told.
export async function processGone($: EngineInterface, root: string, held: string): Promise<boolean> {
  const pid = /^\d+(?= )/.exec(held)?.[0]
  if (pid === undefined || (await thisProcess($, root)) === '') return false
  return (await processOf($, root, pid)) !== held
}
async function self($: EngineInterface, root: string): Promise<string> {
  loadId ??= `${await $.clock.now()}-${Math.floor(Math.random() * 1e9)}`
  const me = await thisProcess($, root)
  return me === '' ? '' : `${me}\n${loadId}`
}
async function holderOf($: EngineInterface, root: string, dir: string): Promise<Holder> {
  const owner = await readText($, `${dir}/owner`)
  const beingMade = owner === undefined
  if (beingMade) return 'alive'
  const [, held = '', load = ''] = owner.split('\n')
  const me = await self($, root)
  if (!/^\d+ /.test(held) || me === '') return 'unknown'
  if (me.split('\n')[0] === held) return load === loadId ? 'alive' : 'gone'
  return (await processGone($, root, held)) ? 'gone' : 'alive'
}
export const lockPath = (root: string, name: string) => `${LOCKS(root)}/${name}.lock`
export type Lock = { claim: Claim; token?: string }
export async function lockDir($: EngineInterface, root: string, name: string, staleMin: number, waitMs = 0, free: (holder: Holder) => Promise<boolean> = async holder => holder === 'gone'): Promise<Lock> {
  const dir = lockPath(root, name)
  const until = (await $.clock.now()) + waitMs
  const me = await self($, root)
  for (;;) {
    let got = await claimDir($, root, dir)
    if (got === 'held') {
      const old = await run($, ['find', dir, '-maxdepth', '0', '-mmin', `+${staleMin}`], root, 15_000)
      if ((old.exitCode === 0 && old.stdout.trim() !== '') || (await free(await holderOf($, root, dir)))) {
        const aside = `${dir}.stale-${await $.clock.now()}-${Math.floor(Math.random() * 1e9)}`
        if ((await run($, ['mv', dir, aside], root, 15_000)).exitCode === 0) await run($, ['rm', '-rf', aside], root, 15_000)
        got = await claimDir($, root, dir)
      }
    }
    if (got === 'got') {
      const token = `${await $.clock.now()}-${Math.floor(Math.random() * 1e9)}`
      // Without its token the lock is still held; its unlock then removes it unchecked.
      const kept = await $.fs.write(`${dir}/owner`, `${token}\n${me}\n`).then(() => true, () => false)
      return kept ? { claim: 'got', token } : { claim: 'got' }
    }
    if (got === 'error' || (await $.clock.now()) + LOCK_POLL_MS > until) return { claim: got }
    await $.clock.sleep(LOCK_POLL_MS)
  }
}
export async function unlockDir($: EngineInterface, root: string, name: string, lock: Lock): Promise<void> {
  if (lock.claim !== 'got') return
  const dir = lockPath(root, name)
  if (lock.token !== undefined && (await readText($, `${dir}/owner`))?.split('\n')[0]?.trim() !== lock.token) return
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

// What the run tells has a level. `info` is the run's own news (a PR opened, a merge, a deploy, a
// progress line); `attention` is what somebody may have to act on (a line held, a protected PR
// waiting, a run stopped, a wait the model was asked about). Both go to the session, the desktop
// and the event feed; Slack takes only what `slackLevel` lets through (1.24.0).
export type Level = 'info' | 'attention'

export async function tell($: EngineInterface, r: Pick<AutoRecord, 'root'>, text: string, level: Level = 'info'): Promise<void> {
  await tellHere($, r, text)
  await feed($, r, level, text)
  if (slackTakes(await slackLevel($), level)) await notifySlack($, r, tellLine(r, text))
}

const tellLine = (r: Pick<AutoRecord, 'root'>, text: string) => `auto-claude (${r.root.split('/').pop()}): ${text}`

export async function tellUrgent($: EngineInterface, r: Pick<AutoRecord, 'root'>, text: string): Promise<void> {
  await tellHere($, r, text)
  await feed($, r, 'attention', text)
  if ((await slackLevel($)) !== 'off') await notifySlack($, r, tellLine(r, text))
}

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

// The event feed (1.24.0): one JSON line per thing the run tells, in
// ~/.claude/auto-claude/events/<repo path with / as ->.jsonl, so an agent that
// watches the runs (Hermes VEGA's auto-claude intake) reads them over ssh
// instead of a Slack channel. Lines carry a growing integer `id` (a reader
// keeps the last one it handled), the repository, the level and the text. The
// file keeps the last FEED_MAX_LINES lines; a reader that falls further behind
// sees a gap in the ids. Driver-side events (a wait's progress, a held line)
// have no model turn on the screen, so this is the only place a reader finds them.
export const FEED_DIR = '.claude/auto-claude/events'
export const FEED_MAX_LINES = 500
export type FeedLevel = Level | 'decision'
export const feedPath = (home: string, root: string) => `${home}/${FEED_DIR}/${root.replace(/^\/+/, '').replace(/[^A-Za-z0-9._-]+/g, '-')}.jsonl`

let feedChain: Promise<unknown> = Promise.resolve()
const feedDirMade = new Set<string>()

/** Appends one event to the repository's feed; fails open. Serial within this process (one driver per run). */
export function feed($: EngineInterface, r: Pick<AutoRecord, 'root'>, level: FeedLevel, text: string): Promise<void> {
  const job = feedChain.then(async () => {
    try {
      const home = (await $.env.get('HOME').catch(() => undefined))?.replace(/\/$/, '')
      if (home === undefined) return
      const dir = `${home}/${FEED_DIR}`
      if (!feedDirMade.has(dir)) {
        if ((await run($, ['mkdir', '-p', dir], r.root, 10_000)).exitCode !== 0) return
        feedDirMade.add(dir)
      }
      const path = feedPath(home, r.root)
      const lines = ((await readText($, path)) ?? '').split('\n').filter(l => l !== '')
      let last = 0
      try {
        last = Number((JSON.parse(lines.at(-1) ?? '{}') as { id?: unknown }).id) || 0
      } catch {
        // A torn last line: the clock alone orders the next id.
      }
      const at = await $.clock.now()
      lines.push(JSON.stringify({ id: Math.max(last + 1, at), at: new Date(at).toISOString(), repo: r.root, level, text: text.slice(0, 1000) }))
      await $.fs.write(path, `${lines.slice(-FEED_MAX_LINES).join('\n')}\n`)
    } catch {
      // The feed never stops the run.
    }
  })
  feedChain = job
  return job
}

// Slack (1.23.0): what the run tells can also go to an incoming webhook, so a
// run on another machine (vela's tmux) reaches the person's phone. The URL is
// a secret: it comes from AUTO_CLAUDE_SLACK_WEBHOOK or ~/.claude/auto-claude.json
// {"slackWebhook": "https://hooks.slack.com/..."}, never from the plugin's
// options or the repository, and it is posted through the host ($.http.fetch),
// so it is in no process's argv, no log and no message.
//
// How much goes there (1.24.0) is `slackLevel` in the same file, or
// AUTO_CLAUDE_SLACK_LEVEL: `decisions` (the default: only a wait's decision
// buttons; everything else goes to the event feed, where an agent that watches
// the runs reads it and says what matters), `attention` (also what somebody may
// have to act on), `all` (every tell, the 1.23.0 behaviour) or `off` (nothing,
// not even buttons).
export const SLACK_CONFIG = '.claude/auto-claude.json'
const SLACK_URL = /^https:\/\/\S+$/
export type SlackLevel = 'decisions' | 'attention' | 'all' | 'off'
const SLACK_LEVELS: readonly SlackLevel[] = ['decisions', 'attention', 'all', 'off']

async function slackConfig($: EngineInterface): Promise<{ slackWebhook?: unknown; slackLevel?: unknown }> {
  const home = (await $.env.get('HOME').catch(() => undefined))?.replace(/\/$/, '')
  if (home === undefined) return {}
  const text = await readText($, `${home}/${SLACK_CONFIG}`)
  if (text === undefined) return {}
  try {
    const cfg = JSON.parse(text) as unknown
    return cfg !== null && typeof cfg === 'object' ? (cfg as { slackWebhook?: unknown; slackLevel?: unknown }) : {}
  } catch {
    return {}
  }
}

export async function slackWebhook($: EngineInterface): Promise<string | undefined> {
  const env = (await $.env.get('AUTO_CLAUDE_SLACK_WEBHOOK').catch(() => undefined))?.trim()
  if (env !== undefined && SLACK_URL.test(env)) return env
  const url = (await slackConfig($)).slackWebhook
  return typeof url === 'string' && SLACK_URL.test(url.trim()) ? url.trim() : undefined
}

export async function slackLevel($: EngineInterface): Promise<SlackLevel> {
  const env = (await $.env.get('AUTO_CLAUDE_SLACK_LEVEL').catch(() => undefined))?.trim()
  if (SLACK_LEVELS.includes(env as SlackLevel)) return env as SlackLevel
  const level = (await slackConfig($)).slackLevel
  return SLACK_LEVELS.includes(level as SlackLevel) ? (level as SlackLevel) : 'decisions'
}

export const slackTakes = (slack: SlackLevel, level: Level) => slack === 'all' || (slack === 'attention' && level === 'attention')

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
