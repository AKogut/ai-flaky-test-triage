import { cassetteFile, cassetteKey, type Cassette } from './cassettes.js'
import type { ModelRequest } from './transport.js'

/**
 * Do the committed cassettes still answer the questions the pipeline asks?
 *
 * This is the maintenance cost ADR-0005 accepted as its main downside, and it is
 * not a hypothetical: cassettes going stale is the **default** outcome unless
 * something checks. A prompt reworded, a model repinned, a context field added —
 * each silently invalidates every recording, and the failure surfaces as a demo
 * that stopped working for the next stranger who cloned the repository.
 *
 * The check is offline and free. It asks the agent to build the requests it
 * would send and compares their keys against the files on disk; nothing is
 * called. It compares *the agent's own* request builder rather than a copy,
 * because a check built on a second copy passes about requests nobody makes —
 * the failure it exists to prevent, relocated into itself.
 */

export interface Expectation {
  /** Where this request comes from — the eval harness, the demo — for the message. */
  source: string
  request: ModelRequest
}

export interface Missing {
  source: string
  key: string
  file: string
}

export interface Extra {
  key: string
  file: string
  promptVersion: string
  model: string
}

export interface Staleness {
  expected: number
  onDisk: number
  /** A request the pipeline would make with nothing recorded for it. Replay fails here. */
  missing: Missing[]
  /**
   * Recorded under a prompt version or a model the pipeline no longer uses.
   *
   * Explainable and expected after a version bump or a model change:
   * re-recording resolves it, and the old files are safe to delete once nothing
   * references their numbers.
   */
  stale: Extra[]
  /**
   * Recorded under the *current* version and model, and still unrequested.
   *
   * The alarming one. Same version, same model, different content means the
   * prompt text or the assembled context changed without the version being
   * bumped — which is exactly what `prompts/freeze.ts` refuses once numbers are
   * published, and what nobody notices before that.
   */
  orphaned: Extra[]
}

export function compare(
  expectations: readonly Expectation[],
  onDisk: readonly Cassette[],
  /**
   * The prompt version each agent runs under, and the models in use: the one of
   * each agent, and those the model tier study compares.
   */
  current: { promptVersions: readonly string[]; models: readonly string[] },
): Staleness {
  const wanted = new Map(
    expectations.map((expectation) => [cassetteKey(expectation.request), expectation]),
  )
  const recorded = new Map(onDisk.map((cassette) => [cassette.key, cassette]))

  const missing: Missing[] = []
  for (const [key, expectation] of wanted) {
    if (!recorded.has(key)) {
      missing.push({ source: expectation.source, key, file: cassetteFile(expectation.request) })
    }
  }

  const stale: Extra[] = []
  const orphaned: Extra[] = []
  for (const [key, cassette] of recorded) {
    if (wanted.has(key)) continue
    const extra: Extra = {
      key,
      file: `${cassette.promptVersion}.${key}.json`,
      promptVersion: cassette.promptVersion,
      model: cassette.model,
    }
    const sameEra =
      current.promptVersions.includes(cassette.promptVersion) &&
      current.models.includes(cassette.model)
    ;(sameEra ? orphaned : stale).push(extra)
  }

  const byKey = (a: { key: string }, b: { key: string }): number => a.key.localeCompare(b.key)
  return {
    expected: wanted.size,
    onDisk: recorded.size,
    missing: missing.sort((a, b) => a.source.localeCompare(b.source) || byKey(a, b)),
    stale: stale.sort(byKey),
    orphaned: orphaned.sort(byKey),
  }
}

export const isStale = (report: Staleness): boolean =>
  report.missing.length > 0 || report.stale.length > 0 || report.orphaned.length > 0

export const RECORD_COMMAND = 'npm run cassettes:record'

/** The ablation records its own answers, and buys only the ones that are not on disk. */
export const ABLATION_RECORD_COMMAND =
  'SENTRA_RECORD=1 npm run eval:ablation -- --batch --max-usd=<worst case>'

/**
 * So does the model tier study, one purchase at a time: a model on the development
 * slice, or the chosen one on the held-out slice, which is `<model> --slice=holdout`.
 */
export const modelTierRecordCommand = (purchase: string): string =>
  `SENTRA_RECORD=1 npm run eval:model-tier -- --model=${purchase} --batch --max-usd=<worst case>`

/** Who asks, for a request of the model tier study: which purchase is part of the answer. */
const MODEL_TIER_SOURCE = /^model-tier ([^:]+): /
export const modelTierSource = (purchase: string, label: string): string =>
  `model-tier ${purchase}: ${label}`

/**
 * The commands that record what is missing, and nothing else.
 *
 * Recording the dataset pays for all of it again and replaces the answers its
 * published numbers rest on, so it is not the remedy when only answers of the
 * demo or of a study are missing. The dataset goes first: the ablation reuses
 * its answers.
 */
function remedies({ missing }: Staleness): string[] {
  const from = (asker: string): number =>
    missing.filter(({ source }) => source.startsWith(`${asker} `)).length
  const [demo, ablation, tier] = [from('demo'), from('ablation'), from('model-tier')]
  const purchases = new Set(
    missing.flatMap(({ source }) => MODEL_TIER_SOURCE.exec(source)?.slice(1) ?? []),
  )
  const dataset = missing.length - demo - ablation - tier
  return [
    ...(dataset > 0 ? [RECORD_COMMAND] : demo > 0 ? [`${RECORD_COMMAND} -- --demo`] : []),
    ...(ablation > 0 ? [ABLATION_RECORD_COMMAND] : []),
    ...[...purchases].sort().map(modelTierRecordCommand),
  ]
}

/**
 * What went wrong and what fixes it.
 *
 * Every branch ends with a remedy on purpose. A maintenance check that
 * explains a problem and leaves the reader to work out the remedy is a check
 * they learn to skim. When every request has its answer the remedy is to delete
 * the files left over: a command that records would pay for answers already here.
 */
export function render(report: Staleness): string {
  if (!isStale(report)) {
    return report.expected === 0
      ? 'No cassettes are recorded yet, and none are expected. Nothing to check.'
      : `All ${String(report.expected)} expected cassette(s) are present and current.`
  }

  const lines: string[] = [
    `Committed cassettes no longer match what the pipeline would ask for.`,
    `${String(report.expected)} request(s) expected, ${String(report.onDisk)} cassette(s) on disk.`,
    '',
  ]

  if (report.missing.length > 0) {
    lines.push(
      `Missing — replay fails on these (${String(report.missing.length)}):`,
      '',
      ...report.missing.slice(0, 10).map((row) => `  ${row.file}  ${row.source}`),
      ...more(report.missing.length),
      '',
    )
  }

  if (report.stale.length > 0) {
    lines.push(
      `Stale — recorded under a prompt version or model no longer in use (${String(report.stale.length)}):`,
      '',
      ...report.stale
        .slice(0, 10)
        .map((row) => `  ${row.file}  ${row.promptVersion}, ${row.model}`),
      ...more(report.stale.length),
      '',
    )
  }

  if (report.orphaned.length > 0) {
    lines.push(
      `Orphaned — current version and model, and nothing asks for them (${String(report.orphaned.length)}):`,
      '',
      ...report.orphaned.slice(0, 10).map((row) => `  ${row.file}`),
      ...more(report.orphaned.length),
      '',
      '  These are the ones worth reading twice. Same prompt version, same model, different',
      '  content means the prompt text or the assembled context changed without the version',
      '  being bumped — so any published number attributed to that version describes text',
      '  that no longer exists.',
      '',
    )
  }

  const commands = remedies(report)
  if (commands.length === 0) {
    lines.push(
      'Nothing is missing, so there is nothing to record. Delete these files and commit that.',
    )
  } else {
    lines.push('Re-record with:', '', ...commands.map((command) => `    ${command}`), '')
    lines.push('and commit what it writes.')
  }
  return lines.join('\n')
}

const more = (total: number): string[] => (total > 10 ? [`  … and ${String(total - 10)} more`] : [])
