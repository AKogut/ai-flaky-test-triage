import {
  AnthropicTransport,
  CassetteTransport,
  TokenBudget,
  UsageLedger,
  configOf,
  resolveMode,
  triage,
  withModel,
  type Mode,
  type Transport,
} from '@sentra/agents'
import type { Classification, ClassificationInput } from '@sentra/contracts'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { classifyWithBaseline } from '@sentra/agents'
import { contextFor, withheldFrom, withhold, type InputName } from './variants.js'

/**
 * Choosing which classifier the harness runs.
 *
 * One seam with one signature, because the whole project rests on the agent and
 * the control being scored the same way over the same input. Anything that
 * treated them differently — a wrapper here, a special case there — would put
 * the difference between them somewhere other than the classifier, and the
 * headline number is a comparison.
 *
 * The baseline is synchronous and free; the agent is neither. The seam is
 * therefore async for both, which costs the baseline nothing and keeps the two
 * paths identical everywhere else.
 */

/** `sample` is the index of N self-consistency runs; it reaches the cassette key. */
type Classify = (input: ClassificationInput, sample: number) => Promise<Classification>

export interface ClassifierContext {
  /** Named in the report so a set of numbers is attributable to a wording. */
  promptVersion: string | null
  /** The model that was asked. Null for the baseline, which asks none. */
  model: string | null
  /** Replay, record or live. Recorded because it decides whether a run cost money. */
  mode: Mode | null
}

export interface ChosenClassifier {
  classify: Classify
  context: ClassifierContext
  /**
   * Every dispatch the run made, however it ended — the same ledger the token
   * budget is charged from, so the report's cost and the budget cannot
   * disagree. Empty for the baseline.
   */
  ledger: UsageLedger
}

/**
 * A transport that fails loudly if anything reaches it.
 *
 * In replay the inner transport is unreachable rather than merely unused, so
 * this is what the decorator wraps when there are no credentials. Constructing a
 * real SDK client there would work — the SDK does not check a key until it sends
 * — and would turn a cassette miss into a live request from a run that was
 * supposed to be free.
 */
export const unreachable = (): Transport => ({
  countInputTokens: () => {
    throw new Error('replay mode reached the network; a cassette miss must throw instead')
  },
  send: () => {
    throw new Error('replay mode reached the network; a cassette miss must throw instead')
  },
})

export interface ClassifierDeps {
  env?: NodeJS.ProcessEnv
  /** Injected so the agent path is testable without a key, a cassette or a network. */
  transport?: Transport
  /**
   * Inputs kept from the classifier — the ablation study's variable (#78).
   * Absent or empty is the full context, and changes nothing, not even a
   * cassette key.
   *
   * Taken here, at the seam, so both classifiers are denied the same thing by
   * the same argument. Each applies it the way it reads its input: the agent's
   * assembler drops the fields and says so in the prompt, and the baseline,
   * which reads the raw input, is handed it blanked. `variants.ts` has both.
   * An input that carries none of it is classified on its full context.
   */
  withhold?: readonly InputName[]
  /**
   * The model triage asks, in place of the one in `MODEL_CONFIG` — the variable of
   * the model tier study (#81). Everything else about the request stays what the
   * config says. Absent changes nothing, not even a cassette key. The baseline
   * asks no model, so it ignores this.
   */
  model?: string
  /**
   * The triage prompt, in place of the current one: for a study that compared under
   * a version since replaced, and for a version that is measured before it is used.
   * The baseline reads no prompt, so it ignores this.
   */
  promptVersion?: string
  /**
   * The input-token ceiling, in place of `SENTRA_TOKEN_BUDGET`.
   *
   * For a run whose injected transport already holds the budget where requests
   * are paid for (`eval/paid-run.ts`). The ledger here also counts answers read
   * from recordings, and a budget charged for those would stop a run over
   * tokens nobody is billed for.
   */
  tokenLimit?: number
}

export function chooseClassifier(
  classifier: 'baseline' | 'agent',
  deps: ClassifierDeps = {},
): ChosenClassifier {
  const withheld = deps.withhold ?? []

  if (classifier === 'baseline') {
    return {
      classify: (input) => Promise.resolve(classifyWithBaseline(withhold(input, withheld))),
      context: { promptVersion: null, model: null, mode: null },
      ledger: new UsageLedger(),
    }
  }

  const env = deps.env ?? process.env
  const mode = resolveMode(env)
  const prompt = loadPrompt(deps.promptVersion ?? CURRENT_PROMPT.triage)
  const config = deps.model === undefined ? configOf('triage') : withModel(deps.model)
  const transport =
    deps.transport ??
    new CassetteTransport(mode === 'replay' ? unreachable() : new AnthropicTransport(), { mode })

  const ledger = new UsageLedger()
  const budget = new TokenBudget(deps.tokenLimit ?? tokenBudget(env, mode), ledger)

  return {
    classify: async (input, sample) => {
      const result = await triage(input, {
        transport,
        system: prompt.system,
        promptVersion: prompt.version,
        budget,
        config,
        context: contextFor(withheldFrom(input, withheld)),
        sample,
      })
      return result.classification
    },
    context: { promptVersion: prompt.version, model: config.model, mode },
    ledger,
  }
}

/**
 * The run's token ceiling.
 *
 * A default rather than an optional limit. An evaluation over the whole dataset
 * with a mistyped prompt is exactly the run that should stop, and "no budget
 * configured" is the state in which nothing does.
 *
 * Replay has no default. It sends nothing, so there is nothing to bound, and the
 * tokens its cassettes record were paid for when they were recorded: five samples
 * of the dev slice are three times the default, and the run that checks the
 * committed report would stop part-way. A ceiling set by hand still holds.
 */
export const DEFAULT_TOKEN_BUDGET = 200_000

export function tokenBudget(env: NodeJS.ProcessEnv, mode: Mode = 'live'): number {
  const raw = env.SENTRA_TOKEN_BUDGET
  if (raw === undefined || raw === '') {
    return mode === 'replay' ? Number.MAX_SAFE_INTEGER : DEFAULT_TOKEN_BUDGET
  }

  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(
      `SENTRA_TOKEN_BUDGET is "${raw}", which is not a positive whole number of tokens. ` +
        'Unset it to use the default rather than guessing what was meant.',
    )
  }
  return parsed
}
