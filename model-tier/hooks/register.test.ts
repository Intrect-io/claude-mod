import { describe, expect, mock, test } from 'claude-code/testing'
import type { AgentSpawnInput, HookStream, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'

import type { TierState } from '../types'
import { canTierChange, capTier, decide, decideEffort, explicitTiers, INITIAL, isFollowUp, isTier, maxAutoTier, modelFor, providerOf, providerTierModels, routableAgents, tierModels } from './register'

const OPTS = { downgradeAfterTurns: 2, maxTokensForHaiku: 150000, maxTokensForDowngrade: 200000 }
const at = (over: Partial<TierState>): TierState => ({ ...INITIAL, ...over })

const STEP: TurnStepInput = { turnId: 't1', index: 0, model: 'claude-opus-5-6', messageCount: 3 }
const SPAWN: AgentSpawnInput = {
  tool_use_id: 'toolu_1',
  prompt: 'find the config file',
  description: 'find config',
  subagentType: 'general-purpose',
  provider: { plugin: 'core', tier: 'core' },
  parentModel: 'claude-opus-5-6',
  background: false,
  fork: false,
}
const answered = (e: TurnStepInput, tokens = 1000, answeredModel?: string): TurnStepResult => ({
  turnId: e.turnId,
  index: e.index,
  answer: 'ok',
  toolUses: [],
  stopReason: 'end_turn',
  usage: {
    model: answeredModel ?? e.model,
    input_tokens: tokens,
    output_tokens: 10,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
  },
})

// A step's result settles only once its stream has been read to the end.
async function drain(stream: HookStream<TurnStepChunk, TurnStepResult>) {
  for (;;) {
    const r = await stream.next()
    if (r.done) return r.value
  }
}

describe('decide', () => {
  test('upgrades at once', () => {
    expect(decide(at({ tier: 'haiku' }), 'opus', OPTS).tier).toBe('opus')
  })

  test('steps down at once before any request was sent', () => {
    expect(decide(at({ tier: 'opus' }), 'haiku', OPTS).tier).toBe('haiku')
  })

  test('downgrades only after consecutive lower verdicts', () => {
    const once = decide(at({ tier: 'opus', lastInputTokens: 5000 }), 'sonnet', OPTS)
    expect(once.tier).toBe('opus')
    expect(once.pendingCount).toBe(1)
    const twice = decide(once, 'sonnet', OPTS)
    expect(twice.tier).toBe('sonnet')
    expect(twice.pendingCount).toBe(0)
  })

  test('a same-tier verdict between lower ones resets the count', () => {
    const once = decide(at({ tier: 'opus', lastInputTokens: 5000 }), 'sonnet', OPTS)
    const reset = decide(once, 'opus', OPTS)
    expect(decide(reset, 'sonnet', OPTS).tier).toBe('opus')
  })

  test('a large context never drops to haiku', () => {
    const big = at({ tier: 'sonnet', lastInputTokens: 200000 })
    const s = decide(decide(big, 'haiku', OPTS), 'haiku', OPTS)
    expect(s.tier).toBe('sonnet')
  })

  test('a context past the downgrade ceiling never steps down', () => {
    const big = at({ tier: 'opus', lastInputTokens: 600000 })
    expect(decide(decide(big, 'sonnet', OPTS), 'sonnet', OPTS).tier).toBe('opus')
    expect(decide(big, 'opus', OPTS).tier).toBe('opus')
  })

  test('a large context still upgrades', () => {
    expect(decide(at({ tier: 'sonnet', lastInputTokens: 600000 }), 'opus', OPTS).tier).toBe('opus')
  })

  test('a pinned tier ignores the classifier', () => {
    expect(decide(at({ tier: 'haiku', source: 'pinned' }), 'opus', OPTS).tier).toBe('haiku')
  })

  test('tiers map to full ids, fable included, overridable per tier', () => {
    expect(tierModels(undefined).mythos).toBe('claude-mythos-5-2')
    expect(tierModels(undefined).fable).toBe('claude-fable-5-2')
    expect(tierModels('fable=claude-fable-5').fable).toBe('claude-fable-5')
    expect(tierModels(undefined).sonnet).toBe('claude-sonnet-5-6')
    expect(tierModels('sonnet=claude-sonnet-5, bogus=x').sonnet).toBe('claude-sonnet-5')
    expect(tierModels('sonnet=claude-sonnet-5').haiku).toBe('claude-haiku-5-5')
  })

  test('explicitTiers names only the tiers the person changed from the built-in id', () => {
    expect([...explicitTiers(undefined)]).toEqual([])
    expect([...explicitTiers('')]).toEqual([])
    expect([...explicitTiers('fable=claude-fable-5-2,opus=claude-opus-5-6,sonnet=claude-sonnet-5-6,haiku=claude-haiku-5-5')]).toEqual([])
    expect([...explicitTiers('sonnet=claude-sonnet-4-5, bogus=x')]).toEqual(['sonnet'])
  })

  test('isTier reads resolved ids', () => {
    expect(isTier('claude-opus-5-6[1m]', 'opus')).toBe(true)
    expect(isTier('claude-haiku-5-5', 'sonnet')).toBe(false)
  })
})

describe('short follow-up', () => {
  test('a short follow-up never lowers the tier nor touches a pending downgrade; a higher verdict still applies', () => {
    const sent = at({ tier: 'opus', lastInputTokens: 5000 })
    expect(isFollowUp('  continue ', 40)).toBe(true)
    expect(isFollowUp('Redesign the cache layer across these three services', 40)).toBe(false)
    expect(decide(decide(sent, 'haiku', OPTS, true), 'haiku', OPTS, true)).toEqual(sent)
    // A downgrade under way neither advances nor resets.
    const pending = decide(sent, 'sonnet', OPTS)
    expect(decide(pending, 'opus', OPTS, true)).toEqual(pending)
    expect(decide(decide(pending, 'sonnet', OPTS, true), 'sonnet', OPTS).tier).toBe('sonnet')
    // Up still goes at once.
    expect(decide(at({ tier: 'sonnet', lastInputTokens: 5000 }), 'opus', OPTS, true).tier).toBe('opus')
  })

  test('a short follow-up never lowers the effort; the first prompt of a session still applies at once', () => {
    const sent = at({ effort: 'xhigh', lastInputTokens: 5000 })
    expect(decideEffort(decideEffort(sent, 'low', OPTS, true), 'low', OPTS, true)).toEqual(sent)
    expect(decideEffort(at({ effort: 'medium', lastInputTokens: 5000 }), 'high', OPTS, true).effort).toBe('high')
    // Nothing sent yet: there is no work in progress to protect.
    expect(decide(at({ tier: 'opus' }), 'haiku', OPTS, true).tier).toBe('haiku')
    expect(decideEffort(at({ effort: 'high' }), 'low', OPTS, true).effort).toBe('low')
    expect(decideEffort(at({ lastInputTokens: 5000 }), 'low', OPTS, true).effort).toBe('low')
  })
})

describe('maxAutoTier', () => {
  test('defaults to opus, and a bad value falls back to it', () => {
    expect(maxAutoTier(undefined)).toBe('opus')
    expect(maxAutoTier('ultra')).toBe('opus')
    expect(maxAutoTier('fable')).toBe('fable')
    expect(maxAutoTier('mythos')).toBe('mythos')
  })

  test('caps a verdict above it and leaves the rest alone', () => {
    expect(capTier('fable', 'opus')).toBe('opus')
    expect(capTier('opus', 'opus')).toBe('opus')
    expect(capTier('haiku', 'opus')).toBe('haiku')
    expect(capTier('fable', 'fable')).toBe('fable')
    expect(capTier('mythos', 'fable')).toBe('fable')
    expect(capTier('opus', 'sonnet')).toBe('sonnet')
  })
})

describe('canTierChange', () => {
  test('false when pinned, or at the auto cap past the downgrade ceiling; true otherwise', () => {
    expect(canTierChange(at({ source: 'pinned' }), OPTS, 'opus')).toBe(false)
    expect(canTierChange(at({ tier: 'opus', lastInputTokens: 400000 }), OPTS, 'opus')).toBe(false)
    // Below the ceiling a downgrade is still possible.
    expect(canTierChange(at({ tier: 'opus', lastInputTokens: 150000 }), OPTS, 'opus')).toBe(true)
    // Below the cap an upgrade is still possible, however large the context.
    expect(canTierChange(at({ tier: 'sonnet', lastInputTokens: 400000 }), OPTS, 'opus')).toBe(true)
    // fable reachable: opus can still go up.
    expect(canTierChange(at({ tier: 'opus', lastInputTokens: 400000 }), OPTS, 'fable')).toBe(true)
  })
})

describe('decideEffort', () => {
  test('more effort at once; less only after consecutive lower verdicts', () => {
    const sent = at({ lastInputTokens: 5000, effort: 'high' })
    expect(decideEffort(sent, 'xhigh', OPTS).effort).toBe('xhigh')
    const once = decideEffort(sent, 'low', OPTS)
    expect(once.effort).toBe('high')
    expect(decideEffort(once, 'low', OPTS).effort).toBe('low')
  })
  test('nothing sent yet: the first verdict applies, down included', () => {
    expect(decideEffort(at({ effort: 'high' }), 'low', OPTS).effort).toBe('low')
  })
  test('a pinned effort ignores the classifier', () => {
    expect(decideEffort(at({ effort: 'max', effortSource: 'pinned' }), 'low', OPTS).effort).toBe('max')
  })
})

describe('providers (the router answering on codex or ollama)', () => {
  test('providerOf reads the answering model', () => {
    expect(providerOf('claude-opus-5-6')).toBe('anthropic')
    expect(providerOf('gpt-6.1-sol')).toBe('openai')
    expect(providerOf('codex')).toBe('openai')
    expect(providerOf('qwen3:8b')).toBe('unknown')
    expect(providerOf('anthropic/claude-haiku-5-5')).toBe('anthropic')
  })
  test('modelFor maps the tier per provider and leaves what no map names', () => {
    const providers = providerTierModels(undefined)
    expect(modelFor('claude-opus-5-6', 'fable', 'claude-fable-5-2', providers)).toBe('claude-fable-5-2')
    expect(modelFor('x', 'opus', 'claude-opus-5-6', providers)).toBe('claude-opus-5-6')
    expect(modelFor('openai/x', 'opus', 'claude-opus-5-6', providers)).toBe('codex')
    expect(modelFor('openai/x', 'sonnet', 'claude-sonnet-5-6', providers)).toBe('default')
    expect(modelFor('ollama/x', 'opus', 'claude-opus-5-6', providers)).toBe('ollama/x')
    expect(providerTierModels('openai=fable:gpt-6.1-sol').openai?.fable).toBe('gpt-6.1-sol')
  })
  test('an answer on codex turns the tier into the codex mapping; back on Claude, back to claude ids', async ($, on) => {
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('ui.status', () => ({ value: undefined }))
    on('ui.toast', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    const sent: string[] = []
    // opus tier, auto, with requests sent (so start does not re-read /model).
    let seeded = false
    on('state.get', (_, e, next) => {
      const key = ((e as { key?: string }).key ?? (e as { ref?: { key?: string } }).ref?.key)
      if (key === 'tier' && !seeded) {
        seeded = true
        return { value: { value: { shape: 'tier-2', value: { ...INITIAL, tier: 'opus' as const, lastInputTokens: 1000 } }, version: 1 } } as never
      }
      return next(e)
    })
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e, 1000, e.index === 1 ? 'gpt-6.1-sol' : e.model)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await drain($.turn.step(STEP)) // anthropic
    await drain($.turn.step({ ...STEP, index: 1 })) // router answers on codex
    await drain($.turn.step({ ...STEP, index: 2 })) // now sent as the openai alias for haiku
    await drain($.turn.step({ ...STEP, index: 3, model: 'claude-opus-5-6' })) // engine still on Claude: the map sends sonnet? haiku→default? sent below

    expect(sent).toEqual(['claude-opus-5-6', 'claude-opus-5-6', 'codex', 'codex'])
  })
})

describe('following the newest models', () => {
  const quiet = (on: Parameters<Parameters<typeof test>[1]>[1]) => {
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
  }

  test('a newer version that answers is sent from the next request on', async ($, on) => {
    quiet(on)
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e, 1000, e.index === 0 ? 'claude-opus-5-7[1m]' : e.model)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await drain($.turn.step(STEP))
    await drain($.turn.step({ ...STEP, index: 1 }))

    expect(sent).toEqual(['claude-opus-5-6', 'claude-opus-5-7'])
  })

  test('a learned id the API refuses goes back to the built-in one and is not adopted again', async ($, on) => {
    quiet(on)
    on('ui.toast', () => ({ value: undefined }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      if (e.model === 'claude-opus-5-7') throw new Error('model not allowed')
      // The engine's own model keeps answering as the newer id.
      return answered(e, 1000, 'claude-opus-5-7')
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await drain($.turn.step(STEP)) // answered by 5-6: learned
    await drain($.turn.step({ ...STEP, index: 1 })) // sent as 5-6, refused, retried on the session's model
    await drain($.turn.step({ ...STEP, index: 2 })) // back on the built-in id, 5-6 not adopted again

    expect(sent).toEqual(['claude-opus-5-6', 'claude-opus-5-7', 'claude-opus-5-6', 'claude-opus-5-6'])
  })

  test('an older answer changes nothing', async ($, on) => {
    quiet(on)
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e, 1000, 'claude-opus-4-1')
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await drain($.turn.step(STEP))
    await drain($.turn.step({ ...STEP, index: 1 }))

    expect(sent).toEqual(['claude-opus-5-6', 'claude-opus-5-6'])
  })
})

describe('the plugin', () => {
  test('a complex prompt sends the next request to opus', async ($, on) => {
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-sonnet-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('model.classify', () => ({ value: 'complex' }))
    let context: readonly string[] | undefined
    on('prompt.submit', (_, e) => {
      context = e.context
      return { text: e.text }
    })
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'Redesign the cache layer across these services', wait: false, origin: { kind: 'composer' } })
    await drain($.turn.step({ ...STEP, model: 'claude-sonnet-5-6' }))

    expect(sent).toEqual(['claude-opus-5-6'])
    expect(context?.some(c => c.includes('runs on opus'))).toBe(true)
  })

  test('set_tier switches the next request', async ($, on) => {
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await drain($.turn.step(STEP))
    const r = await $.tool.call({ tool: 'mcp__model-tier__set_tier', tier: 'haiku', reason: 'rename only' })
    await drain($.turn.step({ ...STEP, index: 1 }))

    expect(r.deny).toBeUndefined()
    expect(r.result).toBe('Switched to haiku from the next request.')
    expect(sent).toEqual(['claude-opus-5-6', 'claude-haiku-5-5'])
  })

  test('loaded into a large running session, a trivial prompt keeps opus', async ($, on) => {
    on('ui.status', () => ({ value: undefined }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({
      value: { startedAt: 0, context: { tokens: 600000, window: 1000000 }, rateLimits: [] },
    }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('model.classify', () => ({ value: 'trivial' }))
    on('clock.sleep', () => new Promise(() => {}))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'thanks', wait: false, origin: { kind: 'composer' } })
    await drain($.turn.step(STEP))

    expect(sent).toEqual(['claude-opus-5-6'])
  })

  test('on opus past the downgrade ceiling only the effort is classified', async ($, on) => {
    on('ui.status', () => ({ value: undefined }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({
      value: { startedAt: 0, context: { tokens: 600000, window: 1000000 }, rateLimits: [] },
    }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    const asked: string[][] = []
    on('model.classify', (_, e) => {
      asked.push([...e.labels])
      return { value: e.labels.includes('trivial') ? 'trivial' : 'routine-reasoning' }
    })
    on('clock.sleep', () => new Promise(() => {}))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    on('turn.step', async function* (_, e) {
      return answered(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'thanks', wait: false, origin: { kind: 'composer' } })

    expect(asked.some(labels => labels.includes('trivial'))).toBe(false)
    expect(asked.some(labels => labels.includes('routine-reasoning'))).toBe(true)
  })

  test('a slow classifier keeps the current tier', async ($, on) => {
    on('ui.status', () => ({ value: undefined }))
    on('clock.sleep', () => ({ value: undefined }))
    on('model.classify', () => new Promise(() => {}))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e)
    })

    await $.prompt.submit({ text: 'rename x to y', wait: false, origin: { kind: 'composer' } })
    await drain($.turn.step(STEP))

    expect(sent).toEqual(['claude-opus-5-6'])
  })

  test('an untyped general-purpose subagent gets the classified tier', async ($, on) => {
    on('model.classify', () => ({ value: 'trivial' }))
    on('clock.sleep', () => new Promise(() => {}))
    let model: string | undefined
    on('agent.spawn', (_, e) => {
      model = e.model
      return { model: e.model ?? e.parentModel }
    })

    await $.agent.spawn(SPAWN)

    expect(model).toBe('claude-haiku-5-5')
  })

  test('an exceptionally hard subagent prompt runs on opus, not fable', async ($, on) => {
    on('model.classify', () => ({ value: 'exceptionally-hard' }))
    on('clock.sleep', () => new Promise(() => {}))
    let model: string | undefined
    on('agent.spawn', (_, e) => {
      model = e.model
      return { model: e.model ?? e.parentModel }
    })

    await $.agent.spawn(SPAWN)

    expect(model).toBe('claude-opus-5-6')
  })

  test('a subagent type outside routableAgents keeps its own model', async ($, on) => {
    on('model.classify', () => ({ value: 'trivial' }))
    let model: string | undefined = 'unset'
    on('agent.spawn', (_, e) => {
      model = e.model
      return { model: e.model ?? e.parentModel }
    })

    await $.agent.spawn({ ...SPAWN, subagentType: 'code-reviewer' })

    expect(model).toBeUndefined()
  })

  test('routableAgents: an Explore spawn with no model is routed by default', async ($, on) => {
    on('model.classify', () => ({ value: 'trivial' }))
    on('clock.sleep', () => new Promise(() => {}))
    let model: string | undefined
    on('agent.spawn', (_, e) => {
      model = e.model
      return { model: e.model ?? e.parentModel }
    })

    await $.agent.spawn({ ...SPAWN, subagentType: 'Explore' })

    expect(model).toBe('claude-haiku-5-5')
  })

  test('routableAgents: a configured list replaces the default, so a type dropped from it keeps the parent model', { options: { routableAgents: 'general-purpose' } }, async ($, on) => {
    on('model.classify', () => ({ value: 'trivial' }))
    on('clock.sleep', () => new Promise(() => {}))
    const models: Array<string | undefined> = []
    on('agent.spawn', (_, e) => {
      models.push(e.model)
      return { model: e.model ?? e.parentModel }
    })

    await $.agent.spawn({ ...SPAWN, subagentType: 'Explore' })
    await $.agent.spawn(SPAWN)

    expect(models).toEqual([undefined, 'claude-haiku-5-5'])
  })

  test('routableAgents parses a comma list; unset takes the default and empty routes none', () => {
    expect([...routableAgents(undefined)]).toEqual(['general-purpose', 'claude', 'Explore'])
    expect([...routableAgents(' general-purpose , Plan ,')]).toEqual(['general-purpose', 'Plan'])
    expect(routableAgents('').size).toBe(0)
  })

  test('a subagent step is left alone', async ($, on) => {
    on('state.get', () => ({ value: { value: { shape: 'tier-2', value: { ...INITIAL, tier: 'haiku' } }, version: 1 } }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e)
    })

    await drain($.turn.step({ ...STEP, agentId: 'a1' }))

    expect(sent).toEqual(['claude-opus-5-6'])
  })

  test('a refused tier falls back to the session model', async ($, on) => {
    on('state.get', () => ({ value: { value: { shape: 'tier-2', value: { ...INITIAL, tier: 'haiku' } }, version: 1 } }))
    on('ui.toast', () => ({ value: undefined }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      if (e.model === 'claude-haiku-5-5') throw new Error('model not allowed')
      return answered(e)
    })

    const r = await drain($.turn.step(STEP))

    expect(sent).toEqual(['claude-haiku-5-5', 'claude-opus-5-6'])
    expect(r.usage?.model).toBe('claude-opus-5-6')
  })

  test('the classified effort rides the request; the model can correct it', async ($, on) => {
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    // Each label set gets its own answer.
    on('model.classify', (_, e) => ({ value: (e.labels as readonly string[]).includes('complex') ? 'complex' : 'nothing-to-figure-out' }))
    let context: readonly string[] | undefined
    on('prompt.submit', (_, e) => {
      context = e.context
      return { text: e.text }
    })
    const sent: Array<string | number | undefined> = []
    on('turn.step', async function* (_, e) {
      sent.push(e.effort)
      return answered(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'what does this flag do', wait: false, origin: { kind: 'composer' } })
    await drain($.turn.step({ ...STEP, effort: 'high' }))
    const r = await $.tool.call({ tool: 'mcp__model-tier__set_tier', effort: 'xhigh', reason: 'it is a race condition' })
    await drain($.turn.step({ ...STEP, index: 1, effort: 'high' }))
    // A model that takes no effort is sent none.
    await drain($.turn.step({ ...STEP, index: 2 }))

    expect(context?.some(c => c.includes('with low effort (auto)') && c.includes('Review that pick'))).toBe(true)
    expect(r.result).toBe('Effort xhigh from the next request.')
    expect(sent).toEqual(['low', 'xhigh', undefined])
  })

  test('set_tier needs tier or effort, each from its own set', async ($, on) => {
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

    expect((await $.tool.call({ tool: 'mcp__model-tier__set_tier', reason: 'x' })).deny).toBe('give tier, effort or both')
    expect((await $.tool.call({ tool: 'mcp__model-tier__set_tier', effort: 'ultra' })).deny).toContain('effort must be one of')
    const both = await $.tool.call({ tool: 'mcp__model-tier__set_tier', tier: 'sonnet', effort: 'medium' })
    expect(both.result).toBe('Switched to sonnet from the next request. Effort medium from the next request.')
  })

  test('an exceptionally hard prompt stays on opus, set_tier cannot pick fable, /tier fable can', async ($, on) => {
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('model.classify', (_, e) => ({ value: (e.labels as readonly string[]).includes('complex') ? 'exceptionally-hard' : 'hard-open-problem' }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'Prove the scheduler is starvation-free under every interleaving', wait: false, origin: { kind: 'composer' } })
    await drain($.turn.step(STEP))
    const r = await $.tool.call({ tool: 'mcp__model-tier__set_tier', tier: 'fable', effort: 'max', reason: 'opus is not enough' })
    await drain($.turn.step({ ...STEP, index: 1 }))
    const pinned = await $.command.run({ command: 'tier', args: 'fable', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
    await drain($.turn.step({ ...STEP, index: 2 }))

    expect(r.result).toBe('fable is above the auto tier cap (opus); only the person can pick it with /tier fable. The tier stays opus. Effort max from the next request.')
    expect(pinned.text).toBe('Pinned to fable. /tier auto to release.')
    expect(sent).toEqual(['claude-opus-5-6', 'claude-opus-5-6', 'claude-fable-5-2'])
  })

  test('with the cap at fable the classifier stops at fable, set_tier cannot pick mythos, /tier mythos can', { options: { maxAutoTier: 'fable' } }, async ($, on) => {
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-opus-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('model.classify', (_, e) => ({ value: (e.labels as readonly string[]).includes('complex') ? 'exceptionally-hard' : 'hard-open-problem' }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    const sent: string[] = []
    on('turn.step', async function* (_, e) {
      sent.push(e.model)
      return answered(e)
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await $.prompt.submit({ text: 'Prove the scheduler is starvation-free under every interleaving', wait: false, origin: { kind: 'composer' } })
    await drain($.turn.step(STEP))
    const r = await $.tool.call({ tool: 'mcp__model-tier__set_tier', tier: 'mythos', effort: 'max', reason: 'fable is not enough' })
    await drain($.turn.step({ ...STEP, index: 1 }))
    const pinned = await $.command.run({ command: 'tier', args: 'mythos', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
    await drain($.turn.step({ ...STEP, index: 2 }))

    expect(r.result).toBe('mythos is above the auto tier cap (fable); only the person can pick it with /tier mythos. The tier stays fable. Effort max from the next request.')
    expect(pinned.text).toBe('Pinned to mythos. /tier auto to release.')
    expect(sent).toEqual(['claude-fable-5-2', 'claude-fable-5-2', 'claude-mythos-5-2'])
  })

  test('session.start draws the tier piece and takes down any row; session.end clears the piece by the ending id', async ($, on) => {
    const statuses: unknown[] = []
    on('ui.status', (_, e) => {
      statuses.push((e as { text?: unknown }).text)
      return { value: undefined }
    })
    on('session.model', () => ({ value: 'claude-sonnet-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.end', (_, e) => ({ sessionId: e.sessionId }))
    on('session.id', () => ({ value: 'live' }))
    mock.env(on, { HOME: '/h' })
    const files = new Map<string, string>()
    on('fs.write', (_, e) => {
      files.set(e.path, e.text)
      return { value: undefined }
    })

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    expect(statuses[0]).toBeUndefined()
    expect(files.get('/h/.claude/statusline/live/model-tier.txt')).toBe('sonnet')
    await $.session.end({ reason: 'clear', sessionId: 'live' })
    expect(files.get('/h/.claude/statusline/live/model-tier.txt')).toBe('')
  })

  test('a classifier that times out leaves a timeout log line in ~/.claude/model-tier.log with the tier and effort kept', async ($, on) => {
    const clock = mock.clock(on, { now: 1_000 })
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-sonnet-5-6' }))
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    on('session.id', () => ({ value: 'live' }))
    on('prompt.submit', (_, e) => ({ text: e.text }))
    mock.env(on, { HOME: '/h' })
    const files = new Map<string, string>()
    on('fs.read', (_, e) => {
      const text = files.get(e.path)
      return text === undefined ? { deny: 'ENOENT' } : { value: text }
    })
    on('fs.write', (_, e) => {
      files.set(e.path, e.text)
      return { value: undefined }
    })
    let slow = true
    on('model.classify', async () => {
      if (slow) await new Promise(() => {})
      return { value: 'trivial' }
    })
    const LOG = '/h/.claude/model-tier.log'

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    const submitted = $.prompt.submit({ text: 'Redesign the cache layer across these services', wait: false, origin: { kind: 'composer' } })
    await clock.advance(3_000)
    await submitted
    const logged = () => (files.get(LOG) ?? '').trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>)
    const timeouts = () => logged().filter(l => l.event === 'classifier-timeout')
    expect(timeouts().map(l => l.classifier).sort()).toEqual(['effort', 'tier'])
    for (const line of timeouts()) {
      expect(line).toMatchObject({ event: 'classifier-timeout', ranMs: 3000, kept: { tier: 'sonnet', effort: null } })
      expect(typeof line.ts).toBe('string')
    }
    expect(logged().filter(l => l.event === 'prompt')).toMatchObject([{ timedOut: true, ms: null }])

    // An answer in time writes no timeout line, only its prompt line.
    slow = false
    await $.prompt.submit({ text: 'what time is it', wait: false, origin: { kind: 'composer' } })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(timeouts()).toHaveLength(2)
    expect(logged().filter(l => l.event === 'prompt')).toHaveLength(2)
  })

  describe('a label that misses the bound', () => {
    function lateWorld(on: Parameters<Parameters<typeof test>[1]>[1]) {
      const clock = mock.clock(on, { now: 1_000 })
      on('ui.status', () => ({ value: undefined }))
      on('session.model', () => ({ value: 'claude-sonnet-5-6' }))
      on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000 }, rateLimits: [] } }))
      on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
      on('command.register', () => ({ value: { command: 'tier' } }))
      on('session.start', (_, e) => ({ cwd: e.cwd }))
      on('session.id', () => ({ value: 'live' }))
      on('prompt.submit', (_, e) => ({ text: e.text }))
      mock.env(on, { HOME: '/h' })
      const files = new Map<string, string>()
      on('fs.read', (_, e) => {
        const text = files.get(e.path)
        return text === undefined ? { deny: 'ENOENT' } : { value: text }
      })
      on('fs.write', (_, e) => {
        files.set(e.path, e.text)
        return { value: undefined }
      })
      // Each classify call parks until the test answers it; `ready` answers at once.
      const parked: Array<(label: string) => void> = []
      let ready: string | undefined
      on('model.classify', (_, e) => {
        const tierCall = (e.labels as readonly string[]).includes('complex')
        if (ready !== undefined) return { value: tierCall ? ready : 'routine-reasoning' }
        return new Promise(resolve => parked.push(label => resolve({ value: tierCall ? label : 'routine-reasoning' })))
      })
      const sent: string[] = []
      on('turn.step', async function* (_, e) {
        sent.push(e.model)
        return answered(e)
      })
      const late = () =>
        (files.get('/h/.claude/model-tier.log') ?? '')
          .trim()
          .split('\n')
          .filter(line => line !== '')
          .map(line => JSON.parse(line) as Record<string, unknown>)
          .filter(line => line.event === 'classifier-late')
      // The late label crosses the engine (state, fs) after the hook returned.
      const settle = async () => {
        for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 1))
      }
      return { clock, parked, sent, late, settle, setReady: (label: string | undefined) => (ready = label) }
    }

    test('it still decides the rest of the turn once it arrives', async ($, on) => {
      const w = lateWorld(on)
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      const submitted = $.prompt.submit({ text: 'Redesign the cache layer across these services', wait: false, origin: { kind: 'composer' } })
      await w.clock.advance(3_000)
      await submitted
      await drain($.turn.step({ ...STEP, model: 'claude-sonnet-5-6' }))
      expect(w.sent).toEqual(['claude-sonnet-5-6'])

      for (const answer of w.parked.splice(0)) answer('complex')
      await w.settle()
      await drain($.turn.step({ ...STEP, model: 'claude-sonnet-5-6' }))
      expect(w.sent).toEqual(['claude-sonnet-5-6', 'claude-opus-5-6'])
      expect(w.late()).toMatchObject([{ event: 'classifier-late', applied: true, waited: true }])
    })

    test('while the classifier is slow the prompt does not wait; an answer in time ends that', async ($, on) => {
      const w = lateWorld(on)
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      const first = $.prompt.submit({ text: 'Redesign the cache layer across these services', wait: false, origin: { kind: 'composer' } })
      await w.clock.advance(3_000)
      await first
      for (const answer of w.parked.splice(0)) answer('complex')
      await w.settle()

      // Slow now: the next prompt goes on with no clock advance at all.
      w.setReady('trivial')
      await $.prompt.submit({ text: 'what time is it', wait: false, origin: { kind: 'composer' } })
      await w.settle()
      expect(w.late().map(line => line.waited)).toEqual([true, false])

      // That answer came in time, so the third prompt waits for its label again.
      await $.prompt.submit({ text: 'rename this variable', wait: false, origin: { kind: 'composer' } })
      await w.settle()
      expect(w.late()).toHaveLength(2)
    })

    test('a short follow-up in time keeps the pick; the same verdict on a long prompt steps down', async ($, on) => {
      const w = lateWorld(on)
      w.setReady('complex')
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      const ask = (text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
      await ask('Redesign the cache layer across these three services')
      await drain($.turn.step({ ...STEP, model: 'claude-sonnet-5-6' }))

      w.setReady('trivial')
      await ask('continue')
      await ask('다음 단계 진행해')
      await drain($.turn.step({ ...STEP, index: 1, model: 'claude-sonnet-5-6' }))
      await ask('What is the Nyquist frequency for 48 kHz audio, exactly?')
      await ask('And what is it for 44.1 kHz audio, the CD sample rate?')
      await drain($.turn.step({ ...STEP, index: 2, model: 'claude-sonnet-5-6' }))

      expect(w.sent).toEqual(['claude-opus-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'])
    })

    test('a late label for a short follow-up obeys the same rule', async ($, on) => {
      const w = lateWorld(on)
      w.setReady('standard')
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      await $.prompt.submit({ text: 'Implement the retry policy for the uploader service', wait: false, origin: { kind: 'composer' } })
      await drain($.turn.step({ ...STEP, model: 'claude-sonnet-5-6' }))

      // Two follow-ups whose trivial labels arrive late: without the rule the
      // second would complete the downgrade to haiku.
      w.setReady(undefined)
      const first = $.prompt.submit({ text: 'continue', wait: false, origin: { kind: 'composer' } })
      await w.clock.advance(3_000)
      await first
      for (const answer of w.parked.splice(0)) answer('trivial')
      await w.settle()
      await $.prompt.submit({ text: 'continue', wait: false, origin: { kind: 'composer' } })
      for (const answer of w.parked.splice(0)) answer('trivial')
      await w.settle()
      await drain($.turn.step({ ...STEP, index: 1, model: 'claude-sonnet-5-6' }))

      expect(w.late()).toMatchObject([{ applied: true }, { applied: true }])
      expect(w.sent).toEqual(['claude-sonnet-5-6', 'claude-sonnet-5-6'])
    })

    test('a newer prompt wins over a late label for an older one', async ($, on) => {
      const w = lateWorld(on)
      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      const first = $.prompt.submit({ text: 'Redesign the cache layer across these services', wait: false, origin: { kind: 'composer' } })
      await w.clock.advance(3_000)
      await first
      const older = w.parked.splice(0)

      w.setReady('trivial')
      await $.prompt.submit({ text: 'what time is it', wait: false, origin: { kind: 'composer' } })
      await w.settle()
      for (const answer of older) answer('exceptionally-hard')
      await w.settle()
      await drain($.turn.step({ ...STEP, model: 'claude-sonnet-5-6' }))
      expect(w.sent).not.toContain('claude-opus-5-6')
      expect(w.late().find(line => line.waited === true)).toMatchObject({ applied: false })
    })
  })

  test('the turn note appears only when it changes: first turn, a new pick, a held downgrade or a timeout', async ($, on) => {
    const clock = mock.clock(on, { now: 1_000 })
    on('ui.status', () => ({ value: undefined }))
    on('session.model', () => ({ value: 'claude-sonnet-5-6' }))
    // A context already sent: downgrades wait for downgradeAfterTurns verdicts.
    on('session.usage', () => ({ value: { startedAt: 0, context: { window: 1000000, tokens: 5000 }, rateLimits: [] } }))
    on('tool.register', () => ({ value: { tool: 'mcp__model-tier__set_tier' } }))
    on('command.register', () => ({ value: { command: 'tier' } }))
    on('session.start', (_, e) => ({ cwd: e.cwd }))
    mock.env(on, { HOME: '/h' })
    on('fs.read', () => ({ deny: 'ENOENT' }))
    on('fs.write', () => ({ value: undefined }))
    let label = 'complex'
    let slow = false
    on('model.classify', async () => {
      if (slow) await new Promise(() => {})
      return { value: label }
    })
    let context: readonly string[] = []
    on('prompt.submit', (_, e) => {
      context = e.context ?? []
      return { text: e.text }
    })
    const noted = async (text: string) => {
      const sent = $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
      if (slow) await clock.advance(3_000)
      await sent
      return context.some(c => c.includes('[model-tier]'))
    }

    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    expect(await noted('Redesign the cache layer')).toBe(true) // first turn: opus
    expect(await noted('and the queue layer too')).toBe(false) // same pick
    label = 'trivial'
    expect(await noted('what time is it in Seoul right now, roughly?')).toBe(true) // haiku proposed, held: opus stays
    expect(await noted('and what is the date there today, in ISO form?')).toBe(true) // the downgrade lands: haiku
    expect(await noted('and which weekday is that date in Seoul, please?')).toBe(false) // same pick
    slow = true
    expect(await noted('and the year')).toBe(true) // the classifier timed out
  })

  describe('/tier deepseek', () => {
    const DEEPSEEK = 'claude-og/deepseek/deepseek-v4.1-flash-ultrafast'
    const tier = ($: Parameters<Parameters<typeof test>[1]>[0], args: string) => $.command.run({ command: 'tier', args } as Parameters<typeof $.command.run>[0])

    function world(on: Parameters<Parameters<typeof test>[1]>[1]) {
      const w = { sent: [] as string[], classified: 0, spawned: [] as (string | undefined)[], refuse: false }
      mock.clock(on, { now: 1_000 })
      mock.env(on, { HOME: '/h' })
      on('fs.read', () => ({ deny: 'ENOENT' }))
      on('fs.write', () => ({ value: undefined }))
      on('ui.status', () => ({ value: undefined }))
      on('ui.toast', () => ({ value: undefined }))
      on('session.model', () => ({ value: 'claude-sonnet-5-6' }))
      on('model.classify', (_, e) => {
        w.classified++
        return { value: e.labels.includes('trivial') ? 'complex' : 'routine-reasoning' }
      })
      on('prompt.submit', (_, e) => ({ text: e.text }))
      on('agent.spawn', (_, e) => {
        w.spawned.push(e.model)
        return { model: e.model ?? e.parentModel }
      })
      on('turn.step', async function* (_, e) {
        w.sent.push(e.model)
        if (w.refuse) throw new Error('refused')
        return answered(e)
      })
      return w
    }

    test('the main loop and every subagent go to deepseek, and nothing is classified', async ($, on) => {
      const w = world(on)
      expect((await tier($, 'deepseek')).text).toContain(DEEPSEEK)
      await $.prompt.submit({ text: 'Redesign the cache layer across these services', wait: false, origin: { kind: 'composer' } })
      await $.agent.spawn(SPAWN)
      await drain($.turn.step(STEP))
      await drain($.turn.step({ ...STEP, agentId: 'a1', model: 'claude-haiku-5-5' }))
      expect(w.sent).toEqual([DEEPSEEK, DEEPSEEK])
      expect(w.spawned).toEqual([undefined])
      expect(w.classified).toBe(0)
    })

    test('a refusal is not retried on a Claude model', async ($, on) => {
      const w = world(on)
      await tier($, 'deepseek')
      w.refuse = true
      let failed = false
      await drain($.turn.step(STEP)).catch(() => (failed = true))
      expect(failed).toBe(true)
      expect(w.sent).toEqual([DEEPSEEK])
    })

    test('set_tier can neither leave it nor pick it', async ($, on) => {
      const w = world(on)
      expect((await $.tool.call({ tool: 'mcp__model-tier__set_tier', tier: 'deepseek' })).deny).toContain('tier must be one of')
      await tier($, 'deepseek')
      await $.tool.call({ tool: 'mcp__model-tier__set_tier', tier: 'opus' })
      await drain($.turn.step(STEP))
      expect(w.sent).toEqual([DEEPSEEK])
      expect(maxAutoTier('deepseek')).toBe('opus')
    })

    test('/tier auto goes back to the tier of the session model, subagents to their own', async ($, on) => {
      const w = world(on)
      await tier($, 'deepseek')
      await tier($, 'auto')
      await drain($.turn.step(STEP))
      await drain($.turn.step({ ...STEP, agentId: 'a1', model: 'claude-haiku-5-5' }))
      expect(w.sent).toEqual(['claude-sonnet-5-6', 'claude-haiku-5-5'])
    })

    type On = Parameters<Parameters<typeof test>[1]>[1]
    // Claude Code 2.1.311, which CI pins, drops the `lasts` of a state write before any hook sees it; 2.1.358 hands it on.
    // This plugin writes with it whatever model-tier does, so what it shows is what the engine running the tests can show.
    const KEEPER = {
      name: 'keeper',
      register(on: On) {
        on('command.run', { command: 'keeper' }, async $ => {
          await $.state.set({ plugin: 'keeper', key: 'probe' } as never, true as never, { lasts: 'transcript' })
          return { text: '' }
        })
      },
    }
    const lastsHere = async ($: Parameters<Parameters<typeof test>[1]>[0], state: ReturnType<typeof engineState>) => {
      await $.command.run({ command: 'keeper', args: '' } as Parameters<typeof $.command.run>[0])
      expect(state.probes.length).toBe(1)
      return state.probes[0]
    }

    // The engine's store of a plugin's state, held here so that a test can empty it as /clear and a new process do.
    function engineState(on: On) {
      const values = new Map<string, unknown>()
      const s = { writes: [] as { value: unknown; lasts?: string }[], probes: [] as (string | undefined)[], empty: () => values.clear(), forget: (key: string) => void values.delete(key), onKept: () => {} }
      on('state.get', (_, e) => ({ value: { value: values.get(e.key), version: 1 } }) as never)
      on('state.set', (_, e) => {
        if ((e.plugin as string) === 'keeper') s.probes.push(e.lasts)
        if (e.key === 'deepseekPin') {
          s.writes.push({ value: (e.value as { value: unknown }).value, lasts: e.lasts })
          s.onKept()
        }
        values.set(e.key, e.value)
        return { value: { isSet: true, version: 1 } } as never
      })
      return s
    }

    test('the pin is kept with the transcript, its release too, and no other tier is', { plugins: [KEEPER] }, async ($, on) => {
      world(on)
      const state = engineState(on)
      on('turn.complete', () => ({ text: '' }) as never)
      const lasts = await lastsHere($, state)
      await tier($, 'opus')
      await tier($, 'auto')
      expect(state.writes).toEqual([])
      await tier($, 'deepseek')
      await tier($, 'deepseek')
      await $.turn.complete({ turnId: 't1', answer: 'ok' } as Parameters<typeof $.turn.complete>[0])
      expect(state.writes).toEqual([{ value: true, lasts }])
      await tier($, 'auto')
      expect(state.writes).toEqual([{ value: true, lasts }, { value: false, lasts }])
    })

    test('a kept pin that lands in a session with no tier state puts it on deepseek', async ($, on) => {
      const w = world(on)
      const state = engineState(on)
      state.onKept = state.empty
      await tier($, 'deepseek')
      await drain($.turn.step(STEP))
      await drain($.turn.step({ ...STEP, agentId: 'a1' }))
      expect(w.sent).toEqual([DEEPSEEK, DEEPSEEK])
    })

    test('a pin whose kept value is gone (an older version set it, a rewind took it) is kept again as the turn ends', { plugins: [KEEPER] }, async ($, on) => {
      world(on)
      const state = engineState(on)
      on('turn.complete', () => ({ text: '' }) as never)
      const lasts = await lastsHere($, state)
      await tier($, 'deepseek')
      state.forget('deepseekPin')
      await $.turn.complete({ turnId: 't1', answer: 'ok' } as Parameters<typeof $.turn.complete>[0])
      expect(state.writes).toEqual([{ value: true, lasts }, { value: true, lasts }])
    })

    test('/clear hands the pin to the new conversation, and only a pin that stands', { plugins: [KEEPER] }, async ($, on) => {
      const w = world(on)
      const state = engineState(on)
      on('session.end', (_, e) => ({ sessionId: e.sessionId }))
      on('classic.SessionStart', () => ({}))
      const clear = async () => {
        await $.session.end({ reason: 'clear', sessionId: 'old' } as Parameters<typeof $.session.end>[0])
        state.empty()
        await $.classic.SessionStart({ source: 'clear' })
        await drain($.turn.step(STEP))
        return w.sent.at(-1)
      }
      const lasts = await lastsHere($, state)
      await tier($, 'deepseek')
      expect(await clear()).toBe(DEEPSEEK)
      expect(state.writes).toEqual([{ value: true, lasts }, { value: true, lasts }])
      expect(await clear()).toBe(DEEPSEEK)
      await tier($, 'sonnet')
      expect(await clear()).toBe('claude-opus-5-6')
    })
  })
})
