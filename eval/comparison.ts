import { markdownTable, quadrantBreakdown } from './confusion.js'
import {
  formatProportion,
  score,
  wilsonInterval,
  type Interval,
  type Judgement,
  type Metrics,
} from './metrics.js'

/**
 * The agent against the baseline, on the same fixtures.
 *
 * The delta is the result this project reports, so it gets an interval of its
 * own. Comparing the two accuracies by whether their intervals overlap would
 * throw away what makes the comparison strong: both classifiers answered the
 * same fixtures, so a fixture that is hard for both says nothing about which is
 * better. What carries the evidence is the fixtures where exactly one is right.
 *
 * **The rule for "beats" is fixed here: the interval's lower bound is above
 * zero.** It was written down before the first scored run (#38) finished, so
 * the number could not choose the test it is held to.
 */

/** What the control said about every fixture the headline counts, in the same order. */
export interface Control {
  judgements: Judgement[]
  metrics: Metrics
}

export const controlOf = (judgements: Judgement[]): Control => ({
  judgements,
  metrics: score(judgements),
})

export interface PairedDifference {
  n: number
  /** Right by both, by the agent alone, by the baseline alone, by neither. */
  both: number
  onlyAgent: number
  onlyBaseline: number
  neither: number
  /** Agent minus baseline, as a share of `n`. */
  point: number
  interval: Interval
}

/**
 * Newcombe's hybrid score interval for a difference between paired proportions
 * (Statistics in Medicine, 1998; his method 10).
 *
 * Built from the Wilson interval of each classifier, which every other figure
 * here already uses, and tightened by how strongly the two agree. The
 * continuity correction on that agreement is the method's own, and errs towards
 * a wider interval. The normal approximation is not used for the reason
 * `wilsonInterval` gives: at n = 31 it can claim certainty it has not got.
 */
export function pairedInterval(
  both: number,
  onlyAgent: number,
  onlyBaseline: number,
  neither: number,
): Interval {
  const n = both + onlyAgent + onlyBaseline + neither
  if (n === 0) return { lower: -1, upper: 1 }

  const agent = (both + onlyAgent) / n
  const baseline = (both + onlyBaseline) / n
  const a = wilsonInterval(both + onlyAgent, n)
  const b = wilsonInterval(both + onlyBaseline, n)

  const spread = Math.sqrt(
    (both + onlyAgent) * (onlyBaseline + neither) * (both + onlyBaseline) * (onlyAgent + neither),
  )
  const raw = both * neither - onlyAgent * onlyBaseline
  const corrected = raw > 0 ? Math.max(raw - n / 2, 0) : raw
  // One classifier right, or wrong, on everything leaves no agreement to measure.
  const phi = spread === 0 ? 0 : corrected / spread

  const side = (x: number, y: number): number =>
    Math.sqrt(Math.max(0, x * x - 2 * phi * x * y + y * y))

  const point = agent - baseline
  return {
    lower: Math.max(-1, point - side(agent - a.lower, b.upper - baseline)),
    upper: Math.min(1, point + side(a.upper - agent, baseline - b.lower)),
  }
}

export function pairedDifference(
  agent: readonly Judgement[],
  baseline: readonly Judgement[],
  correct: (judgement: Judgement) => boolean,
): PairedDifference {
  if (agent.length !== baseline.length) {
    throw new Error(
      `a paired comparison needs the same fixtures on both sides, got ${String(agent.length)} and ${String(baseline.length)}`,
    )
  }

  const counts = { both: 0, onlyAgent: 0, onlyBaseline: 0, neither: 0 }
  agent.forEach((mine, i) => {
    const theirs = baseline[i]
    if (theirs?.name !== mine.name) {
      throw new Error(`fixture ${mine.name} is paired with ${theirs?.name ?? 'nothing'}`)
    }
    const a = correct(mine)
    const b = correct(theirs)
    counts[a ? (b ? 'both' : 'onlyAgent') : b ? 'onlyBaseline' : 'neither'] += 1
  })

  const n = agent.length
  return {
    n,
    ...counts,
    point: n === 0 ? 0 : (counts.onlyAgent - counts.onlyBaseline) / n,
    interval: pairedInterval(counts.both, counts.onlyAgent, counts.onlyBaseline, counts.neither),
  }
}

export const jointCorrect = (j: Judgement): boolean => ownerCorrect(j) && determinismCorrect(j)
const ownerCorrect = (j: Judgement): boolean => j.predicted.owner === j.actual.owner
export const determinismCorrect = (j: Judgement): boolean =>
  j.predicted.determinism === j.actual.determinism

export type Outcome = 'agent' | 'baseline' | 'undecided'

/** Which side the evidence supports: an interval that clears zero, or neither. */
export function outcomeOf({ interval }: PairedDifference): Outcome {
  if (interval.lower > 0) return 'agent'
  if (interval.upper < 0) return 'baseline'
  return 'undecided'
}

// ---------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------

const signed = (x: number, digits: number): string =>
  `${x < 0 ? '−' : '+'}${Math.abs(x).toFixed(digits)}`

const points = (d: PairedDifference): string =>
  `${signed(d.point * 100, 1)}pp [${signed(d.interval.lower * 100, 1)} to ${signed(d.interval.upper * 100, 1)}]`

/** The headline table when the agent ran: both classifiers, and the difference. */
export function renderComparison(
  metrics: Metrics,
  judgements: readonly Judgement[],
  control: Control,
): string {
  const bare = { withN: false }
  const against = control.metrics
  const joint = pairedDifference(judgements, control.judgements, jointCorrect)
  const owner = pairedDifference(judgements, control.judgements, ownerCorrect)
  const determinism = pairedDifference(judgements, control.judgements, determinismCorrect)

  return [
    markdownTable(
      ['metric', 'baseline', 'agent', 'delta'],
      [
        [
          '**joint accuracy**',
          formatProportion(against.joint, bare),
          `**${formatProportion(metrics.joint, bare)}**`,
          `**${points(joint)}**`,
        ],
        [
          '`owner` accuracy',
          formatProportion(against.owner.accuracy, bare),
          formatProportion(metrics.owner.accuracy, bare),
          points(owner),
        ],
        [
          '`determinism` accuracy',
          formatProportion(against.determinism.accuracy, bare),
          formatProportion(metrics.determinism.accuracy, bare),
          points(determinism),
        ],
        [
          '`owner` macro-F1',
          against.owner.macroF1.toFixed(3),
          metrics.owner.macroF1.toFixed(3),
          signed(metrics.owner.macroF1 - against.owner.macroF1, 3),
        ],
        [
          '`determinism` macro-F1',
          against.determinism.macroF1.toFixed(3),
          metrics.determinism.macroF1.toFixed(3),
          signed(metrics.determinism.macroF1 - against.determinism.macroF1, 3),
        ],
      ],
      ['left', 'right', 'right', 'right'],
    ),
    '',
    `All figures over **n = ${String(metrics.n)}**, the same fixtures for both. Accuracies carry 95% Wilson`,
    'intervals. Deltas are in percentage points, with a 95% interval for a paired difference',
    '(Newcombe 1998, method 10). Macro-F1 has no interval here, so its delta is a point estimate.',
    '',
    VERDICT[outcomeOf(joint)],
    '',
    `On joint accuracy, both classifiers are right on ${String(joint.both)} fixtures and neither is on ${String(joint.neither)}.`,
    `The agent alone is right on ${String(joint.onlyAgent)}, the baseline alone on ${String(joint.onlyBaseline)}.`,
  ].join('\n')
}

const VERDICT: Record<Outcome, string> = {
  agent:
    '**The agent beats the baseline on joint accuracy.** The whole interval of the delta is above zero.',
  baseline:
    '**The baseline beats the agent on joint accuracy.** The whole interval of the delta is below zero.',
  undecided:
    '**Neither classifier is shown to be better on joint accuracy.** The interval of the delta includes\nzero, so this dataset cannot tell the two apart.',
}

/** Per quadrant, both classifiers. No delta interval: a quadrant holds too few fixtures for one to say much. */
export function renderQuadrantComparison(
  judgements: readonly Judgement[],
  control: Control,
): string {
  const against = quadrantBreakdown(control.judgements)
  const rows = quadrantBreakdown([...judgements])
  const cell = (row: (typeof rows)[number]): string =>
    row.support === 0
      ? 'n/a'
      : `${String(row.correct)} — ${formatProportion(row.accuracy, { withN: false })}`
  const hard = rows.find((row) => row.hard)?.support ?? 0

  return [
    markdownTable(
      ['quadrant', 'support', 'baseline', 'agent'],
      rows.map((row, i) => {
        const name = `\`${row.owner}\` + \`${row.determinism}\``
        const theirs = against[i]
        return [
          row.hard ? `**${name}**` : name,
          String(row.support),
          theirs === undefined ? 'n/a' : cell(theirs),
          cell(row),
        ]
      }),
      ['left', 'right', 'right', 'right'],
    ),
    '',
    'Each cell is the number right, then the accuracy with its interval. The bold row is the hard',
    'quadrant — an `app_code` defect that does not reproduce on rerun. It is the case this project',
    `exists for, and ${String(hard)} of the ${String(judgements.length)} fixtures here are in it.`,
  ].join('\n')
}
