// Created: 2026-12-15
// Purpose: The throwaway plugin of the 1.60.0 reload probe (run-interactive.sh beside it builds
//   it in /tmp/g129probe). At its first turn.complete it bumps an atom, arms a 15 s timer,
//   rewrites its own VERSION from A to B and calls $.command.run({ command: 'reload-plugins' }).
// Dependencies: claude (the engine's claude-code module).
// Test Status: run by hand for 1.60.0; eval/reload-probe.json is its record.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

const VERSION = 'A'
const LOG = '/tmp/g129probe/events.log'
const SELF = '/tmp/g129probe/mod/hooks/register.ts'
const counter = atom({ plugin: 'g129-reload-probe', key: 'count' } as const, 0)

async function log($: EngineInterface, entry: Record<string, unknown>): Promise<void> {
  const prev = (await $.fs.read(LOG).catch(() => '')) as string
  await $.fs.write(LOG, prev + JSON.stringify({ t: Date.now(), version: VERSION, ...entry }) + '\n')
}

let done = false
export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await log($, { ev: 'session.start', count: await read($, counter), root: $.plugin.root })
    $.clock.after(1000, () => void log($, { ev: 'timer-1s' }))
    return r
  })
  on('turn.start', async ($, e, next) => {
    await log($, { ev: 'turn.start', text: String(e.text).slice(0, 40), count: await read($, counter) })
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (VERSION !== 'A' || done || (e as { agentId?: string }).agentId !== undefined) return r
    done = true
    await update($, counter, n => (n as number) + 1)
    $.clock.after(15000, () => void log($, { ev: 'old-timer-15s-fired' }))
    const src = (await $.fs.read(SELF)) as string
    await $.fs.write(SELF, src.replace("const VERSION = 'A'", "const VERSION = 'B'"))
    try {
      const out = await $.command.run({ command: 'reload-plugins' })
      await log($, { ev: 'command.run', out: JSON.stringify(out).slice(0, 400) })
    } catch (err) {
      await log($, { ev: 'command.run-error', err: String(err).slice(0, 400) })
    }
    $.clock.after(200, () => void $.prompt.submit({ text: 'Reply with the word two.' }).catch(err => log($, { ev: 'submit-error', err: String(err) })))
    return r
  })
}
