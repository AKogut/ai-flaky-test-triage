import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AnthropicTransport,
  BASELINE_MODEL,
  CappedTransport,
  CassetteTransport,
  DEGRADATIONS,
  NO_SPEND,
  SpendCap,
  TokenBudget,
  UsageLedger,
  agentsOn,
  classifyWithBaseline,
  inputsFrom,
  listCassettes,
  measuredAccuracy,
  measuredThreshold,
  metricsFileFor,
  promptsBehind,
  renderHtmlReport,
  renderReport,
  resolveMode,
  runPipeline,
  spendLine,
  type Checkout,
  type Mode,
  type PipelineDeps,
  type ReportInput,
  type Spend,
  type Transport,
  type TriagedTest,
} from '@sentra/agents'
import { parseAnalysis, selectForTriage, type Analysis } from '@sentra/contracts'
import { tokenBudget, unreachable } from '@sentra/eval'
import { CURRENT_PROMPT } from '@sentra/prompts'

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
 * The run is the pipeline's own as well as the report. `runPipeline` drives the
 * three agents over the bundle exactly as `agents:analyze` drives them over a CI
 * run, and `renderReport` writes the document CI posts on a pull request, with a
 * notice at the top saying where it came from.
 */

export const DEMO_DIR = 'demo'
export const OUTPUT = 'report.md'
export const PAGE = 'triage-report.html'

interface DemoDeps {
  /** Injected so a test can drive replay, record or live without touching the process. */
  env?: NodeJS.ProcessEnv
  read?: (path: string) => string
  write?: (path: string, contents: string) => void
  log?: (message: string) => void
  cassettes?: () => number
  /** What sits behind the recordings. The network, unless a test says otherwise. */
  transport?: Transport
  /** While recording: keep the answers already on disk and pay only for the missing ones. */
  keepRecorded?: boolean
  /** A ceiling in dollars on what this run may be billed. None unless a caller sets one. */
  maxUsd?: number
}

export interface Chosen {
  classifier: 'baseline' | 'agent'
  why: string
  /** The footer's model line, worded to say whether a model was called just now. */
  model: string
}

/**
 * Replay, unless `SENTRA_LIVE=1` or `SENTRA_RECORD=1` asks for a paid run.
 *
 * Everywhere else a key in the environment means a live run. The README promises
 * that the demo needs no key and no network, and somebody who has one exported
 * for other work should not be billed for believing it.
 */
export const demoMode = (env: NodeJS.ProcessEnv): Mode =>
  resolveMode({
    SENTRA_REPLAY: env.SENTRA_REPLAY,
    SENTRA_RECORD: env.SENTRA_RECORD,
    SENTRA_LIVE: env.SENTRA_LIVE,
  })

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
      why: `${mode === 'record' ? 'SENTRA_RECORD' : 'SENTRA_LIVE'}=1 is set, so this run is live (${mode}) and costs money`,
      model: 'the agents, live',
    }
  }
  return cassettes > 0
    ? {
        classifier: 'agent',
        why: `replaying ${String(cassettes)} recorded response(s) — no network, no key, no cost`,
        model: 'the agents, replayed from recorded responses',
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
  const accuracy = measuredAccuracy(
    metrics,
    chosen.classifier === 'baseline'
      ? { classifier: 'baseline' }
      : { classifier: 'agent', promptVersion: CURRENT_PROMPT.triage },
  )

  const provenance =
    `Produced by npm run demo with the **${chosen.classifier}** classifier — ${chosen.why}. ` +
    'This output is advisory; how its accuracy is measured is in eval/report.md.'
  const notices = [provenance]
  if (chosen.classifier === 'baseline') notices.push(DEGRADATIONS.baselineOnly)
  if (analysis.historySource === 'unreadable') notices.push(DEGRADATIONS.unreadableHistory)
  else if (!analysis.historyAvailable) notices.push(DEGRADATIONS.noHistory)

  return {
    triaged: rows,
    commitSha: analysis.commitSha,
    branch: analysis.branch,
    runId: analysis.runId,
    models: [chosen.model],
    promptVersions: promptsBehind(rows),
    spend,
    notices,
    ...(accuracy === undefined ? {} : { accuracy }),
  }
}

/** The bundled CI run: what failed, what changed, and the repository it failed in. */
export interface Bundle {
  analysis: Analysis
  diff: string
  checkout: Checkout
}

export function loadBundle(read: (path: string) => string): Bundle {
  const source = (path: string): string => read(join(DEMO_DIR, 'sources', path))
  return {
    analysis: parseAnalysis(
      JSON.parse(read(join(DEMO_DIR, 'analysis.json'))),
      join(DEMO_DIR, 'analysis.json'),
    ),
    diff: read(join(DEMO_DIR, 'diff.patch')),
    checkout: {
      read: source,
      // A missing source is an ordinary state in production too — a renamed
      // file, a shallow checkout — and the prompt then says it is not available.
      exists: (path) => {
        try {
          source(path)
          return true
        } catch {
          return false
        }
      },
    },
  }
}

/**
 * The pipeline over the bundle, on whatever transport and threshold it is given.
 *
 * `cassettes:check` runs it too, on a transport that answers from disk, to learn
 * which requests this run makes. So the check cannot expect a request the demo
 * does not send, or miss one it does.
 */
export const demoPipeline = (
  { analysis, diff, checkout }: Bundle,
  transport: Transport,
  run: Pick<PipelineDeps, 'threshold' | 'budget' | 'concurrency'>,
): PipelineDeps => ({
  ...agentsOn(transport, checkout),
  ...inputsFrom(analysis, { diff }, checkout),
  ...run,
})

/**
 * The threshold a recording is made at: every `app_code` verdict gets its root
 * cause and fix recorded, whatever its confidence.
 *
 * The threshold in force is read from the evaluation and moves when the dataset
 * is scored again. Recorded at that number, the demo would need new recordings,
 * or hold ones nothing asks for, each time it moved. Recorded at zero, replay
 * has an answer at any threshold.
 */
export const RECORD_THRESHOLD = 0

async function runAgents(
  bundle: Bundle,
  mode: Mode,
  threshold: number | null,
  deps: DemoDeps,
): Promise<{ rows: TriagedTest[]; spend: Spend; billed: Spend }> {
  // Two ledgers, because a recording that keeps what is on disk answers some
  // requests from there. The first is what the answers cost, whenever they were
  // bought; the second is what this run is billed, and what the cap is about.
  const ledger = new UsageLedger()
  const billed = new UsageLedger()
  const live = metered(deps.transport ?? network(mode), billed)
  const transport = new CassetteTransport(
    deps.maxUsd === undefined
      ? live
      : new CappedTransport(live, new SpendCap(deps.maxUsd, () => billed.spend.usd)),
    { mode, keepRecorded: deps.keepRecorded === true },
  )

  const { triaged } = await runPipeline(
    bundle.analysis,
    demoPipeline(bundle, transport, {
      threshold: mode === 'record' ? RECORD_THRESHOLD : threshold,
      budget: new TokenBudget(tokenBudget(deps.env ?? process.env, mode), ledger),
      // The cap is read from the ledger, and two calls in flight would each be
      // admitted without seeing what the other is about to cost.
      ...(deps.maxUsd === undefined ? {} : { concurrency: 1 }),
    }),
  )

  // The pipeline turns a failed call into a gap in the report, which is right for
  // a busy API and wrong here: replay has every answer on disk, so a gap is a
  // broken checkout, and a recording with a gap in it did not record.
  const lost = triaged.map((row) => row.unclassified ?? row.unexplained).find((gap) => gap)
  if (lost !== undefined && mode !== 'live') throw new Error(lost.detail)
  return { rows: triaged, spend: ledger.spend, billed: billed.spend }
}

const network = (mode: Mode): Transport =>
  mode === 'replay' ? unreachable() : new AnthropicTransport()

/** The transport, with every response it returns written to a ledger of its own. */
const metered = (inner: Transport, ledger: UsageLedger): Transport => ({
  countInputTokens: (request) => inner.countInputTokens(request),
  send: async (request) => {
    const response = await inner.send(request)
    ledger.record({
      promptVersion: request.promptVersion,
      requestModel: request.model,
      model: response.model,
      result: 'answered',
      ...response.usage,
    })
    return response
  },
})

export async function main(deps: DemoDeps = {}): Promise<number> {
  const read = deps.read ?? ((path: string) => readFileSync(path, 'utf8'))
  const write = deps.write ?? ((path: string, text: string) => writeFileSync(path, text))
  const log = deps.log ?? console.log
  const countCassettes = deps.cassettes ?? (() => listCassettes().length)

  const bundle = loadBundle(read)
  const { analysis, diff, checkout } = bundle

  const mode = demoMode(deps.env ?? process.env)
  const chosen = pick(mode, countCassettes())
  const metrics = scores(read, chosen.classifier)

  log(banner(analysis.runId, chosen.why))

  const { rows, spend, billed } =
    chosen.classifier === 'baseline'
      ? {
          rows: selectForTriage(analysis).map((test): TriagedTest => {
            const { inputFor } = inputsFrom(analysis, { diff }, checkout)
            return { test, classification: classifyWithBaseline(inputFor(test)) }
          }),
          spend: NO_SPEND,
          billed: NO_SPEND,
        }
      : await runAgents(bundle, mode, measuredThreshold(metrics, CURRENT_PROMPT.triage), deps)

  const input = reportInput(analysis, chosen, rows, metrics, spend)
  write(OUTPUT, renderReport(input))
  write(PAGE, renderHtmlReport(input))

  const explained = rows.filter((row) => row.rootCause !== undefined).length
  log(`  Classified ${String(rows.length)} of ${String(analysis.tests.length)} tests.`)
  if (explained > 0) log(`  Found a root cause and suggested a fix for ${String(explained)}.`)
  if (mode !== 'replay') log(spendLine(billed))
  log(`  Wrote ${OUTPUT}, and the same to open in a browser: ${PAGE}.\n`)
  return 0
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
