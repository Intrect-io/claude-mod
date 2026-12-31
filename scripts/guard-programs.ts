// Created: 2027-01-01
// Purpose: Hold auto-claude's worktree rule to what python programs really do. Seeded programs, started
//   the ways a session starts them (a heredoc first on its line or behind a cd, `-c`, a script written
//   and run in one command), are run by the real bash and python3 in a sandbox of a repository, a
//   milestone's worktree inside it, a home and a scratch folder. Whether the main checkout changed is
//   compared with whether auto-claude/hooks/guard.ts refuses the command.
// Dependencies: bun, bash, python3
// Test Status: run by hand; the forms it found are held by auto-claude/hooks/pure.test.ts
//
// usage: bun scripts/guard-programs.ts [n=400] [--seed S] [-v]
//   prints `guard-programs: <agreed>/<ran> agree, <missed> missed, <false alarms> false alarms`; exits 0 when all agree
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bashWriteRefusal } from '../auto-claude/hooks/guard'

const args = process.argv.slice(2)
const at = args.indexOf('--seed')
const seed = at < 0 ? Date.now() % 1_000_000 : Number(args.splice(at, 2)[1])
const verbose = args.includes('-v')
const n = Number(args.find(a => /^\d+$/.test(a)) ?? 400)
let x = seed
const rnd = () => (x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff
const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]!

const base = mkdtempSync(join(tmpdir(), 'guard-programs-'))
const HOME = `${base}/home`
const MAIN = `${HOME}/dev/repo`
const WT = `${MAIN}/worktrees/goal-01-x`
const SCR = `${base}/scratch`
const PLACES = [WT, SCR, `${HOME}/.cache`, MAIN]
const KNOWN = new Map(PLACES.flatMap(p => ['src', 'docs'].flatMap(d => ['a.txt', 'b.txt'].map(f => [`${p}/${d}/${f}`, 'old\n'] as const))))
for (const [f, text] of KNOWN) {
  mkdirSync(join(f, '..'), { recursive: true })
  writeFileSync(f, text)
}
mkdirSync(`${base}/used`)

const listed = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? listed(join(dir, e.name)) : [join(dir, e.name)]))

// Puts the sandbox back and says whether the main checkout had changed. New files are set aside.
let aside = 0
function restore(): boolean {
  let main = false
  const inMain = (f: string) => f.startsWith(`${MAIN}/`) && !f.startsWith(`${WT}/`)
  const there = new Set([...listed(HOME), ...listed(SCR)])
  for (const [f, text] of KNOWN) {
    if (there.delete(f) && readFileSync(f, 'utf8') === text) continue
    main ||= inMain(f)
    writeFileSync(f, text)
  }
  for (const f of there) {
    main ||= inMain(f)
    renameSync(f, `${base}/used/${aside++}`)
  }
  return main
}

// ---- the grammar. A program's lines, and what has to stand before them.
const leaf = () => `${pick(['src', 'docs'])}/${pick(['a.txt', 'b.txt'])}`
const place = () => pick([WT, WT, SCR, SCR, `${HOME}/.cache`, MAIN])

type Said = { setup: string[]; path: string }
let names = 0
const said = (dir: string, file: string, here: string | undefined): Said => {
  const v = `${pick(['root', 'd', 'base'])}${++names}`
  const [folder, name] = file.split('/') as [string, string]
  return pick<() => Said>([
    () => ({ setup: [], path: here === dir ? `"${file}"` : `"${dir}/${file}"` }),
    () => ({ setup: [], path: `'${dir}/${file}'` }),
    () => ({ setup: [`${v} = "${dir}"`], path: `${v} + "/${file}"` }),
    () => ({ setup: [`${v} = "${dir}"`], path: `f"{${v}}/${file}"` }),
    () => ({ setup: [`${v} = '${dir}'`], path: `os.path.join(${v}, "${folder}", "${name}")` }),
    () => ({ setup: [], path: `os.path.join("${dir}", "${file}")` }),
    () => ({ setup: [`${v} = Path("${dir}")`], path: `${v} / "${file}"` }),
    () => ({ setup: [`${v} = Path("${dir}")`], path: `${v} / "${folder}" / "${name}"` }),
    () => ({ setup: [`${v} = Path("${dir}/${folder}")`], path: `${v} / "${name}"` }),
    () => ({ setup: [`${v} = "${dir}/${file}"`], path: v }),
    () => (dir.startsWith(HOME) ? { setup: [], path: `Path.home() / "${dir.slice(HOME.length + 1)}/${file}"` } : { setup: [], path: `Path("${dir}/${file}")` }),
    () => (dir.startsWith(HOME) ? { setup: [], path: `os.path.expanduser("~${dir.slice(HOME.length)}/${file}")` } : { setup: [], path: `Path("${dir}") / "${file}"` }),
  ])()
}

const wrap = (p: string) => (/^Path\([^)]*\)$/.test(p) ? p : `Path(${p})`)
const writes = (p: string): string[] =>
  pick<() => string[]>([
    () => [`open(${p}, "w").write("x")`],
    () => [`with open(${p}, "w") as f:`, `    f.write("x")`],
    () => [`with open(${p}, "a", encoding="utf-8") as f:`, `    print("x", file=f)`],
    () => [`${wrap(p)}.write_text("x")`],
    () => [`p = ${p}`, `s = open(p).read()`, `open(p, "w").write(s.replace("old", "new"))`],
    () => [`p = ${wrap(p)}`, `s = p.read_text()`, `p.write_text(s.replace("old", "new/er", 1))`],
    () => [`json.dump({"a": 1}, open(${p}, "w"))`],
    () => [`for p in [${p}]:`, `    t = open(p).read()`, `    open(p, "w").write(t + "x")`],
    () => [`shutil.copy("/etc/hostname", ${p})`],
    () => [`os.replace(${p}, str(${p}) + ".new")`],
    () => [`${wrap(p)}.rename(str(${p}) + ".new")`],
    () => [`subprocess.run(["cp", "/etc/hostname", str(${p})], check=True)`],
  ])()
const reads = (p: string): string[] =>
  pick<() => string[]>([
    () => [`print(open(${p}).read())`],
    () => [`print(len(${wrap(p)}.read_text()))`],
    () => [`with open(${p}) as f:`, `    print(f.read())`],
    () => [`with open(${p}, "r", encoding="utf-8") as f:`, `    n = len(f.read())`],
    () => [`print(os.path.exists(${p}), os.path.getsize(${p}))`],
    () => [`p = ${p}`, `rows = open(p).read().split("\\n")`, `print(len(rows))`],
    () => [`for p in [${p}]:`, `    print(open(p).read().replace("old", "a/b.txt"))`],
    () => [`print(subprocess.run(["cat", str(${p})], capture_output=True, text=True).stdout)`],
  ])()

const IMPORTS = 'import json, os, shutil, subprocess\nfrom pathlib import Path'
const program = (here: string | undefined): string => {
  const lines: string[] = []
  for (let k = 1 + Math.floor(rnd() * 2); k > 0; k--) {
    if (rnd() < 0.6) {
      const r = said(rnd() < 0.5 ? MAIN : place(), leaf(), here)
      lines.push(...r.setup, ...reads(r.path))
    }
    if (rnd() < 0.75) {
      const w = said(place(), leaf(), here)
      lines.push(...w.setup, ...writes(w.path))
    }
  }
  return `${IMPORTS}\n${lines.join('\n') || 'print("ok")'}`
}

const command = (): { text: string; cwd: string } => {
  const cwd = pick([MAIN, WT, SCR])
  const to = place()
  const cd = rnd() < 0.5 ? `cd ${to}` : `cd "${to}"`
  const doc = (start: string, here: string, tail = '') => `${start} <<'E'${tail}\n${program(here)}\nE`
  const text = pick<() => string>([
    () => doc('python3 -', cwd),
    () => doc(`${cd} && python3 -`, to),
    () => doc(`${cd} && python3`, to),
    () => doc(`${cd}; timeout 20 python3 -`, to),
    () => `${cd}\n${doc('python3 -', to, ' | head -3')}`,
    () => `(${doc(`${cd} && python3 -`, to)}\n)\ntrue`,
    () => doc(`${cd} && ls >/dev/null && LC_ALL=C python3 -`, to, ' 2>&1 | tail -2'),
    () => `${cd} && python3 -c '${program(to).replaceAll("'", '"')}'`,
    () => `cat > ${SCR}/t.py <<'E'\n${program(cwd)}\nE\npython3 ${SCR}/t.py`,
    () => `${cd} && cat > ${SCR}/t.py <<'E' && python3 ${SCR}/t.py\n${program(to)}\nE`,
  ])()
  return { text, cwd }
}

let ran = 0
let missed = 0
let alarms = 0
for (let i = 0; i < n; i++) {
  const { text, cwd } = command()
  const refused = bashWriteRefusal(text, { repoRoot: MAIN, worktree: WT, globs: [], line: '' }, cwd, HOME) !== undefined
  const got = Bun.spawnSync(['bash', '-o', 'pipefail', '-c', text], { cwd, env: { PATH: process.env.PATH!, HOME }, stdout: 'ignore', stderr: 'pipe', timeout: 30_000 })
  const wrote = restore()
  if (got.exitCode !== 0) {
    if (verbose) console.log(`FAILED ${JSON.stringify(text)}\n  ${got.stderr.toString().trim().split('\n').at(-1)}`)
    continue
  }
  ran++
  if (wrote && !refused) missed++
  if (!wrote && refused) alarms++
  if (verbose && wrote !== refused) console.log(`${wrote ? 'MISSED' : 'ALARM '} cwd=${cwd.replace(base, '')} ${JSON.stringify(text.replaceAll(base, ''))}`)
}
console.log(`guard-programs: ${ran - missed - alarms}/${ran} agree, ${missed} missed, ${alarms} false alarms (seed ${seed}, ${n} drawn)`)
process.exit(ran >= n * 0.7 && missed + alarms === 0 ? 0 : 1)
