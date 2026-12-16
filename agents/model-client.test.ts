import { ClassificationSchema } from '@sentra/contracts'
import { describe, expect, it, vi } from 'vitest'
import { UsageLedger } from './ledger.js'
import {
  BudgetExceededError,
  callModel,
  callOutcome,
  configOf,
  MODEL_CONFIG,
  SchemaViolationError,
  TokenBudget,
  type CallDeps,
  type CallRecord,
  type ModelConfig,
  withModel,
} from './model-client.js'
import {
  TransportError,
  type ModelRequest,
  type ModelResponse,
  type Transport,
} from './transport.js'

/**
 * Every retry branch, exercised without a network or a wall clock.
 *
 * The transport is a port precisely so this file can produce a rate limit, a
 * 4xx, a malformed response and a refusal on demand. A retry policy whose
 * branches are only reachable against a live API is a policy nobody has
 * watched work — and the branch that matters most is the one that decides *not*
 * to retry, which never fires in a happy-path integration test.
 */

/** Who `call` below speaks for. */
const TRIAGE_MODEL = MODEL_CONFIG.models.triage

const VALID = {
  owner: 'app_code',
  determinism: 'intermittent',
  confidence: 0.7,
  reasoning: 'the diff changes the reducer the failing assertion reads',
  evidence: ['expected 3 to equal 4'],
}

/** A transport driven by a queued script, so a test states the sequence it wants. */
function scripted(
  steps: (ModelResponse | Error)[],
  tokensPerCall = 100,
): Transport & {
  sent: ModelRequest[]
  counted: ModelRequest[]
} {
  const sent: ModelRequest[] = []
  const counted: ModelRequest[] = []
  const queue = [...steps]

  return {
    sent,
    counted,
    countInputTokens(request) {
      counted.push(request)
      return Promise.resolve(tokensPerCall)
    },
    send(request) {
      sent.push(request)
      const step = queue.shift()
      if (step === undefined) throw new Error('the transport ran out of scripted steps')
      if (step instanceof Error) return Promise.reject(step)
      return Promise.resolve(step)
    },
  }
}

const ok = (raw: unknown = VALID): ModelResponse => ({
  raw,
  stopReason: 'end_turn',
  model: TRIAGE_MODEL,
  usage: { inputTokens: 100, outputTokens: 40 },
})

const call = (deps: Partial<CallDeps> & { transport: Transport }) =>
  callModel(
    {
      agent: 'triage',
      schema: ClassificationSchema,
      schemaName: 'Classification',
      system: 'You classify test failures.',
      prompt: 'Classify this failure.',
      promptVersion: 'triage.v1',
      label: 'triage',
    },
    { sleep: () => Promise.resolve(), random: () => 0.5, now: () => 0, ...deps },
  )

describe('a successful call', () => {
  it('returns the parsed value, not the raw response', async () => {
    const { value } = await call({ transport: scripted([ok()]) })
    expect(value.owner).toBe('app_code')
    expect(value.confidence).toBe(0.7)
  })

  it('never writes a model ID at the call site', async () => {
    // The one answer to "which model produced this number" lives in config.
    const transport = scripted([ok()])
    await call({ transport })
    expect(transport.sent[0]?.model).toBe(TRIAGE_MODEL)
  })

  it('derives the response schema from the Zod type', async () => {
    const transport = scripted([ok()])
    await call({ transport })
    const schema = transport.sent[0]?.jsonSchema
    expect(schema?.properties).toHaveProperty('owner')
    expect(schema?.required).toEqual(expect.arrayContaining(['owner', 'determinism']))
  })

  it('reports what the call cost and how many dispatches it took', async () => {
    const { telemetry } = await call({ transport: scripted([ok()]) })
    expect(telemetry).toMatchObject({
      label: 'triage',
      promptVersion: 'triage.v1',
      attempts: 1,
      schemaViolations: 0,
      transientFailures: 0,
      inputTokens: 100,
      outputTokens: 40,
    })
  })

  it('emits telemetry to the observer as well as returning it', async () => {
    const onTelemetry = vi.fn()
    await call({ transport: scripted([ok()]), onTelemetry })
    expect(onTelemetry).toHaveBeenCalledOnce()
  })
})

describe('schema violations', () => {
  it('retries and shows the model its own errors', async () => {
    // A bare "try again" re-runs the same misunderstanding at the same price.
    const transport = scripted([ok({ owner: 'app_code' }), ok()])
    const { value, telemetry } = await call({ transport })

    expect(value.owner).toBe('app_code')
    expect(telemetry.schemaViolations).toBe(1)
    expect(telemetry.attempts).toBe(2)
    expect(transport.sent[1]?.prompt).toContain('did not match the required schema')
    expect(transport.sent[1]?.prompt).toContain('determinism')
  })

  it('does not append corrections to the first attempt', async () => {
    const transport = scripted([ok()])
    await call({ transport })
    expect(transport.sent[0]?.prompt).toBe('Classify this failure.')
  })

  it('gives up after the configured number of attempts, naming the last issues', async () => {
    const transport = scripted([ok({}), ok({}), ok({})])
    await expect(call({ transport })).rejects.toThrow(SchemaViolationError)
    expect(transport.sent).toHaveLength(MODEL_CONFIG.schemaRetries + 1)
  })

  it('rejects a response that is well-formed but violates a business rule', async () => {
    // `evidence` is non-empty by schema — the requirement that makes an
    // overconfident answer visible in review rather than buried in a decimal.
    const transport = scripted([ok({ ...VALID, evidence: [] }), ok()])
    const { telemetry } = await call({ transport })
    expect(telemetry.schemaViolations).toBe(1)
  })
})

describe('transient failures', () => {
  const rateLimit = () => new TransportError('rate-limit', 'slow down', 429)
  const server = () => new TransportError('server', 'upstream fell over', 503)

  it('retries a rate limit', async () => {
    const { telemetry } = await call({ transport: scripted([rateLimit(), ok()]) })
    expect(telemetry.transientFailures).toBe(1)
  })

  it('retries a server fault', async () => {
    const { telemetry } = await call({ transport: scripted([server(), ok()]) })
    expect(telemetry.transientFailures).toBe(1)
  })

  it('backs off exponentially, with jitter', async () => {
    // Full jitter rather than a fixed curve: a fleet that all backs off
    // identically re-collides at every step, turning one rate limit into a herd.
    const sleep = vi.fn((_ms: number) => Promise.resolve())
    await call({
      transport: scripted([rateLimit(), rateLimit(), rateLimit(), ok()]),
      sleep,
      random: () => 1,
    })
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([500, 1000, 2000])
  })

  it('caps the backoff rather than growing without bound', async () => {
    const sleep = vi.fn((_ms: number) => Promise.resolve())
    const config: ModelConfig = { ...configOf('triage'), backoffBaseMs: 5000, backoffCapMs: 6000 }
    await call({
      transport: scripted([rateLimit(), rateLimit(), ok()]),
      config,
      sleep,
      random: () => 1,
    })
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5000, 6000])
  })

  it('scales the wait by the jitter draw', async () => {
    const sleep = vi.fn((_ms: number) => Promise.resolve())
    await call({ transport: scripted([rateLimit(), ok()]), sleep, random: () => 0.25 })
    expect(sleep).toHaveBeenCalledWith(125)
  })

  /** Coming back sooner is refused again, and spends one of four tries on it. */
  it.each([
    [20_000, 20_125],
    [3_600_000, 60_125],
  ])('waits as long as the API asks, %i ms, within reason', async (retryAfterMs, waited) => {
    const sleep = vi.fn(() => Promise.resolve())
    const limited = new TransportError(
      'rate-limit',
      'slow',
      429,
      undefined,
      undefined,
      retryAfterMs,
    )
    await call({ transport: scripted([limited, ok()]), sleep, random: () => 0.25 })
    expect(sleep).toHaveBeenCalledWith(waited)
  })

  it('gives up after the configured number of attempts', async () => {
    const transport = scripted([server(), server(), server(), server()])
    await expect(call({ transport })).rejects.toThrow(/upstream fell over/)
    expect(transport.sent).toHaveLength(MODEL_CONFIG.transientRetries + 1)
  })
})

describe('failures that must not be retried', () => {
  it('does not retry a malformed request', async () => {
    // The branch that matters most, and the one a happy-path integration test
    // never reaches: re-sending a 4xx produces the same 4xx at the same cost.
    const transport = scripted([new TransportError('client', 'bad request', 400)])
    await expect(call({ transport })).rejects.toThrow(/bad request/)
    expect(transport.sent).toHaveLength(1)
  })

  it('does not retry a refusal', async () => {
    // A refusal is a decision, not a fault. Asking again spends budget to be
    // told the same thing.
    const transport = scripted([new TransportError('refusal', 'the model declined', 200)])
    await expect(call({ transport })).rejects.toThrow(/declined/)
    expect(transport.sent).toHaveLength(1)
  })

  it('does not retry something it cannot classify', async () => {
    // Retrying an unrecognised throw is how a bug becomes a bill.
    const transport = scripted([new TypeError('cannot read properties of undefined')])
    await expect(call({ transport })).rejects.toThrow(TypeError)
    expect(transport.sent).toHaveLength(1)
  })
})

describe('the token budget', () => {
  it('is checked before dispatch, not tallied after', async () => {
    // A budget that only reports what was spent is an invoice.
    const transport = scripted([ok()], 500)
    const budget = new TokenBudget(100)
    await expect(call({ transport, budget })).rejects.toThrow(BudgetExceededError)
    expect(transport.sent).toHaveLength(0)
  })

  /** Billed like an answer, and retried. Four of them used to fit through one admission. */
  it('holds when no reply can be read', async () => {
    const unreadable = () =>
      new TransportError('server', 'not JSON', undefined, undefined, {
        model: TRIAGE_MODEL,
        usage: { inputTokens: 100, outputTokens: 40 },
      })
    const transport = scripted([unreadable(), unreadable(), unreadable(), unreadable()])
    const budget = new TokenBudget(250)
    await expect(call({ transport, budget })).rejects.toThrow(BudgetExceededError)
    expect(transport.sent).toHaveLength(2)
    expect(budget.ledger.inputTokens).toBe(200)
    expect(budget.spent).toBe(200)
  })

  it('keeps the place of a call that waits out a rate limit, which was not billed', async () => {
    const budget = new TokenBudget(100)
    let refusedMeanwhile = false
    const sleep = (): Promise<void> => {
      refusedMeanwhile = budget.remaining === 0
      return Promise.resolve()
    }
    const limited = new TransportError('rate-limit', 'slow down', 429)
    await call({ transport: scripted([limited, ok()]), budget, sleep })
    expect(refusedMeanwhile).toBe(true)
    expect(budget.spent).toBe(100)
  })

  /** A limit of `NaN` is one no dispatch ever exceeds, so it is refused where it is set. */
  it.each([Number.NaN, Number.POSITIVE_INFINITY, 0, -1])('refuses a limit of %s', (limit) => {
    expect(() => new TokenBudget(limit)).toThrow(RangeError)
  })

  it('accepts the smallest limit that admits anything', () => {
    expect(new TokenBudget(1).remaining).toBe(1)
  })

  it('counts against the model rather than estimating from characters', async () => {
    const transport = scripted([ok()])
    await call({ transport, budget: new TokenBudget(1000) })
    expect(transport.counted).toHaveLength(1)
  })

  it('spends down across calls', async () => {
    const budget = new TokenBudget(250)
    await call({ transport: scripted([ok()]), budget })
    expect(budget.spent).toBe(100)
    expect(budget.remaining).toBe(150)
  })

  it('re-checks before a schema retry, since the corrected prompt is longer', async () => {
    // Checking once against the first attempt is not a budget.
    const transport = scripted([ok({}), ok()], 60)
    const budget = new TokenBudget(100)
    await expect(call({ transport, budget })).rejects.toThrow(BudgetExceededError)
    expect(transport.sent).toHaveLength(1)
  })

  it('names both the request and what was left', async () => {
    const budget = new TokenBudget(30)
    const error = await call({ transport: scripted([ok()]), budget }).catch((e: unknown) => e)
    expect((error as Error).message).toContain('100 input tokens')
    expect((error as Error).message).toContain('30 remain')
  })
})

describe('the usage ledger', () => {
  const refusal = (inputTokens = 90, outputTokens = 4) =>
    new TransportError('refusal', 'the model declined', 200, undefined, {
      model: TRIAGE_MODEL,
      usage: { inputTokens, outputTokens },
    })
  const unreadable = () =>
    new TransportError('server', 'the response was not JSON: hm', undefined, undefined, {
      model: TRIAGE_MODEL,
      usage: { inputTokens: 100, outputTokens: 7 },
    })

  const ledgered = (limit = 1_000_000) => {
    const ledger = new UsageLedger()
    return { ledger, budget: new TokenBudget(limit, ledger) }
  }

  it('holds one answered entry for a call that succeeded first time', async () => {
    const { ledger, budget } = ledgered()
    await call({ transport: scripted([ok()]), budget })
    expect(ledger.dispatches).toEqual([
      {
        promptVersion: 'triage.v1',
        requestModel: TRIAGE_MODEL,
        model: TRIAGE_MODEL,
        result: 'answered',
        inputTokens: 100,
        outputTokens: 40,
      },
    ])
  })

  /**
   * The count admits the dispatch; what the API billed is what the budget is
   * charged. Here the count was 60 and the bill 100, and the budget says 100 —
   * the same number the footer and the span print.
   */
  it('charges the budget what was billed, not what was counted', async () => {
    const { ledger, budget } = ledgered()
    await call({ transport: scripted([ok()], 60), budget })
    expect(budget.spent).toBe(100)
    expect(budget.spent).toBe(ledger.inputTokens)
  })

  it('records a schema retry as a rejected entry, and the call’s figures include it', async () => {
    const { ledger, budget } = ledgered()
    const records: CallRecord[] = []
    const { telemetry } = await call({
      transport: scripted([ok({ owner: 'app_code' }), ok()]),
      budget,
      onCall: (record) => records.push(record),
    })
    expect(ledger.dispatches.map((d) => d.result)).toEqual(['rejected', 'answered'])
    expect(telemetry).toMatchObject({ inputTokens: 200, outputTokens: 80 })
    expect(records[0]).toMatchObject({ inputTokens: 200, outputTokens: 80, costUsd: 0.00006 })
  })

  /** A refusal is a 200 the API bills. Before the ledger, no figure anywhere counted it. */
  it('bills a refusal, and the call’s record says which model refused', async () => {
    const { ledger, budget } = ledgered()
    const records: CallRecord[] = []
    await call({
      transport: scripted([refusal()]),
      budget,
      onCall: (record) => records.push(record),
    }).catch(() => undefined)

    expect(ledger.dispatches).toMatchObject([
      { result: 'refused', model: TRIAGE_MODEL, inputTokens: 90, outputTokens: 4 },
    ])
    expect(budget.spent).toBe(90)
    expect(records[0]).toMatchObject({
      outcome: 'refused',
      responseModel: TRIAGE_MODEL,
      inputTokens: 90,
      outputTokens: 4,
    })
  })

  it('bills a reply with nothing to parse, and the retry after it', async () => {
    const { ledger, budget } = ledgered()
    const { telemetry } = await call({ transport: scripted([unreadable(), ok()]), budget })
    expect(ledger.dispatches.map((d) => d.result)).toEqual(['unreadable', 'answered'])
    expect(telemetry).toMatchObject({ transientFailures: 1, inputTokens: 200, outputTokens: 47 })
  })

  /** It happened, so the list says so; nothing was billed, so it costs the budget nothing. */
  it('records a send that got no response, at zero tokens', async () => {
    const { ledger, budget } = ledgered()
    await call({
      transport: scripted([new TransportError('rate-limit', 'slow down', 429), ok()]),
      budget,
    })
    expect(ledger.dispatches).toMatchObject([
      { result: 'unanswered', inputTokens: 0, outputTokens: 0 },
      { result: 'answered', inputTokens: 100 },
    ])
    expect(ledger.dispatches[0]).not.toHaveProperty('model')
    expect(budget.spent).toBe(100)
  })

  it('records nothing for a call the budget refused, because nothing was sent', async () => {
    const { ledger, budget } = ledgered(100)
    await expect(call({ transport: scripted([ok()], 500), budget })).rejects.toThrow(
      BudgetExceededError,
    )
    expect(ledger.dispatches).toEqual([])
  })

  /**
   * Two calls admitted at once must each see the other's count. Charging only
   * from the ledger would let both through on a ledger neither had written to.
   */
  it('holds a call’s count against the budget while it is in flight', async () => {
    let answer: (response: ModelResponse) => void = () => undefined
    const slow: Transport = {
      countInputTokens: () => Promise.resolve(100),
      send: () =>
        new Promise<ModelResponse>((resolve) => {
          answer = resolve
        }),
    }
    const { budget } = ledgered(150)

    const first = call({ transport: slow, budget })
    await vi.waitFor(() => {
      expect(budget.spent).toBe(100)
    })
    await expect(call({ transport: scripted([ok()]), budget })).rejects.toThrow(BudgetExceededError)

    answer(ok())
    await first
    expect(budget.spent).toBe(100)
  })

  it('releases a hold once, however many times it is released', () => {
    const budget = new TokenBudget(100)
    const release = budget.reserve(60)
    release()
    release()
    expect(budget.spent).toBe(0)
    expect(budget.remaining).toBe(100)
  })

  /**
   * Without a budget a call still has a ledger — its own, unbounded — so the
   * figures on its records are the same sums as anywhere else.
   */
  it('prices a call that was given no budget the same way', async () => {
    const records: CallRecord[] = []
    await call({ transport: scripted([ok()]), onCall: (record) => records.push(record) })
    expect(records[0]).toMatchObject({ inputTokens: 100, outputTokens: 40, costUsd: 0.00003 })
  })

  it('leaves the cost off a call whose model has no price', async () => {
    const records: CallRecord[] = []
    await call({
      transport: scripted([{ ...ok(), model: 'claude-unreleased-9' }]),
      onCall: (record) => records.push(record),
    })
    expect(records[0]).toMatchObject({ responseModel: 'claude-unreleased-9', inputTokens: 100 })
    expect(records[0]).not.toHaveProperty('costUsd')
  })
})

describe('the record every call leaves, however it ends', () => {
  /**
   * `onTelemetry` fires only on success, because it feeds the cost figures.
   * `onCall` is what a span is built from, and the calls worth a span are the
   * ones that did not succeed — so it has to fire on every exit.
   */
  const observed = async (
    deps: Partial<CallDeps> & { transport: Transport },
  ): Promise<CallRecord | undefined> => {
    const records: CallRecord[] = []
    await call({ ...deps, onCall: (record) => records.push(record) }).catch(() => undefined)
    expect(records).toHaveLength(1)
    return records[0]
  }

  it('describes a success, with its timing', async () => {
    let clock = 1_000
    const record = await observed({
      transport: scripted([ok()]),
      now: () => (clock += 250),
    })
    expect(record).toEqual({
      promptVersion: 'triage.v1',
      schemaName: 'Classification',
      requestModel: TRIAGE_MODEL,
      responseModel: TRIAGE_MODEL,
      maxTokens: MODEL_CONFIG.maxTokens,
      outcome: 'ok',
      attempts: 1,
      schemaViolations: 0,
      transientFailures: 0,
      inputTokens: 100,
      outputTokens: 40,
      // 100 in at $0.10/M and 40 out at $0.50/M, priced from the ledger entry.
      costUsd: 0.00003,
      startedAt: 1_250,
      // Read twice after the start: once for CallTelemetry, once here.
      durationMs: 500,
    })
  })

  it('keeps the tokens a call spent on answers it then rejected', async () => {
    const record = await observed({ transport: scripted([ok({}), ok({}), ok({})]) })
    expect(record).toMatchObject({
      outcome: 'schema-invalid',
      attempts: 3,
      schemaViolations: 3,
      inputTokens: 300,
      outputTokens: 120,
    })
    expect(record?.error).toBeInstanceOf(SchemaViolationError)
  })

  it('names a refusal as a refusal, not as a fault', async () => {
    const record = await observed({
      transport: scripted([new TransportError('refusal', 'the model declined', 200)]),
    })
    expect(record?.outcome).toBe('refused')
    expect(record).not.toHaveProperty('responseModel')
  })

  it('names a budget refusal apart from both', async () => {
    const record = await observed({
      transport: scripted([ok()], 500),
      budget: new TokenBudget(100),
    })
    expect(record).toMatchObject({ outcome: 'budget', attempts: 0, inputTokens: 0 })
  })

  it('calls anything else an error, with the retries it took to get there', async () => {
    const record = await observed({
      transport: scripted([
        new TransportError('rate-limit', '429', 429),
        new TransportError('client', 'bad request', 400),
      ]),
    })
    expect(record).toMatchObject({ outcome: 'error', transientFailures: 1 })
  })

  /** Instrumentation that can turn a classification into a failed row changes what it measures. */
  it('ignores an observer that throws', async () => {
    const { value } = await call({
      transport: scripted([ok()]),
      onCall: () => {
        throw new Error('the span exporter is broken')
      },
    })
    expect(value.owner).toBe('app_code')
  })

  it.each([
    [new BudgetExceededError(1, 0, 0), 'budget'],
    [new SchemaViolationError('triage', 3, ''), 'schema-invalid'],
    [new TransportError('refusal', 'no', 200), 'refused'],
    [new TransportError('server', 'down', 503), 'error'],
    [new Error('anything'), 'error'],
  ] as const)('maps %s to %s', (error, outcome) => {
    expect(callOutcome(error)).toBe(outcome)
  })
})

describe('MODEL_CONFIG', () => {
  it('pins a model rather than tracking whatever is newest', () => {
    // A model change moves every number in eval/report.md, so it happens in a
    // reviewable commit with an eval run attached — never via a dependency bump.
    expect(MODEL_CONFIG.models).toEqual({
      triage: 'claude-haiku-5-5',
      'root-cause': 'claude-opus-5-5',
      'fix-suggestion': 'claude-opus-5-5',
    })
  })

  it('gives an agent its own model, and the settings all three share', () => {
    const { models, ...shared } = MODEL_CONFIG
    for (const agent of ['triage', 'root-cause', 'fix-suggestion'] as const) {
      expect(configOf(agent)).toEqual({ ...shared, model: models[agent] })
    }
    expect(withModel('claude-haiku-4-5')).toEqual({ ...shared, model: 'claude-haiku-4-5' })
  })

  it('leaves room for thinking and the answer together', () => {
    // max_tokens caps both on this model tier; a tight budget truncates the
    // answer the model was deliberating about.
    expect(MODEL_CONFIG.maxTokens).toBeGreaterThanOrEqual(4000)
  })

  it('sends no sampling parameters, which this model rejects', async () => {
    const transport = scripted([ok()])
    await call({ transport })
    expect(transport.sent[0]).not.toHaveProperty('temperature')
    expect(transport.sent[0]).not.toHaveProperty('topP')
  })
})
