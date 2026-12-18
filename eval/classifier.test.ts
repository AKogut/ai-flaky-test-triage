import {
  classifyWithBaseline,
  type ModelRequest,
  type ModelResponse,
  type Transport,
} from '@sentra/agents'
import { loadPrompt } from '@sentra/prompts'
import { describe, expect, it } from 'vitest'
import { chooseClassifier, DEFAULT_TOKEN_BUDGET, tokenBudget, unreachable } from './classifier.js'
import { listFixtures, loadPayload } from './dataset.js'
import { sliceOf } from './slices.js'

const payload = (): ReturnType<typeof loadPayload>['payload'] =>
  loadPayload(listFixtures()[0] ?? '').payload

const REPLY = {
  owner: 'app_code',
  determinism: 'intermittent',
  confidence: 0.5,
  reasoning: 'a reason',
  evidence: ['some quoted line'],
}

function stub(): Transport & { sent: ModelRequest[] } {
  const sent: ModelRequest[] = []
  return {
    sent,
    countInputTokens: () => Promise.resolve(50),
    send: (request): Promise<ModelResponse> => {
      sent.push(request)
      return Promise.resolve({
        raw: REPLY,
        stopReason: 'end_turn',
        model: 'claude-opus-5',
        usage: { inputTokens: 50, outputTokens: 20 },
      })
    },
  }
}

const REPLAY_ENV = { SENTRA_REPLAY: '1' }

describe('the baseline', () => {
  it('classifies without a model or a prompt', async () => {
    const chosen = chooseClassifier('baseline')
    expect(chosen.context).toEqual({ promptVersion: null, model: null, mode: null })
    await expect(chosen.classify(payload(), 0)).resolves.toHaveProperty('owner')
  })

  /**
   * Null rather than a placeholder. A version written in here would land in
   * `eval/metrics.json`, and `prompts/freeze.ts` would then protect a prompt on
   * behalf of numbers no prompt produced.
   */
  it('records no prompt version, because a heuristic has none', () => {
    expect(chooseClassifier('baseline').context.promptVersion).toBeNull()
  })
})

describe('the agent', () => {
  it('loads the current prompt and reports which one it used', () => {
    const chosen = chooseClassifier('agent', { env: REPLAY_ENV, transport: stub() })
    expect(chosen.context.promptVersion).toMatch(/^triage\.v\d+$/)
    expect(chosen.context.mode).toBe('replay')
  })

  it('sends the assembled prompt through the transport', async () => {
    const transport = stub()
    const chosen = chooseClassifier('agent', { env: REPLAY_ENV, transport })
    await chosen.classify(payload(), 0)

    expect(transport.sent).toHaveLength(1)
    expect(transport.sent[0]?.system).toContain('Labelling rules')
    expect(transport.sent[0]?.prompt).toContain('MEASURED SIGNALS')
  })

  it('returns the same shape the baseline does', async () => {
    const chosen = chooseClassifier('agent', { env: REPLAY_ENV, transport: stub() })
    expect(await chosen.classify(payload(), 0)).toEqual(REPLY)
  })

  /**
   * One budget for the run, not one per fixture. A per-call ceiling is not a
   * ceiling on anything: thirty-three fixtures would each stay inside it and the
   * run would spend thirty-three times what was authorised.
   */
  it('shares one token budget across every fixture in the run', async () => {
    const transport = stub()
    const chosen = chooseClassifier('agent', { env: REPLAY_ENV, transport })
    for (const sample of [0, 1, 2]) await chosen.classify(payload(), sample)
    expect(transport.sent).toHaveLength(3)
  })

  /**
   * In replay the inner transport is unreachable rather than merely unused. This
   * is the seam where a cassette miss would otherwise become a live request from
   * a run that was supposed to be free — the SDK does not check a key until it
   * sends, so constructing a client there would work.
   */
  it('has no live transport to fall through to in replay mode', async () => {
    const chosen = chooseClassifier('agent', { env: REPLAY_ENV })
    // A sample past the ones recorded, so the miss does not depend on the fixture.
    await expect(chosen.classify(payload(), 999)).rejects.toThrow(/no cassette for/)
  })
})

/**
 * The ablation's variable, taken at the seam so both classifiers are denied
 * the same thing by the same argument.
 */
describe('withholding an input', () => {
  const streak = (): ReturnType<typeof payload> => {
    const name = listFixtures().find(
      (n) =>
        sliceOf(n) === 'dev' &&
        classifyWithBaseline(loadPayload(n).payload).determinism === 'deterministic',
    )
    return loadPayload(name ?? '').payload
  }

  it('reaches the baseline as a blanked input', async () => {
    const full = await chooseClassifier('baseline').classify(streak(), 0)
    const without = await chooseClassifier('baseline', { withhold: ['history'] }).classify(
      streak(),
      0,
    )
    expect(full.determinism).toBe('deterministic')
    expect(without.determinism).toBe('intermittent')
  })

  it('reaches the agent as a line in the prompt naming what was withheld', async () => {
    const transport = stub()
    await chooseClassifier('agent', { env: REPLAY_ENV, transport, withhold: ['history'] }).classify(
      payload(),
      0,
    )
    expect(transport.sent[0]?.prompt).toContain(
      'Withheld from this run on purpose (ablation): flakinessSignal, statusHistory.',
    )
  })

  it('changes nothing when the list is empty, not even the request', async () => {
    const [plain, empty] = [stub(), stub()]
    await chooseClassifier('agent', { env: REPLAY_ENV, transport: plain }).classify(payload(), 0)
    await chooseClassifier('agent', { env: REPLAY_ENV, transport: empty, withhold: [] }).classify(
      payload(),
      0,
    )
    expect(empty.sent).toEqual(plain.sent)
  })

  it('changes nothing when the input carries none of it, so the recorded answer still fits', async () => {
    const { diff: _diff, changedPaths: _paths, ...input } = payload()
    const [plain, without] = [stub(), stub()]
    await chooseClassifier('agent', { env: REPLAY_ENV, transport: plain }).classify(input, 0)
    await chooseClassifier('agent', {
      env: REPLAY_ENV,
      transport: without,
      withhold: ['diff'],
    }).classify(input, 0)
    expect(without.sent).toEqual(plain.sent)
  })
})

/** The model tier study's variable (#81), taken at the same seam. */
describe('asking another model', () => {
  it('changes the model in the request, and nothing else', async () => {
    const [plain, other] = [stub(), stub()]
    await chooseClassifier('agent', { env: REPLAY_ENV, transport: plain }).classify(payload(), 2)
    await chooseClassifier('agent', {
      env: REPLAY_ENV,
      transport: other,
      model: 'claude-haiku-5-5',
    }).classify(payload(), 2)
    expect(plain.sent).toHaveLength(1)
    expect(other.sent).toEqual(plain.sent.map((r) => ({ ...r, model: 'claude-haiku-5-5' })))
  })

  it('changes nothing for the baseline, which asks none', async () => {
    expect(
      await chooseClassifier('baseline', { model: 'claude-haiku-5-5' }).classify(payload(), 0),
    ).toEqual(await chooseClassifier('baseline').classify(payload(), 0))
  })
})

describe('asking under another prompt version', () => {
  it('loads that prompt, and says so in the results', async () => {
    const transport = stub()
    const chosen = chooseClassifier('agent', {
      env: REPLAY_ENV,
      transport,
      promptVersion: 'triage.v1',
    })
    await chosen.classify(payload(), 0)
    expect(chosen.context.promptVersion).toBe('triage.v1')
    expect(transport.sent[0]).toMatchObject({
      promptVersion: 'triage.v1',
      system: loadPrompt('triage.v1').system,
    })
  })
})

/**
 * Called directly, because the whole point of this transport is that nothing
 * calls it. If replay ever did fall through, this is the difference between a
 * loud failure and a silent live request.
 */
describe('the transport replay wraps', () => {
  const request = {} as ModelRequest

  it('throws rather than counting tokens', () => {
    expect(() => unreachable().countInputTokens(request)).toThrow(/reached the network/)
  })

  it('throws rather than sending', () => {
    expect(() => unreachable().send(request)).toThrow(/reached the network/)
  })
})

describe('the token budget', () => {
  it('gives way to a limit set by a caller that holds the budget itself', async () => {
    const env = { ...REPLAY_ENV, SENTRA_TOKEN_BUDGET: '1' }
    const run = (tokenLimit?: number) =>
      chooseClassifier('agent', {
        env,
        transport: stub(),
        ...(tokenLimit !== undefined && { tokenLimit }),
      }).classify(payload(), 0)
    await expect(run()).rejects.toThrow(/remain of a 1 budget/)
    await expect(run(1_000_000)).resolves.toBeDefined()
  })

  it('defaults rather than running unbounded', () => {
    expect(tokenBudget({})).toBe(DEFAULT_TOKEN_BUDGET)
    expect(tokenBudget({ SENTRA_TOKEN_BUDGET: '' })).toBe(DEFAULT_TOKEN_BUDGET)
  })

  it('takes the value from the environment', () => {
    expect(tokenBudget({ SENTRA_TOKEN_BUDGET: '5000' })).toBe(5000)
  })

  it('has no default in replay, which sends nothing, and keeps one set by hand', () => {
    // Five samples of the dev slice are three times the default, so the gate's
    // own replay would otherwise stop part-way on tokens nobody is billed for.
    expect(tokenBudget({}, 'replay')).toBe(Number.MAX_SAFE_INTEGER)
    expect(tokenBudget({ SENTRA_TOKEN_BUDGET: '5000' }, 'replay')).toBe(5000)
    expect(tokenBudget({}, 'record')).toBe(DEFAULT_TOKEN_BUDGET)
  })

  it.each(['nonsense', '0', '-5', '1.5'])('refuses "%s" rather than guessing', (raw) => {
    expect(() => tokenBudget({ SENTRA_TOKEN_BUDGET: raw })).toThrow(/positive whole number/)
  })
})
