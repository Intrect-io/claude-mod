// A command that outlives the driver that started it: a process group of its own whose
// pid, output and exits are files, so the next driver finds them.

import type { EngineInterface } from 'claude-code'

import { out, readText, run } from './io'
import type { Run } from './io'

export type JobStep = { name: string; command: string; timeoutMs: number }
// `lost`: it ended without the exit of its last step (killed, or the host went down).
// `taken`: another job has its place.
export type JobEnd = { kind: 'done' } | { kind: 'failed'; step: string; why: string } | { kind: 'lost' } | { kind: 'taken' }

const POLL_MS = 2_000
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`
const num = (s: string | undefined) => (s === undefined || s.trim() === '' ? undefined : Number(s.trim()))

function script(dir: string, cwd: string, steps: readonly JobStep[]): string {
  const files = steps.map(s => `${quote(`${dir}/${s.name}`)}`)
  return [
    `cd ${quote(cwd)} || exit 1`,
    'step() {',
    '  date +%s > "$1.began"',
    '  bash -l "$1.sh" > "$1.out" 2> "$1.err" < /dev/null; local code=$?',
    '  echo "$code" > "$1.tmp" && mv -f "$1.tmp" "$1.exit"',
    '  return "$code"',
    '}',
    files.map(f => `step ${f}`).join(' && '),
    '',
  ].join('\n')
}

// Starts the steps, one after another, each only when the one before exited 0.
export async function startJob($: EngineInterface, root: string, dir: string, id: string, cwd: string, steps: readonly JobStep[]): Promise<{ pid: number } | { err: string }> {
  await jobStop($, root, dir)
  const made = await run($, ['bash', '-c', 'rm -rf -- "$1" && mkdir -p -- "$1"', '_', dir], root)
  if (made.exitCode !== 0) return { err: out(made) }
  for (const s of steps) await $.fs.write(`${dir}/${s.name}.sh`, `${s.command}\n`)
  await $.fs.write(`${dir}/job.sh`, script(dir, cwd, steps))
  await $.fs.write(`${dir}/id`, `${id}\n`)
  // set -m: a process group of its own, which is what is asked about and stopped later.
  const started = await run($, ['bash', '-c', 'set -m; nohup bash "$1/job.sh" > /dev/null 2>&1 < /dev/null & echo "$!" > "$1/pid"; cat "$1/pid"', '_', dir], root)
  const pid = num(started.stdout)
  return started.exitCode === 0 && pid !== undefined && Number.isInteger(pid) && pid > 1 ? { pid } : { err: out(started) || 'it gave no pid' }
}

export async function jobId($: EngineInterface, dir: string): Promise<string | undefined> {
  return (await readText($, `${dir}/id`))?.trim()
}

// Anything of the job's process group is alive. A pid another process has by now (after a
// reboot) does not count; a group whose first process is gone does.
const ALIVE = 'pid=$(cat "$1/pid" 2> /dev/null) && [ "$pid" -gt 1 ] && kill -0 -- "-$pid" 2> /dev/null || exit 1; had=$(ps -p "$pid" -o command= 2> /dev/null); case $had in ""|*"$1/job.sh"*) exit 0 ;; *) exit 1 ;; esac'
export async function jobAlive($: EngineInterface, root: string, dir: string): Promise<boolean> {
  return (await run($, ['bash', '-c', ALIVE, '_', dir], root, 15_000)).exitCode === 0
}

async function jobStop($: EngineInterface, root: string, dir: string): Promise<void> {
  if (!(await jobAlive($, root, dir))) return
  await run($, ['bash', '-c', 'pid=$(cat "$1/pid"); kill -TERM -- "-$pid" 2> /dev/null; sleep 2; kill -KILL -- "-$pid" 2> /dev/null; true', '_', dir], root, 30_000)
}

async function printed($: EngineInterface, dir: string, step: string, exitCode: number): Promise<Run> {
  return { exitCode, stdout: (await readText($, `${dir}/${step}.out`)) ?? '', stderr: (await readText($, `${dir}/${step}.err`)) ?? '' }
}

// Waits for the job, whoever started it. Each step has its own limit, counted from its start.
export async function awaitJob($: EngineInterface, root: string, dir: string, id: string, steps: readonly JobStep[]): Promise<JobEnd> {
  const exitOf = async (s: JobStep) => num(await readText($, `${dir}/${s.name}.exit`))
  for (;;) {
    // Asked before the exits are read, so a job that ends in between is not taken for lost.
    let alive: boolean | undefined
    for (;;) {
      if ((await jobId($, dir)) !== id) return { kind: 'taken' }
      let open: JobStep | undefined
      for (const s of steps) {
        const code = await exitOf(s)
        if (code === undefined) {
          open = s
          break
        }
        if (code !== 0) return { kind: 'failed', step: s.name, why: `exited ${code}: ${out(await printed($, dir, s.name, code))}` }
      }
      if (open === undefined) return { kind: 'done' }
      if (alive === undefined) {
        alive = await jobAlive($, root, dir)
        if (!alive) continue
      }
      if (!alive) return { kind: 'lost' }
      const began = num(await readText($, `${dir}/${open.name}.began`))
      if (began !== undefined && (await $.clock.now()) - began * 1000 > open.timeoutMs) {
        await jobStop($, root, dir)
        return { kind: 'failed', step: open.name, why: `did not finish in ${Math.round(open.timeoutMs / 60_000)} min and was stopped: ${out(await printed($, dir, open.name, -1))}` }
      }
      break
    }
    await $.clock.sleep(POLL_MS)
  }
}
