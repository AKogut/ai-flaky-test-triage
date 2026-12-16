import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BASELINE_MODEL,
  DEGRADATIONS,
  NO_SPEND,
  listCassettes,
  measuredAccuracy,
  metricsFileFor,
  renderReport,
  resolveMode,
  type Mode,
  type ReportInput,
  type Spend,
  type TriagedTest,
} from '@sentra/agents'
import {
  parseAnalysis,
  selectForTriage,
  type AnalysedTest,
  type Analysis,
  type ClassificationInput,
} from '@sentra/contracts'
import { chooseClassifier, type ClassifierDeps } from '@sentra/eval'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'

/**
 * `npm run demo` — the pipeline, end to end, on a clean clone.
 *
 * This is the README's headline claim and the reason replay exists. Somebody
 * evaluating this repository will not provision an API key; if the demo needs
 * one, the project is unreadable to the audience it was written for. So: no key,
 * no network, no build, no configuration, and a real `report.md` at the end.
 *
 * **It is honest about what it is showing.** Replay proves the plumbing — the
 * bundle, the fences, the schema, the report — not the model's behaviour today.
 * A demo that implied a live classification had just happened would be the same
 * kind of quiet dishonesty this project spends its time removing elsewhere, so
 * the banner says which classifier ran and why.
 *
 * The report is the pipeline's own. `renderReport` in `agents/report.ts` writes
 * it from the same kind of input `agents:analyze` builds, so what the demo
 * leaves in `report.md` is the document CI posts on a pull request, with a
 * notice at the top saying where it came from.
 */

export const DEMO_DIR = 'demo'
export const OUTPUT = 'report.md'

interface DemoDeps extends ClassifierDeps {
  /** Injected so a test can drive replay, record or live without touching the process. */
  read?: (path: string) => string
  write?: (path: string, contents: string) => void
  log?: (message: string) => void
  cassettes?: () => number
}

export interface Chosen {
  classifier: 'baseline' | 'agent'
  why: string
  /** The footer's model line. The classifier does not tell the demo its model's name. */
  model: string
}

/**
 * Which classifier the demo can actually run.
 *
 * Replay needs cassettes, and a checkout without them still has to run: failing
 * there is the one thing this script exists not to do. So it falls back to the
 * baseline heuristic and says so in the banner and in the report. A degraded run
 * that announces itself is worth more than a broken one, and far more than a
 * polished one that quietly ran something else.
 */
export function pick(mode: Mode, cassettes: number): Chosen {
  if (mode !== 'replay') {
    return {
      classifier: 'agent',
      why: `credentials are present, so this run is live (${mode}) and costs money`,
      model: 'the triage agent, live',
    }
  }
  return cassettes > 0
    ? {
        classifier: 'agent',
        why: `replaying ${String(cassettes)} recorded response(s) — no network, no key, no cost`,
        model: 'the triage agent, replayed from recorded responses',
      }
    : {
        classifier: 'baseline',
        why: 'no recorded responses were found, so the model-free baseline ran instead',
        model: BASELINE_MODEL,
      }
}

/**
 * What the report writer is given.
 *
 * The same `ReportInput` `agents:analyze` builds, with one notice of its own in
 * front: which classifier the demo ran and why, on one line, because the example
 * page is labelled from it. `metrics` is what `npm run eval` recorded for the
 * classifier that ran, or null when there is none, and the footer quotes it only
 * for that classifier.
 */
export function reportInput(
  analysis: Analysis,
  chosen: Chosen,
  rows: readonly TriagedTest[],
  metrics: string | null,
  spend: Spend,
): ReportInput {
  const triage = loadPrompt(CURRENT_PROMPT.triage).version
  const accuracy = measuredAccuracy(
    metrics,
    chosen.classifier === 'baseline'
      ? { classifier: 'baseline' }
      : { classifier: 'agent', promptVersion: triage },
  )

  const provenance =
    `Produced by npm run demo with the **${chosen.classifier}** classifier — ${chosen.why}. ` +
    'This output is advisory; how its accuracy is measured is in [eval/report.md](eval/report.md).'
  const notices = [provenance]
  if (chosen.classifier === 'baseline') notices.push(DEGRADATIONS.baselineOnly)
  if (analysis.historySource === 'unreadable') notices.push(DEGRADATIONS.unreadableHistory)
  else if (!analysis.historyAvailable) notices.push(DEGRADATIONS.noHistory)

  return {
    triaged: rows,
    commitSha: analysis.commitSha,
    branch: analysis.branch,
    runId: analysis.runId,
    model: chosen.model,
    promptVersions: { triage },
    spend,
    notices,
    ...(accuracy === undefined ? {} : { accuracy }),
  }
}

export async function main(deps: DemoDeps = {}): Promise<number> {
  const read = deps.read ?? ((path: string) => readFileSync(path, 'utf8'))
  const write = deps.write ?? ((path: string, text: string) => writeFileSync(path, text))
  const log = deps.log ?? console.log
  const countCassettes = deps.cassettes ?? (() => listCassettes().length)

  const analysis = parseAnalysis(
    JSON.parse(read(join(DEMO_DIR, 'analysis.json'))),
    join(DEMO_DIR, 'analysis.json'),
  )
  const diff = read(join(DEMO_DIR, 'diff.patch'))

  const mode = resolveMode(deps.env ?? process.env)
  const chosen = pick(mode, countCassettes())
  const classifier = chooseClassifier(chosen.classifier, deps)

  log(banner(analysis.runId, chosen.why))

  const failing = selectForTriage(analysis)
  const rows: TriagedTest[] = []
  for (const subject of failing) {
    const input: ClassificationInput = {
      subject,
      diff,
      historyAvailable: analysis.historyAvailable,
      ...source(read, subject),
    }
    rows.push({ test: subject, classification: await classifier.classify(input, 0) })
  }

  const spend = chosen.classifier === 'baseline' ? NO_SPEND : classifier.ledger.spend
  write(
    OUTPUT,
    renderReport(reportInput(analysis, chosen, rows, scores(read, chosen.classifier), spend)),
  )

  log(`  Classified ${String(rows.length)} of ${String(analysis.tests.length)} tests.`)
  log(`  Wrote ${OUTPUT}.\n`)
  return 0
}

/** Read by the caller and passed in, so nothing under `agents/` touches the disk. */
function source(read: (path: string) => string, subject: AnalysedTest): { testSource?: string } {
  try {
    return { testSource: read(join(DEMO_DIR, 'sources', subject.result.file)) }
  } catch {
    // A missing source is an ordinary state in production too — a renamed file,
    // a shallow checkout — and the bundle says "not available" rather than
    // pretending it was considered.
    return {}
  }
}

/** Null when the file is not there. The footer then says the classifier has not been scored. */
function scores(read: (path: string) => string, classifier: Chosen['classifier']): string | null {
  try {
    return read(metricsFileFor(classifier))
  } catch {
    return null
  }
}

const banner = (runId: string, why: string): string =>
  [
    '',
    '  Sentra — flaky-test triage, end to end',
    '',
    `  Input:      ${DEMO_DIR}/analysis.json (bundled run ${runId})`,
    `  Classifier: ${why}`,
    '',
    '  Replay proves the plumbing — context assembly, the fences around untrusted',
    '  text, the forced output schema, the report — not what the model would say',
    '  today. The accuracy of whatever ran is measured separately, in eval/report.md,',
    '  and this report states it rather than asking you to assume it.',
    '',
  ].join('\n')

if (process.argv[1]?.endsWith('demo.ts') === true) {
  process.exitCode = await main()
}
