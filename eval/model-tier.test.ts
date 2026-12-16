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
  CHOSEN_MODEL,
  confirmationOf,
  consultationIn,
  difference,
  GROUPS,
  main,
  MODEL_TIER_DEFAULTS,
  MODEL_TIER_PATH,
  netLoss,
  parseArgs,
  priceBound,
  readingOf,
  REFERENCE_MODEL,
  renderConfirmation,
  renderModelTier,
  runTiers,
  SWITCH_RULE,
  TIER_RULE,
  TIER_SAMPLES,
  tierRun,
  tierStatePath,
  tierVerdict,
  type ConfirmationFiles,
  type Group,
  type TierDeps,
  type TierStudy,
} from './model-tier.js'
import { pairedInterval } from './comparison.js'
import { planRun } from './paid-run.js'
import { DEFAULTS, evaluate } from './run-eval.js'
import { readHoldoutLog, sliceOf, type HoldoutRun } from './slices.js'

/**
 * The model tier study, without a model.
 *
 * The rule is tested on numbers, because it has to be right before there is an
 * answer to apply it to. The rest runs the harness for real: the larger model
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
  [REFERENCE_MODEL, ...CANDIDATE_MODELS].flatMap((model) =>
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

/** The answers of the larger model from anyone, with the named fixtures answered wrongly. */
function echo(
  over: { wrong?: readonly string[]; outputTokens?: number } = {},
): Transport & { sent: ModelRequest[] } {
  const sent: ModelRequest[] = []
  return {
    sent,
    countInputTokens: () => Promise.resolve(0),
    send: async (request): Promise<ModelResponse> => {
      sent.push(request)
      const answer = await recorded.send({ ...request, model: REFERENCE_MODEL })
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

/** The larger model from its recordings, and each candidate from what is given for it, or a miss. */
const study = (answers: Partial<Record<string, Transport>> = {}): Promise<TierStudy> =>
  runTiers((model) => (model === REFERENCE_MODEL ? recorded : (answers[model] ?? missing)))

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
  { env: REPLAY, model: REFERENCE_MODEL },
)

/** Fixtures of a group the larger model gets right, so a stand-in can lose them. */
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
      (priceTokens(REFERENCE_MODEL, inputTokens / dispatches, outputTokens / dispatches) ?? 0),
  })

  it('has a price for every candidate, and none of them is the model in use', () => {
    for (const model of CANDIDATE_MODELS) {
      expect(priceTokens(model, 1_000, 1_000), model).toBeGreaterThan(0)
      expect(model).not.toBe(REFERENCE_MODEL)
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
    // The larger one too: no other command buys its answers for a new fixture.
    [[`--model=${REFERENCE_MODEL}`], { model: REFERENCE_MODEL }],
    [['--estimate'], { estimate: true, model: null }],
    [['--estimate', '--max-usd=3'], { estimate: true, maxUsd: 3 }],
    [
      [`--model=${SONNET}`, '--batch', '--max-usd=12.5', '--wait=90'],
      { model: SONNET, batch: true, maxUsd: 12.5, waitMinutes: 90 },
    ],
  ])('parses %j', (argv, expected) => {
    expect(parseArgs(argv)).toMatchObject(expected)
  })

  /** All of it at once would confirm a choice on the fixtures it was made on. */
  it.each(['--slice=all', '--slice', '--slice=held-out'])('refuses %s and says why', (arg) => {
    expect(() => parseArgs([arg])).toThrow(/chosen on the development slice and confirmed on/)
  })

  it('scores the development slice unless it is told to confirm', () => {
    expect(parseArgs([]).slice).toBe('dev')
    expect(parseArgs(['--slice=dev'])).toEqual(MODEL_TIER_DEFAULTS)
    expect(parseArgs(['--slice=holdout'])).toMatchObject({ slice: 'holdout', model: null })
  })

  it.each([
    [['--n=1'], /the model is the only variable/],
    [['--samples=3'], /the model is the only variable/],
    [['--model'], /must be one of/],
    [['--model=claude-haiku-4-5'], /must be one of/],
    [['--out='], /needs a path/],
    [['--modle=x'], /unknown flag/],
    [['haiku'], /unexpected argument/],
    [['--batch'], /one model is paid for at a time/],
    [['--max-usd=5'], /one model is paid for at a time/],
    [['--check', '--batch'], /cannot be combined with --check/],
    [['--check', `--model=${HAIKU}`], /replays and spends nothing/],
    [[`--model=${HAIKU}`, '--wait=5'], /means nothing without it/],
    // Only a choice can be confirmed, and no trial run of it goes unlogged.
    [['--slice=holdout', `--model=${SONNET}`], /no choice of claude-sonnet-5-5 to confirm/],
    [['--slice=holdout', '--out=/tmp/x.md'], /no trial run of it/],
    [['--slice=holdout', '--batch'], new RegExp(`name it with --model=${HAIKU}$`)],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv)).toThrow(message)
  })
})

// ---------------------------------------------------------------------------

describe('what a candidate is asked', () => {
  it.each(CANDIDATE_MODELS)(
    'is what the larger model was asked, but for the model: %s',
    (model) => {
      const asked = tierRun(model).parts.flatMap(({ requests }) => requests)
      const larger = tierPlan(REFERENCE_MODEL)
      expect(asked).toHaveLength(larger.length)
      expect(asked.map(({ request }) => request)).toEqual(
        larger.map(({ request }) => ({ ...request, model })),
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
    expect(new Set(CANDIDATE_MODELS.map((model) => tierStatePath(model))).size).toBe(
      CANDIDATE_MODELS.length,
    )
    expect(runs[0]?.statePath).toBe(tierStatePath(SONNET))
  })
})

// ---------------------------------------------------------------------------

describe('a study nobody has bought', () => {
  it('has the larger model, and says the others were not run', async () => {
    const report = renderModelTier(await study())
    expect(report).toContain(`**\`${REFERENCE_MODEL}\`**, the larger model`)
    for (const model of CANDIDATE_MODELS) {
      expect(report).toMatch(notRun(model))
      expect(report).toContain(`- \`${model}\`: **not answered.**`)
    }
    expect(report).not.toContain('worth pursuing.**')
  })

  it('scores a model as `npm run eval` does', async () => {
    const { reference: scored } = await study()
    expect(scored.fixtures.map((f) => f.judgement)).toEqual(
      reference.fixtures.map((f) => f.judgement),
    )
    expect(scored.cost.atStandardRate).toBe(reference.cost.atStandardRate)
  })

  it('cannot be read without the larger model', async () => {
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
    expect(await main(['--slice=all'])).toBe(2)
    expect(captured.error.join('\n')).toContain('--slice must be dev | holdout')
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

/** Every way the chosen model can come out against the one in use over `n` fixtures. */
function* tables(n: number) {
  for (let lost = 0; lost <= n; lost++) {
    for (let gained = 0; lost + gained <= n; gained++) {
      for (let both = 0; both + lost + gained <= n; both++) {
        const interval = pairedInterval(both, gained, lost, n - both - gained - lost)
        yield { n, onlyAgent: gained, onlyBaseline: lost, interval }
      }
    }
  }
}

/** The size of the held-out slice the rule was set for. */
const HELD_OUT = listFixtures().filter((name) => sliceOf(name) === 'holdout').length

describe('the rule for the switch, as it was written before the run', () => {
  it('is one held-out fixture, net', () => {
    expect(SWITCH_RULE).toEqual({ maxNetLoss: 1 })
    expect(netLoss({ onlyBaseline: 3, onlyAgent: 1 })).toBe(2)
    expect(netLoss({ onlyBaseline: 0, onlyAgent: 2 })).toBe(-2)
  })

  it.each([
    ['nothing lost', 14, 0, 0, 'confirmed'],
    ['some gained', 12, 3, 0, 'confirmed'],
    ['one lost, the limit', 13, 0, 1, 'confirmed'],
    ['three lost and two gained', 10, 2, 3, 'confirmed'],
    ['two lost', 12, 0, 2, 'undecided'],
    ['four lost, and an interval that still reaches zero', 10, 0, 4, 'undecided'],
    ['five lost, and an interval that does not', 9, 0, 5, 'refuted'],
  ])('%s: %d both, %d gained, %d lost is %s', (_, both, gained, lost, expected) => {
    const neither = HELD_OUT - both - gained - lost
    const interval = pairedInterval(both, gained, lost, neither)
    expect(confirmationOf({ n: HELD_OUT, onlyAgent: gained, onlyBaseline: lost, interval })).toBe(
      expected,
    )
  })

  it('never confirms a loss that chance does not explain, at this size', () => {
    for (const table of tables(HELD_OUT)) {
      const outcome = confirmationOf(table)
      expect(outcome === 'confirmed').toBe(netLoss(table) <= 1)
      expect(outcome === 'refuted').toBe(table.interval.upper < 0)
    }
  })

  it('refuses to read itself on no fixtures', () => {
    expect(() =>
      confirmationOf({ n: 0, onlyAgent: 0, onlyBaseline: 0, interval: { lower: -1, upper: 1 } }),
    ).toThrow(/there are none/)
  })

  /** Exact, over every split of `n` fixtures into lost, gained and the rest. */
  const chance = (n: number, lose: number, gain: number, ok: (net: number) => boolean): number => {
    const choose = (of: number, k: number): number =>
      Array.from({ length: k }, (_, i) => (of - i) / (i + 1)).reduce((a, b) => a * b, 1)
    let total = 0
    for (let lost = 0; lost <= n; lost++) {
      for (let gained = 0; lost + gained <= n; gained++) {
        if (!ok(lost - gained)) continue
        total +=
          choose(n, lost) *
          choose(n - lost, gained) *
          lose ** lost *
          gain ** gained *
          (1 - lose - gain) ** (n - lost - gained)
      }
    }
    return total
  }

  /** The table the methodology argues the limit from. It has to be true of the code. */
  it.each([
    ['as good', 0.05, 0.05],
    ['10 points worse', 0.125, 0.025],
    ['20 points worse', 0.225, 0.025],
    ['30 points worse', 0.325, 0.025],
  ])('has the error rates the methodology gives for a model that is %s', (name, lose, gain) => {
    const percent = (limit: number): string =>
      `${(chance(HELD_OUT, lose, gain, (net) => net <= limit) * 100).toFixed(0)}%`
    const row = new RegExp(
      `\\| ${name} +\\| +${percent(0)} +\\| +\\*\\*${percent(SWITCH_RULE.maxNetLoss)}\\*\\* +\\| +${percent(2)} +\\|`,
    )
    expect(readFileSync('docs/eval-methodology.md', 'utf8')).toMatch(row)
  })

  it('leans on the development result, which a much worse model would hardly ever give', () => {
    const scored = headline(reference).length
    const asGood = chance(scored, 0.125, 0.025, (net) => net <= -3)
    expect(asGood).toBeGreaterThan(0.001)
    expect(asGood).toBeLessThan(0.002)
  })
})

describe('what the switch changed besides the answers', () => {
  /** Derived by the rule that was there before, and not set by hand. */
  it('is the threshold: the chosen model gets its lowest confidence, which holds nothing back', async () => {
    const { candidates } = await runTiers(() => recorded)
    const chosen = candidates.find(({ model }) => model === CHOSEN_MODEL)?.evaluation
    if (chosen == null) throw new Error('the development answers of the chosen model are recorded')
    const stated = headline(chosen).flatMap(({ samples }) => samples.map((s) => s.confidence))
    expect(chosen.threshold.value).toBe(Math.min(...stated))
    expect(readFileSync('docs/eval-methodology.md', 'utf8')).toContain(
      `is ${chosen.threshold.value?.toFixed(2) ?? 'none'}, the lowest confidence it stated`,
    )
    expect(reference.threshold.value).toBe(0.55)
    // Triage runs on it since, so this is the value the pipeline reads.
    const metrics = JSON.parse(readFileSync('eval/metrics.json', 'utf8')) as Record<string, unknown>
    expect(metrics.rootCauseThreshold).toBe(chosen.threshold.value)
  })
})

describe('what the chosen model is asked to confirm', () => {
  const asked = tierRun(CHOSEN_MODEL, undefined, 'holdout')
  const requests = asked.parts.flatMap((part) => part.requests)

  it('is what the larger model was asked about the held-out slice, and nothing else', () => {
    const larger = planRun({ slice: 'holdout', samples: TIER_SAMPLES }, [], REFERENCE_MODEL)
    expect(requests.map(({ request }) => request)).toEqual(
      larger.map(({ request }) => ({ ...request, model: CHOSEN_MODEL })),
    )
    const names = new Set(requests.map(({ label }) => label.replace(/ #\d+$/, '')))
    expect([...names].filter((name) => sliceOf(name) !== 'holdout')).toEqual([])
    expect(names.size).toBe(HELD_OUT)
  })

  it('is a candidate, and its batch is not the one it was chosen with', () => {
    expect(CANDIDATE_MODELS).toContain(CHOSEN_MODEL)
    expect(asked.statePath).not.toBe(tierStatePath(CHOSEN_MODEL))
    expect(asked.name).toContain('the holdout slice')
  })
})

describe('the report of a confirmation', () => {
  const consultation = {
    date: '2026-12-16',
    usage: { within: 3, limit: 3, windowDays: 30, overused: false },
  }
  /** The development slice stands in for the held-out one, which no test may score. */
  const reported = async (wrong: readonly string[]): Promise<string> => {
    const { reference: larger, candidates } = await study({ [HAIKU]: echo({ wrong }) })
    const candidate = candidates[1]?.evaluation
    if (candidate == null) throw new Error('expected an evaluation')
    const pair = { reference: larger, candidate }
    return renderConfirmation({ model: HAIKU, heldOut: pair, development: pair }, consultation)
  }

  it.each([
    [0, 'Confirmed', `Triage can move to \`${HAIKU}\``],
    [1, 'Confirmed', `Triage can move to \`${HAIKU}\``],
    [2, 'Undecided', `Triage stays on \`${REFERENCE_MODEL}\``],
    [12, 'Refuted', `Triage stays on \`${REFERENCE_MODEL}\``],
  ])('says of %d lost that it is %s', async (lost, label, consequence) => {
    const report = await reported(won('all').slice(0, lost))
    expect(report).toContain(
      `**${label}.** Of the 39 fixtures, the model in use alone gets ${String(lost)} right`,
    )
    expect(report).toContain(
      `${lost === 0 ? 'no net loss' : `a net loss of ${String(lost)}`}.\nThe rule allows a net loss of 1.`,
    )
    expect(report).toContain(consequence)
  })

  it('pools the two slices in a row of its own, and says that row decides nothing', async () => {
    const report = await reported(won('all').slice(0, 1))
    expect(report).toMatch(/\| \*\*held out\*\*, which decides +\| +39 \| +32 \| +1 \| +0 \| +6 \|/)
    expect(report).toMatch(/\| both slices +\| +78 \| +64 \| +2 \| +0 \| +12 \|/)
    expect(report).toContain('decides nothing')
  })

  it('says when the slice was consulted, and how often by then', async () => {
    expect(await reported([])).toMatch(/2026-12-16, evaluation 3 in 30 days, where the limit is 3/)
  })

  it('names no fixture', async () => {
    const report = await reported(won('all').slice(0, 3))
    expect(listFixtures().filter((name) => report.includes(name))).toEqual([])
  })
})

describe('the consultation a report is about', () => {
  const entry = (over: Partial<HoldoutRun> = {}): HoldoutRun => ({
    date: '2026-12-15',
    datasetRevision: 'x',
    slice: 'holdout',
    n: 15,
    jointAccuracy: 0.9,
    ...over,
  })
  const scored = { model: CHOSEN_MODEL, jointAccuracy: 0.9 }

  it('is the last one that scored the chosen model, or none', () => {
    expect(consultationIn([])).toBeNull()
    expect(consultationIn([entry(), entry({ candidate: { ...scored, model: SONNET } })])).toBeNull()
    expect(
      consultationIn([
        entry({ date: '2026-11-01', candidate: scored }),
        entry({ date: '2026-12-16', candidate: scored }),
      ])?.date,
    ).toBe('2026-12-16')
  })

  /** Otherwise the committed report would go stale by waiting. */
  it('counts the usage of that day, and not what came later', () => {
    const runs = [
      entry({ date: '2026-08-11' }),
      entry(),
      entry({ date: '2026-12-16', candidate: scored }),
      entry({ date: '2026-12-20' }),
    ]
    expect(consultationIn(runs)?.usage).toMatchObject({ within: 2, overused: false })
  })
})

/**
 * The command end to end, on the development slice in place of the held-out one and
 * with its files somewhere else. No test scores a held-out fixture with a model's
 * answers: that would be a consultation on every push.
 */
describe('the confirmation, as a command', { timeout: 120_000 }, () => {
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
  const elsewhere = (): ConfirmationFiles => {
    const dir = scratch()
    return {
      report: join(dir, 'model-tier-holdout.md'),
      log: join(dir, 'holdout-log.json'),
      inUse: { report: join(dir, 'holdout-report.md'), metrics: join(dir, 'holdout-metrics.json') },
    }
  }
  const on = (files: ConfirmationFiles, over: TierDeps = {}): TierDeps => ({
    env: REPLAY,
    consult: { slice: 'dev', files },
    ...over,
  })
  const confirm = ['--slice=holdout']

  it('scores both models in one entry of the log, and writes every report of that look', async () => {
    quiet()
    const files = elsewhere()
    expect(await main(confirm, on(files))).toBe(0)

    const runs = readHoldoutLog(files.log)
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      slice: 'holdout',
      n: 39,
      jointAccuracy: reference.metrics.joint.point,
      model: REFERENCE_MODEL,
      classifier: 'agent',
      candidate: { model: CHOSEN_MODEL },
    })

    // The report beside it is the one `npm run eval` would have written, so it is
    // about the model triage runs on now and not the one the choice was made against.
    const metrics = JSON.parse(readFileSync(files.inUse.metrics, 'utf8')) as { n: number }
    expect(metrics).toEqual(JSON.parse(readFileSync('eval/metrics.json', 'utf8')))
    expect(readFileSync(files.inUse.report, 'utf8')).toContain(`\`${MODEL_CONFIG.models.triage}\``)
    expect(readFileSync(files.inUse.report, 'utf8')).toContain('1 evaluation(s) in the last 30')

    // What the development slice is already known to say.
    const report = readFileSync(files.report, 'utf8')
    expect(report).toContain(
      '**Confirmed.** Of the 39 fixtures, the model in use alone gets 0 right',
    )
    expect(report).toContain('the smaller one alone gets 3: a net gain of 3.')
    expect(await format(report, { parser: 'markdown' })).toBe(report)
  })

  it('passes its own check, which is not logged, until somebody edits the report', async () => {
    const captured = quiet()
    const files = elsewhere()
    await main(confirm, on(files))
    const logged = readFileSync(files.log, 'utf8')

    expect(await main([...confirm, '--check'], on(files))).toBe(0)
    writeFileSync(files.report, `${readFileSync(files.report, 'utf8')}\nedited by hand\n`)
    expect(await main([...confirm, '--check'], on(files))).toBe(1)
    expect(captured.error.join('\n')).toContain('is another consultation')
    expect(readFileSync(files.log, 'utf8')).toBe(logged)
  })

  it('counts a second run as a second look, because it cannot tell that it is not', async () => {
    quiet()
    const files = elsewhere()
    await main(confirm, on(files))
    await main(confirm, on(files))
    expect(readHoldoutLog(files.log)).toHaveLength(2)
  })

  it('checks nothing that was never logged, which would be a look nobody counted', async () => {
    const captured = quiet()
    const files = elsewhere()
    expect(await main([...confirm, '--check'], on(files))).toBe(1)
    expect(captured.error.join('\n')).toContain('there is no report to check')
    expect(existsSync(files.report)).toBe(false)
  })

  it('stops on a log it cannot read, before anything is bought or scored', async () => {
    const captured = quiet()
    const files = elsewhere()
    writeFileSync(files.log, '<<<<<<< HEAD')
    const live = api()
    const argv = [...confirm, `--model=${CHOSEN_MODEL}`, '--batch']
    const deps = on(files, { env: { SENTRA_RECORD: '1' }, connect: () => live })
    expect(await main(argv, deps)).toBe(1)
    expect(captured.error.join('\n')).toContain('not a valid held-out log')
    expect(live.submitBatch).not.toHaveBeenCalled()
    expect(existsSync(files.report)).toBe(false)
  })

  it.each([REPLAY, {}, { SENTRA_LIVE: '1' }])('refuses to buy under %j', async (env) => {
    const captured = quiet()
    const files = elsewhere()
    const live = api()
    const argv = [...confirm, `--model=${CHOSEN_MODEL}`, '--batch', '--max-usd=1']
    expect(await main(argv, on(files, { env, connect: () => live }))).toBe(1)
    expect(live.sent).toEqual([])
    expect(live.submitBatch).not.toHaveBeenCalled()
    expect(existsSync(files.log)).toBe(false)
    expect(captured.error.join('\n')).toContain(
      `eval:model-tier -- --slice=holdout --model=${CHOSEN_MODEL} --estimate`,
    )
  })

  it('scores and logs nothing when an answer is missing', async () => {
    const captured = quiet()
    const files = elsewhere()
    expect(await main(confirm, on(files, { cassetteDir: scratch() }))).toBe(1)
    expect(captured.error.join('\n')).toContain('was not a consultation and is not logged')
    expect(
      [files.log, files.report, files.inUse.report].filter((path) => existsSync(path)),
    ).toEqual([])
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
