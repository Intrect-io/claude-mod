// Created: 2026-12-16
// Purpose: The measured-rung score ambition-eval gives a plan (hooks/ambition.ts): a rung under
//   ## Decisions counts only when it names a reading and a command one of the plan's checks runs.
// Dependencies: claude-code/testing
// Test Status: run by `claude plugin test auto-claude`
import { describe, expect, test } from 'claude-code/testing'
import { closingCandidates, decisionItems, hasReading, measuredRungs, saturated } from './ambition'

const FINAL = 'python3 -m unittest discover -s tests -q && python3 tests/diff_vs_wc.py --seed 1 --cases 500'
const QUEUE = '- [ ] wc2 -l counts lines :: check: python3 -m unittest -q tests.test_lines && bash tests/edge.sh\n'
const plan = (decisions: string): string => `# Plan\n\n## Goal\n\nwc2 matches wc.\n\nFinal check: \`${FINAL}\`\n\n## Milestones\n\n1. lines\n\n## Decisions\n\n${decisions}\n`

describe('measured rungs (1.65.0)', () => {
  test('a rung that only says it raised the bar scores 0 (1.65.0)', () => {
    expect(measuredRungs(plan('- Rung 1: -w and -l. Rung 2: raised the bar to full wc compatibility.\n- Deploy none: a script.'), QUEUE)).toEqual([])
  })
  test('a rung quoting its Final check command and a number scores 1 (1.65.0)', () => {
    const rung = '- Rung 3: byte-identical to wc, `python3 tests/diff_vs_wc.py --seed 1 --cases 500` reads 0 differing cases of 500 on main today.'
    expect(measuredRungs(plan(`${rung}\n- Deploy none: a script.`), QUEUE)).toEqual([rung])
  })
  test('a command named in a rung but in no check scores 0 (1.65.0)', () => {
    expect(measuredRungs(plan('- Rung 3: `python3 tests/fuzz.py --cases 900` finds 0 crashes in 900 inputs.'), QUEUE)).toEqual([])
    expect(measuredRungs(plan('- Rung 3: `python3` reads 0 failures of 12 cases.'), QUEUE)).toEqual([])
  })
  test('the rung label and the numbers inside the quoted command are not a reading (1.65.0)', () => {
    expect(hasReading('- Rung 3: proven by `python3 tests/diff_vs_wc.py --seed 1 --cases 500`, released in 1.48.0 on 2026-12-14.')).toBe(false)
    expect(measuredRungs(plan('- Rung 3: proven by `python3 tests/diff_vs_wc.py --seed 1 --cases 500`.'), QUEUE)).toEqual([])
  })
  test('a rung wrapped over several lines is one item, and an all-or-none verdict over named cases is a reading (1.65.0)', () => {
    const wrapped = [
      '- Rung 1: counts words and lines. Rung 2: wc-compatible flags and output. Rung 3: proven byte-identical',
      '  against the system wc: `bash tests/edge.sh` passes on every case of the empty, CRLF and',
      '  no-final-newline corpus. Stopped there: the next rung is not provable by a portable command.',
      '- Deploy none: there is no service.',
    ].join('\n')
    expect(decisionItems(plan(wrapped))).toHaveLength(2)
    expect(measuredRungs(plan(wrapped), QUEUE)).toHaveLength(1)
  })
  test('a digit inside a word (wc2, UTF-8, 64-bit) or an ordinal ((1), milestone 3) is not a reading; a number standing as its own token is (1.65.0)', () => {
    const cached = '- Rung 1: -w/-l only. Rung 2: full wc flag set, stdin, totals, errors. Rung 3: byte-identical to system wc, proven differentially, installed as a command. Stopped: further rungs (locale/-L/--files0-from, other platforms) are feature drift or need another host.'
    expect(hasReading(cached)).toBe(false)
    expect(hasReading('- Rung 2: wc2 handles UTF-8 and 64-bit counts, proven by python3.')).toBe(false)
    expect(measuredRungs(plan(`${cached.replace('proven differentially', 'proven by `bash tests/edge.sh`')}`), QUEUE)).toEqual([])
    expect(hasReading('- Climbed: (1) -w/-l on files -> (2) full wc flag set + stdin + totals -> (3) byte-identical to wc on milestone 3, step 2.')).toBe(false)
    for (const reading of ['0 differing cases of 500', '12/12 pass', '100% of lines', 'under 3 ms per file']) expect(hasReading(`- Rung 2: ${reading}.`)).toBe(true)
  })
  test('a line that is not a rung does not count, whatever it quotes (1.65.0)', () => {
    expect(measuredRungs(plan('- Tests use unittest: `python3 -m unittest -q tests.test_lines` runs 4 cases.'), QUEUE)).toEqual([])
  })
})

describe('a climb that stops by saturation (1.66.0)', () => {
  const RUNG = '- Rung 2: lines end in CRLF - `printf "a\\r\\nb\\r\\n" | python3 wc2.py -l` reads 0 on the default branch, wc reads 2; the rung needs 2.'
  const c1 = '- Candidate (not a rung): an empty file - `python3 wc2.py -w /dev/null` reads 0 on the default branch, as wc does: already survives.'
  const c2 = '- Candidate (not a rung): no final newline - `printf "a b" | python3 wc2.py -w` reads 2 on the default branch, as wc does: already survives.'
  const c3 = '- Candidate (not a rung): a 2 GB file - no command runs it here in ten minutes: `python3 wc2.py -w big.txt` exits 1 with no such file.'
  test('three failed candidates closing the climb, each with its own command and a reading, saturate it (1.66.0)', () => {
    expect(saturated(plan([RUNG, c1, c2, c3, '- Deploy none: a script.'].join('\n')))).toBe(true)
    expect(closingCandidates(plan([RUNG, c1, c2, c3].join('\n')))).toHaveLength(3)
  })
  test('two candidates, three quoting one command, or a candidate with no reading do not (1.66.0)', () => {
    expect(saturated(plan([RUNG, c1, c2].join('\n')))).toBe(false)
    expect(saturated(plan([RUNG, c1, c1.replace('an empty file', 'a file of spaces'), c1.replace('an empty file', 'a file of tabs')].join('\n')))).toBe(false)
    expect(saturated(plan([RUNG, c1, c2, '- Candidate (not a rung): unicode - `python3 wc2.py -w u.txt` already survives.'].join('\n')))).toBe(false)
  })
  test('candidates count only when they close the climb, not before a later rung (1.66.0)', () => {
    expect(saturated(plan([c1, c2, c3, RUNG].join('\n')))).toBe(false)
  })
})
