import { z } from 'zod'
import type { MeasuredAccuracy } from './report.js'

/**
 * What the committed evaluation says about the classifier that ran: the accuracy
 * figure the report may quote, and the confidence its verdicts need before the
 * root-cause agent elaborates on them.
 *
 * The footer exists so that a verdict in a pull-request comment is not read as
 * ground truth. That only works if the number in it is the number for what
 * actually ran: quoting the model's score under a baseline report, or a score
 * recorded under a prompt that has since been replaced, is worse than quoting
 * nothing, because it is the one line a reader takes on trust.
 *
 * So the match is strict and every doubt resolves to silence. A missing file,
 * one that does not parse, one recorded for the other classifier or for another
 * prompt version — each leaves the footer saying the classifier is unscored,
 * which is true of the classifier that ran as far as this run can tell. The
 * threshold is held to the same match, and there silence means off.
 *
 * Pure: the caller reads the file and passes its contents in.
 */

/**
 * Where each classifier's dev-slice score is recorded, relative to the working directory.
 *
 * Two files, so each classifier can quote its own figure: the model where there
 * is a key, the baseline where there is none, such as a pull request from a
 * fork. `eval/run-eval.ts` writes both, and a test there holds the paths equal.
 */
export const metricsFileFor = (classifier: RanClassifier['classifier']): string =>
  classifier === 'agent' ? 'eval/metrics.json' : 'eval/baseline-metrics.json'

/** The same for the model where the repository holds no product, and triage has a prompt of its own. */
export const METRICS_WITHOUT_PRODUCT = 'eval/elsewhere-metrics.json'

/**
 * The part of the snapshot the footer needs.
 *
 * A mirror of `MetricsSnapshotSchema` in `eval/gate.ts`, not an import of it:
 * `eval` depends on `agents`, so importing back would be a cycle. Narrower on
 * purpose — the gate is the validator for the format, and this only has to be
 * sure of the fields it uses. Unknown keys are ignored rather than
 * refused, so a field added to the snapshot later does not silence the footer.
 */
const SnapshotSchema = z.object({
  version: z.literal(1),
  classifier: z.enum(['baseline', 'agent']),
  promptVersion: z.string().nullable().default(null),
  slice: z.string().min(1),
  n: z.number().int().positive(),
  joint: z.object({ point: z.number().min(0).max(1) }),
  rootCauseThreshold: z.number().min(0).max(1).nullable().default(null),
  /** What was scored: the golden dataset, or failures of a suite without its product. */
  scored: z.enum(['dataset', 'suite']).default('dataset'),
})
type Snapshot = z.infer<typeof SnapshotSchema>

/** What ran in this job: the baseline, or the model under one triage prompt. */
export type RanClassifier =
  { classifier: 'baseline' } | { classifier: 'agent'; promptVersion: string }

/**
 * The snapshot, if it is about the classifier that ran, and null if there is any
 * doubt. The one place that match is made, so the figure and the threshold
 * cannot come to different conclusions about the same file.
 *
 * `raw` is the file's contents, or null when it does not exist. Never throws:
 * a malformed metrics file is the eval job's problem to report, and turning it
 * into a failed triage run would fail a build over a footer.
 */
function snapshotFor(raw: string | null, ran: RanClassifier): Snapshot | null {
  if (raw === null) return null

  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }

  const parsed = SnapshotSchema.safeParse(json)
  if (!parsed.success) return null
  const snapshot = parsed.data

  if (snapshot.classifier !== ran.classifier) return null
  if (ran.classifier === 'agent' && snapshot.promptVersion !== ran.promptVersion) return null
  return snapshot
}

/** The figure for the classifier that ran, or undefined when there is none. */
export function measuredAccuracy(
  raw: string | null,
  ran: RanClassifier,
): MeasuredAccuracy | undefined {
  const snapshot = snapshotFor(raw, ran)
  if (snapshot === null) return undefined
  return {
    joint: snapshot.joint.point,
    n: snapshot.n,
    slice: snapshot.slice,
    classifier: snapshot.classifier,
    promptVersion: snapshot.promptVersion,
    ...(snapshot.scored === 'suite' && { ofASuite: true }),
  }
}

/**
 * The confidence an `app_code` verdict needs before root cause runs on it, or
 * null for "do not run it".
 *
 * Read from the evaluation of the triage prompt in use rather than written down
 * here. A threshold says that verdicts this confident were shown to be right
 * often enough, and that was shown about one prompt: under the next one the same
 * number is a guess. So a new prompt switches root cause and fix suggestion off
 * until it is scored, and the run that scores it switches them back on.
 *
 * Null as well when the evaluation derived no threshold, and in every snapshot
 * written before the field existed.
 */
export const measuredThreshold = (raw: string | null, promptVersion: string): number | null =>
  snapshotFor(raw, { classifier: 'agent', promptVersion })?.rootCauseThreshold ?? null
