import { expect, test } from 'claude-code/testing'

import { HEADLINE_MAX, foldText, isOurs } from './fold'

const KICKOFF = [
  '[auto-claude loop] Milestone #83: auto-claude 1.46.0: a session that does not drive the run says its pane is a snapshot',
  'Check (the loop runs it in the worktree at every stop; it must exit 0): bash scripts/ci.sh',
  'Work ONLY in the git worktree /tmp/w (branch goal/83); cd there first.',
  '',
  'Commit after each meaningful step.',
].join('\n')

const row = (text: string, origin: Record<string, unknown>, isExpanded = false) => ({
  plugin: 'auto-claude',
  component: 'UserMessage',
  requestId: 'msg-1',
  surface: 'terminal',
  props: { text, origin, isExpanded },
}) as never

type On = Parameters<Parameters<typeof test>[1]>[1]
type Engine = Parameters<Parameters<typeof test>[1]>[0]

// The test's own UserMessage hook stands for the engine's drawing of the row's text.
const engineDraws = (on: On) =>
  on('ui.render', { component: 'UserMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text key="row">{(e.props as { text: string }).text}</Text>
  })

async function drawn($: Engine, text: string, origin: Record<string, unknown>, isExpanded = false): Promise<string> {
  const ui = await $.ui.mount(row(text, origin, isExpanded))
  const texts = await ui.findAll({ type: 'Text' })
  await ui.unmount()
  return texts.map(t => t.text).join('\n')
}

test('foldText keeps the headline and counts the other non-blank lines', () => {
  expect(foldText(KICKOFF)).toBe(
    '[auto-claude loop] Milestone #83: auto-claude 1.46.0: a session that does not drive the run says its pane is a snapshot (+3 more lines, ctrl+o for all)',
  )
  expect(foldText('one line')).toBe('one line')
  expect(foldText('a\nb')).toBe('a (+1 more line, ctrl+o for all)')
  const long = foldText(`[auto-claude] ${'x'.repeat(300)}`)
  expect([...long.split(' (ctrl+o')[0]].length).toBe(HEADLINE_MAX)
  expect(long.endsWith('… (ctrl+o for all)')).toBe(true)
})

test('isOurs: auto-claude prompts and marked re-prompts, never the person or another plugin', () => {
  expect(isOurs({ kind: 'plugin', name: 'auto-claude' }, 'anything')).toBe(true)
  expect(isOurs({ kind: 'plugin', name: 'harness' }, KICKOFF)).toBe(false)
  expect(isOurs({ kind: 'composer' }, KICKOFF)).toBe(false)
  expect(isOurs({ kind: 'bridge' }, KICKOFF)).toBe(false)
  expect(isOurs({ kind: 'unclassified' }, `Stop hook feedback:\n${KICKOFF}`)).toBe(true)
  expect(isOurs({ kind: 'unclassified' }, 'a teammate wrote this')).toBe(false)
  const fed = foldText(`Stop hook feedback:\n${KICKOFF}`)
  expect(fed.startsWith('Stop hook feedback: [auto-claude loop] Milestone #83:')).toBe(true)
  expect(fed.endsWith('… (+3 more lines, ctrl+o for all)')).toBe(true)
})

test('the transcript row of an auto-claude prompt is folded; ctrl+o draws it in full', async ($, on) => {
  engineDraws(on)
  const folded = await drawn($, KICKOFF, { kind: 'plugin', name: 'auto-claude', asUser: false })
  expect(folded).toContain('(+3 more lines, ctrl+o for all)')
  expect(folded).not.toContain('Commit after each meaningful step.')
  const full = await drawn($, KICKOFF, { kind: 'plugin', name: 'auto-claude', asUser: false }, true)
  expect(full).toContain('Commit after each meaningful step.')
})

test("the person's own prompt and another plugin's are drawn as sent", async ($, on) => {
  engineDraws(on)
  const typed = await drawn($, KICKOFF, { kind: 'composer' })
  expect(typed).toContain('Commit after each meaningful step.')
  const other = await drawn($, KICKOFF, { kind: 'plugin', name: 'harness', asUser: false })
  expect(other).toContain('Commit after each meaningful step.')
})
