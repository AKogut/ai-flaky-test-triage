import type { ClassificationInput } from '@sentra/contracts'
import { loadPrompt } from '@sentra/prompts'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { PAGE_NOTE, STEPS_NOTE } from './context.js'
import {
  BudgetExceededError,
  SchemaViolationError,
  TokenBudget,
  type CallTelemetry,
  withModel,
} from './model-client.js'
import {
  TransportError,
  type ModelRequest,
  type ModelResponse,
  type Transport,
} from './transport.js'
import { triage, unverified } from './triage.js'

const VALID = {
  owner: 'app_code',
  determinism: 'intermittent',
  confidence: 0.6,
  reasoning: 'the diff changes the reducer the failing assertion reads',
  evidence: ['expected 3 to equal 4'],
}

/** Records what the agent sent and replies with whatever the test scripted. */
function stub(reply: unknown = VALID): Transport & { sent: ModelRequest[] } {
  const sent: ModelRequest[] = []
  return {
    sent,
    countInputTokens: () => Promise.resolve(120),
    send: (request): Promise<ModelResponse> => {
      sent.push(request)
      if (reply instanceof Error) return Promise.reject(reply)
      return Promise.resolve({
        raw: reply,
        stopReason: 'end_turn',
        model: 'claude-opus-5',
        usage: { inputTokens: 120, outputTokens: 40 },
      })
    },
  }
}

const input = (over: Partial<ClassificationInput> = {}): ClassificationInput => ({
  historyAvailable: true,
  subject: {
    result: {
      testId: 'app/board.spec.ts›renders',
      title: 'board › renders the card',
      file: 'app/board.spec.ts',
      status: 'failed',
      attempts: 2,
      flakyWithinRun: false,
      durationMs: 1234,
      annotations: [],
      error: { message: 'expected 3 to equal 4', stack: '    at app/board.ts:12:4' },
    },
    signal: {
      testId: 'app/board.spec.ts›renders',
      flakinessScore: 0.25,
      consecutiveFailures: 3,
      totalRuns: 40,
      firstSeenAt: '2026-04-02T07:31:19.000Z',
      lastPassedAt: '2026-08-06T11:14:02.000Z',
      statusHistory: 'PPPFFF',
      isNew: false,
    },
  },
  ...over,
})

const deps = (transport: Transport): Parameters<typeof triage>[1] => ({
  transport,
  system: 'You classify test failures.',
  promptVersion: 'triage.v1',
})

describe('the triage agent', () => {
  it('returns a schema-validated classification', async () => {
    const result = await triage(input(), deps(stub()))
    expect(result.classification).toEqual(VALID)
  })

  it('sends the assembled context as the user message, and the prompt as the system one', async () => {
    const transport = stub()
    await triage(input(), deps(transport))

    const request = transport.sent[0]
    expect(request?.system).toBe('You classify test failures.')
    expect(request?.prompt).toContain('MEASURED SIGNALS')
    expect(request?.prompt).toContain('[BEGIN UNTRUSTED DATA: errorMessage]')
  })

  it('records the prompt version, which is what makes a number attributable', async () => {
    const transport = stub()
    const result = await triage(input(), deps(transport))
    expect(transport.sent[0]?.promptVersion).toBe('triage.v1')
    expect(result.telemetry.promptVersion).toBe('triage.v1')
  })

  it('names the test in the label, so an error says which one failed', async () => {
    const result = await triage(input(), deps(stub()))
    expect(result.telemetry.label).toContain('app/board.spec.ts›renders')
  })

  it('returns what the model was shown, so a wrong answer can be read against it', async () => {
    const result = await triage(input(), deps(stub()))
    expect(result.bundle.facts.length).toBeGreaterThan(0)
  })

  it('passes ablation options through to the assembler', async () => {
    const transport = stub()
    await triage(input(), { ...deps(transport), context: { include: { errorStack: false } } })
    expect(transport.sent[0]?.prompt).toContain('Withheld from this run on purpose')
  })

  /**
   * The two axes are orthogonal by construction and the agent does nothing to
   * couple them. The failure this guards against is a well-meant "if it is
   * test_code it is probably intermittent" appearing here later — the collapse
   * the eval reports per axis exists to detect, which it cannot do if the code
   * enforces it.
   */
  it('returns each axis exactly as the model gave it', async () => {
    const odd = { ...VALID, owner: 'environment', determinism: 'deterministic' }
    const result = await triage(input(), deps(stub(odd)))
    expect(result.classification.owner).toBe('environment')
    expect(result.classification.determinism).toBe('deterministic')
  })
})

describe('the page at the failure, and the steps that led to it', () => {
  const given = input()
  const { result } = given.subject
  const error = { message: 'not found', steps: '1. Click', page: '- button "Completed"' }
  const seen = { ...result, error }
  const asked = async (promptVersion: string): Promise<string> => {
    const transport = stub()
    await triage(
      { ...given, subject: { ...given.subject, result: seen } },
      { ...deps(transport), promptVersion },
    )
    return transport.sent[0]?.prompt ?? ''
  }

  it.each(['triage.v1', 'triage.v2'])('are not sent to %s, written before them', async (old) => {
    expect(await asked(old)).not.toMatch(/pageSnapshot|testSteps/)
  })

  it.each(['triage.v3', 'triage.v4'])('are the page alone to %s', async (version) => {
    expect(await asked(version)).toContain('pageSnapshot')
    expect(await asked(version)).not.toContain('testSteps')
  })

  it('are sent to a prompt that says what they are', async () => {
    expect(await asked('triage.v3')).toContain('- button "Completed"')
    expect(await asked('triage.v3')).not.toContain(PAGE_NOTE)
    expect(loadPrompt('triage.v3').system).toContain('`pageSnapshot`')
  })

  it.each(['triage.v4', 'triage.v5'])('are explained beside them to %s', async (version) => {
    expect(await asked(version)).toContain(PAGE_NOTE)
    expect(await asked(version)).toContain('- button "Completed"')
    expect(loadPrompt(version).system).toBe(loadPrompt('triage.v2').system)
  })

  it('are in the order they happened in, the steps first', async () => {
    const prompt = await asked('triage.v5')
    const places = [STEPS_NOTE, '1. Click', PAGE_NOTE, error.page].map((text) =>
      prompt.indexOf(text),
    )
    expect(places).not.toContain(-1)
    expect(places).toEqual(places.toSorted((a, b) => a - b))
  })
})

describe('what the caller can override', () => {
  it('takes a model configuration', async () => {
    const transport = stub()
    await triage(input(), {
      ...deps(transport),
      config: { ...withModel('claude-haiku-4-5'), maxTokens: 1000 },
    })
    expect(transport.sent[0]?.model).toBe('claude-haiku-4-5')
    expect(transport.sent[0]?.maxTokens).toBe(1000)
  })

  it('reports telemetry to a caller that asked for it', async () => {
    const seen: CallTelemetry[] = []
    await triage(input(), { ...deps(stub()), onTelemetry: (t) => seen.push(t) })
    expect(seen).toHaveLength(1)
    expect(seen[0]?.promptVersion).toBe('triage.v1')
  })
})

describe('typed failures', () => {
  it('surfaces a schema violation as a typed error', async () => {
    const nonsense = { owner: 'whatever', determinism: 'sometimes' }
    await expect(triage(input(), deps(stub(nonsense)))).rejects.toBeInstanceOf(SchemaViolationError)
  })

  it('surfaces a refusal without retrying it', async () => {
    const transport = stub(new TransportError('refusal', 'the model declined'))
    await expect(triage(input(), deps(transport))).rejects.toBeInstanceOf(TransportError)
    expect(transport.sent).toHaveLength(1)
  })

  it('stops on the budget rather than spending past it', async () => {
    const budget = new TokenBudget(10)
    await expect(triage(input(), { ...deps(stub()), budget })).rejects.toBeInstanceOf(
      BudgetExceededError,
    )
  })
})

// ---------------------------------------------------------------------------
// Evidence verification
// ---------------------------------------------------------------------------

/**
 * A fabricated quotation is the most damaging thing this agent can produce,
 * because it reads exactly like the ones that are real. The number has to mean
 * "invented" rather than "reformatted", or nobody will act on it.
 */
describe('verifying quoted evidence', () => {
  const shown =
    'MEASURED SIGNALS\n\n- status: failed\n\nexpected 3\nto equal 4\n    at board.ts:1:1'

  it('accepts a quotation that is in the input', () => {
    expect(unverified(['at board.ts:1:1'], shown)).toEqual([])
  })

  it('accepts one the model re-wrapped', () => {
    expect(unverified(['expected 3 to equal 4'], shown)).toEqual([])
  })

  it.each(['...', '…'])('accepts an elision written with %s', (dots) => {
    expect(unverified([`expected 3 ${dots} board.ts:1:1`], shown)).toEqual([])
  })

  it('requires the elided segments in order', () => {
    expect(unverified(['board.ts:1:1 ... expected 3'], shown)).toHaveLength(1)
  })

  it('reports a quotation that is not there', () => {
    expect(unverified(['expected 7 to equal 9'], shown)).toEqual(['expected 7 to equal 9'])
  })

  it('reports an empty quotation rather than accepting it', () => {
    expect(unverified(['   '], shown)).toEqual(['   '])
  })

  it('reports only the invented ones', () => {
    expect(unverified(['expected 3', 'invented entirely'], shown)).toEqual(['invented entirely'])
  })

  it('runs on every classification, not on request', async () => {
    const fabricating = { ...VALID, evidence: ['a line nobody wrote'] }
    const result = await triage(input(), deps(stub(fabricating)))
    expect(result.unverifiedEvidence).toEqual(['a line nobody wrote'])
  })

  /**
   * Reported rather than rejected: throwing away an otherwise usable
   * classification would hide the rate, and the rate is the thing worth knowing.
   */
  it('does not reject a classification for it', async () => {
    const fabricating = { ...VALID, evidence: ['a line nobody wrote'] }
    const result = await triage(input(), deps(stub(fabricating)))
    expect(result.classification.owner).toBe('app_code')
  })
})

/**
 * `unverified` as it was before the elision split lost its `\s*`, kept as the
 * reference the new split is checked against. Do not tidy it: it is the spec.
 */
function unverifiedBefore(quotes: readonly string[], shown: string): string[] {
  const flatten = (text: string): string => text.replace(/\s+/g, ' ').trim()
  const contains = (haystack: string, quote: string): boolean => {
    const segments = flatten(quote)
      .split(/\s*(?:\.\.\.|…)\s*/)
      .map((segment) => segment.trim())
      .filter((segment) => segment !== '')
    if (segments.length === 0) return false
    let from = 0
    for (const segment of segments) {
      const at = haystack.indexOf(segment, from)
      if (at === -1) return false
      from = at + segment.length
    }
    return true
  }
  const haystack = flatten(shown)
  return quotes.filter((quote) => !contains(haystack, quote))
}

const NBSP = String.fromCharCode(0xa0)

/** Text dense in whitespace of every kind, dots and ellipses. At most 40 pieces. */
const prose = fc.string({
  unit: fc.constantFrom(
    ' ',
    '  ',
    '\t',
    '\n',
    NBSP,
    '.',
    '..',
    '...',
    '…',
    'a',
    'b',
    'ab',
    '3',
    ':',
  ),
  maxLength: 40,
})

/** A quotation lifted from `shown` with its middle elided, so most of them verify. */
const lifted = (shown: string, cuts: readonly number[], dots: string): string => {
  const [i = 0, j = 0, k = 0, l = 0] = cuts.map((n) => n % (shown.length + 1)).sort((a, b) => a - b)
  return `${shown.slice(i, j)}${dots}${shown.slice(k, l)}`
}

describe('the elision split', () => {
  it('verifies exactly what it verified when it trimmed with \\s*', () => {
    const cut = fc.tuple(
      fc.array(fc.nat(), { minLength: 4, maxLength: 4 }),
      fc.constantFrom('...', '…', ' ... ', `${NBSP}…\n`, '......'),
    )
    fc.assert(
      fc.property(
        prose,
        fc.array(prose, { maxLength: 3 }),
        fc.array(cut, { maxLength: 3 }),
        (shown, invented, cuts) => {
          const quotes = [...invented, ...cuts.map(([at, dots]) => lifted(shown, at, dots))]
          expect(unverified(quotes, shown)).toEqual(unverifiedBefore(quotes, shown))
        },
      ),
      { numRuns: 5_000 },
    )
  })

  /**
   * `flatten` collapsed every run of whitespace before the split saw it, so the
   * old pattern was never slow on a quotation: this took no time before either.
   * The test is that it stays so without relying on that.
   */
  it.each([
    ['100,000 spaces between two words', `a${' '.repeat(100_000)}b`],
    ['100,000 spaces and an ellipsis', `${' '.repeat(100_000)}…`],
    ['100,000 dots', '.'.repeat(100_000)],
  ])('checks a quotation of %s in linear time', (_label, quote) => {
    expect(elapsed(() => unverified([quote], 'a b'))).toBeLessThan(200)
  })
})

/** Wall time of one call, in milliseconds. */
function elapsed(run: () => unknown): number {
  const start = performance.now()
  run()
  return performance.now() - start
}
