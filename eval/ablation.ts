import { readFileSync, writeFileSync } from 'node:fs'
import { format } from 'prettier'
import {
  CassetteMissError,
  formatUsd,
  MODEL_CONFIG,
  resolveMode,
  type Mode,
  type Spend,
  type Transport,
} from '@sentra/agents'
import { DeterminismSchema, OwnerSchema, type ClassificationInput } from '@sentra/contracts'
import { CURRENT_PROMPT } from '@sentra/prompts'
import type { ClassifierDeps } from './classifier.js'
import { determinismCorrect, jointCorrect, pairedDifference } from './comparison.js'
import { markdownTable, type Align } from './confusion.js'
import { DATASET_DIR, listFixtures, loadLabels, loadPayload } from './dataset.js'
import { formatProportion, type Interval, type Metrics, type Proportion } from './metrics.js'
import { planRun, prepareRun, runEstimate, type PaidRun, type PaidRunDeps } from './paid-run.js'
import {
  DEFAULT_SAMPLES,
  DEFAULTS,
  evaluate,
  failureMessage,
  indent,
  PAID_DEFAULTS,
  PAID_USAGE,
  refuseMisplacedPaidFlags,
  takePaidFlag,
  UsageError,
  wholeNumber,
  type EvaluatedFixture,
  type Evaluation,
  type PaidOptions,
} from './run-eval.js'
import { inSlice, type SliceSelector } from './slices.js'
import {
  carries,
  describeWithheld,
  INPUT_NAMES,
  INPUTS,
  OTHER_VARIANTS,
  VARIANTS,
  withheldFields,
  type Reference,
  type Variant,
} from './variants.js'

/**
 * `npm run eval:ablation` — the golden dataset, once per context variant, and
 * `eval/ablation.md`.
 *
 * The question is which parts of the context bundle the classifier actually
 * uses. A field that contributes nothing is cost and latency with no return, and
 * the only way to find out which fields those are is to remove them one at a
 * time and score what is left the same way the headline is scored. So each
 * variant here is `evaluate` from `run-eval.ts` with one more argument, not a
 * second harness: the same fixtures, the same consensus over samples, the same
 * intervals.
 *
 * ## Two studies
 *
 * The methodology asks this of the agent, and the agent's variants need model
 * calls. Their answers are cassettes, the full context's shared with `npm run
 * eval`, so a run without a key replays them. A variant with an answer missing
 * stops at its first replay miss, and this file reports that per variant rather
 * than estimating anything. A run in which no withheld variant could be scored has
 * nothing to compare with the full context, and writes nothing.
 *
 * `--classifier=baseline` asks the same question of the control, which costs
 * nothing and answers something real: which signals the baseline relies on. It
 * is labelled as exactly that, because the two are easy to confuse — a field the
 * baseline ignores may be the one the agent needs. The committed report is that
 * run, until the agent's can replace it.
 *
 * ## Paying for the agent's study
 *
 * `--estimate`, `--batch`, `--max-usd` and `--wait` are the flags `npm run eval`
 * has, through the same `paid-run.ts`. The whole study is one paid run: one
 * estimate, one ceiling, one batch with one saved id.
 *
 * It never buys an answer that is already recorded. The full context is the main
 * evaluation's own run, and a variant asks the full-context question wherever a
 * fixture carries nothing for it to withhold, so both come from the cassettes.
 *
 * ## The held-out slice is never ablated
 *
 * An ablation is iteration by definition: its output is a decision about what to
 * change. Running it on the held-out slice would spend the budget in
 * `eval/holdout-log.json` on runs nobody uses to confirm anything, so the slice
 * is fixed here and `--slice` is refused rather than accepted.
 */

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export interface AblationOptions extends PaidOptions {
  classifier: 'baseline' | 'agent'
  samples: number
  /** Verify the committed report matches a fresh run. Writes nothing. */
  check: boolean
  out: string
}

export const ABLATION_PATH = 'eval/ablation.md'

/** Not an option. See the module comment. */
export const ABLATION_SLICE: SliceSelector = 'dev'

/**
 * The agent by default, because the methodology's ablation is the agent's.
 *
 * The baseline control is the explicit one, so a reader who runs the bare
 * command is told the agent's variants have not run rather than being handed
 * the control's numbers under a name that suggests otherwise.
 */
export const ABLATION_DEFAULTS: AblationOptions = {
  classifier: 'agent',
  samples: DEFAULT_SAMPLES.agent,
  check: false,
  out: ABLATION_PATH,
  ...PAID_DEFAULTS,
}

export function parseArgs(argv: string[]): AblationOptions {
  const options: AblationOptions = { ...ABLATION_DEFAULTS }
  let samplesWereGiven = false

  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match === null) throw new UsageError(`unexpected argument "${arg}"`)
    const [, flag = '', value] = match

    switch (flag) {
      case 'classifier':
        if (value !== 'baseline' && value !== 'agent') {
          throw new UsageError(`--classifier must be one of baseline | agent, got "${value ?? ''}"`)
        }
        options.classifier = value
        break
      case 'n':
      case 'samples':
        options.samples = wholeNumber(flag, value)
        samplesWereGiven = true
        break
      case 'check':
        options.check = true
        break
      case 'out':
        if (value === undefined || value === '') throw new UsageError('--out needs a path')
        options.out = value
        break
      case 'slice':
        // Named rather than left to the unknown-flag branch, because the reason
        // is the useful part of the message.
        throw new UsageError(
          'the ablation runs on the development slice only. Every run of it is iteration, and the held-out slice is for confirming a result — see docs/eval-methodology.md',
        )
      default:
        if (!takePaidFlag(options, flag, value)) throw new UsageError(`unknown flag "--${flag}"`)
    }
  }

  refuseMisplacedPaidFlags(options, argv, options.check ? '--check' : null)

  if (!samplesWereGiven) options.samples = DEFAULT_SAMPLES[options.classifier]
  return options
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

export interface VariantRun {
  variant: Variant
  /** Null when the variant could not be scored. Never estimated. */
  evaluation: Evaluation | null
  /** Why `evaluation` is null. */
  notRun: string | null
  /**
   * Headline fixtures that carry something this variant withholds.
   *
   * Zero means the row cannot differ from the full context on this slice, and
   * the report says so instead of offering an identical row as a result.
   */
  carriedBy: number
}

export interface Study {
  classifier: 'baseline' | 'agent'
  samples: number
  /** One per variant, in `VARIANTS` order, so the first is the reference. */
  runs: VariantRun[]
}

export interface Ablation {
  options: AblationOptions
  /** The agent's first, when it was asked for; the baseline control always. */
  studies: Study[]
  /** How the agent reached the model. Null when only the baseline ran. */
  mode: Mode | null
  /**
   * What this run was billed, recordings left out. Null when it was not a paid run.
   *
   * For the console, never for the report: the report is regenerated from
   * cassettes, and a replay cannot know what an earlier run paid.
   */
  billed: Spend | null
}

export interface AblationDeps extends PaidRunDeps {
  /** Injected so the agent's study is testable without a key, a cassette or a network. */
  transport?: Transport
}

/** Where a batched ablation keeps its batch ids: its own file, so it cannot meet `npm run eval`'s. */
export const ABLATION_STATE = '.sentra/batch-ablation.json'

/**
 * The agent's study as a run to pay for: one part per variant, the full context
 * first, so that a request two variants share is counted under the earlier one.
 */
export function ablationRun(options: AblationOptions): PaidRun {
  const parts = VARIANTS.map((variant) => ({
    name: variant.name,
    requests: planRun({ slice: ABLATION_SLICE, samples: options.samples }, variant.withheld).map(
      ({ label, request }) => ({ label: `${variant.name}: ${label}`, request }),
    ),
  }))
  return {
    name: `the agent's ablation, --n=${String(options.samples)}, the ${ABLATION_SLICE} slice`,
    composition: `${String(VARIANTS.length)} variants`,
    parts,
    reuse: true,
    batch: options.batch,
    maxUsd: options.maxUsd,
    waitMinutes: options.waitMinutes,
    statePath: ABLATION_STATE,
  }
}

export const NO_CASSETTES = 'answers not recorded'

/**
 * One classifier over every variant.
 *
 * A cassette miss ends that variant and only that variant: the next one asks
 * different questions and may have its answers recorded. Anything else — a
 * spent budget, a refusal, a corrupt cassette — ends the run, exactly as it
 * would end `npm run eval`, because those are faults rather than absences.
 */
export async function runStudy(
  classifier: Study['classifier'],
  samples: number,
  deps: Pick<ClassifierDeps, 'env' | 'transport' | 'tokenLimit'> = {},
): Promise<Study> {
  const scored = scoredInputs()
  const runs: VariantRun[] = []
  for (const variant of VARIANTS) {
    const carriedBy = scored.filter((input) => carries(input, variant.withheld)).length
    try {
      const evaluation = await evaluate(
        { ...DEFAULTS, classifier, samples, slice: ABLATION_SLICE },
        { ...deps, withhold: variant.withheld },
      )
      runs.push({ variant, evaluation, notRun: null, carriedBy })
    } catch (error) {
      if (!(error instanceof CassetteMissError)) throw error
      runs.push({ variant, evaluation: null, notRun: NO_CASSETTES, carriedBy })
    }
  }
  return { classifier, samples, runs }
}

/** The inputs the headline scores: the ablation's slice, arguable ground truth left out. */
function scoredInputs(): ClassificationInput[] {
  return listFixtures()
    .filter((name) => inSlice(name, ABLATION_SLICE) && !loadLabels(name).lowConfidenceGroundTruth)
    .map((name) => loadPayload(name).payload)
}

export async function ablate(options: AblationOptions, deps: AblationDeps = {}): Promise<Ablation> {
  if (options.classifier === 'baseline') {
    return {
      options,
      studies: [await runStudy('baseline', options.samples)],
      mode: null,
      billed: null,
    }
  }

  const mode = resolveMode(deps.env ?? process.env)
  const env = deps.env === undefined ? {} : { env: deps.env }
  const prepared =
    deps.transport === undefined ? await prepareRun(ablationRun(options), deps) : null
  const agent = await runStudy('agent', options.samples, {
    ...env,
    ...(deps.transport !== undefined && { transport: deps.transport }),
    // The prepared transport holds the token budget itself, over what is paid
    // for. Charging each variant for the recordings it reads as well would stop
    // a run that has nothing left to buy.
    ...(prepared !== null && {
      transport: prepared.transport,
      tokenLimit: Number.MAX_SAFE_INTEGER,
    }),
  })
  // Only now: until every variant is scored, the saved batch is what lets an
  // interrupted study be finished without paying for it again.
  prepared?.settle()
  const baseline = await runStudy('baseline', DEFAULT_SAMPLES.baseline)
  return { options, studies: [agent, baseline], mode, billed: prepared?.paid.spend ?? null }
}

// ---------------------------------------------------------------------------
// Comparing two runs
// ---------------------------------------------------------------------------

/** The fixtures a headline counts: arguable ground truth left out. */
export const headline = (evaluation: Evaluation): EvaluatedFixture[] =>
  evaluation.fixtures.filter((f) => !f.labels.lowConfidenceGroundTruth)

const jointlyRight = (f: EvaluatedFixture): boolean =>
  f.judgement.predicted.owner === f.judgement.actual.owner &&
  f.judgement.predicted.determinism === f.judgement.actual.determinism

export interface Change {
  /** Fixtures whose prediction moved on either axis. */
  changed: number
  owner: number
  determinism: number
  /** Wrong under the reference, right under the variant. */
  gained: number
  lost: number
}

/**
 * Fixture by fixture, which is the measurement the intervals cannot make.
 *
 * Both runs score the same fixtures, so this is exact: six predictions can move
 * in both directions and leave accuracy where it was, and only a paired count
 * can say so.
 */
export function compareRuns(reference: Evaluation, variant: Evaluation): Change {
  const before = new Map(headline(reference).map((f) => [f.judgement.name, f]))
  const change: Change = { changed: 0, owner: 0, determinism: 0, gained: 0, lost: 0 }

  for (const after of headline(variant)) {
    const was = before.get(after.judgement.name)
    if (was === undefined) continue
    const owner = was.judgement.predicted.owner !== after.judgement.predicted.owner
    const determinism =
      was.judgement.predicted.determinism !== after.judgement.predicted.determinism
    if (owner) change.owner += 1
    if (determinism) change.determinism += 1
    if (owner || determinism) change.changed += 1
    if (!jointlyRight(was) && jointlyRight(after)) change.gained += 1
    if (jointlyRight(was) && !jointlyRight(after)) change.lost += 1
  }

  return change
}

export const overlaps = (a: Interval, b: Interval): boolean =>
  a.lower <= b.upper && b.lower <= a.upper

type Axis = 'owner' | 'determinism'
const AXES: readonly Axis[] = ['owner', 'determinism']

const become = (count: number): string => (count === 1 ? 'becomes' : 'become')

/** `a`, `a and b`, `a, b and c`. */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`
}

/** `app_code + intermittent`: the case the project exists for, counted on its own. */
function hardQuadrant(evaluation: Evaluation): { correct: number; support: number } {
  const hard = headline(evaluation).filter(
    (f) =>
      f.judgement.actual.owner === 'app_code' && f.judgement.actual.determinism === 'intermittent',
  )
  return { correct: hard.filter(jointlyRight).length, support: hard.length }
}

// ---------------------------------------------------------------------------
// The verdict on history (#79)
// ---------------------------------------------------------------------------

/** #79's thresholds, as shares of the fixtures. Written down before the agent's study was paid for. */
export const HISTORY_THRESHOLDS = { justified: 0.1, notPaying: 0.03 } as const

export interface HistoryVerdict {
  /** How far `determinism` accuracy falls without history. Negative when it rises. */
  drop: number
  /** The same for the lower bound of its interval, which is the metric #79 names. */
  lowerBoundDrop: number
  outcome: 'justified' | 'not paying' | 'undecided'
}

/**
 * Whether the history machinery earns its place, by the rule #79 set.
 *
 * The issue names the metric twice: `determinism` accuracy, and the lower bound
 * of its interval. The two move by different amounts, and more so the closer
 * accuracy is to 100%, so a result near a threshold could be read either way
 * after the fact. **A verdict therefore needs both to land on the same side.**
 * Anything else is undecided, which is an answer about the size of the dataset.
 */
export function historyVerdict(
  full: Metrics['determinism']['accuracy'],
  without: Metrics['determinism']['accuracy'],
): HistoryVerdict {
  const drop = full.point - without.point
  const lowerBoundDrop = full.interval.lower - without.interval.lower
  // 0.9 - 0.8 is a hair under 0.1 in floating point, and that hair must not decide it.
  const reaches = (value: number, threshold: number): boolean => value > threshold - 1e-9
  const { justified, notPaying } = HISTORY_THRESHOLDS
  return {
    drop,
    lowerBoundDrop,
    outcome:
      reaches(drop, justified) && reaches(lowerBoundDrop, justified)
        ? 'justified'
        : !reaches(drop, notPaying) && !reaches(lowerBoundDrop, notPaying)
          ? 'not paying'
          : 'undecided',
  }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const REPO = 'https://github.com/AKogut/ai-flaky-test-triage'
const ISSUE_79 = `[#79](${REPO}/issues/79)`
const NONE = '—'

const share = (p: Proportion): string => formatProportion(p, { withN: false })
const pct = (p: Proportion): string => `${(p.point * 100).toFixed(1)}%`
const code = (value: string): string => `\`${value}\``
const link = (reference: Reference): string => `[${reference.label}](${reference.href})`

/** `+3.8pp`, `-11.5pp`, `0.0pp`. */
export function signedPoints(delta: number): string {
  const rounded = Math.round(delta * 1000) / 10
  if (rounded === 0) return '0.0pp'
  return `${rounded > 0 ? '+' : '-'}${Math.abs(rounded).toFixed(1)}pp`
}

/** The command that regenerates the report a run produced. */
export function regenerateCommand(options: AblationOptions): string {
  const flags = [
    ...(options.classifier === 'baseline' ? ['--classifier=baseline'] : []),
    ...(options.samples === DEFAULT_SAMPLES[options.classifier]
      ? []
      : [`--n=${String(options.samples)}`]),
  ]
  return flags.length === 0
    ? 'npm run eval:ablation'
    : `npm run eval:ablation -- ${flags.join(' ')}`
}

const studyOf = (ablation: Ablation, classifier: Study['classifier']): Study | undefined =>
  ablation.studies.find((study) => study.classifier === classifier)

/** The baseline's full-context run. Always present: the baseline cannot miss a cassette. */
function baselineReference(ablation: Ablation): Evaluation {
  const evaluation = studyOf(ablation, 'baseline')?.runs[0]?.evaluation
  if (evaluation == null) throw new Error('the baseline control did not score its full context')
  return evaluation
}

export function renderAblation(ablation: Ablation): string {
  return [
    '# Ablation study',
    '',
    `> Generated by \`${regenerateCommand(ablation.options)}\`. Do not edit by hand — the next run overwrites it.`,
    '',
    renderProvenance(ablation),
    '',
    ...ablation.studies.flatMap((study) => [renderStudy(study, ablation), '']),
    '## Variants',
    '',
    renderVariants(),
    '',
    '## How to read this',
    '',
    renderHowToRead(ablation),
    '',
  ].join('\n')
}

/** Prettier is the final authority on layout, so the committed file always passes `format:check`. */
export async function buildAblation(ablation: Ablation): Promise<string> {
  return format(renderAblation(ablation), { parser: 'markdown' })
}

function renderProvenance(ablation: Ablation): string {
  const reference = baselineReference(ablation)
  const agent = studyOf(ablation, 'agent')
  const scored = headline(reference).length
  const excluded = reference.fixtures.length - scored

  const rows: string[][] = [
    [
      'classifier',
      agent === undefined ? '`baseline`' : '`agent`, with the baseline control beside it',
    ],
    ['model', agent === undefined ? 'none — a heuristic, no model call' : code(modelOf(agent))],
    ...(agent === undefined
      ? []
      : [
          ['prompt version', code(promptVersionOf(agent))],
          ['model calls', code(ablation.mode ?? 'replay')],
        ]),
    ['dataset', `${String(reference.fixtures.length)} fixtures in \`${DATASET_DIR}\``],
    ['dataset revision', code(reference.datasetRevision)],
    ['slice', `\`${ABLATION_SLICE}\` — the held-out slice is never ablated`],
    [
      'samples per fixture',
      ablation.studies.map((study) => `${String(study.samples)} (${study.classifier})`).join(', '),
    ],
    ['scored per variant', `${String(scored)} (${String(excluded)} excluded)`],
    ['variants', String(VARIANTS.length)],
  ]

  return [
    '## Provenance',
    '',
    markdownTable(['', ''], rows, ['left', 'left']),
    '',
    'The dataset revision is the one `eval/report.md` carries: the same fixtures, hashed before',
    'anything is withheld. No generation timestamp, for the reason that report gives —',
    '`git log eval/ablation.md` already dates every set of numbers, and a clock reading in the body',
    'would make every regeneration a diff.',
  ].join('\n')
}

/**
 * The agent's prompt version, from whichever of its variants ran.
 *
 * At least one did, or nothing is rendered: `main` stops before the report when
 * every variant missed. The fallback is the version the classifier would load.
 */
function promptVersionOf(study: Study): string {
  return (
    study.runs.find((run) => run.evaluation !== null)?.evaluation?.classifier.promptVersion ??
    CURRENT_PROMPT.triage
  )
}

/** The model its variants asked. All of them ask the same one: the context is the variable. */
const modelOf = (study: Study): string =>
  study.runs.find((run) => run.evaluation !== null)?.evaluation?.classifier.model ??
  MODEL_CONFIG.models.triage

function renderStudy(study: Study, ablation: Ablation): string {
  const alone = ablation.studies.length === 1
  const heading =
    study.classifier === 'agent'
      ? '## Agent'
      : alone
        ? '## Baseline control, on its own'
        : '## Baseline control'

  const intro =
    study.classifier === 'agent'
      ? [
          'The triage agent over the development slice, once per variant, through the cassette',
          `transport — \`${ablation.mode ?? 'replay'}\` on this run. A variant with no recorded responses is`,
          'listed as not run rather than estimated. The last row is the baseline heuristic on the full',
          `context: the methodology's "is the LLM needed at all", measured on the same fixtures.`,
        ]
      : alone
        ? [
            "The ablation this report exists for is the agent's: which parts of the context bundle the",
            'model uses. `npm run eval:ablation` writes that one, with this section after it.',
            '',
            'This section asks the same question of the control. The baseline heuristic runs over the',
            "development slice once per variant, with that variant's",
            'inputs withheld, and each row is scored exactly as `eval/baseline-report.md` scores its headline.',
            'What it measures is which signals the **baseline** relies on — not which ones the agent',
            'does. A field the baseline never responds to may still be the one the agent needs; showing',
            "that is the agent's run, not this one.",
          ]
        : [
            'The same variants, run through the baseline heuristic. It reads the raw input rather than',
            'a prompt, so a withheld input is blanked rather than announced — see',
            '[How a withheld input reaches each classifier](#how-a-withheld-input-reaches-each-classifier).',
          ]

  const agentReference = study.classifier === 'agent' ? (study.runs[0]?.evaluation ?? null) : null
  const extra =
    study.classifier === 'agent'
      ? { name: 'Baseline heuristic', evaluation: baselineReference(ablation) }
      : null

  return [
    heading,
    '',
    ...intro,
    '',
    '### Comparison',
    '',
    renderComparison(study, extra),
    '',
    '### What it shows',
    '',
    renderConclusions(study, agentReference, extra),
    '',
    ...(study.classifier === 'agent'
      ? ['### Does history earn its place?', '', renderHistory(study), '']
      : []),
    '### Per quadrant',
    '',
    renderQuadrants(study, extra),
    '',
    '### Per bucket',
    '',
    renderBuckets(study, extra),
    '',
    '### Cost',
    '',
    renderCost(study),
  ].join('\n')
}

interface Extra {
  name: string
  evaluation: Evaluation
}

/**
 * At the standard rate, however the answers were bought.
 *
 * A row of this table can mix answers from a batch, from a synchronous run and
 * from a recording, and a cassette does not say how it was paid for. Pricing
 * every token at one rate is what makes the rows comparable, and what makes the
 * report a replay writes the same as the one the paid run wrote.
 */
export function costPerFixture(evaluation: Evaluation): string {
  const { cost } = evaluation
  if (cost.inputTokens + cost.outputTokens === 0) return 'none — no model call'
  return formatUsd(cost.atStandardRate / Math.max(1, evaluation.fixtures.length))
}

/** `-31.4%`: what the variant costs next to the full context, at the same rate. */
function costChange(evaluation: Evaluation, reference: Evaluation | null): string {
  const before = reference?.cost.atStandardRate ?? 0
  if (before === 0 || evaluation === reference) return NONE
  const change = Math.round((evaluation.cost.atStandardRate / before - 1) * 1000) / 10
  return `${change > 0 ? '+' : ''}${change.toFixed(1)}%`
}

function renderComparison(study: Study, extra: Extra | null): string {
  const reference = study.runs[0]?.evaluation ?? null

  const row = (
    name: string,
    withheld: string,
    carried: string,
    evaluation: Evaluation | null,
    notRun: string | null,
    isReference: boolean,
  ): string[] => {
    if (evaluation === null) {
      return [name, withheld, carried, `not run — ${notRun ?? ''}`, NONE, NONE, NONE, NONE, NONE]
    }
    const comparable = reference !== null && !isReference
    const change = comparable ? compareRuns(reference, evaluation) : null
    return [
      isReference ? `**${name}**` : name,
      withheld,
      carried,
      share(evaluation.metrics.joint),
      share(evaluation.metrics.owner.accuracy),
      share(evaluation.metrics.determinism.accuracy),
      comparable
        ? signedPoints(evaluation.metrics.joint.point - reference.metrics.joint.point)
        : NONE,
      change === null ? NONE : `${String(change.changed)} of ${String(evaluation.metrics.n)}`,
      costPerFixture(evaluation),
    ]
  }

  const rows = study.runs.map((run, index) =>
    row(
      run.variant.name,
      describeWithheld(run.variant.withheld),
      index === 0 ? NONE : String(run.carriedBy),
      run.evaluation,
      run.notRun,
      index === 0,
    ),
  )
  if (extra !== null)
    rows.push(row(extra.name, 'nothing — no model', NONE, extra.evaluation, null, false))

  const n = reference?.metrics.n ?? extra?.evaluation.metrics.n ?? 0
  const align: Align[] = [
    'left',
    'left',
    'right',
    'right',
    'right',
    'right',
    'right',
    'right',
    'right',
  ]

  return [
    markdownTable(
      [
        'variant',
        'withheld',
        'carried by',
        'joint',
        '`owner`',
        '`determinism`',
        'Δ joint',
        'changed',
        'cost / fixture',
      ],
      rows,
      align,
    ),
    '',
    `All figures over **n = ${String(n)}**, with 95% Wilson intervals. Δ is against the bold`,
    'full-context row. `carried by` counts the fixtures that have something for the variant to',
    'withhold — a row carried by none cannot differ from the full context. `changed` counts',
    'fixtures whose predicted label moved on either axis; every row scores the same fixtures, so',
    'that count is exact where the intervals are not.',
  ].join('\n')
}

/** Which changes the paired interval tells apart from none. Nothing to say when no row changed. */
function pairedSummary(
  rows: readonly { name: string; excludesZero: boolean }[],
  list: (names: string[]) => string,
): string | null {
  const named = (excludes: boolean): string[] =>
    rows.filter((row) => row.excludesZero === excludes).map((row) => row.name)
  const [told, untold] = [named(true), named(false)]
  if (rows.length === 0) return null
  if (told.length === 0) return 'Paired fixture by fixture, none of these changes excludes zero.'
  return (
    `Paired fixture by fixture, the change in joint accuracy excludes zero for ${list(told)}` +
    (untold.length === 0 ? '.' : `, and includes it for ${list(untold)}.`)
  )
}

/**
 * The prose, written by the generator so it cannot go stale.
 *
 * Two measures stand side by side. Whether the two intervals overlap is the rule
 * this report had before the agent's study was run. The paired interval is what
 * the main report uses, and it was added after, because the first rule is blind
 * to what it should see: eleven answers lost against one gained still overlaps.
 * Neither replaces the other, and where they disagree the summary says so.
 */
function renderConclusions(
  study: Study,
  agentReference: Evaluation | null,
  extra: Extra | null,
): string {
  const [first, ...rest] = study.runs
  const reference = first?.evaluation ?? null
  const who = study.classifier === 'agent' ? 'the agent' : 'the baseline'

  if (reference === null) {
    const notRun = study.runs
      .filter((run) => run.evaluation === null)
      .map((run) => run.variant.name)
    return [
      `The full-context row did not run, so no variant has anything to be compared against.`,
      `Not run: ${joinNames(notRun)} — ${NO_CASSETTES}.`,
    ].join(' ')
  }

  const n = reference.metrics.n
  const beyond: string[] = []
  const within: string[] = []
  const inert: string[] = []
  const untestable: string[] = []
  const notRun: string[] = []
  const axisBeyond: Record<Axis, string[]> = { owner: [], determinism: [] }
  const paired: { name: string; excludesZero: boolean }[] = []
  const bullets: string[] = []

  for (const run of rest) {
    const name = run.variant.name
    if (run.evaluation === null) {
      notRun.push(name)
      continue
    }
    const after = run.evaluation
    const change = compareRuns(reference, after)

    // `a diff`, `a run context`; a variant withholding several has no one noun.
    const [only, ...others] = run.variant.withheld
    const withheld =
      only !== undefined && others.length === 0
        ? `a ${INPUTS[only].label}`
        : 'anything it withholds'
    if (run.carriedBy === 0) {
      untestable.push(name)
      bullets.push(
        `- **${name}** cannot be measured on this slice: no fixture in it carries ${withheld}, ` +
          'so the row is the full context under another name. It starts to mean something with ' +
          'the first fixture that does.',
      )
      continue
    }

    if (change.changed === 0) {
      inert.push(name)
      bullets.push(
        `- **${name}** changes none of the ${String(n)} predictions, although ${String(run.carriedBy)} ` +
          `of them carry ${withheld}: on these fixtures ${who}'s answer does not depend on it. ` +
          (study.classifier === 'baseline'
            ? 'That says nothing yet about whether the agent needs it.'
            : 'It costs tokens and moved nothing, which makes it a candidate for removal.'),
      )
      continue
    }

    const real = !overlaps(after.metrics.joint.interval, reference.metrics.joint.interval)
    ;(real ? beyond : within).push(name)

    const delta = after.metrics.joint.point - reference.metrics.joint.point
    const movement =
      signedPoints(delta) === '0.0pp'
        ? `leaves joint accuracy where it was, at ${pct(after.metrics.joint)}`
        : `moves joint accuracy from ${pct(reference.metrics.joint)} to ${pct(after.metrics.joint)} (${signedPoints(delta)})`

    const { interval } = pairedDifference(
      headline(after).map((f) => f.judgement),
      headline(reference).map((f) => f.judgement),
      jointCorrect,
    )
    const excludesZero = interval.lower > 0 || interval.upper < 0
    paired.push({ name, excludesZero })

    const axes = AXES.filter((axis) => change[axis] > 0).map(
      (axis) => `\`${axis}\` on ${String(change[axis])}`,
    )

    const axisLines = AXES.filter(
      (axis) =>
        !overlaps(after.metrics[axis].accuracy.interval, reference.metrics[axis].accuracy.interval),
    ).map((axis) => {
      axisBeyond[axis].push(name)
      return (
        `\`${axis}\` accuracy on its own goes from ${share(reference.metrics[axis].accuracy)} to ` +
        `${share(after.metrics[axis].accuracy)}, and those intervals do not overlap.`
      )
    })

    const [hardBefore, hardAfter] = [hardQuadrant(reference), hardQuadrant(after)]
    const hardLine =
      hardBefore.correct === hardAfter.correct
        ? []
        : [
            `In the hard quadrant it places ${String(hardAfter.correct)} of ${String(hardAfter.support)} ` +
              `correctly, against ${String(hardBefore.correct)} with the full context.`,
          ]

    bullets.push(
      [
        `- **${name}** ${movement}. It changes ${String(change.changed)} of ${String(n)} predictions ` +
          `(${axes.join(', ')}): ${String(change.gained)} ${become(change.gained)} right and ` +
          `${String(change.lost)} ${become(change.lost)} wrong.`,
        `Paired fixture by fixture, the 95% interval of that change is ${signedPoints(interval.lower)} to ` +
          `${signedPoints(interval.upper)}, which ${excludesZero ? 'excludes' : 'includes'} zero. ` +
          `The two joint intervals ${real ? 'do not overlap' : 'overlap'}.`,
        ...axisLines,
        ...hardLine,
      ].join(' '),
    )
  }

  const list = (names: string[]): string => joinNames(names.map((name) => `**${name}**`))
  const verb = (names: string[], one: string, many: string): string =>
    names.length === 1 ? one : many
  const summary = [
    beyond.length === 0
      ? 'No variant moves joint accuracy beyond its interval.'
      : `${list(beyond)} ${verb(beyond, 'moves', 'move')} joint accuracy beyond the interval.`,
    within.length === 0
      ? null
      : `${list(within)} ${verb(within, 'changes', 'change')} predictions without moving it beyond the interval.`,
    pairedSummary(paired, list),
    inert.length === 0
      ? null
      : `${list(inert)} ${verb(inert, 'changes', 'change')} no prediction at all.`,
    untestable.length === 0
      ? null
      : `${list(untestable)} cannot be measured yet: no fixture in the slice carries what ` +
        `${verb(untestable, 'it withholds', 'they withhold')}.`,
    ...AXES.filter((axis) => axisBeyond[axis].length > 0).map(
      (axis) =>
        `On \`${axis}\` alone the picture is sharper: ${list(axisBeyond[axis])} ` +
        `${verb(axisBeyond[axis], 'moves', 'move')} it beyond the interval.`,
    ),
    notRun.length === 0 ? null : `Not run: ${joinNames(notRun)} — ${NO_CASSETTES}.`,
  ].filter((line): line is string => line !== null)

  const versus =
    extra !== null && agentReference !== null
      ? [
          '',
          `**Is the LLM needed at all?** The agent scores ${share(agentReference.metrics.joint)} on the full context ` +
            `against the baseline's ${share(extra.evaluation.metrics.joint)}. ` +
            (overlaps(
              agentReference.metrics.joint.interval,
              extra.evaluation.metrics.joint.interval,
            )
              ? 'The intervals overlap: on this dataset the two cannot be told apart.'
              : 'The intervals do not overlap: that difference is real at this size.'),
        ]
      : []

  return [summary.join(' '), '', ...bullets, ...versus].join('\n')
}

/** The history variant, by what it withholds rather than by its name. */
const withoutHistory = (study: Study): VariantRun | undefined =>
  study.runs.find(
    ({ variant }) => variant.withheld.length === 1 && variant.withheld[0] === 'history',
  )

/** `12 of 14`: fixtures of one group whose `determinism` is right. */
function determinismRight(
  evaluation: Evaluation,
  inGroup: (f: EvaluatedFixture) => boolean,
): { correct: number; support: number; text: string } {
  const group = headline(evaluation).filter(inGroup)
  const correct = group.filter((f) => determinismCorrect(f.judgement)).length
  return { correct, support: group.length, text: `${String(correct)} of ${String(group.length)}` }
}

/**
 * The table and the verdict #79 asks for, on `determinism` throughout: it is the
 * axis history exists to inform, and the one the issue's threshold is set on.
 */
function renderHistory(study: Study): string {
  const full = study.runs[0]?.evaluation ?? null
  const without = withoutHistory(study)?.evaluation ?? null
  if (full === null || without === null) {
    return `Not answered: ${full === null ? 'the full context' : 'the variant without history'} did not run. The question is ${ISSUE_79}.`
  }

  const inHardQuadrant = (f: EvaluatedFixture): boolean =>
    f.judgement.actual.owner === 'app_code' && f.judgement.actual.determinism === 'intermittent'
  const misleading = (f: EvaluatedFixture): boolean => f.labels.bucket === 'misleading-history'
  const rows = [
    { name: 'Full context', evaluation: full },
    { name: 'No history', evaluation: without },
  ].map(({ name, evaluation }) => [
    name,
    share(evaluation.metrics.determinism.accuracy),
    determinismRight(evaluation, inHardQuadrant).text,
    determinismRight(evaluation, (f) => !inHardQuadrant(f)).text,
    determinismRight(evaluation, misleading).text,
  ])

  const verdict = historyVerdict(
    full.metrics.determinism.accuracy,
    without.metrics.determinism.accuracy,
  )
  const { justified, notPaying } = HISTORY_THRESHOLDS
  const points = (value: number): string => `${(value * 100).toFixed(0)}pp`
  const conclusion = {
    justified: `**Verdict: history earns its place.** Both falls reach the ${points(justified)} the issue set for it.`,
    'not paying':
      `**Verdict: the history machinery does not pay for itself.** Both falls are under the ${points(notPaying)} ` +
      'the issue set, and it says that finding belongs in the README.',
    undecided:
      `**Verdict: undecided.** It would take both falls at ${points(justified)} or more to justify the history machinery, and ` +
      `both under ${points(notPaying)} to say it does not pay for itself. At n = ${String(full.metrics.n)} this is neither.`,
  }[verdict.outcome]

  const paired = pairedDifference(
    headline(full).map((f) => f.judgement),
    headline(without).map((f) => f.judgement),
    determinismCorrect,
  )
  const spansZero = paired.interval.lower <= 0 && paired.interval.upper >= 0

  const fall = (inGroup: (f: EvaluatedFixture) => boolean): number => {
    const [before, after] = [determinismRight(full, inGroup), determinismRight(without, inGroup)]
    return before.support === 0 ? 0 : (before.correct - after.correct) / before.support
  }
  const [hardFall, restFall] = [fall(inHardQuadrant), fall((f) => !inHardQuadrant(f))]
  const bucketFall = fall(misleading)

  return [
    `The question is ${ISSUE_79}, and this is its table. Every count is of fixtures whose`,
    '`determinism` is right, whatever the owner.',
    '',
    markdownTable(
      ['variant', '`determinism` accuracy', 'hard quadrant', 'the rest', 'misleading history'],
      rows,
      ['left', 'right', 'right', 'right', 'right'],
    ),
    '',
    `Without history \`determinism\` accuracy changes by ${signedPoints(-verdict.drop)}, and the lower bound of its`,
    `interval by ${signedPoints(-verdict.lowerBoundDrop)}. ${conclusion}`,
    '',
    `- **How sure.** Paired fixture by fixture, the change is ${signedPoints(-paired.point)} with a 95% interval from`,
    `  ${signedPoints(-paired.interval.upper)} to ${signedPoints(-paired.interval.lower)}. ${
      spansZero
        ? 'That includes no change at all, so the verdict is what the thresholds say, not proof of an effect.'
        : 'That excludes no change at all.'
    }`,
    `- **The hard quadrant.** \`determinism\` changes by ${signedPoints(-hardFall)} there and by ${signedPoints(-restFall)} on the rest. The`,
    `  issue expected history to matter more in the hard quadrant: ${
      hardFall > restFall
        ? 'it does.'
        : hardFall === restFall
          ? 'it matters equally.'
          : 'it does not.'
    }`,
    `- **The misleading-history bucket.** These ${String(determinismRight(full, misleading).support)} fixtures were built so that their history points the wrong way, and that few show a direction, not a rate. ${
      bucketFall < 0
        ? 'The agent does better on them without it: history hurts there, as the issue expected.'
        : bucketFall > 0
          ? 'The agent does worse on them without it all the same: history helps even there.'
          : 'Taking it away changes nothing there: the agent is not misled by it.'
    }`,
    '',
    'The issue asks for the full dataset. The held-out slice is never ablated, so this is the',
    'development slice. Both thresholds, and the rule that both falls have to agree, were fixed',
    'before the study was paid for.',
  ].join('\n')
}

function columnsFor(
  study: Study,
  extra: Extra | null,
): { name: string; evaluation: Evaluation | null }[] {
  return [
    ...study.runs.map((run) => ({ name: run.variant.name, evaluation: run.evaluation })),
    ...(extra === null ? [] : [extra]),
  ]
}

function renderQuadrants(study: Study, extra: Extra | null): string {
  const columns = columnsFor(study, extra)
  const reference = columns.find((column) => column.evaluation !== null)?.evaluation ?? null
  const truth = reference === null ? [] : headline(reference)

  const rows = OwnerSchema.options.flatMap((owner) =>
    DeterminismSchema.options.map((determinism) => {
      const inQuadrant = (f: EvaluatedFixture): boolean =>
        f.judgement.actual.owner === owner && f.judgement.actual.determinism === determinism
      const name = `${code(owner)} + ${code(determinism)}`
      const hard = owner === 'app_code' && determinism === 'intermittent'
      return [
        hard ? `**${name}**` : name,
        String(truth.filter(inQuadrant).length),
        ...columns.map((column) =>
          column.evaluation === null
            ? NONE
            : String(
                headline(column.evaluation).filter((f) => inQuadrant(f) && jointlyRight(f)).length,
              ),
        ),
      ]
    }),
  )
  const supports = rows.map((row) => Number(row[1])).filter((support) => support > 0)

  return [
    markdownTable(['quadrant', 'support', ...columns.map((column) => column.name)], rows, [
      'left',
      'right',
      ...columns.map((): Align => 'right'),
    ]),
    '',
    'Fixtures placed in their true quadrant — both axes right — out of `support`, by ground-truth',
    `quadrant. Counts rather than intervals: a quadrant holds between ${String(Math.min(...supports))} and ${String(Math.max(...supports))} fixtures`,
    'here, and an interval over that few would span most of the scale. The bold row is the hard',
    'quadrant, `app_code` that does not reproduce on rerun — where a field that only matters for',
    'difficult cases would show.',
  ].join('\n')
}

function renderBuckets(study: Study, extra: Extra | null): string {
  const columns = columnsFor(study, extra)
  const reference = columns.find((column) => column.evaluation !== null)?.evaluation ?? null
  const truth = reference === null ? [] : headline(reference)
  const buckets = [...new Set(truth.map((f) => f.labels.bucket))].sort()

  const rows = buckets.map((bucket) => [
    code(bucket),
    String(truth.filter((f) => f.labels.bucket === bucket).length),
    ...columns.map((column) =>
      column.evaluation === null
        ? NONE
        : String(
            headline(column.evaluation).filter((f) => f.labels.bucket === bucket && jointlyRight(f))
              .length,
          ),
    ),
  ])

  return [
    markdownTable(['bucket', 'n', ...columns.map((column) => column.name)], rows, [
      'left',
      'right',
      ...columns.map((): Align => 'right'),
    ]),
    '',
    'Jointly correct fixtures per difficulty bucket. Each adversarial bucket was built to defeat one',
    'kind of reasoning — `misleading-history` punishes reading the flakiness score alone,',
    '`environment-as-regression` and `stale-test` punish reading the diff alone — so a variant that',
    'removes the input a bucket attacks is expected to move that bucket first.',
  ].join('\n')
}

function renderCost(study: Study): string {
  const ran = study.runs.filter(
    (run): run is VariantRun & { evaluation: Evaluation } => run.evaluation !== null,
  )
  const spent = ran.some(
    (run) => run.evaluation.cost.inputTokens + run.evaluation.cost.outputTokens > 0,
  )

  if (!spent) {
    return [
      'No variant made a model call, so every row costs nothing and spends no tokens. The column is',
      "there because the agent's run fills it: a field is pruned on accuracy _and_ price, and a",
      'variant that loses a point while halving the prompt is a different decision from one that',
      'loses a point for nothing.',
    ].join('\n')
  }

  const unpriced = [...new Set(ran.flatMap((run) => run.evaluation.cost.unpricedModels))].sort()
  return [
    markdownTable(
      ['variant', 'input tokens', 'output tokens', 'total', 'per fixture', 'vs full context'],
      ran.map((run) => [
        run.variant.name,
        String(run.evaluation.cost.inputTokens),
        String(run.evaluation.cost.outputTokens),
        formatUsd(run.evaluation.cost.atStandardRate),
        costPerFixture(run.evaluation),
        costChange(run.evaluation, study.runs[0]?.evaluation ?? null),
      ]),
      ['left', 'right', 'right', 'right', 'right', 'right'],
    ),
    '',
    `At ${String(study.samples)} sample(s) per fixture, every token at the standard rate, which is what a pull`,
    'request pays. A Message Batch bills half of it. These are the tokens behind each answer, not a',
    'bill: a fixture that carries nothing for a variant to withhold is answered by the full-context',
    'recording, so its tokens are counted in both rows and were paid for once.',
    ...(unpriced.length === 0
      ? []
      : ['', `Unpriced models, counted at nothing: ${unpriced.map(code).join(', ')}.`]),
  ].join('\n')
}

function renderVariants(): string {
  const withheldRows = VARIANTS.map((variant) => [
    variant.name,
    variant.reference === undefined
      ? variant.question
      : `${variant.question} (${link(variant.reference)})`,
    variant.withheld.length === 0
      ? 'nothing'
      : variant.withheld.length > INPUT_NAMES.length / 2
        ? `every field but ${INPUT_NAMES.filter((name) => !variant.withheld.includes(name))
            .flatMap((name) => INPUTS[name].fields)
            .map(code)
            .join(', ')}`
        : withheldFields(variant.withheld).map(code).join(', '),
  ])

  const otherRows = OTHER_VARIANTS.map((variant) => [
    variant.name,
    variant.reference === undefined
      ? variant.question
      : `${variant.question} (${link(variant.reference)})`,
    variant.status,
  ])

  const inputRows = INPUT_NAMES.map((name) => [
    INPUTS[name].label,
    INPUTS[name].fields.map(code).join(', '),
    INPUTS[name].blankedAs,
  ])

  return [
    '### What each variant withholds',
    '',
    'The context variants in [the methodology](../docs/eval-methodology.md#ablation-study), and the',
    "assembler fields each one takes out of the agent's prompt.",
    '',
    markdownTable(['variant', 'question it answers', 'withheld from the context'], withheldRows, [
      'left',
      'left',
      'left',
    ]),
    '',
    '### Not varied here',
    '',
    "The rest of the methodology's table varies the classifier rather than its input.",
    '',
    markdownTable(['variant', 'question it answers', 'status'], otherRows, [
      'left',
      'left',
      'left',
    ]),
    '',
    '### How a withheld input reaches each classifier',
    '',
    '**The agent is told.** `agents/context.ts` drops the fields from the prompt and names them in a',
    'line saying they were withheld on purpose — never as missing from the repository, because "no',
    'stack trace was captured" and "we chose not to send one" are different inputs, and only the',
    'second is the variable. With nothing withheld the prompt is byte-identical to the one',
    '`npm run eval` sends, so the full-context row replays the same cassettes.',
    '',
    '**The baseline is handed less.** It reads the raw input rather than a prompt, so there is',
    'nobody to tell; the input itself is blanked, to the value that carries no signal. Both start',
    'from the same list, so neither classifier can be denied something the other still sees.',
    '',
    markdownTable(['input', 'context fields', 'the baseline is handed'], inputRows, [
      'left',
      'left',
      'left',
    ]),
  ].join('\n')
}

function renderHowToRead(ablation: Ablation): string {
  const reference = baselineReference(ablation)
  const width =
    (reference.metrics.joint.interval.upper - reference.metrics.joint.interval.lower) * 100

  return [
    '**Joint accuracy is the number**, as in `eval/report.md`: both axes right on the same fixture.',
    '',
    '**Beyond the interval means the two intervals do not overlap.** This rule was set before the',
    `agent's study was run. At n = ${String(reference.metrics.n)} the full-context interval alone is ${width.toFixed(1)} points wide, so`,
    'most single-field effects land inside it.',
    '',
    '**The paired interval is what the main report uses**, and it detects smaller moves, because every',
    "row scores the same fixtures. It was added here after the agent's study had been read, so where",
    'it finds an effect and the first rule does not, take it as a strong hint and not as a',
    'confirmation. An interval that includes zero is a statement about the size of the dataset, not',
    'evidence that a field does nothing.',
    '',
    '**`changed` is the paired measurement.** It counts fixtures whose answer moved, which the',
    'intervals cannot see: a variant can move several predictions and leave accuracy unchanged.',
    '',
    '**A row the baseline ignores is not a finding about the field.** The baseline reads a handful',
    'of inputs by rule. Where withholding one changes nothing on fixtures that carry it, the rules',
    'never consult it — the agent may still depend on it. Where no fixture carries it, nothing was',
    'measured at all.',
    '',
    '**Development slice only.** An ablation is iteration, and the held-out slice is for confirming',
    'a result. Ablating it would spend the budget in `eval/holdout-log.json` on runs nobody uses to',
    'confirm anything.',
    '',
    `**Regenerate with** \`${regenerateCommand(ablation.options)}\`.`,
    ...(regenerateCommand(ablation.options) === regenerateCommand(ABLATION_DEFAULTS)
      ? [
          'CI runs the same command with `--check` on every pull request and fails when this file is',
          'stale.',
        ]
      : []),
    'Full methodology: [`docs/eval-methodology.md`](../docs/eval-methodology.md#ablation-study).',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `
  npm run eval:ablation -- [options]

    --classifier=agent|baseline   which classifier to ablate  (default: agent)
    --n=<number>                  samples per fixture         (default: 5 agent, 1 baseline)
    --check                       verify the committed report matches a fresh run; writes nothing
    --out=<path>                  where to write              (default: ${ABLATION_PATH})

${PAID_USAGE}

  The whole study is one estimate, one ceiling and one batch. An answer that is already
  recorded is never paid for again.

  Always the development slice. The held-out slice is never ablated.
`

function readCommitted(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

/** The agent's variants, one line each, for a run that has nothing to compare. */
function notRunMessage(study: Study, out: string): string {
  const width = Math.max(...study.runs.map((run) => run.variant.name.length))
  return [
    '',
    "The agent's ablation could not run: no variant that takes something away has cassettes to replay.",
    '',
    ...study.runs.map(
      (run) =>
        `  ${run.variant.name.padEnd(width)}   ${
          run.notRun !== null
            ? `not run — ${run.notRun}`
            : run.variant.withheld.length > 0 && run.carriedBy === 0
              ? 'scored — no fixture carries what it withholds, so it is the full context'
              : 'scored'
        }`,
    ),
    '',
    'Replay never falls through to a live call. Recording needs credentials and costs money.',
    'The estimate is free, and what is already recorded is not paid for again:',
    '',
    '  SENTRA_RECORD=1 npm run eval:ablation -- --estimate',
    '  SENTRA_RECORD=1 npm run eval:ablation -- --batch --max-usd=<worst case>',
    '',
    'The baseline control needs no model:',
    '',
    '  npm run eval:ablation -- --classifier=baseline',
    '',
    `There is nothing to compare, so ${out} was left as it is.`,
    '',
  ].join('\n')
}

/** What this run was billed. Not what its answers cost: the recorded ones were free. */
export function billedLine(billed: Spend): string {
  if (billed.dispatches === 0) return 'Billed for this run: nothing. Every answer was recorded.'
  const unpriced =
    billed.unpricedModels.length === 0
      ? ''
      : `, not counting ${billed.unpricedModels.join(', ')}, which agents/pricing.ts has no price for`
  return (
    `Billed for this run: ${formatUsd(billed.usd)} over ${String(billed.dispatches)} request(s), ` +
    `${String(billed.batched)} of them at the Message Batches rate${unpriced}.`
  )
}

export async function main(argv: string[], deps: AblationDeps = {}): Promise<number> {
  let options: AblationOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`\n  ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    return 2
  }

  if (options.estimate) {
    try {
      console.log(`\n${await runEstimate(ablationRun(options), deps)}\n`)
      return 0
    } catch (error) {
      console.error(`\n  No estimate.\n\n${indent(failureMessage(error, options))}\n`)
      return 1
    }
  }

  let ablation: Ablation
  try {
    if (options.classifier === 'agent') {
      const mode = resolveMode(deps.env ?? process.env)
      if (mode !== 'replay') {
        console.log(
          `\n  Model calls are \`${mode}\`: ${String(VARIANTS.length)} variants over the development slice at ${String(options.samples)} sample(s) per fixture. This costs money.\n` +
            (mode === 'live'
              ? '  Nothing it pays for is kept: SENTRA_RECORD=1 records the answers, so the report can be replayed.\n'
              : ''),
        )
      }
    }
    ablation = await ablate(options, deps)
  } catch (error) {
    // Same shape as `npm run eval`: a run that could not finish is exit 1, and
    // what the reader needs is the message rather than a stack trace.
    console.error(
      `\n  The ablation could not finish.\n\n${indent(failureMessage(error, options))}\n`,
    )
    return 1
  }

  // Said before anything else can stop the command: the money is spent either way.
  if (ablation.billed !== null) console.log(`  ${billedLine(ablation.billed)}\n`)

  // A variant with nothing to withhold is the full context again, answered by
  // its recordings. Scoring only those compares nothing with nothing.
  const agent = studyOf(ablation, 'agent')
  if (
    agent?.runs.slice(1).every((run) => run.evaluation === null || run.carriedBy === 0) === true
  ) {
    console.error(indent(notRunMessage(agent, options.out)))
    return 1
  }

  const report = await buildAblation(ablation)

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
          : '  Either a classifier or the dataset changed and the study was not regenerated, or the\n  file was edited by hand. Both are fixed the same way:',
        '',
        `    ${regenerateCommand(options)}`,
        '',
        '  Then commit the diff. The diff is the record of what moved.',
        '',
      ].join('\n'),
    )
    return 1
  }

  writeFileSync(options.out, report)
  console.log(`\n  Wrote ${options.out}\n`)
  return 0
}

if (process.argv[1]?.endsWith('ablation.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
