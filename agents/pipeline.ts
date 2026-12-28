import {
  type AnalysedTest,
  type Analysis,
  type Classification,
  type ClassificationInput,
  type FixSuggestion,
  type RootCause,
} from '@sentra/contracts'
import type { SourceFile } from './context.js'
import { suggestFix, type FixSuggestionDeps } from './fix-suggestion.js'
import {
  BudgetExceededError,
  type CallRecord,
  type CallTelemetry,
  type TokenBudget,
} from './model-client.js'
import { findingsOf, type Finding } from './findings.js'
import { mapWithLimit, workList, type MapOptions } from './orchestrate.js'
import { rootCause, shouldInvestigate, type RootCauseDeps } from './root-cause.js'
import { describeEvidence } from './sanitise.js'
import { TransportError } from './transport.js'
import { triage, type TriageDeps } from './triage.js'

/**
 * The three agents, driven over one run's failures.
 *
 * Pure of IO and of transport construction: everything that talks to a network
 * arrives as a dependency, so this file can be driven end to end by a stub and
 * the interesting behaviour — ordering, budget exhaustion, per-test isolation —
 * is testable without a key.
 *
 * The shape worth noticing is that **a failed call is a row, not an exception**.
 * This pipeline analyses CI failures; being unavailable exactly when CI is
 * unhealthy would be a poor joke, and a run with forty failures where the
 * twelfth rate-limits should still deliver thirty-nine classifications and one
 * honest gap. #67 builds on this.
 *
 * **Every verdict comes before any hypothesis.** The run makes two passes: triage
 * over all the failures, then root cause and fix suggestion over the verdicts
 * that qualify. One pass would be simpler and would spend the token budget on
 * explaining the first failures while the last ones went unclassified, and a
 * verdict on every test is worth more than an essay on half of them. For the same
 * reason a hypothesis that fails costs its row the hypothesis and nothing else:
 * the verdict was already reached, and it stands.
 */

/**
 * Why something the report would have held is not there.
 *
 * Budget exhaustion is kept distinct from an API error: one means the run was
 * too big for its allowance, the other means something broke.
 */
export interface Gap {
  reason: 'budget' | 'error' | 'not-dispatched' | 'not-run'
  detail: string
}

export interface TriagedTest extends Finding {
  classification?: Classification
  rootCause?: RootCause
  fixSuggestion?: FixSuggestion
  /** Paths the root-cause agent named that the checkout does not have. */
  droppedFiles?: string[]
  /** Quoted evidence not present in what the model was shown. */
  unverifiedEvidence?: string[]
  /**
   * What was cut or redacted from the evidence the agents read, the source given
   * to root cause included when it ran. Absent for the baseline, which caps and
   * redacts nothing.
   */
  evidenceNotes?: string[]
  /**
   * Why this row has no classification.
   *
   * A missing row reads as "nothing was wrong with this test", which is the
   * opposite of the truth, so the gap is stated.
   */
  unclassified?: Gap
  /**
   * Why a verdict that qualified has no hypothesis, or a hypothesis no suggested
   * fix. Whichever is missing is the one that failed: the second waits for the
   * first. The classification is unaffected.
   */
  unexplained?: Gap
}

export interface PipelineResult {
  triaged: TriagedTest[]
  telemetry: CallTelemetry[]
  /** True when at least one test went unclassified, or a verdict unexplained, for any reason. */
  degraded: boolean
  /**
   * The first error of a run in which no call was answered: a rejected key, an
   * API that is down. Absent when there was one reply, or when it was the budget
   * that refused.
   */
  unanswered?: string
}

export interface PipelineDeps {
  /** Everything the triage agent needs, minus the per-test input. */
  triage: Omit<TriageDeps, 'budget'>
  /** Absent when the two agents after triage are not configured; then only triage runs. */
  rootCause?: Omit<RootCauseDeps, 'budget'>
  fixSuggestion?: Omit<FixSuggestionDeps, 'budget'>
  /**
   * Read off the calibration curve. `null` means no calibration has been
   * published, and then no hypothesis is produced at all — see `shouldInvestigate`.
   */
  threshold: number | null
  budget: TokenBudget
  /** Builds the classifier input for a test. Reads files, so the caller owns it. */
  inputFor: (test: AnalysedTest) => ClassificationInput
  /**
   * Source of the product code a failure ran through, for the two agents that
   * explain it. Reads files, so the caller owns it. Asked only for a verdict that
   * qualifies. Absent, they are told the source is unavailable.
   */
  sourceFor?: (test: AnalysedTest) => readonly SourceFile[]
  concurrency?: number
  onTelemetry?: (telemetry: CallTelemetry) => void
  /** Epoch milliseconds, for the time a run may take. Injected so a test needs no clock. */
  now?: () => number
  /** Every model call, however it ended — what the run's spans are built from. */
  onCall?: (call: CallRecord) => void
}

/** As many as are in flight at once by default, so one bad moment is not the whole sample. */
const SILENT_AFTER = 4

/**
 * How long a run may go on starting calls.
 *
 * The largest run measured took a few minutes. A call that has started can take 17 more,
 * four tries of four minutes, so this and not the limit of the job is what ends a slow run:
 * a job that is stopped has no report at all (#473).
 */
const MINUTES = 15

/** Whether any call of the run got a reply, readable or not. A refusal is one. */
const answered = (budget: TokenBudget): boolean =>
  budget.ledger.dispatches.some(({ model }) => model !== undefined)

/** A call that got no reply in all of its tries. A reply that could not be used is one. */
const unreachable = (error: unknown): boolean =>
  error instanceof TransportError && error.retryable && error.response === undefined

/** Budget exhaustion mid-run is expected; anything else is a fault worth naming as one. */
const gap = (error: unknown): Gap =>
  error instanceof BudgetExceededError
    ? { reason: 'budget', detail: error.message }
    : { reason: 'error', detail: (error as Error).message }

/** A row whose verdict was reached, with the input it was reached on. */
interface Verdict {
  row: TriagedTest
  input: ClassificationInput
  classification: Classification
}

export async function runPipeline(analysis: Analysis, deps: PipelineDeps): Promise<PipelineResult> {
  const work = findingsOf(workList(analysis))
  const telemetry: CallTelemetry[] = []
  const shared = {
    budget: deps.budget,
    onTelemetry: (t: CallTelemetry): void => {
      telemetry.push(t)
      deps.onTelemetry?.(t)
    },
    ...(deps.onCall === undefined ? {} : { onCall: deps.onCall }),
  }

  /**
   * Once the budget has refused a call, the run is over.
   *
   * `TokenBudget.reserve` throws *before* anything is sent, so the refusal
   * itself costs nothing — but every subsequent test would earn its own refusal,
   * and forty identical "budget exceeded" rows say less than one boundary and
   * thirty-nine "never reached". Checking `remaining > 0` instead would only
   * stop when the allowance landed on exactly zero, which it never does.
   */
  let exhausted = false
  let failures = 0
  let inARow = 0
  const gapFrom = (error: unknown): Gap => {
    if (error instanceof BudgetExceededError) exhausted = true
    else failures += 1
    if (unreachable(error)) inARow += 1
    return gap(error)
  }

  /**
   * Nor is anything gained by asking an API that has not answered once. Each call
   * has waited through its own retries by then, so a long list of failures would
   * hold the job for hours to say the same thing on every row. An API that did answer
   * and then stopped is the same, except that only calls without any reply count: a
   * request that the API refuses is about that request.
   */
  const now = deps.now ?? Date.now
  const started = now()
  const why = (): string | undefined => {
    if (exhausted) return 'the run reached its token budget'
    if (failures >= SILENT_AFTER && !answered(deps.budget)) return 'the model answered no call'
    if (inARow >= SILENT_AFTER) return 'the model stopped answering'
    if (now() - started >= MINUTES * 60_000) return `the run had taken ${String(MINUTES)} minutes`
    return undefined
  }
  // The first reason stands. A call that was in flight may still be answered after it.
  let stopped: string | undefined
  const notDispatched = (what: 'test' | 'verdict'): Gap => ({
    reason: 'not-dispatched',
    detail: `${stopped ?? 'the run ended'} before this ${what} was reached`,
  })

  const options: MapOptions = {
    ...(deps.concurrency === undefined ? {} : { concurrency: deps.concurrency }),
    shouldContinue: () => (stopped ??= why()) === undefined,
  }

  const verdicts: Verdict[] = []
  const { results } = await mapWithLimit(
    work,
    async (finding): Promise<TriagedTest> => {
      try {
        const input = deps.inputFor(finding.test)
        const triaged = await triage(input, { ...deps.triage, ...shared })
        inARow = 0
        const row: TriagedTest = {
          ...finding,
          classification: triaged.classification,
          unverifiedEvidence: triaged.unverifiedEvidence,
          evidenceNotes: describeEvidence(triaged.bundle.evidence),
        }
        verdicts.push({ row, input, classification: triaged.classification })
        return row
      } catch (error) {
        // One call that fails is one row. Never a dead pipeline.
        return { ...finding, unclassified: gapFrom(error) }
      }
    },
    options,
  )

  const triaged = work.map(
    (finding, index): TriagedTest =>
      results[index] ?? {
        ...finding,
        unclassified: notDispatched('test'),
      },
  )

  if (deps.rootCause !== undefined) {
    // In the work order, not the order the verdicts came back in: if the budget
    // runs out here too, what it was spent on must not depend on the network.
    const qualified = verdicts
      .filter(({ classification }) => shouldInvestigate(classification, deps.threshold))
      .sort((a, b) => triaged.indexOf(a.row) - triaged.indexOf(b.row))
    const investigate = explainer(deps.rootCause, deps.fixSuggestion, deps.sourceFor, shared)

    const { skipped } = await mapWithLimit(
      qualified,
      async (verdict) => {
        try {
          await investigate(verdict)
          inARow = 0
        } catch (error) {
          verdict.row.unexplained = gapFrom(error)
        }
      },
      options,
    )
    for (const index of skipped) {
      const row = qualified[index]?.row
      if (row !== undefined) row.unexplained = notDispatched('verdict')
    }
  }

  const first = triaged.find((row) => row.unclassified?.reason === 'error')?.unclassified
  return {
    triaged,
    telemetry,
    ...(first !== undefined && !exhausted && !answered(deps.budget)
      ? { unanswered: first.detail }
      : {}),
    degraded: triaged.some(
      (row) => row.unclassified !== undefined || row.unexplained !== undefined,
    ),
  }
}

/**
 * Root cause, then a suggested fix, written onto the verdict's row as each
 * arrives — so a fix that fails leaves the hypothesis it was for.
 */
function explainer(
  causeDeps: NonNullable<PipelineDeps['rootCause']>,
  fixDeps: PipelineDeps['fixSuggestion'],
  sourceFor: PipelineDeps['sourceFor'],
  shared: Pick<RootCauseDeps, 'budget' | 'onTelemetry' | 'onCall'>,
): (verdict: Verdict) => Promise<void> {
  return async ({ row, input, classification }) => {
    const implicatedSource = sourceFor?.(row.test) ?? []
    const found = { ...input, classification, implicatedSource }

    const cause = await rootCause(found, { ...causeDeps, ...shared })
    row.rootCause = cause.rootCause
    row.droppedFiles = cause.droppedFiles
    // The same evidence triage read, and the source. So this says everything the
    // triage notes did.
    row.evidenceNotes = describeEvidence(cause.bundle.evidence)

    if (fixDeps === undefined) return
    const fix = await suggestFix(
      { ...found, rootCause: cause.rootCause },
      { ...fixDeps, ...shared },
    )
    row.fixSuggestion = fix.suggestion
  }
}
