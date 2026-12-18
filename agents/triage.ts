import {
  ClassificationSchema,
  type Classification,
  type ClassificationInput,
} from '@sentra/contracts'
import {
  assembleContext,
  renderContext,
  type ContextBundle,
  type ContextOptions,
  type Explained,
} from './context.js'
import {
  callModel,
  type CallDeps,
  type CallOptions,
  type CallRecord,
  type CallTelemetry,
  type ModelConfig,
  type TokenBudget,
} from './model-client.js'
import type { Transport } from './transport.js'

/**
 * The triage agent: one model call, one forced schema, no loop.
 *
 * It is deliberately small. Everything that decides how well it performs lives
 * somewhere else and is separately testable — the evidence in `context.ts`, the
 * wording in the current triage prompt, the retry policy in `model-client.ts`. What
 * is left here is the wiring, plus the one check that has nowhere else to live:
 * whether the model's quoted evidence is actually in its input.
 *
 * Pure, like the rest of the assembly path. The prompt arrives as a string
 * because reading it is the caller's job — `eslint.config.js` fails the build on
 * a filesystem import here, which is what keeps the whole path unit-testable
 * without a repository.
 *
 * **v1 is expected to be mediocre.** That is the point of having built the
 * harness first: its numbers are the baseline for v2, recorded rather than
 * iterated away, and the version that produced them is frozen the moment they
 * are published.
 */

export interface TriageDeps {
  transport: Transport
  /** The assembled system prompt. Loaded by the caller — see `@sentra/prompts`. */
  system: string
  /** Recorded in telemetry, in the cassette key, and beside the numbers in eval/report.md. */
  promptVersion: string
  config?: ModelConfig
  budget?: TokenBudget
  context?: ContextOptions
  onTelemetry?: (telemetry: CallTelemetry) => void
  /** Every call, however it ended. See `CallDeps.onCall`. */
  onCall?: (call: CallRecord) => void
  /**
   * Names the call site in errors and telemetry; defaults to the test under
   * triage. Never copied into a span, for that reason — a test title is text a
   * contributor wrote.
   */
  label?: string
  /**
   * Which of N self-consistency samples this is.
   *
   * Threaded down to the cassette key. Without it every sample of a fixture
   * replays the same recorded answer, and the harness reports perfect stability
   * for a classifier nobody measured.
   */
  sample?: number
}

export interface TriageResult {
  classification: Classification
  telemetry: CallTelemetry
  /** What the model was shown, so a wrong answer can be read against its evidence. */
  bundle: ContextBundle
  /**
   * Quoted fragments that are not in the input.
   *
   * Reported rather than rejected. A fabricated quotation is the most damaging
   * thing this agent can produce — it reads exactly like the ones that are real
   * — but the honest response to one is to measure how often it happens, not to
   * throw away an otherwise usable classification and hide the rate.
   * `eval/evidence.test.ts` measures it over the recorded answers.
   */
  unverifiedEvidence: string[]
}

/**
 * Which versions are given the page and the steps of the test, and where each is
 * told what they are.
 *
 * A version that is not here gets neither, and no word that one was left out. That
 * holds for those written before them: their requests must not change, because
 * published numbers rest on recorded answers to them.
 */
const EXPLAINED: Readonly<Partial<Record<string, Explained>>> = {
  'triage.v3': { pageSnapshot: 'prompt' },
  'triage.v4': { pageSnapshot: 'beside' },
  'triage.v5': { testSteps: 'beside', pageSnapshot: 'beside' },
}

/**
 * Everything a triage call is, before anything is sent.
 *
 * Split out so the cassette staleness check can compute the exact key this agent
 * would request without making the call — and, more importantly, without a
 * second copy of how the request is assembled. A check built on a copy passes
 * about requests nobody makes.
 */
export function triageOptions(
  input: ClassificationInput,
  deps: Pick<TriageDeps, 'system' | 'promptVersion' | 'context' | 'label' | 'sample'>,
): { options: CallOptions<Classification>; bundle: ContextBundle } {
  const explained = EXPLAINED[deps.promptVersion]
  const bundle = assembleContext(input, {
    ...deps.context,
    ...(explained !== undefined && { explained }),
  })
  return {
    bundle,
    options: {
      agent: 'triage',
      schema: ClassificationSchema,
      schemaName: 'classification',
      system: deps.system,
      prompt: renderContext(bundle),
      promptVersion: deps.promptVersion,
      label: deps.label ?? `triage ${input.subject.result.testId}`,
      ...(deps.sample !== undefined && { sample: deps.sample }),
    },
  }
}

export async function triage(input: ClassificationInput, deps: TriageDeps): Promise<TriageResult> {
  const { options, bundle } = triageOptions(input, deps)

  const call: CallDeps = {
    transport: deps.transport,
    ...(deps.config !== undefined && { config: deps.config }),
    ...(deps.budget !== undefined && { budget: deps.budget }),
    ...(deps.onTelemetry !== undefined && { onTelemetry: deps.onTelemetry }),
    ...(deps.onCall !== undefined && { onCall: deps.onCall }),
  }

  const { value, telemetry } = await callModel(options, call)

  return {
    classification: value,
    telemetry,
    bundle,
    unverifiedEvidence: unverified(value.evidence, options.prompt),
  }
}

/**
 * Which quotations are not in what the model was shown.
 *
 * Whitespace is normalised on both sides before comparing. A model that
 * re-wraps a stack frame or collapses the blank line inside an assertion diff
 * has still quoted the input, and calling that a fabrication would make the
 * measurement useless — the number has to mean "invented", not "reformatted".
 *
 * Elisions are honoured for the same reason: `expected 3 … to equal 4` is a
 * quotation with the middle dropped, which is a normal thing to do with a long
 * frame and a dishonest thing to call a hallucination. Each segment is required
 * to appear, in order.
 */
export function unverified(quotes: readonly string[], shown: string): string[] {
  const haystack = flatten(shown)
  return quotes.filter((quote) => !contains(haystack, quote))
}

/**
 * Split on the ellipsis alone. The `trim` after it removes the whitespace beside
 * each one, which a `\s*` on either side of the separator used to do, and that
 * pattern was quadratic in a run of spaces. No quotation ever reached that cost,
 * because `flatten` collapses every run to one space first, but that kept it
 * linear only for as long as nobody moved the line above. Now the split is
 * linear on its own.
 */
function contains(haystack: string, quote: string): boolean {
  const segments = flatten(quote)
    .split(/\.\.\.|…/)
    .map((segment) => segment.trim())
    .filter((segment) => segment !== '')

  if (segments.length === 0) return false

  let from = 0
  for (const segment of segments) {
    const at = haystack.indexOf(segment, from)
    if (at === -1) return false
    from = at + segment.length
  }
  return true
}

const flatten = (text: string): string => text.replace(/\s+/g, ' ').trim()
