// Created: 2026-12-17
// Purpose: Round 2 planning probe 3. Measures, in a real interactive session, whether a job
//   started in the background by one short $.process.run (a) can be stopped whole by its process
//   group, (b) lives through /reload-plugins and (c) runs past ten minutes to its exit file,
//   read by later short calls.
// Dependencies: claude (the engine's claude-code module).
// Test Status: run by hand; events.log beside the plugin is its record.
import type { EngineInterface, Register } from 'claude-code'

const P = '/tmp/run3-plan/r2/probe'
const LOG = `${P}/events.log`
const STATE = `${P}/state.json`
const START = 'set -m; nohup bash "$1" > /dev/null 2>&1 & echo $!'

let chain: Promise<void> = Promise.resolve()
function log($: EngineInterface, entry: Record<string, unknown>): Promise<void> {
  chain = chain.then(async () => {
    const prev = (await $.fs.read(LOG).catch(() => '')) as string
    await $.fs.write(LOG, `${prev}${JSON.stringify({ t: Date.now(), ...entry })}\n`)
  })
  return chain
}

async function sh($: EngineInterface, script: string, ...args: string[]): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  try {
    const r = await $.process.run(['bash', '-c', script, '_', ...args], { cwd: P, timeoutMs: 20_000 })
    return { exitCode: r.exitCode, stdout: r.stdout.trim(), stderr: r.stderr.trim().slice(0, 200) }
  } catch (err) {
    return { exitCode: -1, stdout: '', stderr: String(err).slice(0, 200) }
  }
}

async function job($: EngineInterface, name: string, check: string): Promise<number> {
  const dir = `${P}/${name}`
  await sh($, 'mkdir -p "$1"', dir)
  await $.fs.write(`${dir}/check.sh`, `${check}\n`)
  await $.fs.write(`${dir}/job.sh`, `bash -l '${dir}/check.sh' > '${dir}/out' 2>&1\necho $? > '${dir}/exit'\n`)
  const t0 = Date.now()
  const started = await sh($, START, `${dir}/job.sh`)
  await log($, { ev: `${name}-started`, ms: Date.now() - t0, ...started })
  return Number.parseInt(started.stdout, 10)
}

type State = { long: number; at: number; reloaded: boolean }
const state = async ($: EngineInterface): Promise<State | undefined> => {
  const text = await $.fs.read(STATE).catch(() => undefined)
  return typeof text === 'string' ? (JSON.parse(text) as State) : undefined
}

function watchLong($: EngineInterface, s: State): void {
  const timer = $.clock.every(20_000, () => {
    void (async () => {
      const code = await $.fs.read(`${P}/long/exit`).catch(() => undefined)
      if (typeof code !== 'string') return
      timer.cancel()
      const outText = await $.fs.read(`${P}/long/out`).catch(() => '')
      await log($, { ev: 'long-ended', afterMs: Date.now() - s.at, exit: code.trim(), out: String(outText).trim().slice(0, 100) })
      await log($, { ev: 'end' })
    })()
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    void (async () => {
      const had = await state($)
      if (had !== undefined) {
        const alive = await sh($, 'kill -0 "$1" 2> /dev/null && echo alive || echo gone', String(had.long))
        await log($, { ev: 'session.start-again', reloaded: had.reloaded, long: alive.stdout, afterMs: Date.now() - had.at })
        watchLong($, had)
        return
      }
      await log($, { ev: 'session.start' })
      const k = await job($, 'kill', 'sleep 1000 &\nsleep 1000\nwait')
      await sh($, 'sleep 3')
      const before = await sh($, 'pgrep -g "$1" | wc -l', String(k))
      const killed = await sh($, 'kill -TERM -- "-$1" 2> /dev/null; sleep 1; kill -KILL -- "-$1" 2> /dev/null; sleep 1; pgrep -g "$1" | wc -l', String(k))
      await log($, { ev: 'group-kill', pid: k, before: before.stdout, after: killed.stdout, stderr: killed.stderr })
      const long = await job($, 'long', 'sleep 640\necho long-done')
      await $.fs.write(STATE, JSON.stringify({ long, at: Date.now(), reloaded: false }))
    })()
    return r
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    let had = await state($)
    for (let i = 0; i < 20 && had === undefined; i++) {
      await sh($, 'sleep 2')
      had = await state($)
    }
    if (had === undefined || had.reloaded || (e as { agentId?: string }).agentId !== undefined) return r
    await $.fs.write(STATE, JSON.stringify({ ...had, reloaded: true }))
    try {
      const res = await $.command.run({ command: 'reload-plugins' })
      await log($, { ev: 'reload', out: JSON.stringify(res).slice(0, 200) })
    } catch (err) {
      await log($, { ev: 'reload-error', err: String(err).slice(0, 200) })
    }
    return r
  })
}
