import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AnthropicTransport,
  cassetteFile,
  cassetteKey,
  CassetteTransport,
  customIdOf,
  MODEL_CONFIG,
  TransportError,
  type BatchEntry,
  type BatchResult,
  type BatchState,
  type BatchStatus,
  type BatchTransport,
  type Cassette,
  type ModelRequest,
  type ModelResponse,
  type StateStore,
  type Transport,
} from '@sentra/agents'
import type * as Agents from '@sentra/agents'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ablate,
  ABLATION_STATE,
  ablationRun,
  main as ablationMain,
  parseArgs as parseAblationArgs,
  renderAblation,
} from './ablation.js'
import { unreachable } from './classifier.js'
import { listFixtures, loadPayload } from './dataset.js'
import {
  batchStatePath,
  estimate,
  evalRun,
  NeedsCredentialsError,
  planRun,
  prepareBatch,
  renderEstimate,
  ReusingTransport,
  runEstimate,
  splitRun,
  type PaidRunDeps,
} from './paid-run.js'
import {
  costLine,
  DEFAULTS,
  evaluate,
  main,
  parseArgs,
  renderReport,
  UsageError,
} from './run-eval.js'
import {
  buildModelTier,
  CANDIDATE_MODELS,
  CHOSEN_MODEL,
  compareModels,
  main as tierMain,
  parseArgs as parseTierArgs,
  REFERENCE_MODEL,
  tierRun,
  tierStatePath,
  type ConfirmationFiles,
} from './model-tier.js'
import { inSlice, readHoldoutLog } from './slices.js'
import { carries, VARIANTS } from './variants.js'

/**
 * The runs that cost money, run for free.
 *
 * Every model here is a fake, and so is every batch API. That is not only
 * convenience: there is no key on any machine this runs on, and a test that
 * could reach the network would be a test that could spend. So the one class
 * that builds a real client is replaced for this file with one that counts its
 * constructions and refuses to work, and the suite ends by asserting the count
 * is zero.
 */

const constructed = vi.hoisted(() => ({ count: 0 }))
vi.mock('@sentra/agents', async (importOriginal) => {
  const actual = await importOriginal<typeof Agents>()
  return {
    ...actual,
    AnthropicTransport: class {
      constructor() {
        constructed.count += 1
        throw new Error('a test constructed the live transport')
      }
    },
  }
})

afterAll(() => {
  expect(constructed.count).toBe(0)
})

/** The guard itself, so a mock that silently stopped applying cannot pass the check above vacuously. */
it('cannot build the live transport in this file', () => {
  expect(() => new AnthropicTransport()).toThrow('a test constructed the live transport')
  constructed.count -= 1
})

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
})

const RECORD = { SENTRA_RECORD: '1' }
const LIVE = { SENTRA_LIVE: '1' }
const REPLAY = { SENTRA_REPLAY: '1' }

const agent = (over: Partial<typeof DEFAULTS> = {}) => ({
  ...DEFAULTS,
  classifier: 'agent' as const,
  samples: 1,
  ...over,
})

const scratch = (): string => mkdtempSync(join(tmpdir(), 'sentra-paid-'))

/** The development fixtures, as the payloads a run asks about. */
const DEV = listFixtures()
  .filter((name) => inSlice(name, 'dev'))
  .map((name) => loadPayload(name).payload)

// ---------------------------------------------------------------------------
// A fake model, and a fake batch API in front of it
// ---------------------------------------------------------------------------

/** The one request this model answers badly, to make the run take a schema correction. */
let malformedFor: string | null = null

/**
 * A model that answers from the request alone, so the same request gets the
 * same answer however it reaches it — the property a byte-for-byte comparison
 * of two recordings needs.
 */
function answer(request: ModelRequest): ModelResponse {
  const owners = ['app_code', 'test_code', 'environment'] as const
  const pick = (request.prompt.length + (request.sample ?? 0)) % 3
  const raw =
    request.prompt === malformedFor
      ? { owner: 'nobody' }
      : {
          owner: owners[pick] ?? 'app_code',
          determinism: pick === 0 ? 'intermittent' : 'deterministic',
          confidence: 0.5 + pick / 10,
          reasoning: `prompt of ${String(request.prompt.length)} characters`,
          evidence: ['status: failed'],
        }
  return {
    raw,
    stopReason: 'end_turn',
    model: request.model,
    usage: { inputTokens: counted(request), outputTokens: 300 + (request.sample ?? 0) },
  }
}

const counted = (request: ModelRequest): number => 1_000 + (request.prompt.length % 100)

type Outcome = (entry: BatchEntry, batch: number) => BatchResult['outcome']

const succeeded: Outcome = (entry) => ({
  type: 'succeeded',
  response: { ...answer(entry.request), tier: 'batch' },
})

function fakeApi(outcome: Outcome = succeeded): Transport &
  BatchTransport & {
    sent: ModelRequest[]
    counts: number
    submitted: BatchEntry[][]
    running: boolean
  } {
  const submitted: BatchEntry[][] = []
  const sent: ModelRequest[] = []
  const api = {
    sent,
    submitted,
    counts: 0,
    /** Whether a poll finds the batch still going. */
    running: false,
    countInputTokens: (request: ModelRequest) => {
      api.counts += 1
      return Promise.resolve(counted(request))
    },
    send: (request: ModelRequest) => {
      sent.push(request)
      return Promise.resolve(answer(request))
    },
    submitBatch: (entries: readonly BatchEntry[]): Promise<BatchStatus> => {
      submitted.push([...entries])
      return Promise.resolve(status(`msgbatch_${String(submitted.length)}`, 'in_progress'))
    },
    retrieveBatch: (id: string) =>
      Promise.resolve(status(id, api.running ? 'in_progress' : 'ended')),
    async *batchResults(id: string): AsyncGenerator<BatchResult> {
      const index = Number(id.replace('msgbatch_', '')) - 1
      // Shuffled: results come back in any order, and are matched by custom_id.
      const entries = [...(submitted[index] ?? [])]
      const shuffled = [
        ...entries.filter((_, i) => i % 2 === 1),
        ...entries.filter((_, i) => i % 2 === 0),
      ]
      for (const entry of shuffled) {
        yield await Promise.resolve({ customId: entry.customId, outcome: outcome(entry, index) })
      }
    },
  }
  return api
}

const status = (id: string, processing: BatchStatus['processing']): BatchStatus => ({
  id,
  processing,
  counts: { processing: 0, succeeded: 0, errored: 0, canceled: 0, expired: 0 },
  expiresAt: '2026-11-28T10:00:00Z',
})

function memoryStore(): StateStore & { state: BatchState | null } {
  const store = {
    path: '.sentra/batch-dev.json',
    state: null as BatchState | null,
    read: () => store.state,
    write: (state: BatchState) => {
      store.state = state
    },
    clear: () => {
      store.state = null
    },
  }
  return store
}

const deps = (api: ReturnType<typeof fakeApi>, over: PaidRunDeps = {}): PaidRunDeps => ({
  env: RECORD,
  connect: () => api,
  cassettes: () => [],
  // Never the committed directory: a recording test must not leave files in the repository.
  cassetteDir: scratch(),
  store: memoryStore(),
  sleep: () => Promise.resolve(),
  log: () => undefined,
  ...over,
})

const cassetteFiles = (dir: string): Record<string, string> =>
  Object.fromEntries(
    readdirSync(dir)
      .sort()
      .map((file) => [file, readFileSync(join(dir, file), 'utf8')]),
  )

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

describe('what a run would send', () => {
  /**
   * The plan is what gets batched and what gets estimated. If it drifted from
   * what `evaluate` asks for, the batch would carry requests nobody makes and
   * the real ones would be paid for at twice the price.
   */
  it('is exactly the requests evaluate makes, in its order', async () => {
    const api = fakeApi()
    const options = agent({ samples: 2 })
    await evaluate(options, { env: REPLAY, transport: api })
    expect(planRun(options).map((p) => customIdOf(p.request))).toEqual(api.sent.map(customIdOf))
  })

  it('labels each request with its fixture and sample, for the report', () => {
    const [first] = planRun(agent({ samples: 2 }))
    expect(first?.label).toMatch(/^[a-z0-9-]+ #0$/)
  })

  it('reads only the slice it scores', () => {
    const dev = planRun(agent()).map((p) => p.label)
    const holdout = planRun(agent({ slice: 'holdout' })).map((p) => p.label)
    expect(dev.filter((label) => holdout.includes(label))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The estimate
// ---------------------------------------------------------------------------

/** Asked of one model by name, so the prices below stay true whichever one triage runs on. */
const two: ModelRequest[] = planRun(agent(), [], REFERENCE_MODEL)
  .slice(0, 2)
  .map((p) => p.request)

const recorded = (outputTokens: number): Cassette =>
  ({
    promptVersion: two[0]?.promptVersion ?? '',
    model: REFERENCE_MODEL,
    response: { usage: { inputTokens: 1, outputTokens } },
  }) as unknown as Cassette

describe('the estimate', () => {
  it('counts every request and prices the worst case at max_tokens, synchronous and batched', async () => {
    const figures = await estimate(two, { count: () => Promise.resolve(1_000), cassettes: [] })

    expect(figures.requests).toBe(2)
    expect(figures.inputTokens).toBe(2_000)
    expect(figures.maxTokens).toBe(MODEL_CONFIG.maxTokens)
    // Each: 1,000 in at $4/M and 8,000 out at $20/M — then half that, batched.
    expect(figures.usd.standard.worst).toBeCloseTo(2 * 0.164, 10)
    expect(figures.usd.batch.worst).toBeCloseTo(0.164, 10)
    // No recording to take an average from, so no expected case: absent, not invented.
    expect(figures.observed).toBeNull()
    expect(figures.usd.standard.expected).toBeNull()
  })

  it('takes the expected output from what recorded runs of this prompt produced', async () => {
    const figures = await estimate(two, {
      count: () => Promise.resolve(1_000),
      cassettes: [recorded(400), recorded(600), { ...recorded(9_999), model: 'claude-opus-4-8' }],
    })
    expect(figures.observed).toEqual({ cassettes: 2, meanOutputTokens: 500 })
    // Each: 1,000 in at $4/M and 500 out at $20/M.
    expect(figures.usd.standard.expected).toBeCloseTo(2 * 0.014, 10)
    expect(figures.usd.batch.expected).toBeCloseTo(0.014, 10)
  })

  it('refuses a run that asks two models, which no one price describes', async () => {
    const mixed = two.map((r, i) => (i === 0 ? r : { ...r, model: 'claude-haiku-5-5' }))
    await expect(
      estimate(mixed, { count: () => Promise.resolve(1), cassettes: [] }),
    ).rejects.toThrow(/one estimate is for one model/)
  })

  describe('for a model nobody has recorded', () => {
    const small = two.map((r) => ({ ...r, model: 'claude-haiku-5-5' }))
    /** What the larger model wrote when asked the first question, and something else. */
    const answered = [
      ...two.slice(0, 1).map((r) => ({ ...recorded(700), key: cassetteKey(r) })),
      { ...recorded(9_999), key: 'another question' },
    ]
    const count = () => Promise.resolve(1_000)

    it('says the expected cost is not known, unless told whose answers to go by', async () => {
      expect((await estimate(small, { count, cassettes: answered })).observed).toBeNull()
    })

    it('goes by what the other model wrote to the same questions, and says it is assumed', async () => {
      const figures = await estimate(small, {
        count,
        cassettes: answered,
        expectLike: REFERENCE_MODEL,
      })
      expect(figures.observed).toEqual({
        cassettes: 1,
        meanOutputTokens: 700,
        like: REFERENCE_MODEL,
      })
      // Each: 1,000 in at $0.10/M and 700 out at $0.50/M. Its price, not the other model's.
      expect(figures.usd.standard.expected).toBeCloseTo(2 * 0.00045, 10)

      const text = renderEstimate(figures, {
        heading: 'x',
        composition: 'y',
        maxUsd: null,
        budget: 1,
      })
      expect(text).toContain(`what ${REFERENCE_MODEL} wrote over 1 of the same question(s)`)
      expect(text).toContain('An assumption: no answer of claude-haiku-5-5 is recorded')
    })

    it('goes by its own answers as soon as there are any', async () => {
      const own = { ...recorded(300), model: 'claude-haiku-5-5' }
      const { observed } = await estimate(small, {
        count,
        cassettes: [...answered, own],
        expectLike: REFERENCE_MODEL,
      })
      expect(observed).toEqual({ cassettes: 1, meanOutputTokens: 300 })
    })
  })

  it('waits out a rate limit on count_tokens, as a dispatch would', async () => {
    let calls = 0
    const figures = await estimate(two, {
      count: () => {
        calls += 1
        return calls === 1
          ? Promise.reject(new TransportError('rate-limit', 'slow down', 429))
          : Promise.resolve(10)
      },
      cassettes: [],
      sleep: () => Promise.resolve(),
    })
    expect(figures.inputTokens).toBe(20)
  })

  it('refuses to estimate a model with no price rather than calling it free', async () => {
    const unpriced = two.map((r) => ({ ...r, model: 'claude-future-9' }))
    await expect(
      estimate(unpriced, { count: () => Promise.resolve(1), cassettes: [] }),
    ).rejects.toThrow(/no price for claude-future-9/)
  })

  it('reads as a table a person can act on', async () => {
    const figures = await estimate(two, {
      count: () => Promise.resolve(1_000),
      cassettes: [recorded(400), recorded(600)],
    })
    const text = renderEstimate(figures, {
      heading: 'Estimate for --classifier=agent --slice=dev --n=1.',
      composition: '2 fixtures × 1 samples',
      maxUsd: 0.2,
      budget: 1_500,
    })
    expect(text).toContain('Nothing has been sent to the model.')
    expect(text).toMatch(/input tokens +2,000, counted by count_tokens/)
    expect(text).toMatch(/expected: 500 a request, the mean over 2 recorded cassette/)
    expect(text).toMatch(/worst case: 8,000 a request, every request at max_tokens/)
    expect(text).toMatch(/synchronous +\$0\.0280 +\$0\.3280/)
    expect(text).toMatch(/Message Batch +\$0\.0140 +\$0\.1640/)
    expect(text).toMatch(/The run would stop part-way; raise it to at least 2,000/)
    expect(text).toMatch(
      /Under --max-usd=0\.2: Message Batch fits \(worst case \$0\.1640\), synchronous refused/,
    )
  })

  it('fails fast without credentials, with no fallback guess and no client built', async () => {
    await expect(runEstimate(evalRun(agent()), { env: {} })).rejects.toBeInstanceOf(
      NeedsCredentialsError,
    )
    await expect(
      runEstimate(evalRun(agent()), { env: { ...REPLAY, ANTHROPIC_API_KEY: 'x' } }),
    ).rejects.toThrow(/no fallback/)
  })

  it('exits non-zero from the command line without credentials', async () => {
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    const connect = vi.fn()
    expect(await main(['--classifier=agent', '--estimate'], { env: {}, connect })).toBe(1)
    expect(connect).not.toHaveBeenCalled()
    expect(errors.join('\n')).toMatch(/No estimate/)
    expect(errors.join('\n')).toMatch(/ANTHROPIC_API_KEY/)
  })

  it('counts every planned request and sends none of them', async () => {
    const api = fakeApi()
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      lines.push(String(m))
    })
    const code = await main(['--classifier=agent', '--estimate', '--n=2'], {
      env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
      connect: () => api,
      cassettes: () => [],
    })
    expect(code).toBe(0)
    expect(api.counts).toBe(planRun(agent({ samples: 2 })).length)
    expect(api.sent).toEqual([])
    expect(api.submitted).toEqual([])
    expect(lines.join('\n')).toMatch(/Estimate for --classifier=agent --slice=dev --n=2\./)
  })
})

// ---------------------------------------------------------------------------
// The batch
// ---------------------------------------------------------------------------

describe('a batched run', { timeout: 60_000 }, () => {
  afterEach(() => {
    malformedFor = null
  })

  /**
   * The property the whole design is for: cassettes recorded through a batch
   * are the files a synchronous recording writes, so a replay of either is the
   * same report, byte for byte. One fixture's first answer is malformed, so
   * the comparison covers a schema correction too — the request no batch can
   * carry, which goes out synchronously and is recorded the same way.
   */
  it('records exactly what a synchronous run records, and replays to the same report', async () => {
    const options = agent({ samples: 2 })
    malformedFor = planRun(options)[3]?.request.prompt ?? null

    const synchronousDir = scratch()
    const synchronous = fakeApi()
    await evaluate(options, {
      env: RECORD,
      transport: new CassetteTransport(synchronous, { mode: 'record', dir: synchronousDir }),
    })

    const batchedDir = scratch()
    const batched = fakeApi()
    const store = memoryStore()
    const prepared = await prepareBatch(
      evalRun(options),
      deps(batched, { cassetteDir: batchedDir, store }),
    )
    const evaluation = await evaluate(options, {
      env: RECORD,
      transport: prepared.transport,
    })
    prepared.settle()

    const planned = planRun(options).length
    // Both samples of that fixture share its prompt, so both need correcting.
    const corrections = planRun(options).filter((p) => p.request.prompt === malformedFor).length
    expect(corrections).toBe(2)
    expect(batched.submitted).toHaveLength(1)
    expect(batched.submitted[0]).toHaveLength(planned)
    // The corrections, and nothing else, went out synchronously.
    expect(batched.sent).toHaveLength(corrections)
    expect(batched.sent.every((r) => r.prompt.includes('did not match the required schema'))).toBe(
      true,
    )
    expect(synchronous.sent).toHaveLength(planned + corrections)

    expect(cassetteFiles(batchedDir)).toEqual(cassetteFiles(synchronousDir))

    const replay = async (dir: string) =>
      renderReport(
        await evaluate(options, {
          env: REPLAY,
          transport: new CassetteTransport(unreachable(), { mode: 'replay', dir }),
        }),
      )
    expect(await replay(batchedDir)).toBe(await replay(synchronousDir))

    // Paid at the batch rate, and said so; the saved id is gone once scored.
    expect(evaluation.cost.batched).toBe(planned)
    expect(evaluation.cost.dispatches).toBe(planned + corrections)
    expect(evaluation.cost.usd).toBeLessThan(evaluation.cost.atStandardRate)
    expect(renderReport(evaluation)).toContain('**Sent as a Message Batch**')
    expect(renderReport(evaluation)).toMatch(/requests at the Message Batches rate +\| +\d+ of \d+/)
    expect(costLine(evaluation)).toMatch(/of them at the Message Batches rate/)
    expect(store.state).toBeNull()
  })

  it('prices the batch at half what the same answers cost synchronously', async () => {
    const options = agent()
    const synchronous = await evaluate(options, { env: LIVE, transport: fakeApi() })
    const prepared = await prepareBatch(evalRun(options), deps(fakeApi(), { env: LIVE }))
    const batched = await evaluate(options, {
      env: LIVE,
      transport: prepared.transport,
    })
    expect(batched.cost.usd).toBeCloseTo(synchronous.cost.usd / 2, 10)
    expect(batched.cost.atStandardRate).toBeCloseTo(synchronous.cost.usd, 10)
  })

  it('names every request the API did not answer, by fixture and sample, and writes nothing', async () => {
    const options = agent()
    const [, second, third] = planRun(options)
    const api = fakeApi((entry, batch) =>
      entry.request.prompt === second?.request.prompt
        ? { type: 'errored', error: new TransportError('server', 'overloaded_error: Overloaded') }
        : entry.request.prompt === third?.request.prompt
          ? { type: 'expired' }
          : succeeded(entry, batch),
    )
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    const out = join(scratch(), 'report.md')
    const store = memoryStore()

    expect(
      await main(['--classifier=agent', '--batch', '--n=1', `--out=${out}`], deps(api, { store })),
    ).toBe(1)

    const message = errors.join('\n')
    expect(message).toMatch(/2 of \d+ request\(s\) have no answer/)
    expect(message).toContain(second?.label ?? '?')
    expect(message).toContain(third?.label ?? '?')
    expect(existsSync(out)).toBe(false)
    // Saved, so the next run collects what was answered and resubmits only these.
    expect(store.state?.batches).toHaveLength(1)
  })

  /**
   * The resume story, from the command line. The first run outlives its wait
   * and stops with the id saved; the second collects that batch — it does not
   * submit another — and finishes the run.
   */
  it('leaves a batch it outwaited saved, and the next run collects it instead of paying again', async () => {
    const api = fakeApi()
    api.running = true
    const store = memoryStore()
    let t = 0
    const clock = {
      now: () => t,
      sleep: (ms: number) => {
        t += ms
        return Promise.resolve()
      },
    }
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    const out = join(scratch(), 'report.md')
    const argv = ['--classifier=agent', '--batch', '--n=1', '--wait=5', `--out=${out}`]

    expect(await main(argv, deps(api, { env: LIVE, store, ...clock }))).toBe(1)
    expect(errors.join('\n')).toMatch(/still in_progress after 5 min/)
    expect(errors.join('\n')).toMatch(/pass --wait=<minutes> \(this run waited 5\)/)
    expect(store.state?.batches.map((b) => b.id)).toEqual(['msgbatch_1'])
    expect(existsSync(out)).toBe(false)

    api.running = false
    expect(await main(argv, deps(api, { env: LIVE, store, ...clock }))).toBe(0)
    expect(api.submitted).toHaveLength(1)
    expect(existsSync(out)).toBe(true)
    // Scored, so the saved id has done its job.
    expect(store.state).toBeNull()
  })

  it('refuses to run in replay, where there is nothing to batch', async () => {
    await expect(prepareBatch(evalRun(agent()), deps(fakeApi(), { env: REPLAY }))).rejects.toThrow(
      /drop --batch to replay/,
    )
  })
})

// ---------------------------------------------------------------------------
// The cap
// ---------------------------------------------------------------------------

describe('--max-usd', { timeout: 60_000 }, () => {
  it('refuses to submit a batch whose worst case does not fit, and spends nothing', async () => {
    const api = fakeApi()
    const store = memoryStore()
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    const out = join(scratch(), 'report.md')

    const code = await main(
      ['--classifier=agent', '--batch', '--n=1', '--max-usd=0.01', `--out=${out}`],
      deps(api, { store }),
    )

    expect(code).toBe(1)
    expect(errors.join('\n')).toMatch(/a batch of \d+ request\(s\) could cost up to \$\d+\.\d{4}/)
    expect(api.submitted).toEqual([])
    expect(store.state).toBeNull()
    expect(existsSync(out)).toBe(false)
  })

  it('submits a batch that fits', async () => {
    const api = fakeApi()
    const out = join(scratch(), 'report.md')
    const code = await main(
      ['--classifier=agent', '--batch', '--n=1', '--max-usd=100', `--out=${out}`],
      deps(api, { env: LIVE }),
    )
    expect(code).toBe(0)
    expect(api.submitted).toHaveLength(1)
    expect(readFileSync(out, 'utf8')).toContain('Sent as a Message Batch')
  })

  it('refuses to start a synchronous run whose worst case does not fit', async () => {
    const api = fakeApi()
    const out = join(scratch(), 'report.md')
    const code = await main(
      ['--classifier=agent', '--n=1', '--max-usd=0.01', `--out=${out}`],
      deps(api, { env: LIVE }),
    )
    expect(code).toBe(1)
    expect(api.sent).toEqual([])
    expect(existsSync(out)).toBe(false)
  })

  it('runs a synchronous run that fits, every request through the cap', async () => {
    const api = fakeApi()
    const out = join(scratch(), 'report.md')
    const code = await main(
      ['--classifier=agent', '--n=1', '--max-usd=100', `--out=${out}`],
      deps(api, { env: LIVE }),
    )
    expect(code).toBe(0)
    expect(api.sent).toHaveLength(planRun(agent()).length)
  })

  it('refuses a run the token budget would stop part-way, before anything is sent', async () => {
    const api = fakeApi()
    const errors: string[] = []
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    const code = await main(
      ['--classifier=agent', '--batch', '--n=1', `--out=${join(scratch(), 'r.md')}`],
      deps(api, { env: { ...LIVE, SENTRA_TOKEN_BUDGET: '1000' } }),
    )
    expect(code).toBe(1)
    expect(errors.join('\n')).toMatch(/Raise SENTRA_TOKEN_BUDGET to at least/)
    expect(api.submitted).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The ablation, paid for the same way
// ---------------------------------------------------------------------------

describe('the ablation, paid for the same way', { timeout: 120_000 }, () => {
  const study = (...flags: string[]) => parseAblationArgs(['--n=1', ...flags])
  const replayFrom = (dir: string): Transport =>
    new CassetteTransport(unreachable(), { mode: 'replay', dir })

  /** The full context, recorded the way `npm run eval` records it, and nothing else. */
  async function recordedFullContext(): Promise<string> {
    const dir = scratch()
    await evaluate(agent(), {
      env: RECORD,
      transport: new CassetteTransport(fakeApi(), { mode: 'record', dir }),
    })
    return dir
  }

  /** Every variant, recorded. */
  async function recordedStudy(): Promise<string> {
    const dir = scratch()
    await ablate(study(), deps(fakeApi(), { cassetteDir: dir }))
    return dir
  }

  const keys = (requests: readonly ModelRequest[]): string[] => requests.map(cassetteKey).sort()

  /** A report says how its model calls were made. Everything else in it is the same either way. */
  const withoutMode = (report: string): string =>
    report.replaceAll(/`(?:record|replay)`( on this run)?/g, '`mode`$1').replaceAll(/ +\|/g, ' |')

  it('plans exactly the requests each variant makes, in its order', async () => {
    for (const [index, variant] of VARIANTS.entries()) {
      const asked: ModelRequest[] = []
      await evaluate(agent(), {
        env: REPLAY,
        withhold: variant.withheld,
        transport: {
          countInputTokens: () => Promise.resolve(100),
          send: (request) => {
            asked.push(request)
            return Promise.resolve(answer(request))
          },
        },
      })
      const part = ablationRun(study()).parts[index]
      expect(part?.name).toBe(variant.name)
      expect(part?.requests.map((p) => p.request)).toEqual(asked)
    }
  })

  it('names the variant in each label, so an unanswered request can be placed', () => {
    const labels = ablationRun(study()).parts.flatMap((part) => part.requests.map((p) => p.label))
    expect(new Set(labels).size).toBe(labels.length)
    expect(labels[0]).toMatch(/^Full context: \S+ #0$/)
    expect(labels.at(-1)).toMatch(/^Error message only: \S+ #0$/)
  })

  it('keeps its batch ids apart from those of every slice of the main evaluation', () => {
    const own = ablationRun(study()).statePath
    expect(own).toBe(ABLATION_STATE)
    for (const slice of ['dev', 'holdout', 'all'] as const) {
      expect(batchStatePath(slice)).not.toBe(own)
    }
  })

  describe('what it has to buy', () => {
    it('buys nothing the full context already answers', async () => {
      const { parts, pending, whole } = splitRun(ablationRun(study()), await recordedFullContext())
      const inputs = planRun(agent()).length
      expect(whole).toHaveLength(inputs * VARIANTS.length)
      for (const [index, variant] of VARIANTS.entries()) {
        // A fixture that carries nothing the variant withholds asks the question again.
        const differs = DEV.filter((input) => carries(input, variant.withheld)).length
        expect(parts[index], variant.name).toEqual({
          name: variant.name,
          requests: inputs,
          recorded: inputs - differs,
          repeated: 0,
          send: differs,
        })
      }
      expect(pending).toHaveLength(parts.reduce((sum, part) => sum + part.send, 0))
      expect(pending.length).toBeLessThan(whole.length - inputs)
    })

    it('sends a request two variants share once when neither is recorded', () => {
      const { parts, pending } = splitRun(ablationRun(study()), scratch())
      const repeated = parts.reduce((sum, part) => sum + part.repeated, 0)
      expect(parts.every((part) => part.recorded === 0)).toBe(true)
      expect(parts[0]).toMatchObject({ repeated: 0, send: planRun(agent()).length })
      expect(repeated).toBeGreaterThan(0)
      const unique = new Set(pending.map((p) => cassetteKey(p.request)))
      expect(unique.size).toBe(pending.length)
    })

    it('treats every request of the main evaluation as one to pay for', async () => {
      // There a second recording is the point: it is how a scored run is repeated.
      const { pending, parts } = splitRun(evalRun(agent()), await recordedFullContext())
      expect(pending).toHaveLength(planRun(agent()).length)
      expect(parts[0]).toMatchObject({ recorded: 0, send: pending.length })
    })
  })

  describe('--estimate', () => {
    it('counts only what is not recorded, sends nothing, and shows the split', async () => {
      const dir = await recordedFullContext()
      const { pending } = splitRun(ablationRun(study()), dir)
      const api = fakeApi()
      const lines: string[] = []
      vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
        lines.push(String(m))
      })

      const code = await ablationMain(['--estimate', '--n=1'], deps(api, { cassetteDir: dir }))

      expect(code).toBe(0)
      expect(api.counts).toBe(pending.length)
      expect(api.sent).toEqual([])
      expect(api.submitted).toEqual([])
      const text = lines.join('\n')
      expect(text).toContain("Estimate for the agent's ablation, --n=1, the dev slice.")
      expect(text).toMatch(/requests +recorded +repeated +to send/)
      for (const { name } of VARIANTS) expect(text).toContain(`    ${name}`)
      expect(text).toMatch(new RegExp(`total .* ${String(pending.length)}\\n`))
      expect(text).toContain(`requests        ${String(pending.length)}\n`)
    })

    it('exits non-zero without credentials, and builds no client', async () => {
      const errors: string[] = []
      vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
        errors.push(String(m))
      })
      expect(await ablationMain(['--estimate'], { env: REPLAY })).toBe(1)
      expect(errors.join('\n')).toMatch(/Nothing was counted, sent or spent/)
    })
  })

  describe('--batch', () => {
    it('buys only what is missing, in one batch, and replays to the report it printed', async () => {
      const dir = await recordedFullContext()
      const before = cassetteFiles(dir)
      const { pending } = splitRun(ablationRun(study()), dir)
      const api = fakeApi()
      const store = memoryStore()

      const paid = await ablate(study('--batch'), deps(api, { cassetteDir: dir, store }))

      expect(api.submitted).toHaveLength(1)
      expect(keys((api.submitted[0] ?? []).map((e) => e.request))).toEqual(
        keys(pending.map((p) => p.request)),
      )
      expect(api.sent).toEqual([])
      expect(paid.billed).toMatchObject({ dispatches: pending.length, batched: pending.length })
      expect(store.state).toBeNull()

      // The recordings it started from are untouched, and one is added per answer bought.
      const after = cassetteFiles(dir)
      expect(after).toMatchObject(before)
      expect(Object.keys(after)).toHaveLength(Object.keys(before).length + pending.length)

      const replayed = await ablate(study(), { env: REPLAY, transport: replayFrom(dir) })
      expect(withoutMode(renderAblation(replayed))).toBe(withoutMode(renderAblation(paid)))
    })

    it('writes the same recordings a synchronous run writes', async () => {
      const dir = scratch()
      await ablate(study('--batch'), deps(fakeApi(), { cassetteDir: dir }))
      expect(cassetteFiles(dir)).toEqual(cassetteFiles(await recordedStudy()))
    })

    it('has nothing to submit once every variant is recorded', async () => {
      const dir = await recordedStudy()
      const api = fakeApi()
      const { billed } = await ablate(study('--batch'), deps(api, { cassetteDir: dir }))
      expect(api.submitted).toEqual([])
      expect(api.sent).toEqual([])
      expect(billed).toMatchObject({ dispatches: 0, usd: 0 })
    })

    it('collects a batch it outwaited instead of submitting it again', async () => {
      const dir = await recordedFullContext()
      const api = fakeApi()
      api.running = true
      const store = memoryStore()
      let t = 0
      const errors: string[] = []
      vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
        errors.push(String(m))
      })
      const out = join(scratch(), 'ablation.md')
      const argv = ['--batch', '--n=1', '--wait=5', `--out=${out}`]
      const paid = deps(api, {
        cassetteDir: dir,
        store,
        now: () => t,
        sleep: (ms) => {
          t += ms
          return Promise.resolve()
        },
      })

      expect(await ablationMain(argv, paid)).toBe(1)
      expect(errors.join('\n')).toMatch(/pass --wait=<minutes> \(this run waited 5\)/)
      expect(store.state?.batches.map((b) => b.id)).toEqual(['msgbatch_1'])
      expect(existsSync(out)).toBe(false)

      api.running = false
      expect(await ablationMain(argv, paid)).toBe(0)
      expect(api.submitted).toHaveLength(1)
      expect(existsSync(out)).toBe(true)
      expect(store.state).toBeNull()
    })

    /**
     * Killed while scoring, with the batch paid for and some of its answers
     * already written down. Fewer requests are missing now than the batch
     * carried, and it still has to be recognised as this run's own.
     */
    it('finishes a run killed half-way through scoring from the batch it already paid for', async () => {
      const dir = await recordedFullContext()
      const started = new Set(Object.keys(cassetteFiles(dir)))
      const api = fakeApi()
      const store = memoryStore()
      const bought = splitRun(ablationRun(study()), dir).pending.length

      // Everything but the settling: the batch is collected, and half of it recorded.
      const prepared = await prepareBatch(
        ablationRun(study('--batch')),
        deps(api, { cassetteDir: dir, store }),
      )
      const noHistory = ablationRun(study()).parts[1]?.requests ?? []
      for (const { request } of noHistory.slice(0, 10)) await prepared.transport.send(request)
      const written = Object.keys(cassetteFiles(dir)).filter((file) => !started.has(file))
      expect(written).toHaveLength(10)
      expect(store.state?.batches).toHaveLength(1)

      const { billed } = await ablate(
        study('--batch', '--max-usd=100'),
        deps(api, { cassetteDir: dir, store }),
      )
      expect(api.submitted).toHaveLength(1)
      expect(api.sent).toEqual([])
      // The whole batch, not the part of it this run read: the ceiling is on the run.
      expect(billed?.dispatches).toBe(bought)
      expect(store.state).toBeNull()
      expect(cassetteFiles(dir)).toEqual(cassetteFiles(await recordedStudy()))
    })

    it('does not take over a batch that was submitted for another number of samples', async () => {
      const store = memoryStore()
      const api = fakeApi()
      const dir = await recordedFullContext()
      await prepareBatch(ablationRun(study('--batch')), deps(api, { cassetteDir: dir, store }))
      await expect(
        ablate(parseAblationArgs(['--batch', '--n=2']), deps(api, { cassetteDir: dir, store })),
      ).rejects.toThrow(/batch/)
      expect(api.submitted).toHaveLength(1)
    })

    it('refuses to run in replay, where there is nothing to batch', async () => {
      await expect(ablate(study('--batch'), deps(fakeApi(), { env: REPLAY }))).rejects.toThrow(
        /drop --batch to replay/,
      )
    })
  })

  describe('one request at a time', () => {
    it('asks each question once, even in a live run that keeps no recordings', async () => {
      const dir = scratch()
      const api = fakeApi()
      const { billed } = await ablate(study(), deps(api, { env: LIVE, cassetteDir: dir }))
      const { pending } = splitRun(ablationRun(study()), dir)
      expect(keys(api.sent)).toEqual(keys(pending.map((p) => p.request)))
      expect(billed?.dispatches).toBe(pending.length)
      expect(readdirSync(dir)).toEqual([])
    })

    /**
     * One answer of a whole study is missing, so one request is all there is to
     * pay for. A ceiling and a token budget just above that one have to let it
     * through: what the recordings cost was paid long ago.
     */
    it('holds --max-usd and the token budget to what it buys, not to what it reads', async () => {
      const dir = await recordedStudy()
      const last = ablationRun(study()).parts.at(-1)?.requests.at(-1)?.request
      if (last === undefined) throw new Error('the plan is empty')
      rmSync(join(dir, cassetteFile(last)))
      const api = fakeApi()

      const { billed } = await ablate(
        study('--max-usd=0.2'),
        deps(api, { env: { ...RECORD, SENTRA_TOKEN_BUDGET: '1200' }, cassetteDir: dir }),
      )
      expect(keys(api.sent)).toEqual([cassetteKey(last)])
      expect(billed).toMatchObject({ dispatches: 1 })
      expect(billed?.usd).toBeLessThan(0.2)
    })

    it('refuses to start when what is missing does not fit under the ceiling', async () => {
      const api = fakeApi()
      const dir = await recordedFullContext()
      await expect(ablate(study('--max-usd=0.5'), deps(api, { cassetteDir: dir }))).rejects.toThrow(
        /could cost up to \$/,
      )
      expect(api.sent).toEqual([])
    })

    it('stops at the token budget, counted over everything the run pays for', async () => {
      const api = fakeApi()
      // Room for a handful. Each variant on its own would have been given it afresh.
      await expect(
        ablate(
          study(),
          deps(api, { env: { ...RECORD, SENTRA_TOKEN_BUDGET: '5000' }, cassetteDir: scratch() }),
        ),
      ).rejects.toThrow(/budget/)
      expect(api.sent.length).toBeLessThan(5)
    })
  })

  describe('recordings in front of what pays', () => {
    const request = planRun(agent())[0]?.request
    if (request === undefined) throw new Error('the plan is empty')
    const refusing = (): Transport => ({
      countInputTokens: () => Promise.reject(new Error('paid')),
      send: () => Promise.reject(new Error('paid')),
    })

    it('pays for a miss once, and keeps the answer', async () => {
      const api = fakeApi()
      const transport = new ReusingTransport(replayFrom(scratch()), api)
      const first = await transport.send(request)
      expect(await transport.send(request)).toEqual(first)
      expect(api.sent).toHaveLength(1)
    })

    it('does not pay to replace a recording it cannot read', async () => {
      const dir = await recordedFullContext()
      writeFileSync(join(dir, cassetteFile(request)), '{ "not": "a cassette" }')
      const transport = new ReusingTransport(replayFrom(dir), refusing())
      const failure = await transport.send(request).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(Error)
      expect((failure as Error).message).not.toBe('paid')
    })
  })
})

// ---------------------------------------------------------------------------
// The model tier study, paid for the same way
// ---------------------------------------------------------------------------

describe('the model tier study, paid for the same way', { timeout: 120_000 }, () => {
  const [mid, small] = CANDIDATE_MODELS
  const buying = (...flags: string[]) => parseTierArgs([`--model=${small}`, ...flags])
  const planned = tierRun(small).parts.flatMap(({ requests }) => requests)
  const ENOUGH = { ...RECORD, SENTRA_TOKEN_BUDGET: '10000000' }

  /** The larger model, which the study compares the others with. */
  async function recordedReference(): Promise<string> {
    const dir = scratch()
    await evaluate(agent({ samples: 5 }), {
      env: ENOUGH,
      transport: new CassetteTransport(fakeApi(), { mode: 'record', dir }),
      model: REFERENCE_MODEL,
    })
    return dir
  }

  const keys = (requests: readonly ModelRequest[]): string[] => requests.map(cassetteKey).sort()
  const submitted = (api: ReturnType<typeof fakeApi>): ModelRequest[] =>
    api.submitted.flatMap((entries) => entries.map(({ request }) => request))

  it('buys the answers of the model it was told to, and of no other', async () => {
    const dir = await recordedReference()
    const before = cassetteFiles(dir)
    const api = fakeApi()
    const store = memoryStore()

    const { study, billed } = await compareModels(
      buying('--batch', '--max-usd=100'),
      deps(api, { env: ENOUGH, cassetteDir: dir, store }),
    )

    expect(api.submitted).toHaveLength(1)
    expect(keys(submitted(api))).toEqual(keys(planned.map(({ request }) => request)))
    expect(api.sent).toEqual([])
    expect(billed).toMatchObject({ dispatches: planned.length, batched: planned.length })
    expect(store.state).toBeNull()
    expect(study.candidates.map(({ model, evaluation }) => [model, evaluation !== null])).toEqual([
      [mid, false],
      [small, true],
    ])

    // The recordings of the larger model are read and left alone.
    const after = cassetteFiles(dir)
    expect(after).toMatchObject(before)
    expect(Object.keys(after)).toHaveLength(Object.keys(before).length + planned.length)

    // A checkout with no credentials gets the same report from what was recorded.
    const replayed = await compareModels(parseTierArgs([]), { env: REPLAY, cassetteDir: dir })
    expect(replayed.billed).toBeNull()
    expect(await buildModelTier(replayed.study)).toBe(await buildModelTier(study))

    // Asked again, it has nothing left to buy.
    const again = fakeApi()
    const second = await compareModels(
      buying('--batch'),
      deps(again, { env: ENOUGH, cassetteDir: dir }),
    )
    expect(again.submitted).toEqual([])
    expect(again.sent).toEqual([])
    expect(second.billed).toMatchObject({ dispatches: 0, usd: 0 })
  })

  it('bills the model that was asked, at its own price', async () => {
    const { billed } = await compareModels(
      buying('--batch'),
      deps(fakeApi(), { env: ENOUGH, cassetteDir: await recordedReference() }),
    )
    const cost = planned.reduce((sum, { request }) => {
      const { inputTokens, outputTokens } = answer(request).usage
      return sum + ((inputTokens * 0.1 + outputTokens * 0.5) / 1_000_000) * 0.5
    }, 0)
    expect(billed?.usd).toBeCloseTo(cost, 10)
  })

  it('pays for one missing answer and nothing else, one request at a time', async () => {
    const dir = await recordedReference()
    await compareModels(buying(), deps(fakeApi(), { env: ENOUGH, cassetteDir: dir }))
    const last = planned.at(-1)?.request
    if (last === undefined) throw new Error('the plan is empty')
    rmSync(join(dir, cassetteFile(last)))

    const api = fakeApi()
    const { billed } = await compareModels(
      buying('--max-usd=0.01'),
      deps(api, { env: { ...RECORD, SENTRA_TOKEN_BUDGET: '1200' }, cassetteDir: dir }),
    )
    expect(keys(api.sent)).toEqual([cassetteKey(last)])
    expect(billed).toMatchObject({ dispatches: 1 })
  })

  it('refuses a ceiling the worst case does not fit, and spends nothing', async () => {
    const api = fakeApi()
    const out = join(scratch(), 'model-tier.md')
    expect(
      await tierMain(
        [`--model=${small}`, '--batch', '--max-usd=0.05', `--out=${out}`],
        deps(api, { env: ENOUGH, cassetteDir: await recordedReference() }),
      ),
    ).toBe(1)
    expect(api.submitted).toEqual([])
    expect(api.sent).toEqual([])
    expect(existsSync(out)).toBe(false)
  })

  it('refuses a token budget the run would outgrow, before anything is sent', async () => {
    const api = fakeApi()
    await expect(
      compareModels(
        buying('--batch'),
        deps(api, {
          env: { ...RECORD, SENTRA_TOKEN_BUDGET: '1000' },
          cassetteDir: await recordedReference(),
        }),
      ),
    ).rejects.toThrow(/SENTRA_TOKEN_BUDGET/)
    expect(api.submitted).toEqual([])
  })

  it('writes the report, and says what was billed outside it', async () => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      lines.push(String(m))
    })
    const out = join(scratch(), 'model-tier.md')
    expect(
      await tierMain(
        [`--model=${small}`, '--batch', `--out=${out}`],
        deps(fakeApi(), { env: ENOUGH, cassetteDir: await recordedReference() }),
      ),
    ).toBe(0)
    expect(lines.join('\n')).toContain(`Buying the missing answers of ${small}`)
    expect(lines.join('\n')).toMatch(/Billed for this run: .*\$/)
    expect(readFileSync(out, 'utf8')).not.toContain('Billed')
  })

  it('keeps the batch of each model apart, and apart from every other run', () => {
    const others = [batchStatePath('dev'), batchStatePath('all'), ABLATION_STATE]
    const own = [
      ...CANDIDATE_MODELS.map((model) => tierStatePath(model)),
      tierStatePath(CHOSEN_MODEL, 'holdout'),
    ]
    expect(new Set([...own, ...others]).size).toBe(own.length + others.length)
  })

  describe('--estimate', () => {
    const estimated = async (
      argv: string[],
      over: PaidRunDeps = {},
    ): Promise<{ text: string; api: ReturnType<typeof fakeApi>; code: number }> => {
      const lines: string[] = []
      vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
        lines.push(String(m))
      })
      const api = fakeApi()
      const code = await tierMain(['--estimate', ...argv], deps(api, over))
      return { text: lines.join('\n'), api, code }
    }

    it('counts the questions of one model, and sends none of them', async () => {
      const { text, api, code } = await estimated([`--model=${small}`])
      expect(code).toBe(0)
      expect(api.counts).toBe(planned.length)
      expect([...api.sent, ...submitted(api)]).toEqual([])
      expect(text).toContain(`Estimate for the model tier study, ${small}`)
      expect(text).not.toContain(mid)
    })

    it('does every candidate when none is named, each at its own price', async () => {
      const { text, api } = await estimated([])
      expect(api.counts).toBe(planned.length * CANDIDATE_MODELS.length)
      expect([...api.sent, ...submitted(api)]).toEqual([])
      for (const model of CANDIDATE_MODELS) expect(text).toContain(`the model tier study, ${model}`)
    })

    it('fails in replay rather than guessing', async () => {
      const { api, code } = await estimated([], { env: REPLAY })
      expect(code).toBe(1)
      expect(api.counts).toBe(0)
    })

    /** Counting a question is not scoring an answer, so this one may name the held-out slice. */
    it('counts the held-out questions of the chosen model alone', async () => {
      const { text, api, code } = await estimated(['--slice=holdout'])
      const held = tierRun(CHOSEN_MODEL, undefined, 'holdout').parts.flatMap((p) => p.requests)
      expect(code).toBe(0)
      expect(api.counts).toBe(held.length)
      expect([...api.sent, ...submitted(api)]).toEqual([])
      expect(text).toContain(`the model tier study, ${CHOSEN_MODEL}, --n=5, the holdout slice`)
    })
  })

  /**
   * The confirmation on held-out fixtures, with the development slice in their
   * place: what it buys, and that a look which did not happen is not logged.
   */
  describe('confirming the choice', () => {
    const argv = ['--slice=holdout', `--model=${CHOSEN_MODEL}`, '--batch', '--max-usd=1']
    const elsewhere = (): ConfirmationFiles => {
      const dir = scratch()
      const inUse = { report: join(dir, 'in-use.md'), metrics: join(dir, 'in-use.json') }
      return { report: join(dir, 'report.md'), log: join(dir, 'log.json'), inUse }
    }
    const asked = tierRun(CHOSEN_MODEL).parts.flatMap(({ requests }) => requests)

    it('buys the answers of the chosen model in one batch, and logs one look at two models', async () => {
      const files = elsewhere()
      const consult = { slice: 'dev' as const, files }
      const dir = await recordedReference()
      const api = fakeApi()
      const store = memoryStore()
      expect(
        await tierMain(argv, {
          ...deps(api, { env: ENOUGH, cassetteDir: dir, store }),
          consult,
        }),
      ).toBe(0)

      expect(api.submitted).toHaveLength(1)
      expect(keys(submitted(api))).toEqual(keys(asked.map(({ request }) => request)))
      expect(api.sent).toEqual([])
      expect(store.state).toBeNull()
      expect(readHoldoutLog(files.log)).toHaveLength(1)
      expect(readFileSync(files.report, 'utf8')).not.toMatch(/batch rate|Billed/)

      // A checkout with no credentials finds the same report in what was recorded.
      const replayed = { env: REPLAY, cassetteDir: dir, consult }
      expect(await tierMain(['--slice=holdout', '--check'], replayed)).toBe(0)
      expect(readHoldoutLog(files.log)).toHaveLength(1)
    })

    it.each([
      ['the worst case does not fit', [...argv.slice(0, 3), '--max-usd=0.05'], false],
      ['the batch is still running', [...argv, '--wait=1'], true],
    ])('logs nothing when %s', async (_, flags, running) => {
      const files = elsewhere()
      const api = fakeApi()
      api.running = running
      let clock = 0
      const code = await tierMain(flags, {
        ...deps(api, {
          env: ENOUGH,
          cassetteDir: await recordedReference(),
          now: () => (clock += 30_000),
        }),
        consult: { slice: 'dev', files },
      })
      expect(code).toBe(1)
      expect(api.submitted).toHaveLength(running ? 1 : 0)
      expect([files.log, files.report].filter((path) => existsSync(path))).toEqual([])
    })

    it('buys nothing when there would be nothing to compare it with', async () => {
      const files = elsewhere()
      const api = fakeApi()
      const code = await tierMain(argv, {
        ...deps(api, { env: ENOUGH }),
        consult: { slice: 'dev', files },
      })
      expect(code).toBe(1)
      expect(api.submitted).toEqual([])
      expect(existsSync(files.log)).toBe(false)
    })
  })
})

// ---------------------------------------------------------------------------
// The flags
// ---------------------------------------------------------------------------

describe('the flags', () => {
  it('parses them', () => {
    expect(
      parseArgs(['--classifier=agent', '--batch', '--max-usd=12.5', '--wait=90']),
    ).toMatchObject({ batch: true, maxUsd: 12.5, waitMinutes: 90, estimate: false })
    expect(parseArgs(['--classifier=agent', '--estimate'])).toMatchObject({ estimate: true })
    expect(parseArgs([])).toMatchObject({
      batch: false,
      estimate: false,
      maxUsd: null,
      waitMinutes: 60,
    })
  })

  it.each([
    [['--batch'], /only mean something with --classifier=agent/],
    [['--estimate'], /only mean something with --classifier=agent/],
    [['--max-usd=5'], /only mean something with --classifier=agent/],
    [['--classifier=agent', '--batch', '--gate'], /cannot be combined with --gate/],
    [['--classifier=agent', '--wait=5'], /means nothing without it/],
    [['--classifier=agent', '--max-usd=0'], /above 0/],
    [['--classifier=agent', '--max-usd=ten'], /above 0/],
    [['--classifier=agent', '--max-usd='], /above 0/],
    [['--classifier=agent', '--batch', '--wait=0'], /whole number/],
  ])('refuses %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(UsageError)
    expect(() => parseArgs(argv)).toThrow(message)
  })
})
