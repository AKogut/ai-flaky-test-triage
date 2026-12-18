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
import {
  planRun,
  prepareRun,
  runEstimate,
  splitRun,
  type PaidRun,
  type PaidRunDeps,
} from './paid-run.js'
import {
  artefactsOf,
  DEFAULT_SAMPLES,
  DEFAULTS,
  evaluate,
  failureMessage,
  indent,
  logEntry,
  METRICS_PATHS,
  PAID_DEFAULTS,
  PAID_FLAGS_USAGE,
  refuseMisplacedPaidFlags,
  REPORT_PATHS,
  takePaidFlag,
  usageOf,
  UsageError,
  type EvaluatedFixture,
  type Evaluation,
  type PaidOptions,
} from './run-eval.js'
import {
  appendHoldoutRun,
  HOLDOUT_LOG,
  overuse,
  overuseWarning,
  readHoldoutLog,
  type HoldoutRun,
  type Overuse,
  type Slice,
} from './slices.js'

/**
 * `npm run eval:model-tier` — the golden dataset once per model, and
 * `eval/model-tier.md`.
 *
 * The question is #81: what does a smaller model lose against the larger one?
 * The model identifier is the only variable. Each model is `evaluate` from
 * `run-eval.ts` with one more argument, so the prompt, the context, the effort,
 * the output limit, the fixtures, the samples and the scoring are the ones behind
 * `eval/report.md`.
 *
 * When it was run, the larger model was the one in use. Triage has moved to the
 * smaller one since (#397), so the answers of the model in use are now those of a
 * candidate, and the larger model's are kept for this study alone.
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
 * run. `--model` names the one model whose missing answers to buy, and
 * `SENTRA_RECORD=1` has to agree: an answer that was paid for and not kept could
 * not be in the report. `--estimate`, `--batch`, `--max-usd` and `--wait` are the
 * flags the other paid commands have, through the same `paid-run.ts`.
 *
 * ## The held-out slice confirms, and does not choose
 *
 * Choosing a model is iteration, like an ablation, so the study above reads the
 * development slice and nothing else. `--slice=holdout` is the other half (#397):
 * the one model that was chosen there, against the larger one, on the fixtures
 * the choice has not seen. It has a rule of its own, `confirmationOf`, a report of
 * its own, and one entry in the held-out log for the two models it scores.
 */

// ---------------------------------------------------------------------------
// What is compared
// ---------------------------------------------------------------------------

/**
 * The smaller models, larger first.
 *
 * Checked against the Models API and the API's documentation on 2026-12-16: both
 * take the request the larger model takes, unchanged. That is a JSON schema in
 * `output_config.format`, `effort: high`, no `thinking` field (adaptive thinking
 * is on by default on both), no sampling parameter, and a Message Batch.
 */
export const CANDIDATE_MODELS = ['claude-sonnet-5-5', 'claude-haiku-5-5'] as const

export type CandidateModel = (typeof CANDIDATE_MODELS)[number]
/** Every model the study asks, and can buy the answers of. */
export type TierModel = typeof REFERENCE_MODEL | CandidateModel

/** Where a model is chosen. The held-out slice only confirms: see the module comment. */
const TIER_SLICE: Slice = 'dev'
/** Not an option: the model is the only variable. */
export const TIER_SAMPLES = DEFAULT_SAMPLES.agent

export const MODEL_TIER_PATH = 'eval/model-tier.md'

/**
 * The prompt both models were asked under. Named here for the reason
 * `REFERENCE_MODEL` is: a later prompt does not change what was compared, and to
 * follow it would take the answers of the larger model again, at about $3.
 */
const TIER_PROMPT = 'triage.v2'

/**
 * The larger model, which every candidate is compared with. Triage ran on it when
 * the study was made.
 *
 * Named here and not read from `MODEL_CONFIG`, because the study compared these
 * two and goes on saying so whichever of them triage asks today. The report of the
 * confirmation calls it the model in use, and it was, on the day it was consulted.
 */
export const REFERENCE_MODEL = 'claude-opus-5-5'

/**
 * The candidate the development slice spoke for, and the only one the held-out
 * slice is asked about. A model with no result there has no choice to confirm.
 */
export const CHOSEN_MODEL: CandidateModel = 'claude-haiku-5-5'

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
 * A candidate against the larger model, fixture by fixture. Negative is a loss.
 *
 * `pairedDifference` calls its two sides the agent and the baseline. Here they
 * are the candidate and the larger model.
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
const within = ({ point }: Pick<PairedDifference, 'point'>): boolean =>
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
// The rule for the switch (#397)
// ---------------------------------------------------------------------------

/**
 * How many held-out fixtures the chosen model may lose, net of those it gains,
 * and still take over. Written down, with what each outcome means, before it was
 * asked about any of them.
 *
 * One, and not zero, because the other side of the comparison is recorded and was
 * lucky: the model in use got 11 of the 12 fixtures scored by then, above its own
 * rate on the development slice, so a model exactly as good can be expected to
 * fall a little short of it. One, and not two, because two would let through three
 * in four of the models that are ten points worse. `docs/eval-methodology.md` has
 * the error rates, and a test derives them.
 */
export const SWITCH_RULE = { maxNetLoss: 1 } as const

/**
 * - `confirmed`: a net loss within the limit, and every gain. Triage can move. It
 *   says that a second look saw no large loss, not that the models are equal.
 * - `undecided`: a larger net loss that the paired interval cannot tell from
 *   chance. Triage stays, because the change has to earn its place and the model
 *   in use does not.
 * - `refuted`: a larger net loss, and an interval wholly below zero. Triage stays,
 *   and the development slice was wrong about this model.
 */
export type Confirmation = 'confirmed' | 'undecided' | 'refuted'

export const netLoss = ({
  onlyAgent: gained,
  onlyBaseline: lost,
}: Pick<PairedDifference, 'onlyAgent' | 'onlyBaseline'>): number => lost - gained

/** The rule, on the held-out difference alone. Counts, so no rounding can decide it. */
export function confirmationOf(
  heldOut: Pick<PairedDifference, 'n' | 'onlyAgent' | 'onlyBaseline' | 'interval'>,
): Confirmation {
  if (heldOut.n === 0) {
    throw new Error('the rule is about held-out fixtures, and there are none to read it on')
  }
  if (netLoss(heldOut) <= SWITCH_RULE.maxNetLoss) return 'confirmed'
  return heldOut.interval.upper < 0 ? 'refuted' : 'undecided'
}

// ---------------------------------------------------------------------------
// What the price list decides before anything is bought
// ---------------------------------------------------------------------------

export interface PriceBound {
  /** Times cheaper if it read and wrote exactly the tokens the larger model did. */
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
  /** `dev` compares every candidate. `holdout` confirms the chosen one, and is logged. */
  slice: Slice
  /** The model whose missing answers this run may pay for. Null is none of them. */
  model: TierModel | null
  /** Verify the committed report matches a fresh run. Writes nothing. */
  check: boolean
  out: string
}

export const MODEL_TIER_DEFAULTS: ModelTierOptions = {
  slice: TIER_SLICE,
  model: null,
  check: false,
  out: MODEL_TIER_PATH,
  ...PAID_DEFAULTS,
}

const TIER_MODELS: readonly TierModel[] = [REFERENCE_MODEL, ...CANDIDATE_MODELS]
/** The two the held-out slice is asked about. */
const CONFIRMED_WITH: readonly TierModel[] = [REFERENCE_MODEL, CHOSEN_MODEL]

const isTierModel = (value: string | undefined): value is TierModel =>
  TIER_MODELS.some((model) => model === value)

export function parseArgs(argv: string[]): ModelTierOptions {
  const options: ModelTierOptions = { ...MODEL_TIER_DEFAULTS }

  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match === null) throw new UsageError(`unexpected argument "${arg}"`)
    const [, flag = '', value] = match

    switch (flag) {
      case 'model':
        if (!isTierModel(value)) {
          throw new UsageError(
            `--model must be one of ${TIER_MODELS.join(' | ')}, got "${value ?? ''}"`,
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
        if (value !== 'dev' && value !== 'holdout') {
          throw new UsageError(
            `--slice must be dev | holdout, got "${value ?? ''}". A model is chosen on the development slice and confirmed on the held-out one; scoring both at once would do neither — see docs/eval-methodology.md`,
          )
        }
        options.slice = value
        break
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
  const candidates = options.slice === 'holdout' ? [CHOSEN_MODEL] : CANDIDATE_MODELS
  if (options.model === null && !options.estimate && (options.batch || options.maxUsd !== null)) {
    throw new UsageError(
      `one model is paid for at a time: name it with --model=${candidates.join('|')}`,
    )
  }
  if (options.slice === 'holdout') {
    if (options.model !== null && !CONFIRMED_WITH.includes(options.model)) {
      throw new UsageError(
        `the held-out slice confirms a choice, and the development slice chose ${CHOSEN_MODEL}; there is no choice of ${options.model} to confirm`,
      )
    }
    if (options.out !== MODEL_TIER_DEFAULTS.out) {
      throw new UsageError(
        `--out cannot be combined with --slice=holdout: it is logged as a consultation wherever the report goes, so there is no trial run of it`,
      )
    }
  }
  return options
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/**
 * Where a batched purchase keeps its batch ids: a file per model and slice, so two
 * purchases can be waited for at once and neither can be handed the other's batch.
 */
export const tierStatePath = (model: TierModel, slice: Slice = TIER_SLICE): string =>
  `.sentra/batch-model-tier-${slice === TIER_SLICE ? '' : `${slice}-`}${model}.json`

/** One model's answers on one slice, as a run to pay for. */
export function tierRun(
  model: TierModel,
  options: PaidOptions = PAID_DEFAULTS,
  slice: Slice = TIER_SLICE,
): PaidRun {
  const requests = planRun({ slice, samples: TIER_SAMPLES }, [], model, TIER_PROMPT)
  return {
    name: `the model tier study, ${model}, --n=${String(TIER_SAMPLES)}, the ${slice} slice`,
    composition: `${String(requests.length / TIER_SAMPLES)} fixtures × ${String(TIER_SAMPLES)} samples`,
    parts: [{ name: model, requests }],
    reuse: true,
    batch: options.batch,
    maxUsd: options.maxUsd,
    waitMinutes: options.waitMinutes,
    statePath: tierStatePath(model, slice),
    model,
    expectLike: REFERENCE_MODEL,
  }
}

interface Candidate {
  model: CandidateModel
  /** Null when some of its answers are not recorded. Never estimated. */
  evaluation: Evaluation | null
}

export interface TierStudy {
  /** The larger model, from recordings that only this study still asks for. */
  reference: Evaluation
  /** One per `CANDIDATE_MODELS`, in that order. */
  candidates: Candidate[]
}

/** One model over one slice, as `npm run eval` scores it. */
const scoreModel = (model: string, slice: Slice, transport: Transport): Promise<Evaluation> =>
  evaluate(
    {
      ...DEFAULTS,
      classifier: 'agent',
      samples: TIER_SAMPLES,
      slice,
      out: REPORT_PATHS.agent[slice],
    },
    {
      // The transport decides what is paid for, and holds the token budget over
      // that. Nothing below it may reach for a key of its own.
      env: { SENTRA_REPLAY: '1' },
      transport,
      tokenLimit: Number.MAX_SAFE_INTEGER,
      model,
      promptVersion: TIER_PROMPT,
    },
  )

/**
 * Every model over the development slice, each through the transport it is given.
 *
 * A recording that is missing ends that candidate and only that candidate.
 * Anything else — a spent budget, a refusal, a corrupt cassette — ends the run,
 * and so does a missing answer of the larger model: there is no comparison
 * without it.
 */
export async function runTiers(transportFor: (model: string) => Transport): Promise<TierStudy> {
  const score = (model: string): Promise<Evaluation> =>
    scoreModel(model, TIER_SLICE, transportFor(model))

  const reference = await score(REFERENCE_MODEL)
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
function refusal(
  { slice }: Pick<ModelTierOptions, 'slice'>,
  model: TierModel,
  mode: ReturnType<typeof resolveMode>,
): string | null {
  if (mode === 'record') return null
  return [
    `--model=${model} buys the answers of ${model} that are not recorded, and that takes`,
    `SENTRA_RECORD=1. This environment resolves to ${mode}, ${
      mode === 'replay' ? 'which never calls a model.' : 'which would pay and keep nothing.'
    }`,
    'Nothing was sent or spent. What it would cost is free to ask:',
    '',
    `    SENTRA_RECORD=1 npm run eval:model-tier --${sliceFlag(slice)} --model=${model} --estimate`,
  ].join('\n')
}

const sliceFlag = (slice: Slice): string => (slice === TIER_SLICE ? '' : ` --slice=${slice}`)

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

const REGENERATE = 'SENTRA_REPLAY=1 npm run eval:model-tier'

export function renderModelTier(study: TierStudy): string {
  return [
    '# What the model tier buys',
    '',
    `> Generated by \`${REGENERATE}\`. Do not edit by hand — the next run overwrites it.`,
    '',
    `The question is ${ISSUE_81}: what does a smaller model lose against the larger one, and where?`,
    'The model identifier is the only variable.',
    '',
    `**The answer was acted on.** Triage ran on ${code(REFERENCE_MODEL)} when this was measured. It runs on`,
    `${code(CHOSEN_MODEL)} since ${ISSUE_397}, after [the held-out slice](model-tier-holdout.md) confirmed the choice.`,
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
        row(`**${code(REFERENCE_MODEL)}**, the larger model`, reference),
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
    `**The rule.** Yes, if the smaller model is within ${points(maxLoss)} of the larger one on straightforward fixtures, at a`,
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
    `  ${(reference.sampling.meanJoint * 100).toFixed(1)}% for the larger model.`,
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
    'Known before any answer is bought, from the tokens the larger model was billed for and the prices in',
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
      ['bucket', 'n', code(REFERENCE_MODEL), ...CANDIDATE_MODELS.map(code)],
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
        ['larger model', code(REFERENCE_MODEL)],
        ['candidates', CANDIDATE_MODELS.map(code).join(', ')],
        ['prompt version', code(reference.classifier.promptVersion ?? TIER_PROMPT)],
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
    'Every figure comes from the recordings in `agents/replay/cassettes/`. The model triage runs on is not asked',
    `again: the row of ${code(MODEL_CONFIG.models.triage)} is the run behind [\`eval/report.md\`](report.md), so the two`,
    'reports carry the same numbers.',
  ].join('\n')
}

function renderHowToRead(reference: Evaluation): string {
  const hard = judgementsIn(reference, 'hard').length
  return [
    '**The difference is paired.** Every model answers the same fixtures, so what carries the evidence is the ones',
    'where exactly one of the two is right. `lost` counts those only the larger model gets, `gained` those only the',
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
// The confirmation on held-out fixtures (#397)
// ---------------------------------------------------------------------------

/** What one consultation writes. */
export interface ConfirmationFiles {
  report: string
  log: string
  /** The held-out report of the model in use, which the same look scores again. */
  inUse: { report: string; metrics: string }
}

const CONFIRMATION_FILES: ConfirmationFiles = {
  report: 'eval/model-tier-holdout.md',
  log: HOLDOUT_LOG,
  inUse: { report: REPORT_PATHS.agent.holdout, metrics: METRICS_PATHS.agent.holdout },
}

export interface TierDeps extends PaidRunDeps {
  /** For tests, which may not consult the held-out slice: what to score and write instead. */
  consult?: { slice: Slice; files: ConfirmationFiles }
}

/** The two models on the same fixtures. */
interface Pair {
  reference: Evaluation
  candidate: Evaluation
}

export interface ConfirmationStudy {
  model: CandidateModel
  heldOut: Pair
  /** Where the model was chosen. For the reader: the rule does not see it. */
  development: Pair
}

/**
 * Buy what one of the two models is missing, and score the chosen one against the
 * larger one.
 *
 * Nothing is scored until every answer is on disk, so a run that cannot finish has
 * read no verdict and leaves nothing to log. The check comes before the purchase
 * as well: an answer bought with nothing to compare it to would be wasted.
 *
 * What is scored is always read back from the recordings, whether it was bought a
 * minute ago or not. So the paid run writes the report that a replay checks.
 */
async function confirmChoice(
  options: ModelTierOptions,
  deps: TierDeps = {},
): Promise<{ study: ConfirmationStudy; billed: Spend | null }> {
  const slice = deps.consult?.slice ?? 'holdout'

  // Everything this run does not buy has to be there already.
  for (const of of [slice, TIER_SLICE]) {
    for (const model of CONFIRMED_WITH) {
      if (options.model !== model || of !== slice) refuseUnrecorded(model, of, deps)
    }
  }

  let billed: Spend | null = null
  if (options.model !== null) {
    const prepared = await prepareRun(tierRun(options.model, options, slice), deps)
    if (prepared !== null) {
      // The loop that scores is also the one that asks: it knows when an answer does
      // not fit the schema and has to be asked for again. Its result is dropped here.
      await scoreModel(options.model, slice, prepared.transport)
      prepared.settle()
      billed = prepared.paid.spend
    }
  }

  const dir = deps.cassetteDir === undefined ? {} : { dir: deps.cassetteDir }
  const recorded = new CassetteTransport(unreachable(), { mode: 'replay', ...dir })
  const pair = async (of: Slice): Promise<Pair> => ({
    reference: await scoreModel(REFERENCE_MODEL, of, recorded),
    candidate: await scoreModel(CHOSEN_MODEL, of, recorded),
  })
  return {
    study: { model: CHOSEN_MODEL, heldOut: await pair(slice), development: await pair(TIER_SLICE) },
    billed,
  }
}

/** Stop unless every first answer of a model on a slice is on disk. Reads no answer and no label. */
function refuseUnrecorded(model: TierModel, slice: Slice, deps: PaidRunDeps): void {
  const requests = planRun({ slice, samples: TIER_SAMPLES }, [], model, TIER_PROMPT)
  const { pending } = splitRun(
    { parts: [{ name: model, requests }], reuse: true },
    deps.cassetteDir,
  )
  if (pending.length === 0) return
  throw new Error(
    [
      `${String(pending.length)} of the ${String(requests.length)} answers of ${model} on the ${slice} slice are not recorded, so there is`,
      'nothing to compare. No fixture was scored, so this was not a consultation and is not logged.',
      '',
      'What buying them would cost is free to ask:',
      '',
      `    SENTRA_RECORD=1 npm run eval:model-tier --${sliceFlag(slice)} --model=${model} --estimate`,
    ].join('\n'),
  )
}

/** When the two models were scored, and how much the slice had been used by then. */
export interface Consultation {
  date: string
  usage: Overuse
}

/**
 * The last entry of the log that scored the chosen model, or null.
 *
 * Usage is counted on the day of the entry and not on the day the report is read.
 * A count that moved with the clock would make the committed file stale by itself.
 */
export function consultationIn(runs: readonly HoldoutRun[]): Consultation | null {
  const at = runs.findLastIndex(({ candidate }) => candidate?.model === CHOSEN_MODEL)
  const entry = runs[at]
  if (entry === undefined) return null
  return { date: entry.date, usage: overuse(runs.slice(0, at + 1), new Date(entry.date)) }
}

const netOf = (heldOut: PairedDifference): string => {
  const net = netLoss(heldOut)
  if (net === 0) return 'no net loss'
  return net > 0 ? `a net loss of ${String(net)}` : `a net gain of ${String(-net)}`
}

const confirmCommand = (...flags: string[]): string =>
  ['npm run eval:model-tier -- --slice=holdout', ...flags].join(' ')

const ISSUE_397 = `[#397](${REPO}/issues/397)`

const OUTCOME: Record<Confirmation, { label: string; meaning: string }> = {
  confirmed: {
    label: 'Confirmed',
    meaning:
      `Triage can move to ${code(CHOSEN_MODEL)}. What the development slice said about it holds on fixtures that had no part in the choice. ` +
      'No large loss was seen in either look. That does not show that the two models are equally good.',
  },
  undecided: {
    label: 'Undecided',
    meaning:
      `Triage stays on ${code(REFERENCE_MODEL)}. The loss is past the limit, and it may still be chance. ` +
      'Asking about the same fixtures again cannot settle that. New held-out fixtures can.',
  },
  refuted: {
    label: 'Refuted',
    meaning:
      `Triage stays on ${code(REFERENCE_MODEL)}. The smaller model does worse here by more than chance explains, ` +
      'so the development slice was wrong about it.',
  },
}

export function renderConfirmation(study: ConfirmationStudy, consultation: Consultation): string {
  const { model, heldOut, development } = study
  const judged = (pairs: readonly Pair[], side: keyof Pair) =>
    pairs.flatMap((pair) => judgementsIn(pair[side], 'all'))
  const over = (...pairs: Pair[]): PairedDifference =>
    pairedDifference(judged(pairs, 'candidate'), judged(pairs, 'reference'), jointCorrect)

  const decides = over(heldOut)
  const { n, onlyAgent: gained, onlyBaseline: lost } = decides
  const { label, meaning } = OUTCOME[confirmationOf(decides)]
  const allowed = SWITCH_RULE.maxNetLoss
  const floor = signedPoints(pairedInterval(n, 0, 0, 0).lower)

  const modelRow = (name: string, evaluation: Evaluation): string[] => [
    name,
    right(evaluation, 'all'),
    `${(evaluation.sampling.meanJoint * 100).toFixed(1)}%`,
    `${(evaluation.sampling.selfConsistency * 100).toFixed(1)}%`,
    String(evaluation.cost.dispatches - evaluation.fixtures.length * TIER_SAMPLES),
    costPerFixture(evaluation),
  ]
  const differenceRow = (name: string, d: PairedDifference): string[] => [
    name,
    String(d.n),
    String(d.both),
    String(d.onlyBaseline),
    String(d.onlyAgent),
    String(d.neither),
    `${signedPoints(d.point)} [${signedPoints(d.interval.lower)} to ${signedPoints(d.interval.upper)}]`,
  ]

  return [
    '# Does the smaller model hold on held-out fixtures?',
    '',
    `> Generated by \`SENTRA_REPLAY=1 ${confirmCommand()}\`. Do not edit by hand. Running it again`,
    '> consults the held-out slice again, and is logged as that.',
    '',
    `The question is ${ISSUE_397}. ${code(model)} was chosen on the development slice, where it did as well as`,
    `${code(REFERENCE_MODEL)} ([\`${MODEL_TIER_PATH}\`](model-tier.md)). Here both answer fixtures that had no part in`,
    'writing the prompt or in choosing the model.',
    '',
    '## Answer',
    '',
    `**${label}.** Of the ${String(n)} fixtures, the model in use alone gets ${String(lost)} right and the smaller one alone gets ${String(gained)}: ${netOf(decides)}.`,
    `The rule allows a net loss of ${String(allowed)}. ${meaning}`,
    '',
    `**The rule.** Switch if the net loss is at most ${String(allowed)} fixture. Past that, the answer is no if the interval of the`,
    'difference lies below zero, and undecided if it does not. Either way triage stays. The rule and these',
    'three meanings were merged before the smaller model was asked about any of these fixtures.',
    '',
    '## Result',
    '',
    markdownTable(
      [
        'model',
        'joint accuracy',
        'a single run',
        'self-consistency',
        'asked again',
        'cost / fixture',
      ],
      [
        modelRow(`**${code(REFERENCE_MODEL)}**, in use`, heldOut.reference),
        modelRow(code(model), heldOut.candidate),
      ],
      ['left', 'right', 'right', 'right', 'right', 'right'],
    ),
    '',
    `Joint accuracy is the consensus of ${String(TIER_SAMPLES)} samples over **n = ${String(n)}** fixtures, with a 95% Wilson interval. A single`,
    'run is what a pull request gets. "Asked again" counts the answers that did not fit the schema. Cost is for',
    `all ${String(TIER_SAMPLES)} samples, at the standard rate however the answers were bought.`,
    '',
    markdownTable(
      ['fixtures', 'n', 'both right', 'lost', 'gained', 'neither', 'difference'],
      [
        differenceRow('**held out**, which decides', decides),
        differenceRow('development, where the model was chosen', over(development)),
        differenceRow('both slices', over(heldOut, development)),
      ],
      ['left', 'right', 'right', 'right', 'right', 'right', 'right'],
    ),
    '',
    `**What ${String(n)} fixtures can show.** One of them is ${((1 / n) * 100).toFixed(1)} points. Even if both models got every one right, the 95%`,
    `interval of the difference would reach down to ${floor}. So a yes rests on two looks, this one and the`,
    'development slice, and not on this one alone.',
    '',
    '## Provenance',
    '',
    markdownTable(
      ['', ''],
      [
        ['model in use', code(REFERENCE_MODEL)],
        ['candidate', code(model)],
        ['prompt version', code(heldOut.reference.classifier.promptVersion ?? TIER_PROMPT)],
        ['effort', `${code(MODEL_CONFIG.effort)}, sent to both`],
        ['dataset revision', code(heldOut.reference.datasetRevision)],
        ['slice', code(heldOut.reference.options.slice)],
        ['samples per fixture', String(TIER_SAMPLES)],
        ['scored', `${String(n)} (${String(heldOut.reference.fixtures.length - n)} excluded)`],
        [
          'consulted',
          `${consultation.date}, evaluation ${String(consultation.usage.within)} in ${String(consultation.usage.windowDays)} days, where the limit is ${String(consultation.usage.limit)}`,
        ],
      ],
      ['left', 'left'],
    ),
    '',
    'Both models were scored in one consultation, so',
    `[\`${HOLDOUT_LOG}\`](holdout-log.json) has one entry for the two. The same look wrote the`,
    `[held-out report](holdout-report.md) of the model in use.`,
    '',
    '## How to read this',
    '',
    '**`lost` and `gained` are the evidence.** `lost` counts the fixtures only the model in use gets right, and',
    '`gained` those only the smaller one does. The interval is for a paired difference (Newcombe 1998, method 10).',
    '',
    '**The last row is context.** It has the narrowest interval, and most of its fixtures are the ones that chose the',
    'model, so it leans that way and decides nothing.',
    '',
    '**No fixture is named.** The rule needs a count. A list of what the smaller model missed would be the',
    'start of a prompt written for these fixtures.',
    '',
    '**It says nothing about the other two agents**, or about what the stated confidence is worth. The threshold for',
    'root cause is read from the development slice.',
    '',
    `\`SENTRA_REPLAY=1 ${confirmCommand('--check')}\` verifies this file and is not logged. CI does not`,
    'run it, because writing a stale file again would cost a consultation. Full methodology:',
    '[`docs/eval-methodology.md`](../docs/eval-methodology.md#confirming-the-choice-on-held-out-fixtures).',
    '',
  ].join('\n')
}

const buildConfirmation = (study: ConfirmationStudy, consultation: Consultation): Promise<string> =>
  format(renderConfirmation(study, consultation), { parser: 'markdown' })

/** `--slice=holdout`, after the options have been read. */
async function confirmMain(options: ModelTierOptions, deps: TierDeps): Promise<number> {
  const files = deps.consult?.files ?? CONFIRMATION_FILES

  let runs: HoldoutRun[]
  let checked: Consultation | null = null
  let result: Awaited<ReturnType<typeof confirmChoice>>
  try {
    // Before anything is paid for or scored: afterwards it is too late to learn
    // that the log this belongs in cannot be read.
    runs = readHoldoutLog(files.log)
    if (options.check) {
      checked = consultationIn(runs)
      if (checked === null) {
        throw new Error(
          `${files.log} has no evaluation of ${CHOSEN_MODEL}, so there is no report to check.\n` +
            'Scoring it here would be a consultation that nobody logged.',
        )
      }
    }
    if (options.model !== null) {
      const refused = refusal(options, options.model, resolveMode(deps.env ?? process.env))
      if (refused !== null) throw new Error(refused)
      console.log(
        `\n  Buying the missing held-out answers of ${options.model}. This costs money, and scoring them` +
          '\n  is a consultation of the held-out slice.\n',
      )
    }
    result = await confirmChoice(options, deps)
  } catch (error) {
    console.error(
      `\n  The confirmation could not finish, and nothing was logged.\n\n${indent(failureMessage(error, options))}\n`,
    )
    return 1
  }

  // Said before anything else can stop the command: the money is spent either way.
  if (result.billed !== null) console.log(`  ${billedLine(result.billed)}\n`)
  const { study } = result

  if (checked !== null) {
    if (readCommitted(files.report) === (await buildConfirmation(study, checked))) {
      console.log(`\n  ${files.report} is up to date.\n`)
      return 0
    }
    console.error(
      [
        '',
        `  ${files.report} does not match what this run produces.`,
        '',
        '  Either it was edited by hand, or the dataset, a price or a recording changed since the slice was',
        '  consulted. Writing it again is another consultation, and is logged as one:',
        '',
        `    SENTRA_REPLAY=1 ${confirmCommand()}`,
        '',
      ].join('\n'),
    )
    return 1
  }

  const { reference, candidate } = study.heldOut
  const entry: HoldoutRun = {
    ...logEntry(reference, 'holdout'),
    candidate: { model: study.model, jointAccuracy: candidate.metrics.joint.point },
  }
  const logged = [...runs, entry]
  const consultation = consultationIn(logged)
  if (consultation === null) throw new Error('the entry just made is not in the log')

  // The held-out report beside it is the one `npm run eval` would write, so it is
  // about the model triage runs on. That was the larger one when this was asked.
  const current = [reference, candidate].find(
    ({ classifier }) => classifier.model === MODEL_CONFIG.models.triage,
  )
  if (current === undefined) {
    throw new Error(`triage runs on ${MODEL_CONFIG.models.triage}, which this did not score`)
  }
  current.holdout = usageOf(logged)

  // Everything is built before anything is written. An entry with no report behind
  // it would have to be made again, and the log would count one look as two.
  const inUse = await artefactsOf(current)
  const report = await buildConfirmation(study, consultation)
  appendHoldoutRun(entry, files.log)
  writeFileSync(files.report, report)
  writeFileSync(files.inUse.report, inUse.report)
  writeFileSync(files.inUse.metrics, inUse.metrics)

  const warning = overuseWarning(consultation.usage)
  if (warning !== null) console.warn(`\n${indent(warning)}\n`)
  console.log(
    `\n  Wrote ${files.report}, ${files.inUse.report} and ${files.inUse.metrics}.` +
      `\n  Logged one evaluation in ${files.log}: ${String(consultation.usage.within)} in ${String(consultation.usage.windowDays)} days, where the limit is ${String(consultation.usage.limit)}.\n`,
  )
  return 0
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
                                  SENTRA_RECORD=1
                                  (${TIER_MODELS.join(' | ')})
    --slice=dev|holdout           dev compares the candidates. holdout scores ${CHOSEN_MODEL},
                                  the one chosen there, against ${REFERENCE_MODEL} and writes
                                  ${CONFIRMATION_FILES.report}. Every such run is logged
                                  as a consultation, except --check        (default: ${TIER_SLICE})

  With --model, or --estimate on its own for every candidate:

${PAID_FLAGS_USAGE}

  An answer that is already recorded is never paid for again.

  Always ${String(TIER_SAMPLES)} samples per fixture.
`

function readCommitted(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

export async function main(argv: string[], deps: TierDeps = {}): Promise<number> {
  let options: ModelTierOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`\n  ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    return 2
  }

  if (options.estimate) {
    try {
      const every = options.slice === 'holdout' ? [CHOSEN_MODEL] : CANDIDATE_MODELS
      for (const model of options.model === null ? every : [options.model]) {
        console.log(`\n${await runEstimate(tierRun(model, options, options.slice), deps)}\n`)
      }
      return 0
    } catch (error) {
      console.error(`\n  No estimate.\n\n${indent(failureMessage(error, options))}\n`)
      return 1
    }
  }

  if (options.slice === 'holdout') return confirmMain(options, deps)

  let result: Awaited<ReturnType<typeof compareModels>>
  try {
    if (options.model !== null) {
      const refused = refusal(options, options.model, resolveMode(deps.env ?? process.env))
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
