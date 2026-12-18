// Created: 2026-12-17
// Purpose: Round 2 planning probe. Measures, in a real session, (a) whether a job started in the
//   background by $.process.run lives on after the call returns, (b) what a timeoutMs above ten
//   minutes does to a short command and (c) to a command that runs 640 s.
// Dependencies: claude (the engine's claude-code module).
// Test Status: run by hand; events.log beside the plugin is its record.
import type { EngineInterface, Register } from 'claude-code'

const P = '/tmp/run3-plan/r2/probe'
const LOG = `${P}/events.log`

let chain: Promise<void> = Promise.resolve()
function log($: EngineInterface, entry: Record<string, unknown>): Promise<void> {
  chain = chain.then(async () => {
    const prev = (await $.fs.read(LOG).catch(() => '')) as string
    await $.fs.write(LOG, `${prev}${JSON.stringify({ t: Date.now(), ...entry })}\n`)
  })
  return chain
}

async function timed($: EngineInterface, name: string, argv: string[], timeoutMs: number): Promise<void> {
  const t0 = Date.now()
  try {
    const r = await $.process.run(argv, { cwd: P, timeoutMs })
    await log($, { ev: name, ms: Date.now() - t0, exitCode: r.exitCode, stdout: r.stdout.slice(0, 200), stderr: r.stderr.slice(0, 200) })
  } catch (err) {
    await log($, { ev: `${name}-error`, ms: Date.now() - t0, err: String(err).slice(0, 300) })
  }
}

let started = false
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    if (started) return r
    started = true
    void (async () => {
      await log($, { ev: 'session.start' })
      await timed($, 'detach', ['bash', '-c', `nohup bash -c 'sleep 20; date > ${P}/detached-done' > /dev/null 2>&1 & echo launched $!`], 10_000)
      await timed($, 'over-cap-short', ['bash', '-c', 'echo quick'], 660_000)
      $.clock.after(45_000, () => {
        void (async () => log($, { ev: 'detached-done-exists', exists: await $.fs.exists(`${P}/detached-done`) }))()
      })
      await timed($, 'over-cap-long', ['bash', '-c', 'sleep 640; echo long-done'], 900_000)
      await log($, { ev: 'end' })
    })()
    return r
  })
}
