import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { format } from 'prettier'
import type { FixtureLabels } from '@sentra/contracts'
import {
  BatchStillRunningError,
  classifyWithBaseline,
  formatUsd,
  MODEL_CONFIG,
  type Spend,
} from '@sentra/agents'
import {
  calibrate,
  deriveThreshold,
  judge,
  MIN_SUPPORT,
  TARGET_ACCURACY,
  type Calibration,
  type Point,
  type Threshold,
  type Verdict,
} from './calibration.js'
import { chooseClassifier, type ClassifierContext, type ClassifierDeps } from './classifier.js'
import {
  controlOf,
  renderComparison,
  renderQuadrantComparison,
  type Control,
} from './comparison.js'
import { consensus, summarise, type Prediction, type SamplingSummary } from './consistency.js'
import {
  confusionMatrix,
  markdownTable,
  quadrantBreakdown,
  renderBreakdownSections,
  renderConfusionMatrix,
  renderQuadrantTable,
  type ScoredFixture,
} from './confusion.js'
import { DATASET_DIR, listFixtures, loadLabels, loadPayload } from './dataset.js'
import {
  readReferenceSnapshot,
  renderGateReport,
  runGate,
  snapshot,
  type MetricsSnapshot,
} from './gate.js'
import { formatProportion, score, type Judgement, type Metrics } from './metrics.js'
import { evalRun, prepareRun, runEstimate, type PaidRunDeps } from './paid-run.js'
import {
  appendHoldoutRun,
  consultsHoldout,
  emptyHoldoutBuckets,
  HOLDOUT_LOG,
  HOLDOUT_SHARE,
  inSlice,
  isoDate,
  lastEvaluated,
  overuse,
  overuseWarning,
  readHoldoutLog,
  sliceComposition,
  type Overuse,
  type SliceComposition,
  type SliceSelector,
} from './slices.js'

/**
 * `npm run eval` — scores a classifier over the golden dataset and writes
 * `eval/report.md`.
 *
 * The report is a deliverable, not a log. Somebody should be able to open it
 * cold and answer two questions: how good is this classifier, and how much
 * should I trust the number. Everything here serves the second question as much
 * as the first.
 *
 * Committed on purpose, so a regression arrives as a reviewable diff rather than
 * as a line scrolling past in CI. `--gate` is what keeps that true: it
 * regenerates in memory and fails if the committed file disagrees.
 */

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

/** What a run is allowed to cost, and how. The same four flags on every command that can pay. */
export interface PaidOptions {
  /** Send the run as one Message Batch, at half the price (`eval/paid-run.ts`). */
  batch: boolean
  /** Count and price every request the run would send, and send none of them. */
  estimate: boolean
  /** A ceiling in dollars: the run does not start, or stops dispatching, rather than pass it. */
  maxUsd: number | null
  /** How long a batched run waits for its batch before leaving the id saved and stopping. */
  waitMinutes: number
}

export interface Options extends PaidOptions {
  classifier: 'baseline' | 'agent'
  slice: SliceSelector
  samples: number
  /** Verify the committed report is current, and hold the numbers to the thresholds. */
  gate: boolean
  out: string
  /** Git ref holding the metrics a regression is measured against. */
  reference: string
}

/**
 * Where each classifier's report on each slice lands.
 *
 * Separate files per slice, so the committed dev report — the one `--gate`
 * checks on every pull request — never contains a held-out number. A single
 * file would have to be regenerated from whichever slice ran last, and the gate
 * could not tell an out-of-date report from a differently-sliced one.
 *
 * Separate files per classifier for the same reason. `eval/report.md` is the
 * agent's, with the baseline beside it on the same fixtures. The baseline on
 * its own keeps a file too, so `npm run eval` with no flags, which costs
 * nothing and needs no cassette, cannot overwrite a result that was paid for.
 */
export const REPORT_PATHS: Record<Options['classifier'], Record<SliceSelector, string>> = {
  agent: {
    dev: 'eval/report.md',
    holdout: 'eval/holdout-report.md',
    all: 'eval/report-all.md',
  },
  baseline: {
    dev: 'eval/baseline-report.md',
    holdout: 'eval/baseline-holdout-report.md',
    all: 'eval/baseline-report-all.md',
  },
}

/**
 * The machine-readable half, written beside each report.
 *
 * The gate has to read the values recorded on `main`, and parsing prose for
 * numbers turns a formatting change into a silent gate failure. Two artefacts
 * for one run is the cost of not having a regex over a markdown table decide
 * what merges.
 */
export const METRICS_PATHS: Record<Options['classifier'], Record<SliceSelector, string>> = {
  agent: {
    dev: 'eval/metrics.json',
    holdout: 'eval/holdout-metrics.json',
    all: 'eval/metrics-all.json',
  },
  baseline: {
    dev: 'eval/baseline-metrics.json',
    holdout: 'eval/baseline-holdout-metrics.json',
    all: 'eval/baseline-metrics-all.json',
  },
}

/** Nothing is batched, estimated or capped until a flag says so. */
export const PAID_DEFAULTS: PaidOptions = {
  batch: false,
  estimate: false,
  maxUsd: null,
  waitMinutes: 60,
}

/**
 * The default slice is `dev`, not `all`.
 *
 * This is the whole discipline in one line. Anything that runs habitually — the
 * CI gate, a local check before pushing — must not touch the held-out fixtures,
 * or they stop being held out.
 */
export const DEFAULTS: Options = {
  classifier: 'baseline',
  slice: 'dev',
  samples: 1,
  gate: false,
  out: REPORT_PATHS.baseline.dev,
  reference: 'origin/main',
  ...PAID_DEFAULTS,
}

/** Capabilities the CLI accepts but cannot do yet, with the issue that will land them. */
const NOT_YET: Record<string, { what: string; milestone: string; issue: number }> = {}

export class UsageError extends Error {}

/**
 * Parse `--flag=value` arguments.
 *
 * Unknown flags are an error rather than being ignored. A silently dropped
 * `--slice=holdout` would report the full dataset under a heading claiming
 * otherwise, which is the one failure mode this whole file exists to prevent.
 */
export function parseArgs(argv: string[]): Options {
  const options: Options = { ...DEFAULTS }
  let outWasGiven = false
  let samplesWereGiven = false

  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match === null) throw new UsageError(`unexpected argument "${arg}"`)
    const [, flag = '', value] = match

    switch (flag) {
      case 'classifier':
        options.classifier = expect(flag, value, ['baseline', 'agent'])
        break
      case 'slice':
        options.slice = expect(flag, value, ['dev', 'holdout', 'all'])
        break
      case 'n':
      case 'samples':
        options.samples = wholeNumber(flag, value)
        samplesWereGiven = true
        break
      case 'gate':
        options.gate = true
        break
      case 'reference':
        if (value === undefined || value === '') throw new UsageError(`--reference needs a git ref`)
        options.reference = value
        break
      case 'out':
        if (value === undefined || value === '') throw new UsageError(`--out needs a path`)
        options.out = value
        outWasGiven = true
        break
      default:
        if (!takePaidFlag(options, flag, value)) throw new UsageError(`unknown flag "--${flag}"`)
    }
  }

  refuseMisplacedPaidFlags(options, argv, options.gate ? '--gate' : null)

  // Resolved after the loop, not inside it, so `--out=x --slice=holdout` and
  // `--slice=holdout --out=x` mean the same thing.
  if (!outWasGiven) options.out = REPORT_PATHS[options.classifier][options.slice]
  if (!samplesWereGiven) options.samples = DEFAULT_SAMPLES[options.classifier]

  return options
}

/** Read one of the flags that decide what a run costs. False when `flag` is not one of them. */
export function takePaidFlag(
  options: PaidOptions,
  flag: string,
  value: string | undefined,
): boolean {
  switch (flag) {
    case 'batch':
      options.batch = true
      return true
    case 'estimate':
      options.estimate = true
      return true
    case 'max-usd':
      options.maxUsd = dollars(flag, value)
      return true
    case 'wait':
      options.waitMinutes = wholeNumber(flag, value)
      return true
    default:
      return false
  }
}

/**
 * Each of these spends money, or says what spending would cost. Accepting one
 * where nothing is spent would print a cap or an estimate nobody measured.
 *
 * `verifying` is the flag that only checks what is committed, when it was given.
 */
export function refuseMisplacedPaidFlags(
  options: PaidOptions & Pick<Options, 'classifier'>,
  argv: readonly string[],
  verifying: string | null,
): void {
  const paid = [options.batch && '--batch', options.estimate && '--estimate']
  if (options.maxUsd !== null) paid.push('--max-usd')
  const named = paid.filter((flag): flag is string => flag !== false)
  if (named.length > 0 && options.classifier !== 'agent') {
    throw new UsageError(
      `${named.join(', ')} only mean something with --classifier=agent; the baseline makes no model call`,
    )
  }
  if (named.length > 0 && verifying !== null) {
    throw new UsageError(
      `${named.join(', ')} cannot be combined with ${verifying}, which replays and spends nothing`,
    )
  }
  if (argv.some((arg) => arg.startsWith('--wait=')) && !options.batch) {
    throw new UsageError(
      '--wait is how long --batch waits for its batch, and means nothing without it',
    )
  }
}

/**
 * How many times each fixture is classified, by default.
 *
 * Five for the agent, because there is no temperature to pin and a single run
 * cannot tell a prompt improvement from the same prompt run twice. One for the
 * baseline, which is a pure function — five identical runs would cost time and
 * report a self-consistency of 1 that says nothing about anything.
 *
 * The same in every mode, including replay. The issue proposed defaulting to one
 * under replay to keep a demo quick; that would make the committed report
 * unreproducible in CI, since the gate regenerates it from the defaults and would
 * find a one-sample run disagreeing with a five-sample file. Replaying five
 * cassettes costs nothing but disk, so there was nothing to save.
 */
export const DEFAULT_SAMPLES: Record<Options['classifier'], number> = {
  baseline: 1,
  agent: 5,
}

function expect<T extends string>(flag: string, value: string | undefined, allowed: T[]): T {
  if (value === undefined || !allowed.includes(value as T)) {
    throw new UsageError(`--${flag} must be one of ${allowed.join(' | ')}, got "${value ?? ''}"`)
  }
  return value as T
}

export function wholeNumber(flag: string, value: string | undefined): number {
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new UsageError(`--${flag} must be a whole number of 1 or more, got "${value ?? ''}"`)
  }
  return parsed
}

/** A dollar amount above zero. `--max-usd=0` would be a cap that refuses everything, which is not a run. */
function dollars(flag: string, value: string | undefined): number {
  const parsed = value === undefined || value.trim() === '' ? Number.NaN : Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new UsageError(`--${flag} must be an amount in US dollars above 0, got "${value ?? ''}"`)
  }
  return parsed
}

/** Reject a request the CLI understands but cannot yet serve. Returns the message, or null. */
export function unsupported(options: Options): string | null {
  for (const key of [`classifier=${options.classifier}`, `slice=${options.slice}`]) {
    const pending = NOT_YET[key]
    if (pending !== undefined) {
      return [
        `${pending.what} is not implemented yet.`,
        '',
        `Lands in milestone ${pending.milestone}, tracked in`,
        `https://github.com/AKogut/ai-flaky-test-triage/issues/${String(pending.issue)}`,
        '',
        'What works today: npm run eval -- --classifier=baseline --slice=all',
      ].join('\n')
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/**
 * A scored fixture plus what the report needs and the metrics do not.
 *
 * Extends `ScoredFixture` rather than replacing it so the breakdown renderers
 * keep taking the smaller type — they have no business seeing a confidence
 * score, and nothing downstream of them can start depending on one.
 */
export interface EvaluatedFixture extends ScoredFixture {
  payloadHash: string
  /** Mean across samples — one sample's number would be arbitrary. */
  confidence: number
  /** From the first sample. Averaging prose is not a thing. */
  reasoning: string
  /** Every sample this fixture produced, in order. */
  samples: Prediction[]
  /** Share of samples that agreed with the consensus label. */
  stability: number
}

/** Read from the committed log, and only present on a run that looked at held-out fixtures. */
export interface HoldoutContext {
  lastEvaluated: string | null
  overuse: Overuse
}

export interface Evaluation {
  options: Options
  fixtures: EvaluatedFixture[]
  /** Which prompt, and whether the run touched the network. */
  classifier: ClassifierContext
  /** Mean single-run accuracy, its spread, and which fixtures flipped. */
  sampling: SamplingSummary
  /** Whether the stated confidence is worth anything, and what follows if it is. */
  calibration: Calibration
  threshold: Threshold
  verdict: Verdict
  /**
   * Tokens and dollars, from the usage ledger the token budget is charged from:
   * every request, including the ones whose answer was rejected or refused.
   * Zero everywhere for the baseline, which makes no calls.
   */
  cost: Spend
  metrics: Metrics
  /**
   * The baseline on the fixtures the headline counts. Null when the run scored
   * the baseline itself, which has nothing to be compared with.
   */
  control: Control | null
  /** How the whole dataset divides between the slices, whichever slice ran. */
  composition: SliceComposition[]
  datasetRevision: string
  holdout?: HoldoutContext
}

/**
 * Identity of the exact data a number was computed from.
 *
 * Covers labels as well as payloads: an edited justification does not move a
 * metric, but an edited `owner` silently moves all of them, and a report that
 * cannot tell those apart is not auditable.
 */
export function datasetRevision(fixtures: EvaluatedFixture[]): string {
  const hash = createHash('sha256')
  for (const fixture of fixtures) {
    hash.update(`${fixture.judgement.name}:${fixture.payloadHash}:${labelDigest(fixture.labels)}\n`)
  }
  return hash.digest('hex').slice(0, 16)
}

const labelDigest = (labels: FixtureLabels): string =>
  `${labels.owner}/${labels.determinism}/${labels.bucket}/${labels.provenance}/${String(labels.lowConfidenceGroundTruth)}`

/**
 * Score a classifier over a slice.
 *
 * Sequential on purpose. Concurrency would buy wall-clock on the agent path and
 * cost the two things this function exists to provide: a deterministic order for
 * the token budget to run out in, and a report whose per-fixture rows are in the
 * same order on every run. A dataset of this size is not where latency matters.
 */
export async function evaluate(options: Options, deps: ClassifierDeps = {}): Promise<Evaluation> {
  const every = listFixtures().map((name) => ({ name, bucket: loadLabels(name).bucket }))
  const chosen = chooseClassifier(options.classifier, deps)

  const fixtures: EvaluatedFixture[] = []
  const controls: Judgement[] = []
  for (const name of listFixtures().filter((n) => inSlice(n, options.slice))) {
    const { payload, hash } = loadPayload(name)
    const labels = loadLabels(name)

    // The control reads the full input whatever the agent was denied: it is the
    // bar, and a bar that moved with the variable would measure nothing.
    if (options.classifier === 'agent' && !labels.lowConfidenceGroundTruth) {
      const { owner, determinism } = classifyWithBaseline(payload)
      controls.push({
        name,
        predicted: { owner, determinism },
        actual: { owner: labels.owner, determinism: labels.determinism },
      })
    }

    // All N samples of a fixture before moving on, rather than sweeping the
    // dataset N times. It changes which fixtures a run reaches when it stops
    // early — a budget ceiling or a refusal aborts the whole evaluation today,
    // so nothing is half-scored, and if that ever becomes a partial result it
    // will be whole fixtures missing rather than every fixture carrying a
    // different number of samples, which nothing downstream could interpret.
    const samples: Prediction[] = []
    let reasoning = ''
    for (let sample = 0; sample < options.samples; sample++) {
      const predicted = await chosen.classify(payload, sample)
      samples.push({
        owner: predicted.owner,
        determinism: predicted.determinism,
        confidence: predicted.confidence,
      })
      if (sample === 0) reasoning = predicted.reasoning
    }

    const agreed = consensus(samples)
    fixtures.push({
      judgement: {
        name,
        predicted: { owner: agreed.owner, determinism: agreed.determinism },
        actual: { owner: labels.owner, determinism: labels.determinism },
      },
      labels,
      payloadHash: hash,
      confidence: agreed.confidence,
      reasoning,
      samples,
      stability: agreed.stability,
    })
  }

  const headline = fixtures.filter((f) => !f.labels.lowConfidenceGroundTruth)

  return {
    options,
    fixtures,
    classifier: chosen.context,
    sampling: summarise(
      headline.map((f) => ({
        name: f.judgement.name,
        samples: f.samples,
        actual: f.judgement.actual,
      })),
    ),
    cost: chosen.ledger.spend,
    ...calibrationOf(headline),
    metrics: score(headline.map((f) => f.judgement)),
    control: options.classifier === 'agent' ? controlOf(controls) : null,
    // Over the whole dataset, not the slice being scored, so the dev report can
    // say what is being withheld from it.
    composition: sliceComposition(every),
    datasetRevision: datasetRevision(fixtures),
  }
}

/**
 * Every prediction the run produced, as a confidence and a verdict.
 *
 * One point per sample rather than per fixture: with sampling, each sample is a
 * classification the pipeline could have emitted, and each carries its own
 * stated confidence. Fixtures with arguable ground truth are already excluded by
 * the caller — a calibration measured against a label the project itself is
 * unsure of would be measuring the dataset.
 */
function calibrationOf(fixtures: readonly EvaluatedFixture[]): {
  calibration: Calibration
  threshold: Threshold
  verdict: Verdict
} {
  const points: Point[] = fixtures.flatMap((fixture) =>
    fixture.samples.map((sample) => ({
      confidence: sample.confidence,
      correct:
        sample.owner === fixture.judgement.actual.owner &&
        sample.determinism === fixture.judgement.actual.determinism,
    })),
  )

  const calibration = calibrate(points)
  const threshold = deriveThreshold(points)
  return { calibration, threshold, verdict: judge(calibration, threshold) }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

/**
 * The command that regenerates a report from what is committed.
 *
 * Replay is spelled out for the agent: with a key in the environment the default
 * is a live run, and this line is printed for people to copy.
 */
const commandFor = ({ classifier, slice }: Options): string => {
  const flags = [
    ...(classifier === DEFAULTS.classifier ? [] : [`--classifier=${classifier}`]),
    ...(slice === DEFAULTS.slice ? [] : [`--slice=${slice}`]),
  ]
  return [
    ...(classifier === 'agent' ? ['SENTRA_REPLAY=1'] : []),
    'npm run eval',
    ...(flags.length === 0 ? [] : ['--', ...flags]),
  ].join(' ')
}

export function renderReport(evaluation: Evaluation): string {
  const { options, metrics, fixtures, control } = evaluation
  const judgements = fixtures
    .filter((f) => !f.labels.lowConfidenceGroundTruth)
    .map((f) => f.judgement)

  return [
    '# Evaluation report',
    '',
    `> Generated by \`${commandFor(options)}\`. Do not edit by hand — the next run overwrites it.`,
    '',
    renderProvenance(evaluation),
    '',
    '## Headline',
    '',
    control === null ? renderHeadline(metrics) : renderComparison(metrics, judgements, control),
    '',
    '## Stability',
    '',
    renderStability(evaluation),
    '',
    '## Cost',
    '',
    renderCost(evaluation),
    '',
    '## Calibration',
    '',
    renderCalibration(evaluation),
    '',
    '## Per quadrant',
    '',
    control === null
      ? renderQuadrantTable(quadrantBreakdown(judgements))
      : renderQuadrantComparison(judgements, control),
    '',
    '## Confusion matrices',
    '',
    '### `owner`',
    '',
    renderConfusionMatrix(confusionMatrix(judgements, 'owner')),
    '',
    '### `determinism`',
    '',
    renderConfusionMatrix(confusionMatrix(judgements, 'determinism')),
    '',
    '## Per class',
    '',
    renderPerClass(metrics),
    '',
    '## Breakdowns',
    '',
    renderBreakdownSections(fixtures),
    '',
    '## Slices',
    '',
    renderSlices(evaluation),
    '',
    ...(evaluation.holdout === undefined
      ? []
      : ['## Held-out usage', '', renderHoldoutUsage(evaluation.holdout), '']),
    '## Every fixture',
    '',
    renderPerFixture(fixtures),
    '',
    '## How to read this',
    '',
    HOW_TO_READ(options),
    '',
  ].join('\n')
}

/**
 * What repeated sampling says, and what the headline above is therefore not.
 *
 * The headline is scored on the consensus label, which keeps every count in this
 * report meaning one fixture — support, confusion cells, quadrant recall. But
 * the shipped pipeline classifies once, so the number a pull-request comment
 * actually gets is the single-run mean, and it belongs on the page rather than
 * in a footnote. The gap between the two is the price of instability.
 */
/**
 * Whether the confidence number means anything, said in words first.
 *
 * The words lead because they are the part that changes what anybody does. A
 * reliability table is only actionable once someone has decided whether the
 * column it is built on carries information, and that decision belongs on the
 * page rather than in the reader.
 */
function renderCalibration(evaluation: Evaluation): string {
  const { calibration, threshold, verdict } = evaluation

  const headline = [
    `**${LABEL[verdict.usability]}** ${verdict.summary}`,
    '',
    markdownTable(
      ['', ''],
      [
        ['predictions scored', String(calibration.n)],
        ['distinct confidence values', String(calibration.distinctValues)],
        [
          'discrimination (AUROC)',
          calibration.discrimination === null
            ? '— every prediction landed the same way'
            : `${calibration.discrimination.toFixed(3)} — 0.50 is a coin toss`,
        ],
        ['expected calibration error', calibration.ece.toFixed(3)],
        ['worst single bin', calibration.mce.toFixed(3)],
        [
          'derived root-cause threshold',
          threshold.value === null
            ? `not derived — ${threshold.reason}`
            : threshold.value.toFixed(2),
        ],
      ],
      ['left', 'left'],
    ),
  ]

  const populated = calibration.bins.filter((bin) => bin.count > 0)
  const curve =
    populated.length === 0
      ? ['No predictions to bin.']
      : [
          '### Reliability curve',
          '',
          'Stated confidence against observed accuracy. A perfectly calibrated classifier has the',
          'two columns equal in every row. Empty bins are omitted; where the classifier never says',
          '0.3, there is nothing to be right or wrong about.',
          '',
          markdownTable(
            ['confidence', 'predictions', 'stated', 'observed', 'gap'],
            populated.map((bin) => [
              `${bin.lower.toFixed(1)}–${bin.upper.toFixed(1)}`,
              String(bin.count),
              bin.meanConfidence.toFixed(3),
              bin.accuracy.toFixed(3),
              signed(bin.accuracy - bin.meanConfidence),
            ]),
            ['left', 'right', 'right', 'right', 'right'],
          ),
        ]

  const derivation =
    threshold.sweep.length === 0
      ? []
      : [
          '',
          '### Deriving the threshold',
          '',
          `Each confidence value the classifier produced, with the accuracy of every prediction at`,
          'or above it, and of the predictions at that value alone. The second is smoothed so that it',
          'never falls as confidence rises: a value with two or three predictions behind it is pooled',
          'with its neighbour rather than believed.',
          '',
          `The threshold is the lowest value where both clear ${(TARGET_ACCURACY * 100).toFixed(0)}%, over at least ${String(MIN_SUPPORT)} predictions. The`,
          'average above a value is not enough, because the confident answers carry it: lowering the',
          'threshold adds the verdicts at the new value and no others, so those have to be right often',
          'enough by themselves. Among the values that qualify lower is better — the point is to run',
          'the root-cause agent on everything it can be right about.',
          '',
          markdownTable(
            ['threshold', 'predictions at or above', 'accuracy', 'accuracy at this value', ''],
            threshold.sweep.map((row) => [
              row.threshold.toFixed(2),
              String(row.count),
              `${(row.accuracy * 100).toFixed(1)}%`,
              `${(row.accuracyAt * 100).toFixed(1)}%`,
              row.threshold === threshold.value ? '**chosen**' : row.eligible ? 'eligible' : '',
            ]),
            ['right', 'right', 'right', 'right', 'left'],
          ),
        ]

  return [...headline, '', ...curve, ...derivation].join('\n')
}

const LABEL: Record<Verdict['usability'], string> = {
  unusable: 'Confidence is not usable.',
  weak: 'Confidence is weakly informative.',
  usable: 'Confidence is usable.',
}

const signed = (value: number): string => `${value >= 0 ? '+' : ''}${value.toFixed(3)}`

function renderStability(evaluation: Evaluation): string {
  const { sampling, options } = evaluation

  if (sampling.samples <= 1) {
    return [
      `Scored once per fixture (\`--n=1\`), so there is no spread to report.`,
      '',
      options.classifier === 'baseline'
        ? 'The baseline is a pure function: repeating it produces identical runs, and a self-consistency of 1 would say nothing about anything.'
        : 'Re-run with `--n=5` to measure how much a single classification moves.',
    ].join('\n')
  }

  const rows: string[][] = [
    ['samples per fixture', String(sampling.samples)],
    ['consensus joint accuracy', formatProportion(evaluation.metrics.joint)],
    [
      'single-run joint accuracy',
      `${share(sampling.meanJoint)} ± ${share(sampling.sdJoint)} — what one comment gets`,
    ],
    ['self-consistency', `${share(sampling.selfConsistency)} of samples agreed with the consensus`],
    [
      'fixtures that flipped',
      `${String(sampling.unstable.length)} of ${String(evaluation.metrics.n)}`,
    ],
  ]

  const flips =
    sampling.unstable.length === 0
      ? ['Every fixture gave the same answer on every sample.']
      : [
          'Fixtures that gave more than one answer, least stable first. These are where a',
          'single-run number and a consensus number disagree, and where a reader of one PR',
          'comment is being told something the next run would contradict.',
          '',
          markdownTable(
            ['fixture', 'stability', 'labels seen'],
            sampling.unstable.map((row) => [
              `\`${row.name}\``,
              share(row.stability),
              row.labels.map((label) => `\`${label}\``).join(', '),
            ]),
            ['left', 'right', 'left'],
          ),
        ]

  return [markdownTable(['', ''], rows, ['left', 'left']), '', ...flips].join('\n')
}

/** How many failures the projection prices — the size of a bad CI run, per the methodology. */
export const PROJECTED_FAILURES = 50

/**
 * Dollars per fixture, and per classification, for the run as a whole.
 *
 * Per fixture is the gated figure (`eval/gate.ts`), and it is at the run's
 * sample count, because that is what scoring a fixture costs. The projection is
 * per classification instead: a pull request with fifty failures gets one
 * triage call per failure, not five.
 */
export function unitCosts(evaluation: Evaluation): {
  perFixture: number
  perClassification: number
} {
  const fixtures = Math.max(1, evaluation.fixtures.length)
  return {
    perFixture: evaluation.cost.usd / fixtures,
    perClassification: evaluation.cost.usd / (fixtures * evaluation.options.samples),
  }
}

/**
 * The figure `eval/gate.ts` holds to its cost threshold, as `eval/metrics.json` records it.
 *
 * Null when no model was called, which is a different fact from a cost of zero:
 * the gate says so rather than comparing it.
 */
export const gatedCost = (evaluation: Evaluation): number | null =>
  evaluation.cost.dispatches === 0 ? null : unitCosts(evaluation).perFixture

/** The run's cost on one line, for the console. The same figures as the report's Cost section. */
export function costLine(evaluation: Evaluation): string {
  const { cost: spend } = evaluation
  if (spend.dispatches === 0) return `Cost: no model call, ${formatUsd(0)}.`
  const { perFixture, perClassification } = unitCosts(evaluation)
  const batched =
    spend.batched === 0
      ? ''
      : `, ${String(spend.batched)} of them at the Message Batches rate (${formatUsd(spend.atStandardRate)} at the standard rate)`
  return (
    `Cost: ${formatUsd(spend.usd)} over ${String(spend.dispatches)} model request(s)${batched} — ` +
    `${formatUsd(perFixture)} per fixture, ${formatUsd(perClassification * PROJECTED_FAILURES)} ` +
    `projected for a ${String(PROJECTED_FAILURES)}-failure CI run` +
    (spend.unpricedModels.length === 0 ? '.' : `, not counting ${spend.unpricedModels.join(', ')}.`)
  )
}

/**
 * What the run cost, and what a CI run would.
 *
 * Present in every report, the baseline's included. A section that appeared
 * only once a model ran would make its absence ambiguous — free, or not
 * measured — and the baseline's honest answer is the first one.
 */
function renderCost(evaluation: Evaluation): string {
  const { cost: spend, options, classifier } = evaluation

  if (spend.dispatches === 0) {
    return [
      options.classifier === 'baseline'
        ? 'No model call, so $0: the baseline is a heuristic. Every figure here is zero by'
        : 'No model call, so $0: no request reached the model. Every figure here is zero by',
      'construction, not by measurement.',
      '',
      markdownTable(
        ['', ''],
        [
          ['model requests', 'none'],
          ['tokens', '0'],
          ['total', formatUsd(0)],
          ['per fixture', formatUsd(0)],
          [`projected, ${String(PROJECTED_FAILURES)}-failure CI run`, formatUsd(0)],
        ],
        ['left', 'right'],
      ),
    ].join('\n')
  }

  const { perFixture, perClassification } = unitCosts(evaluation)
  return [
    'Every request the run made, from the usage ledger the token budget is charged from, and',
    'priced by `agents/pricing.ts` at the price of the model that answered it. A response the',
    'run could not use — rejected by the schema, refused, or with nothing to parse — was billed',
    'like any other and is counted here.',
    '',
    markdownTable(
      ['', ''],
      [
        ['model requests', String(spend.dispatches)],
        ['input tokens', String(spend.inputTokens)],
        ['output tokens', String(spend.outputTokens)],
        ['total', formatUsd(spend.usd)],
        ...(spend.batched === 0
          ? []
          : [
              [
                'requests at the Message Batches rate',
                `${String(spend.batched)} of ${String(spend.dispatches)}`,
              ],
              ['the same tokens at the standard rate', formatUsd(spend.atStandardRate)],
            ]),
        ['of which, on responses it could not use', formatUsd(spend.unused.usd)],
        ['per fixture', `${formatUsd(perFixture)} at ${String(options.samples)} sample(s) each`],
        ['per classification', formatUsd(perClassification)],
        [
          `projected, ${String(PROJECTED_FAILURES)}-failure CI run`,
          formatUsd(perClassification * PROJECTED_FAILURES),
        ],
        ...(spend.unpricedModels.length === 0
          ? []
          : [['unpriced models', spend.unpricedModels.map((m) => `\`${m}\``).join(', ')]]),
      ],
      ['left', 'right'],
    ),
    '',
    `The projection is ${String(PROJECTED_FAILURES)} classifications at this run's cost per classification, retries`,
    'included — what `agents:analyze` spends on the verdicts of a pull request with that many',
    'failures, one triage call each. Root cause and fix suggestion add two more calls for every',
    '`app_code` verdict at or above the threshold below; what a failure costs with all three is in',
    '[docs/agent-design.md](../docs/agent-design.md#what-a-failure-costs).',
    ...(spend.batched === 0
      ? []
      : [
          '',
          `**Sent as a Message Batch**, so ${String(spend.batched)} of the ${String(spend.dispatches)} requests were billed at the batch`,
          'rate, half the standard one. Anything else — a schema correction, a re-send — no batch could',
          'carry, and went at the standard rate. Every dollar figure above is the batch-rate bill, the',
          'projection included, though a pull request pays the standard rate: "the same tokens at the',
          'standard rate" is that price. It is also what a replay of this run reports, because a cassette',
          'records what the model said, not how the request was paid for.',
        ]),
    ...(classifier.mode === 'replay'
      ? [
          '',
          'Replayed from cassettes, so this run sent nothing and was billed nothing. The tokens are',
          'the recorded responses’ own: what the same run costs live.',
        ]
      : []),
    ...(spend.unpricedModels.length === 0
      ? []
      : [
          '',
          '**Some of this run is not priced.** `agents/pricing.ts` has no price for the models',
          'listed above, so their share is missing from every dollar figure rather than zero.',
        ]),
  ].join('\n')
}

const share = (value: number): string => `${(value * 100).toFixed(1)}%`

function renderProvenance(evaluation: Evaluation): string {
  const { options, fixtures, datasetRevision: revision } = evaluation
  const excluded = fixtures.filter((f) => f.labels.lowConfidenceGroundTruth).length

  const rows: string[][] = [
    ['classifier', `\`${options.classifier}\``],
    [
      'model',
      options.classifier === 'baseline'
        ? 'none — a heuristic, no model call'
        : `\`${MODEL_CONFIG.model}\``,
    ],
    [
      'prompt version',
      evaluation.classifier.promptVersion === null
        ? 'none'
        : `\`${evaluation.classifier.promptVersion}\``,
    ],
    // Only when a model was involved. Answers that are committed can be checked by
    // anyone; live ones cannot. A recording and a replay of it are the same
    // answers, so both say so here instead of naming the mode.
    ...(evaluation.classifier.mode === null
      ? []
      : [
          [
            'model answers',
            evaluation.classifier.mode === 'live'
              ? 'live, not recorded'
              : 'recorded, in `agents/replay/cassettes`',
          ],
        ]),
    ['dataset', `${String(fixtures.length)} fixtures in \`${DATASET_DIR}\``],
    ['dataset revision', `\`${revision}\``],
    ['slice', `\`${options.slice}\``],
    ['samples per fixture', String(options.samples)],
    [
      'scored in the headline',
      `${String(fixtures.length - excluded)} (${String(excluded)} excluded)`,
    ],
  ]

  return [
    '## Provenance',
    '',
    markdownTable(['', ''], rows, ['left', 'left']),
    '',
    'There is deliberately **no generation timestamp** here. The report is committed, so',
    `\`git log ${options.out}\` already records when each set of numbers was produced — and a clock`,
    'reading in the body would make every regeneration a diff even when nothing measured changed,',
    'which is exactly the noise that trains people to stop reading the diff.',
    '',
    ...(consultsHoldout(options.slice)
      ? [
          'The date under **Held-out usage** below is not an exception to that. It records when the',
          'held-out slice was consulted, which is a fact about the dataset rather than a reading of',
          'the clock at render time, and it is the number that bounds what the figures here are',
          'worth.',
          '',
        ]
      : []),
    'The dataset revision is a hash over every fixture payload **and** its labels. A payload edit',
    'and a label edit both move it, because both move the numbers.',
  ].join('\n')
}

/** The headline when the baseline ran alone. With the agent it is `renderComparison`. */
function renderHeadline(metrics: Metrics): string {
  const bare = { withN: false }
  return [
    markdownTable(
      ['metric', 'baseline'],
      [
        ['**joint accuracy**', formatProportion(metrics.joint, bare)],
        ['`owner` accuracy', formatProportion(metrics.owner.accuracy, bare)],
        ['`determinism` accuracy', formatProportion(metrics.determinism.accuracy, bare)],
        ['`owner` macro-F1', metrics.owner.macroF1.toFixed(3)],
        ['`determinism` macro-F1', metrics.determinism.macroF1.toFixed(3)],
      ],
      ['left', 'right'],
    ),
    '',
    `All figures over **n = ${String(metrics.n)}**, with 95% Wilson intervals.`,
    '',
    'This is the control on its own. What the project reports as its result is the agent beside it,',
    `on the same fixtures, in [\`${REPORT_PATHS.agent.dev}\`](report.md).`,
  ].join('\n')
}

function renderPerClass(metrics: Metrics): string {
  const rows = [metrics.owner, metrics.determinism].flatMap((axis) =>
    axis.classes.map((c) => [
      // Named even though the five class values happen to be distinct today.
      // They are two separate label spaces, and a table that only reads
      // correctly because of a coincidence is one schema change from misleading.
      `\`${axis.axis}\``,
      `\`${c.label}\``,
      String(c.support),
      String(c.predictedCount),
      String(c.truePositives),
      formatProportion(c.precision, { withN: false }),
      formatProportion(c.recall, { withN: false }),
      c.f1.toFixed(3),
    ]),
  )

  return [
    markdownTable(
      ['axis', 'class', 'support', 'predicted', 'correct', 'precision', 'recall', 'F1'],
      rows,
      ['left', 'left', 'right', 'right', 'right', 'right', 'right', 'right'],
    ),
    '',
    '`support` is how many fixtures genuinely are that class; `predicted` is how often the',
    'classifier reached for it. A class with support and no correct predictions has an F1 of 0 and',
    'is invisible in the accuracy figure above — which is the reason macro-F1 is reported next to',
    'it.',
  ].join('\n')
}

/**
 * What is in this slice and what is being withheld from it.
 *
 * Present in every report, including the held-out one, because the question
 * "what did this number *not* see" has to be answerable from the report a
 * reader has open rather than by finding the other one.
 */
function renderSlices(evaluation: Evaluation): string {
  const { composition, options } = evaluation
  const totals = composition.reduce(
    (sum, row) => ({ dev: sum.dev + row.dev, holdout: sum.holdout + row.holdout }),
    { dev: 0, holdout: 0 },
  )
  const size = totals.dev + totals.holdout
  const empty = emptyHoldoutBuckets(composition)

  const rows = composition.map((row) => [
    `\`${row.bucket}\``,
    String(row.total),
    String(row.dev),
    String(row.holdout),
  ])
  rows.push([
    '**total**',
    `**${String(size)}**`,
    `**${String(totals.dev)}**`,
    `**${String(totals.holdout)}**`,
  ])

  return [
    `This report scores the \`${options.slice}\` slice.`,
    '',
    markdownTable(['bucket', 'total', 'dev', 'held out'], rows, [
      'left',
      'right',
      'right',
      'right',
    ]),
    '',
    `A fixture's slice is a pure function of its name — the first 32 bits of its SHA-256, held out`,
    `below ${(HOLDOUT_SHARE * 100).toFixed(0)}%. Nothing about the rest of the dataset enters into it, so adding, removing or`,
    'renaming any other fixture cannot move it. That property is worth more than an exact 80/20:',
    'a fixture silently changing slice would invalidate every held-out number ever published, and',
    'would do it without any visible failure.',
    '',
    `The realised split is ${String(totals.holdout)} of ${String(size)} — ${pct(totals.holdout, size)}, against a ${(HOLDOUT_SHARE * 100).toFixed(0)}% target. That gap is`,
    'ordinary binomial variance at this size, not a defect in the rule, and it narrows as the',
    'dataset grows towards the 60 fixtures the methodology targets.',
    ...(empty.length === 0
      ? []
      : [
          '',
          `**Held-out results currently say nothing about ${empty.map((b) => `\`${b}\``).join(', ')}** —`,
          'no fixture from that bucket is held out. A bucket of four has a 41% chance of that at a',
          '20% share, so it is expected rather than surprising, but it does bound what a held-out',
          'number can be read to mean.',
        ]),
  ].join('\n')
}

const pct = (part: number, whole: number): string =>
  whole === 0 ? 'n/a' : `${((part / whole) * 100).toFixed(0)}%`

/**
 * How often the held-out slice has been looked at.
 *
 * This is the number that decides whether the held-out figure above still means
 * anything. Every look leaks a little of the slice into the next prompt
 * revision, so a set consulted freely is a development set with extra steps —
 * and the erosion is invisible unless somebody counts.
 */
function renderHoldoutUsage(context: HoldoutContext): string {
  const warning = overuseWarning(context.overuse)

  return [
    `Last evaluated: **${context.lastEvaluated ?? 'never'}** · ` +
      `${String(context.overuse.within)} evaluation(s) in the last ${String(context.overuse.windowDays)} days · ` +
      `limit ${String(context.overuse.limit)}`,
    '',
    `Every run is appended to [\`${HOLDOUT_LOG}\`](${HOLDOUT_LOG.replace('eval/', '')}), which is committed. A log kept`,
    'outside version control would be advisory in the worst way — absent on a fresh clone, and',
    'clearable by deleting a file nobody reviews.',
    ...(warning === null
      ? []
      : [
          '',
          '> [!WARNING]',
          ...warning.split('\n').map((line) => (line === '' ? '>' : `> ${line}`)),
        ]),
  ].join('\n')
}

function renderPerFixture(fixtures: EvaluatedFixture[]): string {
  const rows = fixtures.map((f) => {
    const { judgement: j } = f
    const ownerOk = j.predicted.owner === j.actual.owner
    const determinismOk = j.predicted.determinism === j.actual.determinism
    return [
      `\`${j.name}\``,
      `\`${f.labels.bucket}\``,
      `${j.actual.owner} / ${j.actual.determinism}`,
      `${j.predicted.owner} / ${j.predicted.determinism}`,
      ownerOk && determinismOk ? '✓' : ownerOk || determinismOk ? '½' : '✗',
      f.confidence.toFixed(2),
    ]
  })

  return [
    '<details>',
    '<summary>All fixtures, ordered by name</summary>',
    '',
    markdownTable(['fixture', 'bucket', 'ground truth', 'predicted', '', 'conf.'], rows, [
      'left',
      'left',
      'left',
      'left',
      'left',
      'right',
    ]),
    '',
    '`½` means one axis right and one wrong — a fixture that counts towards both axis accuracies',
    'and towards neither joint accuracy nor a usable answer.',
    '',
    '</details>',
  ].join('\n')
}

const HOW_TO_READ = (options: Options): string =>
  [
    '**Joint accuracy is the number.** Both axes correct on the same fixture. Either axis alone',
    'overstates how often the classifier produces something a developer could act on.',
    '',
    '**Read the interval, not the point estimate.** At this dataset size the interval is wide',
    'enough that a movement of several percentage points between runs means nothing.',
    ...(options.classifier === 'agent'
      ? [
          'To compare the two classifiers, read the interval of the delta. Both answered the same',
          'fixtures, so it is narrower than the two separate intervals suggest.',
        ]
      : ['Comparisons are only meaningful when the intervals do not overlap.']),
    '',
    '**The interval is not a generalisation claim.** The dataset is stratified by design, so it',
    'answers "how much would this move on a different set of fixtures built the same way" — not',
    '"how would this do on CI failures in general". That second question is out of scope, and',
    '`docs/limitations-and-guardrails.md` says why.',
    '',
    `**Regenerate with** \`${commandFor(options)}\`.`,
    'Full methodology: [`docs/eval-methodology.md`](../docs/eval-methodology.md).',
  ].join('\n')

/** Prettier is the final authority on layout, so the committed file always passes `format:check`. */
export async function buildReport(evaluation: Evaluation): Promise<string> {
  return format(renderReport(evaluation), { parser: 'markdown' })
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/** The help for the flags every paid command takes, so no two can describe them differently. */
export const PAID_FLAGS_USAGE = `    --estimate                    count every request with count_tokens and price the run,
                                  synchronous and batched; sends nothing to the model
    --batch                       send the run as one Message Batch, at half the price;
                                  re-run the same command to collect a batch it left running
    --max-usd=<dollars>           refuse to start when the worst case exceeds this, and
                                  send no request that would take the bill past it
    --wait=<minutes>              how long --batch waits before leaving the batch id
                                  saved and stopping          (default: ${String(PAID_DEFAULTS.waitMinutes)})`

export const PAID_USAGE = `  Runs that cost money (--classifier=agent with credentials; none of these runs in replay):

${PAID_FLAGS_USAGE}`

/**
 * Built from the same constants `parseArgs` applies, so the help cannot claim a
 * default the parser does not use — it said `--slice` defaulted to `all` while
 * the parser used `dev`, and `--n` to 1 while the agent got 5.
 */
export const USAGE = `
  npm run eval -- [options]

    --classifier=baseline|agent   which classifier to score   (default: ${DEFAULTS.classifier})
    --slice=dev|holdout|all       which fixtures to use       (default: ${DEFAULTS.slice})
    --n=<number>                  samples per fixture         (default: ${String(DEFAULT_SAMPLES.baseline)} baseline, ${String(DEFAULT_SAMPLES.agent)} agent)
    --gate                        verify the committed report is current and hold it to
                                  the thresholds in eval/gate.ts; writes nothing
    --reference=<git-ref>         what a regression is measured against (default: origin/main)
    --out=<path>                  where to write              (default: ${REPORT_PATHS.baseline.dev},
                                  or ${REPORT_PATHS.agent.dev} for the agent)

${PAID_USAGE}
`

export async function main(argv: string[], deps: PaidRunDeps = {}): Promise<number> {
  let options: Options
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`\n  ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    return 2
  }

  const blocked = unsupported(options)
  if (blocked !== null) {
    console.error(['', indent(blocked), ''].join('\n'))
    return 2
  }

  if (options.samples > 1 && options.classifier === 'baseline') {
    console.log(
      `\n  Note: the baseline is deterministic, so --n=${String(options.samples)} would produce ${String(options.samples)} identical runs.\n  Sampling only means something once a model is involved.\n`,
    )
  }

  if (options.estimate) {
    try {
      console.log(`\n${await runEstimate(evalRun(options), deps)}\n`)
      return 0
    } catch (error) {
      console.error(
        `\n  No estimate.\n\n${indent(error instanceof Error ? error.message : String(error))}\n`,
      )
      return 1
    }
  }

  const metricsPath = metricsPathFor(options)
  let evaluation: Evaluation
  let reference: MetricsSnapshot | null = null
  try {
    // Read before anything is scored. After a paid run it is too late to learn
    // that the log it belongs in is broken, or that the gate has no reference.
    if (consultsHoldout(options.slice)) readHoldoutLog()
    if (options.gate) reference = readReferenceSnapshot(metricsPath, options.reference)
    evaluation = await evaluatePaid(options, deps)
  } catch (error) {
    // A run that could not finish is not a threshold failure and not a usage
    // error, and the difference matters to whoever reads the exit code. What it
    // needs is the message: a cassette miss, a budget ceiling and a refusal each
    // already say exactly what to do next, and wrapping them in a stack trace
    // buries the one line that helps.
    console.error(
      `\n  The evaluation could not finish.\n\n${indent(failureMessage(error, options))}\n`,
    )
    return 1
  }

  // Reading the held-out slice is the act being recorded, so the run is logged
  // before the report is rendered — the report then states the usage including
  // itself, which is the number that decides how much its own figure is worth.
  //
  // `--gate` is excluded: it re-derives an evaluation that was already recorded
  // when the report was written, and counting a verification as a consultation
  // would let CI exhaust the budget on work nobody chose to do.
  if (consultsHoldout(options.slice) && !options.gate) {
    const runs = appendHoldoutRun({
      date: isoDate(new Date()),
      datasetRevision: evaluation.datasetRevision,
      slice: options.slice,
      n: evaluation.metrics.n,
      jointAccuracy: evaluation.metrics.joint.point,
      classifier: options.classifier,
      promptVersion: evaluation.classifier.promptVersion,
    })
    evaluation.holdout = { lastEvaluated: lastEvaluated(runs), overuse: overuse(runs, new Date()) }
  } else if (consultsHoldout(options.slice)) {
    const runs = readHoldoutLog()
    evaluation.holdout = { lastEvaluated: lastEvaluated(runs), overuse: overuse(runs, new Date()) }
  }

  const report = await buildReport(evaluation)

  const warning = evaluation.holdout ? overuseWarning(evaluation.holdout.overuse) : null
  if (warning !== null) {
    console.warn(
      `\n  ${warning
        .split('\n')
        .map((l) => (l === '' ? '' : l))
        .join('\n  ')}\n`,
    )
  }

  const current = snapshot(
    evaluation.metrics,
    quadrantBreakdown(
      evaluation.fixtures.filter((f) => !f.labels.lowConfidenceGroundTruth).map((f) => f.judgement),
    ),
    {
      classifier: options.classifier,
      promptVersion: evaluation.classifier.promptVersion,
      slice: options.slice,
      datasetRevision: evaluation.datasetRevision,
      // Null rather than 1 when nothing was sampled. A single run of a
      // deterministic classifier agrees with itself trivially, and recording
      // that as a perfect score would let the self-consistency floor pass on
      // evidence nobody gathered.
      selfConsistency: evaluation.sampling.samples > 1 ? evaluation.sampling.selfConsistency : null,
      costPerFixtureUsd: gatedCost(evaluation),
      rootCauseThreshold: evaluation.threshold.value,
    },
  )
  const metrics = `${JSON.stringify(current, null, 2)}\n`

  if (options.gate) {
    const committed = readCommitted(options.out)
    // The metrics as well as the report: the pipeline acts on a number in them,
    // so an edit there changes behaviour without changing a word anybody reads.
    const stale =
      committed !== report
        ? options.out
        : readCommitted(metricsPath) !== metrics
          ? metricsPath
          : null
    if (stale === null) {
      console.log(`\n  ${options.out} is up to date.\n`)

      // Freshness only says the report matches the code. The thresholds say
      // whether the numbers it contains are allowed to merge.
      const gate = runGate({
        current,
        baseline:
          evaluation.control === null ? null : controlSnapshot(evaluation, evaluation.control),
        reference,
        unpricedModels: evaluation.cost.unpricedModels,
      })
      console.log(`  Thresholds against \`${options.reference}\`:\n`)
      console.log(`${renderGateReport(gate)}\n`)
      return gate.failed ? 1 : 0
    }
    const cause =
      readCommitted(stale) === null
        ? ['  The file is missing entirely.']
        : [
            '  Either the classifier changed and the file was not regenerated, or it was',
            '  edited by hand. Both are fixed the same way:',
          ]

    console.error(
      [
        '',
        `  ${stale} does not match what this run produces.`,
        '',
        ...cause,
        '',
        `    ${commandFor(options)}`,
        '',
        '  Then commit the diff. The diff is the record of what moved.',
        '',
      ].join('\n'),
    )
    return 1
  }

  writeFileSync(options.out, report)
  writeFileSync(metricsPath, metrics)
  console.log(`\n  Wrote ${options.out} and ${metricsPath}`)
  console.log(`  ${costLine(evaluation)}\n`)
  return 0
}

/** What stopped a run, with the one flag that would have kept a batch from outliving it. */
export function failureMessage(error: unknown, { waitMinutes }: PaidOptions): string {
  const message = error instanceof Error ? error.message : String(error)
  return error instanceof BatchStillRunningError
    ? `${message}\n\nTo wait longer in one go, pass --wait=<minutes> (this run waited ${String(waitMinutes)}).`
    : message
}

/**
 * `evaluate`, after whatever a run that costs money has to do first.
 *
 * With `--batch`, the batch is collected — submitted, if nothing saved answers
 * it — and the run is scored through its results. With `--max-usd` alone, the
 * run is estimated, refused if its worst case does not fit, and capped request
 * by request. Otherwise this is `evaluate` exactly as it was, which is every
 * replay and every run that asked for neither.
 */
async function evaluatePaid(options: Options, deps: PaidRunDeps): Promise<Evaluation> {
  const env = deps.env === undefined ? {} : { env: deps.env }
  const prepared = options.classifier === 'agent' ? await prepareRun(evalRun(options), deps) : null
  const evaluation = await evaluate(
    options,
    prepared === null ? env : { ...env, transport: prepared.transport },
  )
  prepared?.settle()
  return evaluation
}

/** The control as the gate reads it: the same snapshot a baseline run of this slice records. */
const controlSnapshot = (evaluation: Evaluation, control: Control) =>
  snapshot(control.metrics, quadrantBreakdown(control.judgements), {
    classifier: 'baseline',
    promptVersion: null,
    slice: evaluation.options.slice,
    datasetRevision: evaluation.datasetRevision,
    selfConsistency: null,
    costPerFixtureUsd: null,
    rootCauseThreshold: null,
  })

/** Indents the text and not the blank lines — a trailing space shows up in captured output. */
export const indent = (text: string): string =>
  text
    .split('\n')
    .map((line) => (line === '' ? '' : `  ${line}`))
    .join('\n')

/** Follows `--out` when it was given, so a redirected run does not clobber the committed pair. */
function metricsPathFor(options: Options): string {
  return options.out === REPORT_PATHS[options.classifier][options.slice]
    ? METRICS_PATHS[options.classifier][options.slice]
    : options.out.replace(/\.md$/, '.metrics.json')
}

function readCommitted(path: string): string | null {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

if (process.argv[1]?.endsWith('run-eval.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
