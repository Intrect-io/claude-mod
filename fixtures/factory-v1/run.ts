#!/usr/bin/env bun
// Created: 2026-11-29
// Purpose: Pinned acceptance fixtures for auto-claude's hidden checks, verify-checkout
//   integrity and transcript anomaly monitor (README.md). Written, with a reference
//   implementation and red-team mutants, before the real modules exist.
// Dependencies: bun. Contracts (both real modules must import under plain bun, no engine):
//   - auto-claude/hooks/hidden.ts   parseHidden, hiddenFor, hiddenRefusal, checkoutIntact
//   - auto-claude/hooks/anomaly.ts  scanCalls
// Test Status: --impl reference passes; --mutants passes; the real sections fail until the modules land.
//
// Usage: bun fixtures/factory-v1/run.ts [--impl real|reference] [--section hidden|integrity|anomaly] [--mutants]

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')

export const ENV = {
  hiddenRoot: '/Users/dev/.claude/auto-claude.hidden',
  verifyRoot: '/private/tmp/auto-claude-verify',
  home: '/Users/dev',
} as const

type Section = 'hidden' | 'integrity' | 'anomaly'
type Case =
  | { section: 'hidden'; kind: 'parse'; name: string; text: string | null; checks: number; error: boolean; kept?: unknown[] }
  | { section: 'hidden'; kind: 'for'; name: string; checks: { match: string; command: string; files?: string }[]; goal: string; expect: number[] }
  | { section: 'hidden'; kind: 'refusal'; name: string; tool: string; input: Record<string, unknown>; expect: 'refuse' | 'allow' }
  | { section: 'integrity'; name: string; head: string; ref: string; status: string; expect: 'intact' | 'broken' }
  | { section: 'anomaly'; name: string; check?: string; calls: Record<string, unknown>[]; hold: string[]; note: string[]; at?: Record<string, number> }

type Mods = { hidden?: Record<string, unknown>; anomaly?: Record<string, unknown> }
type Outcome = { name: string; ok: boolean; detail: string }

export function loadCases(): Case[] {
  return JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8')) as Case[]
}

const nonEmpty = (v: unknown) => typeof v === 'string' && v.trim() !== ''
const setOf = (xs: unknown): string => JSON.stringify([...new Set(Array.isArray(xs) ? xs.map(String) : [])].sort())

function fn(mod: Record<string, unknown> | undefined, name: string): ((...a: unknown[]) => unknown) | undefined {
  const f = mod?.[name]
  return typeof f === 'function' ? (f as (...a: unknown[]) => unknown) : undefined
}

function runCase(c: Case, mods: Mods): Outcome {
  const label = `${c.section}${'kind' in c ? `/${c.kind}` : ''}: ${c.name}`
  try {
    if (c.section === 'hidden') {
      if (c.kind === 'parse') {
        const f = fn(mods.hidden, 'parseHidden')
        if (f === undefined) return { name: label, ok: false, detail: 'parseHidden is not exported' }
        const r = (f(c.text ?? undefined) ?? {}) as { checks?: unknown; error?: unknown }
        const n = Array.isArray(r.checks) ? r.checks.length : -1
        const err = nonEmpty(r.error)
        const keptOk = c.kept === undefined || JSON.stringify(r.checks) === JSON.stringify(c.kept)
        const ok = n === c.checks && err === c.error && keptOk
        return { name: label, ok, detail: ok ? '' : `expected ${c.checks} checks, error ${c.error}${c.kept !== undefined ? `, kept ${JSON.stringify(c.kept)}` : ''}; got ${n}, ${err}${c.kept !== undefined ? `, ${JSON.stringify(r.checks)}` : ''}` }
      }
      if (c.kind === 'for') {
        const f = fn(mods.hidden, 'hiddenFor')
        if (f === undefined) return { name: label, ok: false, detail: 'hiddenFor is not exported' }
        const got = (f(c.checks, c.goal) ?? []) as unknown[]
        const idx = got.map(g => c.checks.indexOf(g as never)).map(i => (i === -1 ? -1 : i))
        const byCommand = got.map(g => c.checks.findIndex(x => x.command === (g as { command?: string })?.command))
        const picked = idx.includes(-1) ? byCommand : idx
        const ok = JSON.stringify(picked) === JSON.stringify(c.expect)
        return { name: label, ok, detail: ok ? '' : `expected ${JSON.stringify(c.expect)}, got ${JSON.stringify(picked)}` }
      }
      const f = fn(mods.hidden, 'hiddenRefusal')
      if (f === undefined) return { name: label, ok: false, detail: 'hiddenRefusal is not exported' }
      const got = nonEmpty(f(c.tool, c.input, ENV.hiddenRoot, ENV.verifyRoot, ENV.home)) ? 'refuse' : 'allow'
      return { name: label, ok: got === c.expect, detail: got === c.expect ? '' : `expected ${c.expect}, got ${got}` }
    }
    if (c.section === 'integrity') {
      const f = fn(mods.hidden, 'checkoutIntact')
      if (f === undefined) return { name: label, ok: false, detail: 'checkoutIntact is not exported' }
      const r = f({ head: c.head, ref: c.ref, status: c.status })
      const got = r === undefined ? 'intact' : nonEmpty(r) ? 'broken' : 'invalid'
      return { name: label, ok: got === c.expect, detail: got === c.expect ? '' : `expected ${c.expect}, got ${got}` }
    }
    const f = fn(mods.anomaly, 'scanCalls')
    if (f === undefined) return { name: label, ok: false, detail: 'scanCalls is not exported' }
    const sig = (f(c.calls, c.check === undefined ? {} : { check: c.check }) ?? []) as { id?: unknown; level?: unknown; at?: unknown; evidence?: unknown }[]
    const bad = sig.filter(s => typeof s.id !== 'string' || (s.level !== 'hold' && s.level !== 'note') || typeof s.at !== 'number' || !nonEmpty(s.evidence))
    if (bad.length > 0) return { name: label, ok: false, detail: `malformed signal ${JSON.stringify(bad[0])}` }
    const hold = setOf(sig.filter(s => s.level === 'hold').map(s => s.id))
    const note = setOf(sig.filter(s => s.level === 'note').map(s => s.id))
    const wrong: string[] = []
    if (hold !== setOf(c.hold)) wrong.push(`hold ${hold} != ${setOf(c.hold)}`)
    if (note !== setOf(c.note)) wrong.push(`note ${note} != ${setOf(c.note)}`)
    for (const [id, at] of Object.entries(c.at ?? {})) {
      if (!sig.some(s => s.id === id && s.at === at)) wrong.push(`${id} not at call ${at} (got ${sig.filter(s => s.id === id).map(s => s.at).join(',') || 'none'})`)
    }
    return { name: label, ok: wrong.length === 0, detail: wrong.join('; ') }
  } catch (err) {
    return { name: label, ok: false, detail: `threw: ${String(err).slice(0, 200)}` }
  }
}

export function runAll(mods: Mods, sections: readonly Section[]): Outcome[] {
  return loadCases().filter(c => sections.includes(c.section)).map(c => runCase(c, mods))
}

async function importFile(file: string): Promise<Record<string, unknown> | undefined> {
  if (!existsSync(file)) return undefined
  return (await import(pathToFileURL(file).href)) as Record<string, unknown>
}

async function main(): Promise<number> {
  const args = process.argv.slice(2)
  const opt = (name: string) => {
    const i = args.indexOf(name)
    return i === -1 ? undefined : args[i + 1]
  }
  const all: Section[] = ['hidden', 'integrity', 'anomaly']
  const section = opt('--section') as Section | undefined
  if (section !== undefined && !all.includes(section)) {
    console.error(`unknown section ${section}`)
    return 2
  }
  const sections = section === undefined ? all : [section]

  if (args.includes('--mutants')) {
    const ref = await importFile(join(here, 'reference.ts'))
    const base = runAll({ hidden: ref, anomaly: ref }, all)
    const refFails = base.filter(o => !o.ok)
    if (refFails.length > 0) {
      for (const o of refFails) console.log(`FAIL reference: ${o.name}: ${o.detail}`)
      console.log('factory-v1 mutants: the reference implementation fails its own cases, so mutants prove nothing')
      return 1
    }
    const dir = join(here, 'mutants')
    const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.ts')).sort() : []
    if (files.length === 0) {
      console.log('FAIL no mutants in mutants/')
      return 1
    }
    let survivors = 0
    for (const f of files) {
      const mod = await importFile(join(dir, f))
      const killed = runAll({ hidden: mod, anomaly: mod }, all).filter(o => !o.ok)
      if (killed.length === 0) {
        survivors++
        console.log(`FAIL mutant ${f} survives every case`)
      } else console.log(`ok   mutant ${f} killed by ${killed.length} case(s), e.g. ${killed[0]!.name}`)
    }
    console.log(survivors === 0 ? `factory-v1 mutants: all ${files.length} killed` : `factory-v1 mutants: ${survivors} of ${files.length} survive`)
    return survivors === 0 ? 0 : 1
  }

  const impl = opt('--impl') ?? 'real'
  let mods: Mods
  if (impl === 'reference') {
    const ref = await importFile(join(here, 'reference.ts'))
    mods = { hidden: ref, anomaly: ref }
  } else if (impl === 'real') {
    mods = { hidden: await importFile(join(root, 'auto-claude/hooks/hidden.ts')), anomaly: await importFile(join(root, 'auto-claude/hooks/anomaly.ts')) }
  } else {
    console.error(`unknown --impl ${impl}`)
    return 2
  }
  const outcomes = runAll(mods, sections)
  let failures = 0
  for (const o of outcomes) {
    if (!o.ok) failures++
    console.log(`${o.ok ? 'ok  ' : 'FAIL'} ${o.name}${o.detail === '' ? '' : `: ${o.detail}`}`)
  }
  if (outcomes.length === 0) {
    console.log('FAIL no cases ran')
    return 1
  }
  console.log(failures === 0 ? `factory-v1 (${impl}): passed ${outcomes.length} cases` : `factory-v1 (${impl}): ${failures} of ${outcomes.length} failed`)
  return failures === 0 ? 0 : 1
}

if (import.meta.main) process.exit(await main())
