import { describe, expect, it } from 'vitest'
import { cassetteKey, type Cassette } from './cassettes.js'
import {
  ABLATION_RECORD_COMMAND,
  compare,
  isStale,
  modelTierRecordCommand,
  modelTierSource,
  RECORD_COMMAND,
  render,
  type Expectation,
} from './staleness.js'
import type { ModelRequest } from './transport.js'

/** One of the prompts in use, and the one these requests are made under. */
const TRIAGE = 'triage.v1'
const CURRENT = { promptVersions: [TRIAGE, 'root-cause.v1'], models: ['claude-opus-5'] }

const request = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  model: 'claude-opus-5',
  maxTokens: 8000,
  effort: 'high',
  system: 'you classify failures',
  prompt: 'a failure',
  schemaName: 'classification',
  jsonSchema: { type: 'object', properties: {} },
  promptVersion: TRIAGE,
  ...over,
})

const expect_ = (over: Partial<ModelRequest> = {}, source = 'eval a'): Expectation => ({
  source,
  request: request(over),
})

const recorded = (over: Partial<ModelRequest> = {}): Cassette => {
  const built = request(over)
  return {
    key: cassetteKey(built),
    promptVersion: built.promptVersion,
    model: built.model,
    recordedAt: '2026-08-12',
    sample: built.sample ?? 0,
    request: {
      effort: built.effort,
      maxTokens: built.maxTokens,
      schemaName: built.schemaName,
      schemaDigest: 'abc',
      system: [built.system],
      prompt: [built.prompt],
    },
    inputTokens: 100,
    response: {
      raw: {},
      stopReason: 'end_turn',
      model: built.model,
      usage: { inputTokens: 100, outputTokens: 10 },
    },
  }
}

describe('comparing what is asked for against what is recorded', () => {
  it('is happy when they match', () => {
    const report = compare([expect_()], [recorded()], CURRENT)
    expect(isStale(report)).toBe(false)
    expect(report).toMatchObject({ expected: 1, onDisk: 1 })
  })

  it('reports a request with nothing recorded for it', () => {
    const report = compare([expect_({ prompt: 'a different failure' })], [recorded()], CURRENT)
    expect(report.missing).toHaveLength(1)
    expect(report.missing[0]?.source).toBe('eval a')
  })

  /**
   * The expected shape after a version bump or a model change: explainable, and
   * fixed by re-recording.
   */
  it('calls a recording from an older prompt version stale', () => {
    const report = compare([expect_()], [recorded({ promptVersion: 'triage.v0' })], CURRENT)
    expect(report.stale.map((row) => row.promptVersion)).toEqual(['triage.v0'])
    expect(report.orphaned).toEqual([])
  })

  it('takes a recording from any model in use as current', () => {
    const studied = { ...CURRENT, models: [...CURRENT.models, 'claude-small'] }
    const unasked = recorded({ model: 'claude-small', prompt: 'a question nobody asks' })
    expect(compare([], [unasked], studied).orphaned).toHaveLength(1)
    expect(compare([], [unasked], CURRENT).stale).toHaveLength(1)
  })

  it('calls a recording from another model stale too', () => {
    const report = compare([expect_()], [recorded({ model: 'claude-sonnet-5' })], CURRENT)
    expect(report.stale.map((row) => row.model)).toEqual(['claude-sonnet-5'])
  })

  /**
   * The alarming one. Same version, same model, different content means the
   * prompt text or the assembled context moved without the version being
   * bumped — so any published number attributed to that version describes text
   * that no longer exists.
   */
  it('separates an unrequested recording at the current version as orphaned', () => {
    const report = compare([expect_()], [recorded({ prompt: 'a question nobody asks' })], CURRENT)
    expect(report.orphaned).toHaveLength(1)
    expect(report.stale).toEqual([])
    // And the request that *is* wanted has nothing recorded for it.
    expect(report.missing).toHaveLength(1)
  })

  /** Each agent has a version of its own, and all of them are current at once. */
  it('knows the current version of every agent, not just the first', () => {
    const rows = [
      recorded({ promptVersion: 'root-cause.v1', prompt: 'a question nobody asks' }),
      recorded({ promptVersion: 'root-cause.v0' }),
    ]
    const report = compare([], rows, CURRENT)
    expect(report.orphaned.map((row) => row.promptVersion)).toEqual(['root-cause.v1'])
    expect(report.stale.map((row) => row.promptVersion)).toEqual(['root-cause.v0'])
  })

  it('treats each sample index as its own request', () => {
    const report = compare(
      [expect_({ sample: 0 }), expect_({ sample: 1 })],
      [recorded({ sample: 0 })],
      CURRENT,
    )
    expect(report.expected).toBe(2)
    expect(report.missing).toHaveLength(1)
  })

  it('counts a duplicated expectation once', () => {
    const report = compare([expect_(), expect_({}, 'demo a')], [recorded()], CURRENT)
    expect(report.expected).toBe(1)
    expect(isStale(report)).toBe(false)
  })

  it('is quiet when nothing is expected and nothing is recorded', () => {
    const report = compare([], [], CURRENT)
    expect(isStale(report)).toBe(false)
    expect(render(report)).toContain('Nothing to check')
  })

  it('orders its findings, so the message does not churn between runs', () => {
    const report = compare(
      [expect_({ prompt: 'b' }, 'eval b'), expect_({ prompt: 'a' }, 'eval a')],
      [],
      CURRENT,
    )
    expect(report.missing.map((row) => row.source)).toEqual(['eval a', 'eval b'])
  })
})

describe('the message', () => {
  it('names the command that records what is missing', () => {
    expect(render(compare([expect_()], [], CURRENT))).toContain(RECORD_COMMAND)
  })

  /** Recording would pay for the whole dataset again, and fix nothing: the files would still be there. */
  it('asks for no recording when every request has its answer', () => {
    for (const extra of [
      recorded({ promptVersion: 'triage.v0' }),
      recorded({ prompt: 'a question nobody asks' }),
    ]) {
      const text = render(compare([expect_()], [recorded(), extra], CURRENT))
      expect(text).toContain('Delete these files')
      expect(text).not.toContain('npm run')
    }
  })

  /** Recording everything would pay for the dataset again and replace its answers. */
  it('asks for the demo alone when only the demo is missing answers', () => {
    const demo = expect_({ prompt: 'a root cause' }, 'demo root_cause request')
    const dataset = expect_({ prompt: 'a fixture' }, 'eval a #0')
    const command = 'npm run cassettes:record -- --demo'
    expect(render(compare([demo], [], CURRENT))).toContain(command)
    expect(render(compare([demo, dataset], [], CURRENT))).not.toContain(command)
  })

  it('asks the ablation for its own answers, and the dataset for nothing', () => {
    const ablation = expect_({ prompt: 'a fixture without history' }, 'ablation No history: a #0')
    const demo = expect_({ prompt: 'a root cause' }, 'demo root_cause request')
    const dataset = expect_({ prompt: 'a fixture' }, 'eval a #0')

    const alone = render(compare([ablation], [], CURRENT))
    expect(alone).toContain(ABLATION_RECORD_COMMAND)
    expect(alone).not.toContain(RECORD_COMMAND)

    expect(render(compare([ablation, demo], [], CURRENT))).toContain(
      `    ${RECORD_COMMAND} -- --demo\n    ${ABLATION_RECORD_COMMAND}\n`,
    )
    // The dataset first: the ablation reuses its answers rather than buying them.
    expect(render(compare([ablation, demo, dataset], [], CURRENT))).toContain(
      `    ${RECORD_COMMAND}\n    ${ABLATION_RECORD_COMMAND}\n`,
    )
  })

  it('asks the model tier study for the model that is missing, and for no other', () => {
    const tier = (model: string) =>
      expect_({ model, prompt: 'a fixture' }, modelTierSource(model, 'a #0'))

    const one = render(compare([tier('claude-small')], [], CURRENT))
    expect(one).toContain(`    ${modelTierRecordCommand('claude-small')}\n`)
    expect(one).toContain('--model=claude-small ')
    expect(one).not.toContain(RECORD_COMMAND)
    expect(one).not.toContain(ABLATION_RECORD_COMMAND)

    const both = render(compare([tier('claude-small'), tier('claude-mid')], [], CURRENT))
    expect(both).toContain(
      `    ${modelTierRecordCommand('claude-mid')}\n    ${modelTierRecordCommand('claude-small')}\n`,
    )
  })

  /** The same model on another slice is another purchase, by another command. */
  it('names the slice when it is the held-out answers of a model that are missing', () => {
    const held = expect_({}, modelTierSource('claude-small --slice=holdout', 'a #0'))
    const text = render(compare([held], [], CURRENT))
    expect(text).toContain('--model=claude-small --slice=holdout --batch')
    expect(text).not.toContain(RECORD_COMMAND)
  })

  it('reports the three kinds separately', () => {
    const report = compare(
      [expect_({ prompt: 'wanted' })],
      [recorded({ promptVersion: 'triage.v0' }), recorded({ prompt: 'unwanted' })],
      CURRENT,
    )
    const text = render(report)
    expect(text).toContain('Missing')
    expect(text).toContain('Stale')
    expect(text).toContain('Orphaned')
  })

  it('says why an orphan is worth reading twice', () => {
    const report = compare([], [recorded({ prompt: 'x' })], CURRENT)
    expect(render(report)).toContain('without the version')
  })

  it('truncates a long list rather than printing a hundred lines', () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      expect_({ prompt: `failure ${String(index)}` }),
    )
    const text = render(compare(many, [recorded()], CURRENT))
    expect(text).toContain('… and 15 more')
  })

  it('says so plainly when everything is current', () => {
    expect(render(compare([expect_()], [recorded()], CURRENT))).toContain('present and current')
  })
})
