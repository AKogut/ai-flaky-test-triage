import type { AnalysedTest, Analysis, ClassificationInput } from '@sentra/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TokenBudget, type CallRecord } from './model-client.js'
import { runPipeline, type PipelineDeps } from './pipeline.js'
import { parseArgs } from './run.js'
import {
  TransportError,
  type ModelRequest,
  type ModelResponse,
  type Transport,
} from './transport.js'

/**
 * The wiring, which is where the interesting bugs live.
 *
 * Each agent is covered by its own file. What is only visible here is what
 * happens between them: whether one test's API error takes the run down, whether
 * the budget stops dispatch before it spends rather than after, and whether the
 * downstream agents run when nobody has calibrated the classifier.
 */

const CLASSIFICATION = {
  owner: 'app_code',
  determinism: 'intermittent',
  confidence: 0.9,
  reasoning: 'the diff changes the reducer the failing assertion reads',
  evidence: ['expected 3 to equal 4'],
}
const ROOT_CAUSE = {
  hypothesis: 'Whichever response arrives last wins.',
  implicatedFiles: ['app/board.ts'],
  implicatedSymbols: ['reconcile'],
  mechanism: 'race',
  confidence: 0.8,
}
const FIX = {
  summary: 'Discard responses that are not the newest.',
  approach: 'Tag each fetch with an increasing id and ignore stale replies.',
  risks: ['Callers relying on every response being applied will see some discarded'],
}

/** Replies by schema name — the only agent marker the request carries. */
function stub(
  over: { fail?: (n: number) => Error | undefined } = {},
): Transport & { sent: ModelRequest[] } {
  const sent: ModelRequest[] = []
  return {
    sent,
    countInputTokens: () => Promise.resolve(100),
    send: (request): Promise<ModelResponse> => {
      sent.push(request)
      const failure = over.fail?.(sent.length)
      if (failure !== undefined) return Promise.reject(failure)
      const raw =
        request.schemaName === 'root_cause'
          ? ROOT_CAUSE
          : request.schemaName === 'fix_suggestion'
            ? FIX
            : CLASSIFICATION
      return Promise.resolve({
        raw,
        stopReason: 'end_turn',
        model: 'claude-opus-5',
        usage: { inputTokens: 100, outputTokens: 30 },
      })
    },
  }
}

const test = (testId: string, flaky = 0.5): AnalysedTest => ({
  result: {
    testId,
    title: testId,
    file: `tests/e2e/${testId}.spec.ts`,
    status: 'failed',
    attempts: 1,
    flakyWithinRun: false,
    durationMs: 1,
    annotations: [],
    error: { message: 'expected 3 to equal 4' },
  },
  signal: {
    testId,
    flakinessScore: flaky,
    consecutiveFailures: 1,
    totalRuns: 20,
    firstSeenAt: '2026-08-01T00:00:00.000Z',
    lastPassedAt: null,
    statusHistory: 'PF',
    isNew: false,
  },
})

const analysis = (tests: AnalysedTest[]): Analysis => ({
  schemaVersion: 1,
  runId: 'r',
  commitSha: 'abc1234',
  branch: 'main',
  analysedAt: '2026-08-18T00:00:00.000Z',
  historyAvailable: true,
  historyDepth: 20,
  tests,
})

type DepsOverride = { [K in keyof PipelineDeps]?: PipelineDeps[K] | undefined }

const deps = (transport: Transport, over: DepsOverride = {}): PipelineDeps =>
  ({
    triage: { transport, system: 'triage', promptVersion: 'triage.v1' },
    rootCause: {
      transport,
      system: 'root cause',
      promptVersion: 'root-cause.v1',
      exists: () => true,
    },
    fixSuggestion: { transport, system: 'fix', promptVersion: 'fix-suggestion.v1' },
    threshold: 0.7,
    budget: new TokenBudget(1_000_000),
    inputFor: (t): ClassificationInput => ({ historyAvailable: true, subject: t }),
    concurrency: 2,
    ...over,
  }) as PipelineDeps

describe('driving the three agents', () => {
  it('classifies every failure and keeps the work order', async () => {
    const result = await runPipeline(analysis([test('b', 0.1), test('a', 0.9)]), deps(stub()))
    expect(result.triaged.map((r) => r.test.result.testId)).toEqual(['a', 'b'])
    expect(result.triaged.every((r) => r.classification !== undefined)).toBe(true)
  })

  /** #461: three browsers were three verdicts and three hypotheses, each paid for. */
  it('asks once about the same failure in several projects', async () => {
    const transport = stub()
    const inProject = (project: string): AnalysedTest => {
      const { result, signal } = test('board')
      const title = `[${project}] › board`
      return { result: { ...result, title, testId: title, project }, signal }
    }
    const tests = ['chromium', 'firefox', 'webkit'].map(inProject)
    const result = await runPipeline(analysis(tests), deps(transport))
    expect(transport.sent.map(({ schemaName }) => schemaName)).toEqual([
      'classification',
      'root_cause',
      'fix_suggestion',
    ])
    expect(result.triaged).toHaveLength(1)
    expect(result.triaged[0]).toMatchObject({ test: tests[0], alsoIn: tests.slice(1) })
  })

  it('runs root cause and fix suggestion above the threshold', async () => {
    const result = await runPipeline(analysis([test('a')]), deps(stub()))
    expect(result.triaged[0]?.rootCause?.mechanism).toBe('race')
    expect(result.triaged[0]?.fixSuggestion?.risks).toHaveLength(1)
  })

  /**
   * The refusal `root-cause.ts` is built around, seen from the pipeline: with no
   * calibration published there is no threshold, so no hypothesis is produced at
   * all — however confident the classifier sounded.
   */
  it('produces no hypothesis when nobody has calibrated the classifier', async () => {
    const result = await runPipeline(analysis([test('a')]), deps(stub(), { threshold: null }))
    expect(result.triaged[0]?.classification).toBeDefined()
    expect(result.triaged[0]?.rootCause).toBeUndefined()
    expect(result.triaged[0]?.fixSuggestion).toBeUndefined()
  })

  it('stops after triage when the downstream agents are not configured', async () => {
    const result = await runPipeline(
      analysis([test('a')]),
      deps(stub(), { rootCause: undefined, fixSuggestion: undefined }),
    )
    expect(result.triaged[0]?.classification).toBeDefined()
    expect(result.triaged[0]?.rootCause).toBeUndefined()
  })

  /** Two tests, one diff: the cut is the same for both, the secret is in one of them. */
  it('carries what was cut or redacted from each test’s own evidence', async () => {
    const result = await runPipeline(
      analysis([test('a', 0.9), test('b', 0.1)]),
      deps(stub(), {
        inputFor: (t): ClassificationInput => ({
          historyAvailable: true,
          subject: t,
          diff: `diff --git a/app/x.ts b/app/x.ts\n${'+a line of patch\n'.repeat(1_000)}`,
          ...(t.result.testId === 'b' ? { testSource: 'const token = "abcdefghijkl"' } : {}),
        }),
      }),
    )
    const cut: unknown = expect.stringMatching(/^diff: \d+ of 170\d\d characters cut$/)
    expect(result.triaged.map((row) => [row.test.result.testId, row.evidenceNotes])).toEqual([
      ['a', [cut]],
      ['b', ['test source: 1 value(s) redacted as possible secrets', cut]],
    ])
  })

  it('has nothing to say about evidence that arrived whole', async () => {
    const result = await runPipeline(analysis([test('a')]), deps(stub()))
    expect(result.triaged[0]?.evidenceNotes).toEqual([])
  })

  it('reports a run where everything worked as not degraded', async () => {
    expect((await runPipeline(analysis([test('a')]), deps(stub()))).degraded).toBe(false)
  })

  it('does nothing at all for a run with nothing to triage', async () => {
    const transport = stub()
    const result = await runPipeline(analysis([]), deps(transport))
    expect(transport.sent).toEqual([])
    expect(result.triaged).toEqual([])
  })

  /**
   * Only the two that explain a verdict, and only for a verdict that qualifies:
   * the files are read when they are needed, and triage is never shown them.
   */
  it('hands the source of the code to root cause and fix suggestion, not to triage', async () => {
    const transport = stub()
    const asked: string[] = []
    const sourceFor = (t: AnalysedTest) => {
      asked.push(t.result.testId)
      return [{ path: 'app/board.ts', text: 'export const reconcile = () => 0' }]
    }
    await runPipeline(analysis([test('a')]), deps(transport, { sourceFor }))
    expect(
      transport.sent.map(({ schemaName, prompt }) => [schemaName, prompt.includes('reconcile =')]),
    ).toEqual([
      ['classification', false],
      ['root_cause', true],
      ['fix_suggestion', true],
    ])
    expect(asked).toEqual(['a'])

    await runPipeline(analysis([test('b')]), deps(transport, { sourceFor, threshold: 0.95 }))
    expect(asked).toEqual(['a'])
  })

  /** One span per agent call: the record has to reach every agent, not only the first. */
  it('reports every call of all three agents to onCall', async () => {
    const calls: CallRecord[] = []
    await runPipeline(analysis([test('a')]), deps(stub(), { onCall: (call) => calls.push(call) }))
    expect(calls.map((call) => call.promptVersion)).toEqual([
      'triage.v1',
      'root-cause.v1',
      'fix-suggestion.v1',
    ])
  })
})

describe('when one call fails', () => {
  /**
   * The pipeline analyses CI failures. Being unavailable exactly when CI is
   * unhealthy would be a poor joke, so one test's error is one row.
   */
  it('the rest of the run still finishes', async () => {
    const result = await runPipeline(
      analysis([test('a', 0.9), test('b', 0.5), test('c', 0.1)]),
      deps(stub({ fail: (n) => (n === 1 ? new Error('429 rate limited') : undefined) }), {
        concurrency: 1,
        rootCause: undefined,
        fixSuggestion: undefined,
      }),
    )
    expect(result.triaged.filter((r) => r.classification !== undefined)).toHaveLength(2)
    expect(result.triaged.filter((r) => r.unclassified !== undefined)).toHaveLength(1)
  })

  /** A missing row reads as "nothing was wrong with this test", the opposite of the truth. */
  it('the failure is a row with a reason, not a gap', async () => {
    const result = await runPipeline(
      analysis([test('a')]),
      deps(stub({ fail: () => new Error('429 rate limited') })),
    )
    expect(result.triaged).toHaveLength(1)
    expect(result.triaged[0]?.unclassified).toMatchObject({ reason: 'error' })
    expect(result.triaged[0]?.unclassified?.detail).toContain('429')
    expect(result.degraded).toBe(true)
  })
})

describe('when no call is answered', () => {
  const ten = analysis(Array.from({ length: 10 }, (_, i) => test(`t${String(i)}`, 1 - i / 10)))
  // Not one the client retries, so the test waits for nothing.
  const down = (): Error => new TransportError('client', '403 the key is disabled', 403)

  it('stops asking after four, and gives the first error', async () => {
    const transport = stub({ fail: down })
    const result = await runPipeline(ten, deps(transport, { concurrency: 1 }))
    expect(transport.sent).toHaveLength(4)
    expect(result.unanswered).toBe('403 the key is disabled')
    expect(result.triaged[9]?.unclassified).toEqual({
      reason: 'not-dispatched',
      detail: 'the model answered no call before this test was reached',
    })
  })

  it('goes on once there has been one answer, however many fail after it', async () => {
    const transport = stub({ fail: (n) => (n === 1 ? undefined : down()) })
    const only = { concurrency: 1, rootCause: undefined, fixSuggestion: undefined }
    const result = await runPipeline(ten, deps(transport, only))
    expect(transport.sent).toHaveLength(10)
    expect(result.unanswered).toBeUndefined()
  })

  /** #473: one early answer used to turn the rule off, and 100 failures took hours. */
  describe('and it did answer before', () => {
    const gone = (): Error => new TransportError('server', 'Request timed out.')
    const triageOnly = (transport: Transport, over: DepsOverride = {}): PipelineDeps =>
      deps(transport, { concurrency: 1, rootCause: undefined, fixSuggestion: undefined, ...over })
    const gapsOf = async (run: ReturnType<typeof runPipeline>): Promise<(string | undefined)[]> => {
      await vi.runAllTimersAsync()
      return (await run).triaged.map(({ unclassified }) => unclassified?.detail)
    }
    // Each call waits between its tries.
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it('stops after four calls in a row without a reply, and says so', async () => {
      const transport = stub({ fail: (n) => (n === 1 ? undefined : gone()) })
      const gaps = await gapsOf(runPipeline(ten, triageOnly(transport)))
      expect(gaps.slice(0, 6)).toEqual([
        undefined,
        ...Array<string>(4).fill('Request timed out.'),
        'the model stopped answering before this test was reached',
      ])
      expect(transport.sent).toHaveLength(1 + 4 * 4)
    })

    it('goes on when an answer comes between them', async () => {
      // Four tries a call, so every second test is answered.
      const tries = new Map<string, number>()
      const transport = stub()
      const send = transport.send.bind(transport)
      transport.send = (request) => {
        const index = [...tries.keys()].indexOf(request.prompt)
        const known = index === -1 ? tries.size : index
        tries.set(request.prompt, (tries.get(request.prompt) ?? 0) + 1)
        return known % 2 === 0 ? send(request) : Promise.reject(gone())
      }
      const gaps = await gapsOf(runPipeline(ten, triageOnly(transport)))
      expect(gaps.filter((detail) => detail === 'Request timed out.')).toHaveLength(5)
      expect(gaps.filter((detail) => detail === undefined)).toHaveLength(5)
    })

    it('starts nothing once the run has taken fifteen minutes', async () => {
      let minutes = 0
      const transport = stub()
      const send = transport.send.bind(transport)
      transport.send = (request) => {
        minutes += 5
        return send(request)
      }
      const now = (): number => minutes * 60_000
      const gaps = await gapsOf(runPipeline(ten, triageOnly(transport, { now })))
      expect(gaps.filter((detail) => detail === undefined)).toHaveLength(3)
      expect(gaps[3]).toBe('the run had taken 15 minutes before this test was reached')
    })
  })

  it('does not take a budget too small for one call for a silent API', async () => {
    const result = await runPipeline(ten, deps(stub(), { budget: new TokenBudget(10) }))
    expect(result.unanswered).toBeUndefined()
  })
})

/** The agents in the order they were called, by the schema each answers in. */
const order = (transport: { sent: ModelRequest[] }): string[] =>
  transport.sent.map(({ schemaName }) => schemaName)

describe('verdicts before hypotheses', () => {
  it('classifies every test before it explains any of them', async () => {
    const transport = stub()
    await runPipeline(
      analysis([test('a', 0.9), test('b', 0.1)]),
      deps(transport, { concurrency: 1 }),
    )
    expect(order(transport)).toEqual([
      'classification',
      'classification',
      'root_cause',
      'fix_suggestion',
      'root_cause',
      'fix_suggestion',
    ])
  })

  /** In one pass the first essay would have been paid for with the last verdict. */
  it('spends a small budget on verdicts, and says which have no hypothesis', async () => {
    const transport = stub()
    const result = await runPipeline(
      analysis([test('a', 0.9), test('b', 0.5), test('c', 0.1)]),
      // 100 tokens a call: three verdicts, and no room for the first hypothesis.
      deps(transport, { budget: new TokenBudget(350), concurrency: 1 }),
    )
    expect(order(transport)).toEqual(['classification', 'classification', 'classification'])
    expect(result.triaged.every((row) => row.classification !== undefined)).toBe(true)
    expect(result.triaged.map((row) => row.unexplained?.reason)).toEqual([
      'budget',
      'not-dispatched',
      'not-dispatched',
    ])
    expect(result.degraded).toBe(true)
  })
})

describe('when an explanation fails', () => {
  /** A stub whose answer to one schema is an error, or an answer the schema refuses. */
  const failingOn = (schema: string): ReturnType<typeof stub> => {
    const inner = stub()
    return {
      ...inner,
      send: async (request) => {
        const response = await inner.send(request)
        if (request.schemaName === schema) throw new Error('529 overloaded')
        return response
      },
    }
  }

  /** The verdict was reached before the hypothesis was asked for, and it is still right. */
  it('keeps the verdict when root cause fails, and asks for no fix', async () => {
    const transport = failingOn('root_cause')
    const result = await runPipeline(analysis([test('a')]), deps(transport))
    const [row] = result.triaged
    expect(row?.classification?.owner).toBe('app_code')
    expect(row?.unclassified).toBeUndefined()
    expect(row?.rootCause).toBeUndefined()
    expect(row?.unexplained).toEqual({ reason: 'error', detail: '529 overloaded' })
    expect(order(transport)).not.toContain('fix_suggestion')
    expect(result.degraded).toBe(true)
  })

  it('keeps the hypothesis when only the fix fails', async () => {
    const result = await runPipeline(analysis([test('a')]), deps(failingOn('fix_suggestion')))
    const [row] = result.triaged
    expect(row?.rootCause?.mechanism).toBe('race')
    expect(row?.fixSuggestion).toBeUndefined()
    expect(row?.unexplained).toMatchObject({ reason: 'error' })
  })

  it('goes on to the next verdict', async () => {
    let refused = false
    const inner = stub()
    const transport: Transport = {
      ...inner,
      send: (request) => {
        if (request.schemaName !== 'root_cause' || refused) return inner.send(request)
        refused = true
        return Promise.reject(new Error('529 overloaded'))
      },
    }
    const result = await runPipeline(
      analysis([test('a', 0.9), test('b', 0.1)]),
      deps(transport, { concurrency: 1 }),
    )
    expect(result.triaged.map((row) => row.rootCause !== undefined)).toEqual([false, true])
  })

  /** Below the threshold nothing was owed, so nothing is missing. */
  it('is not what a verdict below the threshold is', async () => {
    const result = await runPipeline(analysis([test('a')]), deps(stub(), { threshold: 0.95 }))
    expect(result.triaged[0]?.rootCause).toBeUndefined()
    expect(result.triaged[0]?.unexplained).toBeUndefined()
    expect(result.degraded).toBe(false)
  })
})

describe('the token budget', () => {
  /**
   * Distinguished from an API error on purpose: one means the run was too big
   * for its allowance, the other means something broke, and they need different
   * things done about them.
   */
  it('reports exhaustion as its own reason', async () => {
    const result = await runPipeline(
      analysis([test('a'), test('b')]),
      deps(stub(), {
        budget: new TokenBudget(150),
        concurrency: 1,
        rootCause: undefined,
        fixSuggestion: undefined,
      }),
    )
    const reasons = result.triaged.map((r) => r.unclassified?.reason)
    expect(reasons).toContain('budget')
    expect(result.degraded).toBe(true)
  })

  /**
   * Checked before dispatch, so the run stops starting calls rather than
   * discovering the limit through one that already spent money.
   */
  it('stops dispatching once it is gone, and says which tests were never reached', async () => {
    const transport = stub()
    const result = await runPipeline(
      analysis([test('a'), test('b'), test('c'), test('d')]),
      deps(transport, {
        budget: new TokenBudget(260),
        concurrency: 1,
        rootCause: undefined,
        fixSuggestion: undefined,
      }),
    )
    expect(transport.sent.length).toBeLessThan(4)
    expect(result.triaged.map((r) => r.unclassified?.reason)).toContain('not-dispatched')
    expect(result.triaged).toHaveLength(4)
  })

  /**
   * What the default is for: the failures this repository plants, at the size of
   * the larger diff measured. At 200,000 the same run explained none of them,
   * which is what #410 ran into.
   */
  it('holds twenty failures by default, with eleven of them explained', async () => {
    const answers = async (limit: number) => {
      const replies = stub()
      let verdicts = 0
      const transport: Transport = {
        countInputTokens: () => Promise.resolve(11_309),
        send: async (request) => {
          const response = await replies.send(request)
          const usage = { inputTokens: 11_309, outputTokens: 1_000 }
          if (['root_cause', 'fix_suggestion'].includes(request.schemaName)) {
            return { ...response, usage }
          }
          verdicts += 1
          const owner = verdicts <= 11 ? 'app_code' : 'test_code'
          return { ...response, raw: { ...CLASSIFICATION, owner }, usage }
        },
      }
      const failures = Array.from({ length: 20 }, (_, i) => test(`t${String(i)}`))
      const { triaged } = await runPipeline(
        analysis(failures),
        deps(transport, { budget: new TokenBudget(limit) }),
      )
      return {
        verdicts: triaged.filter((r) => r.classification !== undefined).length,
        rootCauses: triaged.filter((r) => r.rootCause !== undefined).length,
        fixes: triaged.filter((r) => r.fixSuggestion !== undefined).length,
      }
    }

    expect(await answers(parseArgs([]).budget)).toEqual({ verdicts: 20, rootCauses: 11, fixes: 11 })
    expect(await answers(200_000)).toMatchObject({ rootCauses: 0, fixes: 0 })
  })
})
