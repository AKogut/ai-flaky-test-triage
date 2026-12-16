import { execSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  cassetteKey,
  CassetteMissError,
  CassetteTransport,
  MODEL_CONFIG,
  priceTokens,
  TransportError,
  type ModelRequest,
  type ModelResponse,
  type Transport,
} from '@sentra/agents'
import { format } from 'prettier'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { headline } from './ablation.js'
import { unreachable } from './classifier.js'
import { listFixtures } from './dataset.js'
import {
  buildModelTier,
  CANDIDATE_MODELS,
  difference,
  GROUPS,
  main,
  MODEL_TIER_DEFAULTS,
  MODEL_TIER_PATH,
  parseArgs,
  priceBound,
  readingOf,
  renderModelTier,
  runTiers,
  TIER_RULE,
  TIER_SAMPLES,
  tierRun,
  tierStatePath,
  tierVerdict,
  type Group,
  type TierStudy,
} from './model-tier.js'
import { planRun } from './paid-run.js'
import { DEFAULTS, evaluate } from './run-eval.js'
import { sliceOf } from './slices.js'

/**
 * The model tier study, without a model.
 *
 * The rule is tested on numbers, because it has to be right before there is an
 * answer to apply it to. The rest runs the harness for real: the model in use
 * from its committed recordings, and the candidates through a stand-in that
 * repeats those answers and gets chosen fixtures wrong.
 *
 * Nothing here reaches a network. Every run is in replay or behind an injected
 * transport, so a developer who is signed in cannot turn the suite into a bill.
 */

const REPLAY = { SENTRA_REPLAY: '1' }
const [SONNET, HAIKU] = CANDIDATE_MODELS

const recorded = new CassetteTransport(unreachable(), { mode: 'replay' })

/** Which fixture a request is about, whoever is asked. */
const fixtureOf = new Map(
  [MODEL_CONFIG.model, ...CANDIDATE_MODELS].flatMap((model) =>
    tierPlan(model).map(({ label, request }) => [
      cassetteKey(request),
      label.replace(/ #\d+$/, ''),
    ]),
  ),
)

function tierPlan(model: string) {
  return planRun({ slice: 'dev', samples: TIER_SAMPLES }, [], model)
}

interface Classified {
  owner: string
}

/** The answers of the model in use from anyone, with the named fixtures answered wrongly. */
function echo(
  over: { wrong?: readonly string[]; outputTokens?: number } = {},
): Transport & { sent: ModelRequest[] } {
  const sent: ModelRequest[] = []
  return {
    sent,
    countInputTokens: () => Promise.resolve(0),
    send: async (request): Promise<ModelResponse> => {
      sent.push(request)
      const answer = await recorded.send({ ...request, model: MODEL_CONFIG.model })
      const raw = answer.raw as Classified
      const wrong = over.wrong?.includes(fixtureOf.get(cassetteKey(request)) ?? '') === true
      return {
        ...answer,
        model: request.model,
        raw: wrong ? { ...raw, owner: raw.owner === 'app_code' ? 'test_code' : 'app_code' } : raw,
        usage: {
          inputTokens: answer.usage.inputTokens,
          outputTokens: over.outputTokens ?? answer.usage.outputTokens,
        },
      }
    },
  }
}

/** The model in use from its recordings, and each candidate from what is given for it, or a miss. */
const study = (answers: Partial<Record<string, Transport>> = {}): Promise<TierStudy> =>
  runTiers((model) => (model === MODEL_CONFIG.model ? recorded : (answers[model] ?? missing)))

/** Both ports of a live API, so a run that reached for one would be seen doing it. */
const api = () => ({
  ...echo(),
  submitBatch: vi.fn(() => Promise.reject(new Error('a test submitted a batch'))),
  retrieveBatch: vi.fn(() => Promise.reject(new Error('a test polled a batch'))),
  batchResults: vi.fn(() => {
    throw new Error('a test collected a batch')
  }),
})

const missing: Transport = {
  countInputTokens: () => Promise.reject(new CassetteMissError('0', 'f.json', 'triage.v2')),
  send: () => Promise.reject(new CassetteMissError('0', 'f.json', 'triage.v2')),
}

const reference = await evaluate(
  { ...DEFAULTS, classifier: 'agent', samples: TIER_SAMPLES, slice: 'dev' },
  { env: REPLAY },
)

/** Fixtures of a group the model in use gets right, so a stand-in can lose them. */
const won = (group: Group): string[] =>
  headline(reference)
    .filter(GROUPS[group].has)
    .filter(
      ({ judgement: { actual, predicted } }) =>
        actual.owner === predicted.owner && actual.determinism === predicted.determinism,
    )
    .map((f) => f.labels.name)

/** A row of the result table that says so, however wide its cells are. */
const notRun = (model: string): RegExp =>
  new RegExp(`\\| \`${model}\` +\\| +not run — answers not recorded \\|`)

const scratch = (): string => mkdtempSync(join(tmpdir(), 'sentra-model-tier-'))

afterEach(() => {
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------

describe('the rule, as the issue set it', () => {
  const n = 100
  const even = { n, point: 0 }

  it('is 5 points at a fifth of the price', () => {
    expect(TIER_RULE).toEqual({ maxLoss: 0.05, minCostRatio: 5 })
  })

  it.each([
    // Both thresholds are met when hit exactly: "within 5pp" and "at least 5 times".
    ['exactly on both', -0.05, 5, true],
    ['a hair past the loss', -0.0501, 5, false],
    ['a hair short of the price', -0.05, 4.99, false],
    ['no loss, and much cheaper', 0, 40, true],
    ['better, and much cheaper', 0.1, 40, true],
    ['no loss, and only twice as cheap', 0, 2, false],
    ['far worse, and free in all but name', -0.5, 1_000, false],
    ['neither', -0.5, 1, false],
  ])('%s: a difference of %d at %d times cheaper is %s', (_, point, ratio, expected) => {
    const verdict = tierVerdict({ n, point }, { reference: ratio, candidate: 1 })
    expect(verdict.worthPursuing).toBe(expected)
    expect(verdict.worthPursuing).toBe(verdict.accurate && verdict.cheap)
  })

  it('is not decided by floating point at the threshold', () => {
    // 1 - 0.95 is 0.050000000000000044, and 0.35 / 0.07 is 4.999999999999999.
    expect(1 - 0.95).toBeGreaterThan(0.05)
    expect(0.35 / 0.07).toBeLessThan(5)
    expect(
      tierVerdict({ n, point: 0.95 - 1 }, { reference: 0.35, candidate: 0.07 }).worthPursuing,
    ).toBe(true)
  })

  it('reports the loss as a loss, and a gain as a negative one', () => {
    expect(tierVerdict({ n, point: -0.25 }, { reference: 1, candidate: 1 }).loss).toBe(0.25)
    expect(tierVerdict({ n, point: 0.25 }, { reference: 1, candidate: 1 }).loss).toBe(-0.25)
  })

  it.each([0, Number.NaN])('refuses a cost of %d, which would pass as free', (cost) => {
    expect(() => tierVerdict(even, { reference: 1, candidate: cost })).toThrow(/not measured/)
    expect(() => tierVerdict(even, { reference: cost, candidate: 1 })).toThrow(/not measured/)
  })

  it('refuses to read itself on no fixtures, where every loss is zero', () => {
    expect(() => tierVerdict({ n: 0, point: 0 }, { reference: 5, candidate: 1 })).toThrow(
      /there are none/,
    )
  })
})

describe('what a result would mean', () => {
  const at = (point: number, upper = point + 0.2) => ({ point, interval: { lower: -1, upper } })
  const none = at(0)

  it.each([
    ['close everywhere', none, none, none, 'close-everywhere'],
    ['better everywhere', at(0.1), at(0.1), at(0.1), 'close-everywhere'],
    ['exactly 5 points everywhere', at(-0.05), at(-0.05), at(-0.05), 'close-everywhere'],
    ['worse on the easy ones alone', at(-0.02), at(-0.0833), none, 'general-loss'],
    // Losing the easy ones settles it, however much worse the hard ones are.
    ['worse on all of them', at(-0.5), at(-0.5), at(-0.9, -0.5), 'general-loss'],
    ['worse in the hard quadrant, past chance', at(-0.2), none, at(-0.6, -0.1), 'ambiguity'],
    ['worse in the hard quadrant, within chance', at(-0.1), none, at(-0.2, 0.1), 'undecided'],
    ['an interval that ends at zero', at(-0.1), none, at(-0.3, 0), 'undecided'],
    ['worse on neither, and worse overall', at(-0.1), none, none, 'undecided'],
  ] as const)('%s', (_, all, straightforward, hard, expected) => {
    expect(readingOf({ all, straightforward, hard })).toBe(expected)
  })
})

describe('what the price list decides', () => {
  const spend = (inputTokens: number, outputTokens: number, dispatches = 10) => ({
    dispatches,
    inputTokens,
    outputTokens,
    atStandardRate:
      dispatches *
      (priceTokens(MODEL_CONFIG.model, inputTokens / dispatches, outputTokens / dispatches) ?? 0),
  })

  it('has a price for every candidate, and none of them is the model in use', () => {
    for (const model of CANDIDATE_MODELS) {
      expect(priceTokens(model, 1_000, 1_000), model).toBeGreaterThan(0)
      expect(model).not.toBe(MODEL_CONFIG.model)
    }
  })

  it('is never beaten by writing less: nothing written is the ceiling', () => {
    const { sameTokens, ceiling } = priceBound(spend(50_000, 7_000), HAIKU)
    expect(ceiling).toBeGreaterThan(sameTokens)
  })

  it('is the same ratio both ways for a run that wrote nothing', () => {
    const { sameTokens, ceiling } = priceBound(spend(50_000, 0), SONNET)
    expect(sameTokens).toBeCloseTo(ceiling, 12)
  })

  it('prices a request rather than the sum of them, whose length is nobody’s prompt', () => {
    // The same requests, ten times as many. A price that changes with the length
    // of a prompt would move if the sum were priced.
    const few = priceBound(spend(50_000, 7_000, 10), HAIKU)
    const many = priceBound(spend(5_000_000, 700_000, 1_000), HAIKU)
    expect(many.sameTokens).toBeCloseTo(few.sameTokens, 9)
    expect(many.ceiling).toBeCloseTo(few.ceiling, 9)
  })

  it('refuses a model with no price', () => {
    expect(() => priceBound(spend(1, 1), 'claude-nobody')).toThrow(/no price for claude-nobody/)
  })
})

// ---------------------------------------------------------------------------

describe('parseArgs', () => {
  it('pays for nothing unless a model is named', () => {
    expect(parseArgs([])).toEqual(MODEL_TIER_DEFAULTS)
    expect(MODEL_TIER_DEFAULTS).toMatchObject({ model: null, batch: false, estimate: false })
    expect(MODEL_TIER_DEFAULTS.out).toBe(MODEL_TIER_PATH)
  })

  it.each([
    [['--check'], { check: true }],
    [['--out=/tmp/x.md'], { out: '/tmp/x.md' }],
    [[`--model=${HAIKU}`], { model: HAIKU }],
    [['--estimate'], { estimate: true, model: null }],
    [['--estimate', '--max-usd=3'], { estimate: true, maxUsd: 3 }],
    [
      [`--model=${SONNET}`, '--batch', '--max-usd=12.5', '--wait=90'],
      { model: SONNET, batch: true, maxUsd: 12.5, waitMinutes: 90 },
    ],
  ])('parses %j', (argv, expected) => {
    expect(parseArgs(argv)).toMatchObject(expected)
  })

  it.each(['--slice=holdout', '--slice=all', '--slice=dev'])('refuses %s and says why', (arg) => {
    expect(() => parseArgs([arg])).toThrow(/development slice only/)
  })

  it.each([
    [['--n=1'], /the model is the only variable/],
    [['--samples=3'], /the model is the only variable/],
    [['--model'], /must be one of/],
    [['--model=claude-haiku-4-5'], /must be one of/],
    // Its answers are the main run's. Buying them here would record over them.
    [[`--model=${MODEL_CONFIG.model}`], /must be one of/],
    [['--out='], /needs a path/],
    [['--modle=x'], /unknown flag/],
    [['haiku'], /unexpected argument/],
    [['--batch'], /one model is paid for at a time/],
    [['--max-usd=5'], /one model is paid for at a time/],
    [['--check', '--batch'], /cannot be combined with --check/],
    [['--check', `--model=${HAIKU}`], /replays and spends nothing/],
    [[`--model=${HAIKU}`, '--wait=5'], /means nothing without it/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message)
  })
})

// ---------------------------------------------------------------------------

describe('what a candidate is asked', () => {
  it.each(CANDIDATE_MODELS)(
    'is what the model in use was asked, but for the model: %s',
    (model) => {
      const asked = tierRun(model).parts.flatMap(({ requests }) => requests)
      const inUse = tierPlan(MODEL_CONFIG.model)
      expect(asked).toHaveLength(inUse.length)
      expect(asked.map(({ request }) => request)).toEqual(
        inUse.map(({ request }) => ({ ...request, model })),
      )
    },
  )

  it('never includes a held-out fixture', () => {
    const asked = new Set(
      tierRun(HAIKU).parts.flatMap(({ requests }) =>
        requests.map(({ label }) => label.replace(/ #\d+$/, '')),
      ),
    )
    expect([...asked].filter((name) => sliceOf(name) !== 'dev')).toEqual([])
    expect(asked.size).toBe(listFixtures().filter((name) => sliceOf(name) === 'dev').length)
  })

  it('is what scoring it sends, so nothing is bought that is not read', async () => {
    const haiku = echo()
    await study({ [HAIKU]: haiku })
    const planned = new Set(
      tierRun(HAIKU).parts.flatMap(({ requests }) =>
        requests.map(({ request }) => cassetteKey(request)),
      ),
    )
    const sent = new Set(haiku.sent.map(cassetteKey))
    expect([...planned].filter((key) => !sent.has(key))).toEqual([])
    // Anything more is a second question, after an answer the schema rejected.
    expect(
      haiku.sent.filter((r) => !planned.has(cassetteKey(r))).every((r) => r.model === HAIKU),
    ).toBe(true)
  })

  it('is bought once, by the model, and saved apart from every other batch', () => {
    const runs = CANDIDATE_MODELS.map((model) => tierRun(model))
    expect(runs.map(({ reuse }) => reuse)).toEqual([true, true])
    expect(runs.map(({ model }) => model)).toEqual([...CANDIDATE_MODELS])
    expect(new Set(CANDIDATE_MODELS.map(tierStatePath)).size).toBe(CANDIDATE_MODELS.length)
    expect(runs[0]?.statePath).toBe(tierStatePath(SONNET))
  })
})

// ---------------------------------------------------------------------------

describe('a study nobody has bought', () => {
  it('has the model in use, and says the others were not run', async () => {
    const report = renderModelTier(await study())
    expect(report).toContain(`**\`${MODEL_CONFIG.model}\`**, in use`)
    for (const model of CANDIDATE_MODELS) {
      expect(report).toMatch(notRun(model))
      expect(report).toContain(`- \`${model}\`: **not answered.**`)
    }
    expect(report).not.toContain('worth pursuing.**')
  })

  it('scores the model in use as `npm run eval` does', async () => {
    const { reference: scored } = await study()
    expect(scored.fixtures.map((f) => f.judgement)).toEqual(
      reference.fixtures.map((f) => f.judgement),
    )
    expect(scored.cost.atStandardRate).toBe(reference.cost.atStandardRate)
  })

  it('cannot be read without the model in use', async () => {
    await expect(runTiers(() => missing)).rejects.toThrow(CassetteMissError)
  })

  it('does not take a failure for a missing recording', async () => {
    const down = (): Promise<never> =>
      Promise.reject(new TransportError('refusal', 'the model said no'))
    await expect(
      study({ [SONNET]: { countInputTokens: () => Promise.resolve(0), send: down } }),
    ).rejects.toThrow(/the model said no/)
  })

  it('names the candidate the prices already rule out', async () => {
    const report = renderModelTier(await study())
    for (const model of CANDIDATE_MODELS) {
      const out = priceBound(reference.cost, model).ceiling < TIER_RULE.minCostRatio
      expect(report.includes(`**\`${model}\` cannot pass the rule`), model).toBe(out)
    }
  })
})

describe('a study with answers', () => {
  it('finds no difference in the same answers, and the cost of a cheaper model', async () => {
    const result = await study({ [HAIKU]: echo() })
    const [sonnet, haiku] = result.candidates
    expect(sonnet?.evaluation).toBeNull()
    if (haiku?.evaluation == null) throw new Error('expected an evaluation')
    for (const group of ['all', 'straightforward', 'hard'] as const) {
      expect(difference(haiku.evaluation, result.reference, group)).toMatchObject({
        point: 0,
        onlyAgent: 0,
        onlyBaseline: 0,
      })
    }

    const report = renderModelTier(result)
    expect(report).toContain(`- \`${HAIKU}\`: **worth pursuing.** 0.0pp on straightforward`)
    expect(report).toContain('It is close everywhere')
    // One bought and one not: the missing row stays missing rather than empty.
    expect(report).toMatch(notRun(SONNET))
  })

  it('rejects a cheap model for one easy fixture, which is more than 5 points here', async () => {
    const [easy = ''] = won('straightforward')
    const report = renderModelTier(await study({ [HAIKU]: echo({ wrong: [easy] }) }))
    expect(report).toContain(`- \`${HAIKU}\`: **not worth pursuing.**`)
    expect(report).toMatch(/past the 5pp, and [\d.]+× cheaper, past the 5×/)
    expect(report).toContain('It loses accuracy on the easy fixtures already')
  })

  it('rejects an accurate model that is not cheap enough', async () => {
    const report = renderModelTier(await study({ [SONNET]: echo() }))
    expect(report).toContain(`- \`${SONNET}\`: **not worth pursuing.**`)
    expect(report).toMatch(/within the 5pp, and [\d.]+× cheaper, short of the 5×/)
  })

  it('sees a loss that is all in the hard quadrant, and where it is', async () => {
    const hard = won('hard')
    const result = await study({ [HAIKU]: echo({ wrong: hard }) })
    const haiku = result.candidates[1]?.evaluation
    if (haiku == null) throw new Error('expected an evaluation')
    expect(difference(haiku, result.reference, 'hard')).toMatchObject({
      onlyBaseline: hard.length,
      onlyAgent: 0,
    })
    expect(difference(haiku, result.reference, 'straightforward').point).toBe(0)

    const report = renderModelTier(result)
    expect(report).toContain(`- \`${HAIKU}\`: **worth pursuing.**`)
    expect(report).toContain('what the larger model buys is the handling of ambiguity')
  })

  it('measures the cost, so a model that writes more is not priced as if it did not', async () => {
    const talkative = await study({ [HAIKU]: echo({ outputTokens: 60_000 }) })
    expect(renderModelTier(talkative)).toMatch(/[\d.]+× cheaper, short of the 5×/)
  })

  it('does not depend on how the answers were bought', async () => {
    const standard = echo()
    const batched: Transport = {
      ...echo(),
      send: async (request) => ({ ...(await standard.send(request)), tier: 'batch' as const }),
    }
    expect(renderModelTier(await study({ [HAIKU]: batched }))).toBe(
      renderModelTier(await study({ [HAIKU]: echo() })),
    )
  })
})

// ---------------------------------------------------------------------------

describe('the CLI', { timeout: 60_000 }, () => {
  const quiet = (): { log: string[]; error: string[] } => {
    const captured = { log: [] as string[], error: [] as string[] }
    vi.spyOn(console, 'log').mockImplementation((m: unknown) => {
      captured.log.push(String(m))
    })
    vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      captured.error.push(String(m))
    })
    return captured
  }

  it('writes the report where it is told, and then passes its own check', async () => {
    const out = join(scratch(), 'model-tier.md')
    const captured = quiet()
    expect(await main([`--out=${out}`], { env: REPLAY })).toBe(0)
    expect(captured.log.join('\n')).toContain(`Wrote ${out}`)
    expect(await main(['--check', `--out=${out}`], { env: REPLAY })).toBe(0)

    writeFileSync(out, `${readFileSync(out, 'utf8')}\nedited by hand\n`)
    expect(await main(['--check', `--out=${out}`], { env: REPLAY })).toBe(1)
    expect(captured.error.join('\n')).toContain('does not match what this run produces')
  })

  it('fails --check on a missing report, and names the command that fixes it', async () => {
    const captured = quiet()
    const out = join(scratch(), 'nothing-here.md')
    expect(await main(['--check', `--out=${out}`], { env: REPLAY })).toBe(1)
    expect(captured.error.join('\n')).toContain('missing entirely')
    expect(captured.error.join('\n')).toContain('SENTRA_REPLAY=1 npm run eval:model-tier')
    expect(existsSync(out)).toBe(false)
  })

  /** Credentials in the environment are not a decision to spend. Only `--model` is. */
  it.each([{ ANTHROPIC_API_KEY: 'test' }, { SENTRA_LIVE: '1' }, { SENTRA_RECORD: '1' }])(
    'calls no model when none is named, even with %j',
    async (env) => {
      quiet()
      const live = api()
      const out = join(scratch(), 'model-tier.md')
      expect(await main([`--out=${out}`], { env, connect: () => live })).toBe(0)
      expect(live.sent).toEqual([])
      expect(live.submitBatch).not.toHaveBeenCalled()
    },
  )

  it.each([
    [REPLAY, 'never calls a model'],
    [{}, 'never calls a model'],
    [{ SENTRA_LIVE: '1' }, 'would pay and keep nothing'],
  ])('refuses to buy under %j, and spends nothing', async (env, reason) => {
    const captured = quiet()
    const live = api()
    const out = join(scratch(), 'model-tier.md')
    const argv = [`--model=${HAIKU}`, '--batch', '--max-usd=1', `--out=${out}`]
    expect(await main(argv, { env, connect: () => live })).toBe(1)
    expect(live.sent).toEqual([])
    expect(live.submitBatch).not.toHaveBeenCalled()
    expect(existsSync(out)).toBe(false)
    const message = captured.error.join('\n')
    expect(message).toContain(reason)
    expect(message).toContain(`eval:model-tier -- --model=${HAIKU} --estimate`)
  })

  it('exits 2 on a usage error', async () => {
    const captured = quiet()
    expect(await main(['--slice=holdout'])).toBe(2)
    expect(captured.error.join('\n')).toContain('development slice only')
  })

  it('leaves the main report, its metrics and every held-out file alone', async () => {
    const guarded = [
      'eval/report.md',
      'eval/metrics.json',
      'eval/holdout-log.json',
      'eval/holdout-metrics.json',
      'eval/holdout-report.md',
    ]
    const before = guarded.map((path) => readFileSync(path, 'utf8'))
    quiet()
    await main([`--out=${join(scratch(), 'model-tier.md')}`], { env: REPLAY })
    expect(guarded.map((path) => readFileSync(path, 'utf8'))).toEqual(before)
  })
})

// ---------------------------------------------------------------------------

describe('the committed report', { timeout: 60_000 }, () => {
  it('is tracked by git', () => {
    const tracked = execSync(`git ls-files ${MODEL_TIER_PATH}`, { encoding: 'utf8' }).trim()
    expect(tracked).toBe(MODEL_TIER_PATH)
  })

  it('matches what a run produces right now, whatever has been recorded by then', async () => {
    const now = await buildModelTier(await runTiers(() => recorded))
    expect(now).toBe(readFileSync(MODEL_TIER_PATH, 'utf8'))
  })

  it('is formatted the way Prettier formats it', async () => {
    const committed = readFileSync(MODEL_TIER_PATH, 'utf8')
    expect(await format(committed, { parser: 'markdown' })).toBe(committed)
  })
})
