import { readFileSync, writeFileSync } from 'node:fs'
import { format } from 'prettier'
import {
  CassetteMissError,
  CassetteTransport,
  MODEL_CONFIG,
  priceTokens,
  resolveMode,
  type Spend,
  type Transport,
} from '@sentra/agents'
import { CURRENT_PROMPT } from '@sentra/prompts'
import { billedLine, costPerFixture, headline, signedPoints } from './ablation.js'
import { unreachable } from './classifier.js'
import {
  jointCorrect,
  pairedDifference,
  pairedInterval,
  type PairedDifference,
} from './comparison.js'
import { markdownTable } from './confusion.js'
import { DATASET_DIR } from './dataset.js'
import { formatProportion, proportion } from './metrics.js'
import { planRun, prepareRun, runEstimate, type PaidRun, type PaidRunDeps } from './paid-run.js'
import {
  DEFAULT_SAMPLES,
  DEFAULTS,
  evaluate,
  failureMessage,
  indent,
  PAID_DEFAULTS,
  PAID_FLAGS_USAGE,
  refuseMisplacedPaidFlags,
  takePaidFlag,
  UsageError,
  type EvaluatedFixture,
  type Evaluation,
  type PaidOptions,
} from './run-eval.js'
import type { SliceSelector } from './slices.js'

/**
 * `npm run eval:model-tier` — the golden dataset once per model, and
 * `eval/model-tier.md`.
 *
 * The question is #81: what does a smaller model lose against the one in use?
 * The model identifier is the only variable. Each candidate is `evaluate` from
 * `run-eval.ts` with one more argument, so the prompt, the context, the effort,
 * the output limit, the fixtures, the samples and the scoring are the ones behind
 * `eval/report.md`, and the model in use is read from that run's own recordings.
 *
 * ## The rule comes first
 *
 * `tierVerdict` is the rule the issue set, and `readingOf` is what each result
 * would mean. Both were written, tested and committed before a candidate had
 * answered anything, so no answer could choose the test it is held to.
 *
 * ## Only a named model is ever paid for
 *
 * Without `--model` this command reads recordings, whatever credentials are in
 * the environment, and a candidate with an answer missing is reported as not
 * run. `--model` names the one candidate whose missing answers to buy, and
 * `SENTRA_RECORD=1` has to agree: an answer that was paid for and not kept could
 * not be in the report. `--estimate`, `--batch`, `--max-usd` and `--wait` are the
 * flags the other paid commands have, through the same `paid-run.ts`.
 *
 * ## Development slice only
 *
 * Choosing a model is iteration, like an ablation. The issue asks for the full
 * dataset; the held-out slice is for confirming a choice once it has been made,
 * so the slice is fixed here and `--slice` is refused.
 */

// ---------------------------------------------------------------------------
// What is compared
// ---------------------------------------------------------------------------

/**
 * The smaller models, larger first.
 *
 * Checked against the Models API and the API's documentation on 2026-12-16: both
 * take the request the model in use takes, unchanged. That is a JSON schema in
 * `output_config.format`, `effort: high`, no `thinking` field (adaptive thinking
 * is on by default on both), no sampling parameter, and a Message Batch.
 */
export const CANDIDATE_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5'] as const

export type CandidateModel = (typeof CANDIDATE_MODELS)[number]

/** Neither is an option. See the module comment. */
export const TIER_SLICE: SliceSelector = 'dev'
export const TIER_SAMPLES = DEFAULT_SAMPLES.agent

export const MODEL_TIER_PATH = 'eval/model-tier.md'

/** The groups of fixtures the question is about, each with every fixture the headline scores in it. */
export const GROUPS = {
  all: { label: 'all fixtures', has: () => true },
  straightforward: {
    label: '`straightforward` bucket',
    has: (f: EvaluatedFixture) => f.labels.bucket === 'straightforward',
  },
  hard: {
    label: 'hard quadrant',
    has: (f: EvaluatedFixture) =>
      f.judgement.actual.owner === 'app_code' && f.judgement.actual.determinism === 'intermittent',
  },
} as const satisfies Record<string, { label: string; has: (f: EvaluatedFixture) => boolean }>

export type Group = keyof typeof GROUPS
const GROUP_NAMES = Object.keys(GROUPS) as Group[]

const judgementsIn = (evaluation: Evaluation, group: Group) =>
  headline(evaluation)
    .filter(GROUPS[group].has)
    .map((f) => f.judgement)

/**
 * A candidate against the model in use, fixture by fixture. Negative is a loss.
 *
 * `pairedDifference` calls its two sides the agent and the baseline. Here they
 * are the candidate and the model in use.
 */
export const difference = (
  candidate: Evaluation,
  reference: Evaluation,
  group: Group,
): PairedDifference =>
  pairedDifference(judgementsIn(candidate, group), judgementsIn(reference, group), jointCorrect)

// ---------------------------------------------------------------------------
// The rule (#81)
// ---------------------------------------------------------------------------

/**
 * #81's thresholds, written down before any candidate was asked anything: at
 * most this much joint accuracy lost on straightforward fixtures, at a cost at
 * least this many times lower.
 */
export const TIER_RULE = { maxLoss: 0.05, minCostRatio: 5 } as const

/** A hair of floating point must not decide a result that sits exactly on a threshold. */
const HAIR = 1e-9

/** Whether a difference is a loss the rule tolerates. A gain is. */
export const within = ({ point }: Pick<PairedDifference, 'point'>): boolean =>
  -point <= TIER_RULE.maxLoss + HAIR

export interface TierVerdict {
  /** Joint accuracy lost on straightforward fixtures. Negative when the candidate does better. */
  loss: number
  /** How many times less a fixture costs. */
  costRatio: number
  accurate: boolean
  cheap: boolean
  /** Both. The rule has no middle: missing either half is a no. */
  worthPursuing: boolean
}

/**
 * Whether a two-tier design is worth pursuing, by the rule the issue set.
 *
 * Accuracy is the consensus of the samples, as in every figure this project
 * publishes, and cost is per fixture at the standard rate, so neither depends on
 * how the answers were bought. Both thresholds count as met when hit exactly.
 *
 * The rule reads the point estimate. What the fixtures can and cannot show about
 * it is the paired interval's business, and the report prints the two together.
 */
export function tierVerdict(
  straightforward: Pick<PairedDifference, 'n' | 'point'>,
  cost: { reference: number; candidate: number },
): TierVerdict {
  if (straightforward.n === 0) {
    throw new Error('the rule is about straightforward fixtures, and there are none to read it on')
  }
  if (!(cost.reference > 0) || !(cost.candidate > 0)) {
    throw new Error(
      'a model that cost nothing was not measured: a missing price would pass the rule as free',
    )
  }
  const costRatio = cost.reference / cost.candidate
  const accurate = within(straightforward)
  const cheap = costRatio >= TIER_RULE.minCostRatio - HAIR
  return {
    loss: -straightforward.point,
    costRatio,
    accurate,
    cheap,
    worthPursuing: accurate && cheap,
  }
}

/**
 * What a candidate's losses say about the hypothesis, that capability buys
 * ambiguity handling and not general accuracy.
 *
 * - `general-loss`: it loses more than the rule tolerates on straightforward
 *   fixtures already, so the hypothesis is wrong for this model.
 * - `close-everywhere`: it stays within that loss on straightforward fixtures, in
 *   the hard quadrant and overall. The issue names the consequence: the task does
 *   not need the larger model, and there is nothing for a second tier to do.
 * - `ambiguity`: straightforward fixtures hold, and the loss in the hard quadrant
 *   is one the paired interval tells apart from none. The issue says
 *   "substantially more" and gives no figure; this is the figure.
 * - `undecided`: anything else, which is a statement about the size of the dataset.
 */
export type Reading = 'general-loss' | 'close-everywhere' | 'ambiguity' | 'undecided'

export function readingOf(
  differences: Record<Group, Pick<PairedDifference, 'point' | 'interval'>>,
): Reading {
  const { all, straightforward, hard } = differences
  if (!within(straightforward)) return 'general-loss'
  if (within(hard) && within(all)) return 'close-everywhere'
  if (hard.interval.upper < 0) return 'ambiguity'
  return 'undecided'
}

// ---------------------------------------------------------------------------
// What the price list decides before anything is bought
// ---------------------------------------------------------------------------

export interface PriceBound {
  /** Times cheaper if it read and wrote exactly the tokens the model in use did. */
  sameTokens: number
  /** Times cheaper if it read the same and wrote nothing at all: no answer can do better. */
  ceiling: number
}

/**
 * How much cheaper a model can be on these prompts, from its prices alone.
 *
 * The input is the same text whoever reads it, so its price is a floor under what
 * a candidate costs. A model whose ceiling is under the rule's ratio fails the
 * rule whatever it answers, which is worth knowing before paying for the answers.
 *
 * Priced at the mean request, because a price can depend on the length of one
 * prompt and a sum over two hundred of them is not a prompt.
 */
export function priceBound(
  reference: Pick<Spend, 'dispatches' | 'inputTokens' | 'outputTokens' | 'atStandardRate'>,
  model: string,
): PriceBound {
  const { dispatches } = reference
  const times = (outputTokens: number): number => {
    const each = priceTokens(model, reference.inputTokens / dispatches, outputTokens / dispatches)
    if (each === null) throw new Error(`agents/pricing.ts has no price for ${model}`)
    return reference.atStandardRate / (each * dispatches)
  }
  return { sameTokens: times(reference.outputTokens), ceiling: times(0) }
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface ModelTierOptions extends PaidOptions {
  /** The candidate whose missing answers this run may pay for. Null is none of them. */
  model: CandidateModel | null
  /** Verify the committed report matches a fresh run. Writes nothing. */
  check: boolean
  out: string
}

export const MODEL_TIER_DEFAULTS: ModelTierOptions = {
  model: null,
  check: false,
  out: MODEL_TIER_PATH,
  ...PAID_DEFAULTS,
}

const isCandidate = (value: string | undefined): value is CandidateModel =>
  CANDIDATE_MODELS.some((model) => model === value)

export function parseArgs(argv: string[]): ModelTierOptions {
  const options: ModelTierOptions = { ...MODEL_TIER_DEFAULTS }

  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match === null) throw new UsageError(`unexpected argument "${arg}"`)
    const [, flag = '', value] = match

    switch (flag) {
      case 'model':
        if (!isCandidate(value)) {
          throw new UsageError(
            `--model must be one of ${CANDIDATE_MODELS.join(' | ')}, got "${value ?? ''}"`,
          )
        }
        options.model = value
        break
      case 'check':
        options.check = true
        break
      case 'out':
        if (value === undefined || value === '') throw new UsageError('--out needs a path')
        options.out = value
        break
      case 'slice':
        throw new UsageError(
          'the model tier study runs on the development slice only. Choosing a model is iteration, and the held-out slice is for confirming a choice — see docs/eval-methodology.md',
        )
      case 'n':
      case 'samples':
        throw new UsageError(
          `the model is the only variable, so the samples per fixture stay at the ${String(TIER_SAMPLES)} the main evaluation takes`,
        )
      default:
        if (!takePaidFlag(options, flag, value)) throw new UsageError(`unknown flag "--${flag}"`)
    }
  }

  refuseMisplacedPaidFlags(
    { ...options, classifier: 'agent' },
    argv,
    options.check ? '--check' : null,
  )
  if (options.check && options.model !== null) {
    throw new UsageError('--model names what to pay for, and --check replays and spends nothing')
  }
  if (options.model === null && !options.estimate && (options.batch || options.maxUsd !== null)) {
    throw new UsageError(
      `one model is paid for at a time: name it with --model=${CANDIDATE_MODELS.join('|')}`,
    )
  }
  return options
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/**
 * Where a batched purchase keeps its batch ids: a file per model, so two models
 * can be waited for at once and neither can be handed the other's batch.
 */
export const tierStatePath = (model: CandidateModel): string =>
  `.sentra/batch-model-tier-${model}.json`

/** One candidate's answers, as a run to pay for. */
export function tierRun(model: CandidateModel, options: PaidOptions = PAID_DEFAULTS): PaidRun {
  const requests = planRun({ slice: TIER_SLICE, samples: TIER_SAMPLES }, [], model)
  return {
    name: `the model tier study, ${model}, --n=${String(TIER_SAMPLES)}, the ${TIER_SLICE} slice`,
    composition: `${String(requests.length / TIER_SAMPLES)} fixtures × ${String(TIER_SAMPLES)} samples`,
    parts: [{ name: model, requests }],
    reuse: true,
    batch: options.batch,
    maxUsd: options.maxUsd,
    waitMinutes: options.waitMinutes,
    statePath: tierStatePath(model),
    model,
    expectLike: MODEL_CONFIG.model,
  }
}

export interface Candidate {
  model: CandidateModel
  /** Null when some of its answers are not recorded. Never estimated. */
  evaluation: Evaluation | null
}

export interface TierStudy {
  /** The model in use, from the recordings behind `eval/report.md`. */
  reference: Evaluation
  /** One per `CANDIDATE_MODELS`, in that order. */
  candidates: Candidate[]
}

/**
 * Every model over the development slice, each through the transport it is given.
 *
 * A recording that is missing ends that candidate and only that candidate.
 * Anything else — a spent budget, a refusal, a corrupt cassette — ends the run,
 * and so does a missing answer of the model in use: there is no comparison
 * without it, and `npm run eval` is what records it.
 */
export async function runTiers(transportFor: (model: string) => Transport): Promise<TierStudy> {
  const score = (model: string): Promise<Evaluation> =>
    evaluate(
      { ...DEFAULTS, classifier: 'agent', samples: TIER_SAMPLES, slice: TIER_SLICE },
      {
        // The transport decides what is paid for, and holds the token budget over
        // that. Nothing below it may reach for a key of its own.
        env: { SENTRA_REPLAY: '1' },
        transport: transportFor(model),
        tokenLimit: Number.MAX_SAFE_INTEGER,
        model,
      },
    )

  const reference = await score(MODEL_CONFIG.model)
  const candidates: Candidate[] = []
  for (const model of CANDIDATE_MODELS) {
    try {
      candidates.push({ model, evaluation: await score(model) })
    } catch (error) {
      if (!(error instanceof CassetteMissError)) throw error
      candidates.push({ model, evaluation: null })
    }
  }
  return { reference, candidates }
}

/** Why a run that names a model to pay for may not start, or null when it may. */
function refusal(model: CandidateModel, mode: ReturnType<typeof resolveMode>): string | null {
  if (mode === 'record') return null
  return [
    `--model=${model} buys the answers of ${model} that are not recorded, and that takes`,
    `SENTRA_RECORD=1. This environment resolves to ${mode}, ${
      mode === 'replay' ? 'which never calls a model.' : 'which would pay and keep nothing.'
    }`,
    'Nothing was sent or spent. What it would cost is free to ask:',
    '',
    `    SENTRA_RECORD=1 npm run eval:model-tier -- --model=${model} --estimate`,
  ].join('\n')
}

/** The study, after buying what `options.model` is missing. `billed` is null when nothing could be. */
export async function compareModels(
  options: ModelTierOptions,
  deps: PaidRunDeps = {},
): Promise<{ study: TierStudy; billed: Spend | null }> {
  const dir = deps.cassetteDir === undefined ? {} : { dir: deps.cassetteDir }
  const recorded = new CassetteTransport(unreachable(), { mode: 'replay', ...dir })
  const prepared =
    options.model === null ? null : await prepareRun(tierRun(options.model, options), deps)

  const study = await runTiers((model) =>
    prepared !== null && model === options.model ? prepared.transport : recorded,
  )
  // Only now: until the model is scored, the saved batch is what lets an
  // interrupted run be finished without paying for it again.
  prepared?.settle()
  return { study, billed: prepared?.paid.spend ?? null }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const REPO = 'https://github.com/AKogut/ai-flaky-test-triage'
const ISSUE_81 = `[#81](${REPO}/issues/81)`
const NONE = '—'
const NOT_RUN = 'not run — answers not recorded'

const code = (value: string): string => `\`${value}\``
const times = (ratio: number): string => `${ratio.toFixed(1)}×`
const points = (share: number): string => `${(share * 100).toFixed(0)}pp`
const right = (evaluation: Evaluation, group: Group): string => {
  const judged = judgementsIn(evaluation, group)
  return formatProportion(proportion(judged.filter(jointCorrect).length, judged.length), {
    withN: false,
  })
}

export const REGENERATE = 'SENTRA_REPLAY=1 npm run eval:model-tier'

export function renderModelTier(study: TierStudy): string {
  return [
    '# What the model tier buys',
    '',
    `> Generated by \`${REGENERATE}\`. Do not edit by hand — the next run overwrites it.`,
    '',
    `The question is ${ISSUE_81}: what does a smaller model lose against the one in use, and where?`,
    'The model identifier is the only variable.',
    '',
    '## Result',
    '',
    renderTable(study),
    '',
    '## Is a two-tier design worth pursuing?',
    '',
    renderVerdicts(study),
    '',
    '## What the prices allow',
    '',
    renderPrices(study.reference),
    '',
    '## Per bucket',
    '',
    renderBuckets(study),
    '',
    '## Provenance',
    '',
    renderProvenance(study.reference),
    '',
    '## How to read this',
    '',
    renderHowToRead(study.reference),
    '',
  ].join('\n')
}

/** Prettier is the final authority on layout, so the committed file always passes `format:check`. */
export const buildModelTier = (study: TierStudy): Promise<string> =>
  format(renderModelTier(study), { parser: 'markdown' })

function renderTable({ reference, candidates }: TierStudy): string {
  const row = (name: string, evaluation: Evaluation | null): string[] =>
    evaluation === null
      ? [name, NOT_RUN, NONE, NONE, NONE, NONE]
      : [
          name,
          right(evaluation, 'all'),
          right(evaluation, 'straightforward'),
          right(evaluation, 'hard'),
          `${(evaluation.sampling.selfConsistency * 100).toFixed(1)}%`,
          costPerFixture(evaluation),
        ]
  const support = (group: Group): string => String(judgementsIn(reference, group).length)

  return [
    markdownTable(
      [
        'model',
        'joint accuracy',
        'straightforward',
        'hard quadrant',
        'self-consistency',
        'cost / fixture',
      ],
      [
        row(`**${code(MODEL_CONFIG.model)}**, in use`, reference),
        ...candidates.map(({ model, evaluation }) => row(code(model), evaluation)),
      ],
      ['left', 'right', 'right', 'right', 'right', 'right'],
    ),
    '',
    `Joint accuracy over **n = ${support('all')}** fixtures, ${support('straightforward')} of them in the \`straightforward\` bucket and`,
    `${support('hard')} in the hard quadrant (\`app_code\` that does not reproduce on rerun), with 95% Wilson intervals.`,
    `Cost is for all ${String(TIER_SAMPLES)} samples of a fixture, at the standard rate however the answers were bought.`,
  ].join('\n')
}

function renderVerdicts({ reference, candidates }: TierStudy): string {
  const { maxLoss, minCostRatio } = TIER_RULE
  const n = judgementsIn(reference, 'straightforward').length
  const allowed = Math.floor(n * maxLoss + HAIR)
  const floor = signedPoints(pairedInterval(n, 0, 0, 0).lower)

  return [
    `**The rule.** Yes, if the smaller model is within ${points(maxLoss)} of the one in use on straightforward fixtures, at a`,
    `cost at least ${String(minCostRatio)} times lower. The issue set it, and the code that applies it was committed before either`,
    'model had been asked anything. It reads the measured difference, and the interval beside it says how far to trust it.',
    '',
    ...candidates.flatMap(({ model, evaluation }) => [
      ...(evaluation === null
        ? [`- ${code(model)}: **not answered.** It has not been run.`]
        : [renderVerdict(model, evaluation, reference)]),
      '',
    ]),
    `**What ${String(n)} fixtures can show.** One of them is ${((1 / n) * 100).toFixed(1)} points, so "within ${points(maxLoss)}" means ${
      allowed === 0 ? 'no net loss at all' : `a net loss of at most ${String(allowed)}`
    }. Even if`,
    `both models got every one of them right, the 95% interval of the difference would reach down to ${floor}. So a yes`,
    `says that no larger loss was seen on ${String(n)} fixtures. It cannot show that the loss is under ${points(maxLoss)}.`,
  ].join('\n')
}

const MEANING: Record<Reading, string> = {
  'general-loss':
    'It loses accuracy on the easy fixtures already, which the hypothesis says it should not: what the larger model buys here is not only the handling of ambiguity.',
  'close-everywhere':
    'It is close everywhere: on straightforward fixtures, in the hard quadrant and overall. That leaves a second tier nothing to do. As far as this dataset can tell, the task does not need the larger model, and the smaller one could do it alone.',
  ambiguity:
    'It holds on the easy fixtures and loses in the hard quadrant by more than chance explains. That is the hypothesis: what the larger model buys is the handling of ambiguity.',
  undecided:
    'It holds on the easy fixtures and loses something elsewhere, but not in the hard quadrant by more than chance explains. This dataset cannot say what the larger model buys.',
}

function renderVerdict(
  model: CandidateModel,
  evaluation: Evaluation,
  reference: Evaluation,
): string {
  const differences = Object.fromEntries(
    GROUP_NAMES.map((group) => [group, difference(evaluation, reference, group)]),
  ) as Record<Group, PairedDifference>
  const verdict = tierVerdict(differences.straightforward, {
    reference: reference.cost.atStandardRate,
    candidate: evaluation.cost.atStandardRate,
  })
  const { maxLoss, minCostRatio } = TIER_RULE

  const loss =
    `${signedPoints(-verdict.loss)} on straightforward fixtures, ` +
    (verdict.accurate ? `within the ${points(maxLoss)}` : `past the ${points(maxLoss)}`)
  const cost =
    `${times(verdict.costRatio)} cheaper, ` +
    (verdict.cheap ? `past the ${String(minCostRatio)}×` : `short of the ${String(minCostRatio)}×`)

  return [
    `- ${code(model)}: **${verdict.worthPursuing ? 'worth pursuing' : 'not worth pursuing'}.** ${loss}, and ${cost}. ${MEANING[readingOf(differences)]}`,
    '',
    indent(
      markdownTable(
        ['fixtures', 'n', 'lost', 'gained', 'difference in joint accuracy'],
        GROUP_NAMES.map((group) => {
          const { n, onlyAgent, onlyBaseline, point, interval } = differences[group]
          return [
            GROUPS[group].label,
            String(n),
            String(onlyBaseline),
            String(onlyAgent),
            `${signedPoints(point)} [${signedPoints(interval.lower)} to ${signedPoints(interval.upper)}]`,
          ]
        }),
        ['left', 'right', 'right', 'right', 'right'],
      ),
    ),
    '',
    `  A single run, which is what a pull request gets, is right on ${(evaluation.sampling.meanJoint * 100).toFixed(1)}% of the fixtures on average, against`,
    `  ${(reference.sampling.meanJoint * 100).toFixed(1)}% for the model in use.`,
  ].join('\n')
}

function renderPrices(reference: Evaluation): string {
  const { minCostRatio } = TIER_RULE
  const bounds = CANDIDATE_MODELS.map((model) => ({
    model,
    bound: priceBound(reference.cost, model),
  }))
  const impossible = bounds.filter(({ bound }) => bound.ceiling < minCostRatio - HAIR)

  return [
    'Known before any answer is bought, from the tokens the model in use was billed for and the prices in',
    '`agents/pricing.ts`.',
    '',
    markdownTable(
      [
        'model',
        'times cheaper, for the same tokens',
        'at most',
        `can reach ${String(minCostRatio)}×`,
      ],
      bounds.map(({ model, bound }) => [
        code(model),
        times(bound.sameTokens),
        times(bound.ceiling),
        bound.ceiling < minCostRatio - HAIR ? '**no**' : 'yes',
      ]),
      ['left', 'right', 'right', 'left'],
    ),
    '',
    '"At most" is a model that reads the same prompts and writes nothing at all, so no answer it gives can',
    'make it cheaper than that.',
    ...(impossible.length === 0
      ? []
      : [
          '',
          `**${impossible.map(({ model }) => code(model)).join(' and ')} cannot pass the rule, whatever the answers are.** Running it would still`,
          'say what it loses and where, which is the other half of the question.',
        ]),
  ].join('\n')
}

function renderBuckets({ reference, candidates }: TierStudy): string {
  const truth = headline(reference)
  const buckets = [...new Set(truth.map((f) => f.labels.bucket))].sort()
  const count = (evaluation: Evaluation | null, bucket: string): string =>
    evaluation === null
      ? NONE
      : String(
          headline(evaluation).filter(
            (f) => f.labels.bucket === bucket && jointCorrect(f.judgement),
          ).length,
        )

  return [
    markdownTable(
      ['bucket', 'n', code(MODEL_CONFIG.model), ...CANDIDATE_MODELS.map(code)],
      buckets.map((bucket) => [
        code(bucket),
        String(truth.filter((f) => f.labels.bucket === bucket).length),
        count(reference, bucket),
        ...candidates.map(({ evaluation }) => count(evaluation, bucket)),
      ]),
      ['left', 'right', 'right', ...CANDIDATE_MODELS.map(() => 'right' as const)],
    ),
    '',
    'Jointly correct fixtures per difficulty bucket. Counts rather than intervals: most buckets are too small',
    'for an interval to say anything.',
  ].join('\n')
}

function renderProvenance(reference: Evaluation): string {
  const scored = headline(reference).length
  return [
    markdownTable(
      ['', ''],
      [
        ['model in use', code(MODEL_CONFIG.model)],
        ['candidates', CANDIDATE_MODELS.map(code).join(', ')],
        ['prompt version', code(reference.classifier.promptVersion ?? CURRENT_PROMPT.triage)],
        ['effort', `${code(MODEL_CONFIG.effort)}, sent to every model`],
        [
          'output limit',
          `${MODEL_CONFIG.maxTokens.toLocaleString('en-US')} tokens, thinking included`,
        ],
        ['dataset', `${String(reference.fixtures.length)} fixtures in \`${DATASET_DIR}\``],
        ['dataset revision', code(reference.datasetRevision)],
        ['slice', `\`${TIER_SLICE}\` — the held-out slice is not used to choose a model`],
        ['samples per fixture', String(TIER_SAMPLES)],
        ['scored', `${String(scored)} (${String(reference.fixtures.length - scored)} excluded)`],
      ],
      ['left', 'left'],
    ),
    '',
    'Every figure comes from the recordings in `agents/replay/cassettes/`. The model in use is not asked again:',
    'its row is the run behind [`eval/report.md`](report.md), so the two reports carry the same numbers.',
  ].join('\n')
}

function renderHowToRead(reference: Evaluation): string {
  const hard = judgementsIn(reference, 'hard').length
  return [
    '**The difference is paired.** Every model answers the same fixtures, so what carries the evidence is the ones',
    'where exactly one of the two is right. `lost` counts those only the model in use gets, `gained` those only the',
    'candidate gets, and the interval is the one `eval/report.md` uses for the agent against the baseline.',
    '',
    `**The hard quadrant is ${String(hard)} fixtures.** "Substantially more" in the issue has no figure, so one was fixed with the`,
    'rule: the paired interval of the loss there has to exclude zero.',
    '',
    '**The same effort is not the same amount of thinking.** Every model is sent the same `effort`, because the',
    'model is the variable. What a level means is set per model, so a candidate might do better at another one.',
    'That would be a second variable, and another run.',
    '',
    '**No temperature is held fixed, because none is sent.** These models reject sampling parameters, so variance is',
    `measured, with ${String(TIER_SAMPLES)} samples of every fixture.`,
    '',
    '**Development slice only.** The issue asks for the full dataset. Choosing a model is iteration, and the held-out',
    'slice is for confirming the choice.',
    '',
    'CI runs `npm run eval:model-tier -- --check` on every pull request and fails when this file is stale.',
    'Full methodology: [`docs/eval-methodology.md`](../docs/eval-methodology.md#the-model-tier).',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `
  npm run eval:model-tier -- [options]

    (no options)                  write the report from the recordings; calls no model
    --check                       verify the committed report matches a fresh run; writes nothing
    --out=<path>                  where to write              (default: ${MODEL_TIER_PATH})
    --model=<id>                  buy what is not recorded of this model, and score it; needs
                                  SENTRA_RECORD=1             (${CANDIDATE_MODELS.join(' | ')})

  With --model, or --estimate on its own for every candidate:

${PAID_FLAGS_USAGE}

  An answer that is already recorded is never paid for again, and the model in use is only
  ever read from its recordings.

  Always the development slice, at ${String(TIER_SAMPLES)} samples per fixture.
`

function readCommitted(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

export async function main(argv: string[], deps: PaidRunDeps = {}): Promise<number> {
  let options: ModelTierOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`\n  ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    return 2
  }

  if (options.estimate) {
    try {
      for (const model of options.model === null ? CANDIDATE_MODELS : [options.model]) {
        console.log(`\n${await runEstimate(tierRun(model, options), deps)}\n`)
      }
      return 0
    } catch (error) {
      console.error(`\n  No estimate.\n\n${indent(failureMessage(error, options))}\n`)
      return 1
    }
  }

  let result: Awaited<ReturnType<typeof compareModels>>
  try {
    if (options.model !== null) {
      const refused = refusal(options.model, resolveMode(deps.env ?? process.env))
      if (refused !== null) throw new Error(refused)
      console.log(`\n  Buying the missing answers of ${options.model}. This costs money.\n`)
    }
    result = await compareModels(options, deps)
  } catch (error) {
    console.error(
      `\n  The model tier study could not finish.\n\n${indent(failureMessage(error, options))}\n`,
    )
    return 1
  }

  // Said before anything else can stop the command: the money is spent either way.
  if (result.billed !== null) console.log(`  ${billedLine(result.billed)}\n`)

  const report = await buildModelTier(result.study)

  if (options.check) {
    const committed = readCommitted(options.out)
    if (committed === report) {
      console.log(`\n  ${options.out} is up to date.\n`)
      return 0
    }
    console.error(
      [
        '',
        `  ${options.out} does not match what this run produces.`,
        '',
        committed === null
          ? '  The file is missing entirely.'
          : '  Either the dataset, a price or a recording changed and the report was not regenerated,\n  or the file was edited by hand. Both are fixed the same way:',
        '',
        `    ${REGENERATE}`,
        '',
        '  Then commit the diff. The diff is the record of what moved.',
        '',
      ].join('\n'),
    )
    return 1
  }

  writeFileSync(options.out, report)
  console.log(`\n  Wrote ${options.out}`)
  for (const { model, evaluation } of result.study.candidates) {
    console.log(`    ${model.padEnd(20)} ${evaluation === null ? NOT_RUN : 'scored'}`)
  }
  console.log('')
  return 0
}

if (process.argv[1]?.endsWith('model-tier.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
