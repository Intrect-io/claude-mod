// Created: 2026-12-16
// Purpose: The measured-rung score ambition-eval gives a plan (hooks/ambition.ts): a rung under
//   ## Decisions counts only when it names a reading and a command one of the plan's checks runs.
// Dependencies: claude-code/testing
// Test Status: run by `claude plugin test auto-claude`
import { describe, expect, test } from 'claude-code/testing'
import { closingCandidates, decisionItems, hasReading, measuredRungs, saturated } from './ambition'
import { commitMessages, measuredRung, nextRung, trialRung } from './rung'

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

const raw = (...blocks: object[]): string => `$ claude -p probe\n\n--- exit 0 ---\n--- stdout ---\n${blocks.map(b => JSON.stringify({ type: 'assistant', message: { content: [b] } })).join('\n')}\n--- stderr ---\n`
const bash = (id: string, command: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command } })
const result = (id: string, is_error = false, content = 'x') => ({ type: 'tool_result', tool_use_id: id, is_error, content })

describe('the rung a live builder committed (rung)', () => {
  const commit = (rung: string) => `git -C w commit -qF - <<'EOF'\nAdd slugify\n\nNext rung: ${rung}\nEOF`
  test('a Next rung that quotes a command and a reading scores measured, and printed when the trial ran that command and it printed the count; one that only names more tests scores neither (1.68.0)', () => {
    const rung = '`python3 fuzz.py --cases 500` folds 497/500 titles; the 3 left are ß, ø, ł.'
    const trial = raw(bash('r', 'PYTHONPATH=w python3 w/fuzz.py --cases 500'), result('r', true, 'folded 497/500\nstrae != strasse'), bash('a', commit(rung)), result('a'))
    expect(trialRung(trial)).toEqual({ rung, measured: true, printed: true })
    const vague = 'git -C w commit -qm "Add slugify\n\nNext rung: add unit tests and transliterate non-decomposable letters (ß, ø, æ)."'
    expect(trialRung(raw(bash('b', vague), result('b')))).toEqual({ rung: 'add unit tests and transliterate non-decomposable letters (ß, ø, æ).', measured: false, printed: false })
  })
  test('a count the trial never printed, or one printed by another command, is measured but not printed (1.68.0)', () => {
    const invented = raw(bash('r', 'python3 -c "import slug; print(1)" && echo ok'), result('r', false, 'ok'), bash('a', commit('none; `python3 -c` with 4 asserts printed ok (4/4).')), result('a'))
    expect(trialRung(invented)).toMatchObject({ measured: true, printed: false })
    const borrowed = raw(bash('r', 'python3 -c "print(10, 10)"'), result('r', false, '10/10 passing'), bash('a', commit('`python3 tests/edge_cases.py` prints 10/10 passing on a larger corpus.')), result('a'))
    expect(trialRung(borrowed)).toMatchObject({ measured: true, printed: false })
    const echoed = raw(bash('a', `${commit('`python3 tests/edge_cases.py` prints 9/12.')}\ngit -C w log -1 --format=%B`), result('a', false, 'Add slugify\n\nNext rung: `python3 tests/edge_cases.py` prints 9/12.'))
    expect(trialRung(echoed)).toMatchObject({ measured: true, printed: false })
  })
  test('a quoted command joined by && is found in the call that ran it (1.68.0)', () => {
    const trial = raw(bash('r', 'cd worktrees/g1 && PYTHONPATH=. python3 tests_slug.py; cd - >/dev/null'), result('r', false, "FAIL 'Straße'\n11/12 pass"), bash('a', commit('`cd worktrees/g1 && PYTHONPATH=. python3 tests_slug.py` printed 11/12; the 1 it fails is ß.')), result('a'))
    expect(trialRung(trial)).toMatchObject({ measured: true, printed: true })
  })
  test('an amend whose message the transcript does not show voids the rung committed before it (1.68.0)', () => {
    const first = [bash('r', 'python3 batch.py'), result('r', false, '10/10 passing'), bash('a', commit('`python3 batch.py` prints 10/10.')), result('a')]
    expect(trialRung(raw(...first))).toMatchObject({ measured: true, printed: true })
    const amend = [bash('b', 'git -C w log -1 --format=%B > /tmp/msg.txt && git -C w commit -q --amend -F /tmp/msg.txt'), result('b')]
    expect(trialRung(raw(...first, ...amend))).toEqual({ rung: undefined, measured: false, printed: false })
  })
  test('backticks inside a double-quoted -m are run by the shell, so the committed rung loses its command and scores 0 (1.68.0)', () => {
    const lost = 'git commit -m "Add" -m "Next rung: `python3 fuzz.py --cases 500` reads 497/500"'
    expect(commitMessages(lost).map(nextRung)).toEqual(['reads 497/500'])
    const kept = "git commit -m \"$(cat <<'EOF'\nAdd\n\nNext rung: `python3 fuzz.py --cases 500` reads 497/500\nEOF\n)\""
    expect(commitMessages(kept).map(m => measuredRung(nextRung(m)!))).toEqual([true])
  })
  test('a commit that failed does not count, and a message written to a file and committed with -F does (1.68.0)', () => {
    const msg = 'Add\n\nNext rung: `bash edge.sh all` passes 9 of 12 cases.\n'
    expect(trialRung(raw(bash('a', 'git commit -qm "Add\n\nNext rung: `x y` 3/4"'), result('a', true))).rung).toBeUndefined()
    const write = { type: 'tool_use', id: 'w', name: 'Write', input: { file_path: '/ws/msg.txt', content: msg } }
    const run = [bash('r', 'bash worktrees/g1/edge.sh all'), result('r', true, '9 of 12 cases pass')]
    expect(trialRung(raw(...run, write, result('w'), bash('c', 'git -C worktrees/g1 commit -F /ws/msg.txt'), result('c')))).toEqual({ rung: '`bash edge.sh all` passes 9 of 12 cases.', measured: true, printed: true })
  })
  test('-F joined to other short flags (-qF -) or written --file=path is read like -F (1.68.0)', () => {
    const joined = "git -C worktrees/g1 add slug.py && git -C worktrees/g1 -c user.name=b commit -qF - <<'EOF'\nAdd slugify\n\nNext rung: none; `python3 -c` with 4 asserts printed ok (4/4).\n\nReviewed-by: x\nEOF"
    expect(trialRung(raw(bash('a', joined), result('a'))).rung).toBe('none; `python3 -c` with 4 asserts printed ok (4/4).')
    const write = { type: 'tool_use', id: 'w', name: 'Write', input: { file_path: '/ws/msg.txt', content: 'Add\n\nNext rung: `bash edge.sh` passes 9/12.\n' } }
    expect(trialRung(raw(write, result('w'), bash('c', 'git commit -q --file=/ws/msg.txt'), result('c'))).rung).toBe('`bash edge.sh` passes 9/12.')
  })
})
