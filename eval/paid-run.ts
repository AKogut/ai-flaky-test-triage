import { existsSync } from 'node:fs'
import { join } from 'node:path'
import {
  AnthropicTransport,
  BatchResultsTransport,
  CappedTransport,
  CASSETTE_DIR,
  CassetteMissError,
  CassetteTransport,
  cassetteFile,
  cassetteKey,
  MODEL_CONFIG,
  SpendCap,
  SpendCapExceededError,
  TokenBudget,
  TransportError,
  UsageLedger,
  buildRequest,
  collectBatch,
  fileStore,
  formatUsd,
  listCassettes,
  planDigest,
  priceTokens,
  resolveMode,
  triageOptions,
  withModel,
  withTransientRetry,
  type BatchOutcome,
  type BatchResult,
  type BatchTransport,
  type BilledResponse,
  type Cassette,
  type DispatchResult,
  type ModelRequest,
  type ModelResponse,
  type PlannedRequest,
  type StateStore,
  type Tier,
  type Transport,
} from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { tokenBudget, unreachable } from './classifier.js'
import { listFixtures, loadPayload } from './dataset.js'
import type { Options } from './run-eval.js'
import { inSlice } from './slices.js'
import { contextFor, withheldFrom, type InputName } from './variants.js'

/**
 * The three things a run that costs money does before it is allowed to: know
 * what it will cost, stay under what it was given, and cost half when nobody is
 * waiting for it.
 *
 * - `--estimate` counts every request the run would send with `count_tokens`,
 *   which is free, and prices it twice — at the output a recorded run actually
 *   produced, and at `max_tokens` for every request, the most it can be billed.
 *   It sends nothing to the model.
 * - `--max-usd` is a ceiling in dollars. A run whose worst case exceeds it does
 *   not start; a request that would take the ledger past it is not sent.
 * - `--batch` sends the run as one Message Batch at half the price, and reads
 *   the answers back through the same path a synchronous run takes, so
 *   everything recorded from it replays byte for byte like a synchronous
 *   recording.
 *
 * None of this exists in replay, which spends nothing. `--estimate` and `--batch`
 * refuse to run there rather than pretending to, because a free run that claims to
 * have estimated something has measured nothing. `--max-usd` is ignored: a run that
 * costs nothing is under every ceiling.
 *
 * Three commands pay this way: `npm run eval`, `npm run eval:ablation` and `npm
 * run eval:model-tier`. Each describes what it would send as a `PaidRun`, and
 * everything below takes that.
 */

// ---------------------------------------------------------------------------
// What a run would send
// ---------------------------------------------------------------------------

/**
 * Every request `evaluate` would send for these options, in the order it would
 * send them, built by the agent's own request builder.
 *
 * Not a copy of how a request is assembled: `triageOptions` and `buildRequest`
 * are what `triage` and `callModel` call, with the same prompt, the same
 * context options `chooseClassifier` passes and the same config. A test runs
 * `evaluate` and checks it asks for exactly these, because a plan that drifted
 * from the run would batch requests nobody makes and leave the real ones to be
 * paid for synchronously.
 *
 * The slice is the one the run scores, so a batch never reads the held-out
 * fixtures unless `--slice` says so — and then `main` logs the consultation the
 * way it logs every other one.
 *
 * `withheld` is an ablation variant's, `model` and `promptVersion` a study's, each
 * taken the way the classifier seam takes it. Neither is the run `npm run eval`
 * makes.
 */
export function planRun(
  options: Pick<Options, 'slice' | 'samples'>,
  withheld: readonly InputName[] = [],
  model: string = MODEL_CONFIG.models.triage,
  promptVersion: string = CURRENT_PROMPT.triage,
): PlannedRequest[] {
  const prompt = loadPrompt(promptVersion)
  const config = withModel(model)
  const plan: PlannedRequest[] = []

  for (const name of listFixtures().filter((n) => inSlice(n, options.slice))) {
    const { payload } = loadPayload(name)
    const context = contextFor(withheldFrom(payload, withheld))
    for (let sample = 0; sample < options.samples; sample++) {
      const { options: call } = triageOptions(payload, {
        system: prompt.system,
        promptVersion: prompt.version,
        context,
        sample,
      })
      plan.push({ label: `${name} #${String(sample)}`, request: buildRequest(call, config) })
    }
  }
  return plan
}

/** One named share of a run: the whole of an evaluation, or one ablation variant. */
interface RunPart {
  name: string
  requests: readonly PlannedRequest[]
}

/** A run that may cost money, described: what it would send, and on what terms. */
export interface PaidRun {
  /** For the estimate's first line: `--classifier=agent --slice=dev --n=5`. */
  name: string
  /** What the requests are, in words: `32 fixtures × 5 samples`. */
  composition: string
  parts: readonly RunPart[]
  /**
   * Whether an answer that is already recorded is used instead of paid for.
   *
   * False for `npm run eval`, where recording means recording again: a re-run of
   * the same requests is how a scored run is repeated. True for the ablation,
   * whose full context is the main evaluation's own run.
   */
  reuse: boolean
  batch: boolean
  maxUsd: number | null
  waitMinutes: number
  /** Where the ids of its batches are saved. One file per run that can be in flight on its own. */
  statePath: string
  /**
   * The model every request of the run asks. Absent is triage's own.
   *
   * One per run, because a run has one estimate and the estimate has one price
   * list and one expected length of an answer.
   */
  model?: string
  /**
   * A model whose recorded answers to the same questions stand in for the
   * expected output, while this run's own model has none recorded. Absent, the
   * expected cost of such a run is not known, and the estimate says so.
   */
  expectLike?: string
}

const modelOf = (run: Pick<PaidRun, 'model'>): string => run.model ?? MODEL_CONFIG.models.triage

/** The prompt its requests were planned under. A run has one: the prompt is never varied within it. */
const promptOf = ({ parts }: Pick<PaidRun, 'parts'>): string =>
  parts.flatMap(({ requests }) => requests)[0]?.request.promptVersion ?? CURRENT_PROMPT.triage

/** `npm run eval -- --classifier=agent`, as a run to pay for. */
export function evalRun(options: Options): PaidRun {
  const requests = planRun(options)
  return {
    name: `--classifier=agent --slice=${options.slice} --n=${String(options.samples)}`,
    composition: `${String(requests.length / options.samples)} fixtures × ${String(options.samples)} samples`,
    parts: [{ name: options.slice, requests }],
    reuse: false,
    batch: options.batch,
    maxUsd: options.maxUsd,
    waitMinutes: options.waitMinutes,
    statePath: batchStatePath(options.slice),
  }
}

/** Where the requests of one part get their answers. The three add up to `requests`. */
interface PartCount {
  name: string
  requests: number
  /** Answered by a committed recording. */
  recorded: number
  /** The same request as one counted earlier in the run, so it is sent once. */
  repeated: number
  send: number
}

export interface Split {
  /** Every request the run makes, whoever answers it. */
  whole: PlannedRequest[]
  /** The ones nothing answers yet, each once. What is counted, batched and paid for. */
  pending: PlannedRequest[]
  parts: PartCount[]
}

/**
 * Divide a run into what is already answered and what has to be bought.
 *
 * A request is its cassette key, so "already answered" is decided by the file
 * the transport would read, not by which variant or fixture it belongs to.
 */
export function splitRun(run: Pick<PaidRun, 'parts' | 'reuse'>, dir = CASSETTE_DIR): Split {
  const whole = run.parts.flatMap((part) => part.requests)
  if (!run.reuse) {
    return {
      whole,
      pending: whole,
      parts: run.parts.map(({ name, requests }) => ({
        name,
        requests: requests.length,
        recorded: 0,
        repeated: 0,
        send: requests.length,
      })),
    }
  }

  const bought = new Set<string>()
  const pending: PlannedRequest[] = []
  const parts = run.parts.map(({ name, requests }) => {
    const count: PartCount = { name, requests: requests.length, recorded: 0, repeated: 0, send: 0 }
    for (const planned of requests) {
      const key = cassetteKey(planned.request)
      if (existsSync(join(dir, cassetteFile(planned.request)))) count.recorded += 1
      else if (bought.has(key)) count.repeated += 1
      else {
        bought.add(key)
        pending.push(planned)
        count.send += 1
      }
    }
    return count
  })
  return { whole, pending, parts }
}

/** What each part of a run still has to buy, as a person reads it. */
function renderParts(parts: readonly PartCount[]): string {
  const total = parts.reduce<PartCount>(
    (sum, part) => ({
      name: 'total',
      requests: sum.requests + part.requests,
      recorded: sum.recorded + part.recorded,
      repeated: sum.repeated + part.repeated,
      send: sum.send + part.send,
    }),
    { name: 'total', requests: 0, recorded: 0, repeated: 0, send: 0 },
  )
  const width = Math.max(...[...parts, total].map((part) => part.name.length))
  const row = (name: string, cells: readonly string[]): string =>
    `    ${name.padEnd(width)}${cells.map((cell) => cell.padStart(12)).join('')}`
  return [
    row('', ['requests', 'recorded', 'repeated', 'to send']),
    ...[...parts, total].map((part) =>
      row(part.name, [part.requests, part.recorded, part.repeated, part.send].map(number)),
    ),
    '',
    '    Recorded: a committed cassette answers it, at no cost. Repeated: the same request as one',
    '    in a row above, sent once. Only the last column is paid for.',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// The estimate
// ---------------------------------------------------------------------------

export interface Estimate {
  requests: number
  model: string
  maxTokens: number
  /** Counted by `count_tokens`, request by request. */
  inputTokens: number
  /**
   * Output per request in recorded runs of this prompt on this model, when there
   * are any. With `like`, in that model's answers to the same questions instead:
   * an assumption about this model, not a measurement of it.
   */
  observed: { cassettes: number; meanOutputTokens: number; like?: string } | null
  usd: Record<Tier, { expected: number | null; worst: number }>
}

export interface EstimateDeps {
  count: (request: ModelRequest) => Promise<number>
  cassettes: readonly Cassette[]
  sleep?: (ms: number) => Promise<void>
  /** The run's model, for a run with no request left to read it from. */
  model?: string
  /** See `PaidRun.expectLike`. */
  expectLike?: string
}

/**
 * What these requests cost, before any of them is sent.
 *
 * The input side is counted, not guessed: `count_tokens` on the body each
 * request would carry. The output side cannot be counted before the model
 * writes it, so it is stated as an assumption, twice. The worst case is
 * `max_tokens` for every request — thinking is on and counts as output, so
 * this is the figure the cap is held to. The expected case is the mean output
 * of the recorded runs of this prompt on this model, and is absent rather than
 * invented when there are none. A run on a model nobody has recorded can name
 * another to stand in, and then the estimate says whose answers it used.
 *
 * A model with no price is an error here rather than a zero, for the reason
 * `agents/pricing.ts` gives.
 */
export async function estimate(
  requests: readonly ModelRequest[],
  deps: EstimateDeps,
): Promise<Estimate> {
  const model = requests[0]?.model ?? deps.model ?? MODEL_CONFIG.models.triage
  const other = requests.find((request) => request.model !== model)
  if (other !== undefined) {
    throw new Error(
      `one estimate is for one model, and this run asks both ${model} and ${other.model}`,
    )
  }
  const promptVersion = requests[0]?.promptVersion ?? CURRENT_PROMPT.triage
  const sleep = deps.sleep ?? defaultSleep

  const counts: number[] = []
  for (const request of requests) {
    // Counting is rate limited like any endpoint. A 429 part-way through a
    // run's worth of counts is waited out the way a dispatch's would be.
    counts.push(
      await withTransientRetry(
        () => deps.count(request),
        MODEL_CONFIG,
        { transientFailures: 0 },
        { sleep, random: Math.random },
      ),
    )
  }

  const observed =
    meanOutput(
      deps.cassettes.filter((c) => c.promptVersion === promptVersion && c.model === model),
    ) ?? standIn(requests, deps)

  const total = (tier: Tier, output: (request: ModelRequest) => number): number =>
    requests.reduce((sum, request, i) => {
      const priced = priceTokens(request.model, counts[i] ?? 0, output(request), tier)
      if (priced === null) {
        throw new Error(
          `agents/pricing.ts has no price for ${request.model}, so there is no estimate to give: ` +
            'a cost with a missing share is a floor, not a figure',
        )
      }
      return sum + priced
    }, 0)

  const at = (tier: Tier) => ({
    expected: observed === null ? null : total(tier, () => observed.meanOutputTokens),
    worst: total(tier, (request) => request.maxTokens),
  })

  return {
    requests: requests.length,
    model,
    maxTokens: requests[0]?.maxTokens ?? MODEL_CONFIG.maxTokens,
    inputTokens: counts.reduce((sum, n) => sum + n, 0),
    observed,
    usd: { standard: at('standard'), batch: at('batch') },
  }
}

function meanOutput(
  recorded: readonly Cassette[],
): { cassettes: number; meanOutputTokens: number } | null {
  if (recorded.length === 0) return null
  const total = recorded.reduce((sum, c) => sum + c.response.usage.outputTokens, 0)
  return { cassettes: recorded.length, meanOutputTokens: Math.round(total / recorded.length) }
}

/** What `expectLike` wrote when asked exactly these questions, and only these. */
function standIn(requests: readonly ModelRequest[], deps: EstimateDeps): Estimate['observed'] {
  const like = deps.expectLike
  if (like === undefined) return null
  const asked = new Set(requests.map((request) => cassetteKey({ ...request, model: like })))
  const mean = meanOutput(deps.cassettes.filter(({ key }) => asked.has(key)))
  return mean === null ? null : { ...mean, like }
}

export interface EstimateContext {
  /** The first line: what is being estimated. */
  heading: string
  /** What the requests are, in words: `32 fixtures × 5 samples`. */
  composition?: string
  maxUsd: number | null
  /** The run's token budget, from `SENTRA_TOKEN_BUDGET`. */
  budget: number
  /** Input tokens already billed, for a batch that resubmits part of a run. */
  alreadyBilledInput?: number
  /** Where each part's answers come from, when some of them are not paid for. */
  parts?: readonly PartCount[]
}

/** The estimate as a person reads it. Every figure the cap and the budget are held to is on it. */
export function renderEstimate(estimate: Estimate, context: EstimateContext): string {
  const { usd, observed } = estimate
  const money = (value: number | null): string => (value === null ? '—' : formatUsd(value))
  const cell = (text: string, width: number): string => text.padStart(width)

  const lines = [
    `  ${context.heading} Nothing has been sent to the model.`,
    '',
    ...(context.parts === undefined ? [] : [renderParts(context.parts), '']),
    `    requests        ${number(estimate.requests)}${context.composition === undefined ? '' : `  (${context.composition}, one request each)`}`,
    `    model           ${estimate.model}, max_tokens ${number(estimate.maxTokens)}`,
    `    input tokens    ${number(estimate.inputTokens)}, counted by count_tokens request by request`,
    observed === null
      ? `    output tokens   expected: not known — no cassette is recorded for this prompt on this model yet`
      : observed.like === undefined
        ? `    output tokens   expected: ${number(observed.meanOutputTokens)} a request, the mean over ${number(observed.cassettes)} recorded cassette(s)`
        : `    output tokens   expected: ${number(observed.meanOutputTokens)} a request, what ${observed.like} wrote over ${number(observed.cassettes)} of the same question(s).\n` +
          `                    An assumption: no answer of ${estimate.model} is recorded, and it may write more or less`,
    `                    worst case: ${number(estimate.maxTokens)} a request, every request at max_tokens (MODEL_CONFIG.maxTokens)`,
    '',
    `    ${''.padEnd(16)}${cell('expected', 12)}${cell('worst case', 14)}`,
    `    ${'synchronous'.padEnd(16)}${cell(money(usd.standard.expected), 12)}${cell(money(usd.standard.worst), 14)}`,
    `    ${'Message Batch'.padEnd(16)}${cell(money(usd.batch.expected), 12)}${cell(money(usd.batch.worst), 14)}`,
    '',
    '  Not included: a schema correction or a transient re-send. Each is an extra request at the',
    '  synchronous rate, and happens only when something goes wrong; the cap still holds it.',
  ]

  const needed = (context.alreadyBilledInput ?? 0) + estimate.inputTokens
  lines.push(
    '',
    needed <= context.budget
      ? `  Token budget: ${number(needed)} input tokens of ${number(context.budget)} (SENTRA_TOKEN_BUDGET).`
      : `  Token budget: ${number(needed)} input tokens against ${number(context.budget)} (SENTRA_TOKEN_BUDGET).\n` +
          `  The run would stop part-way; raise it to at least ${number(needed)}.`,
  )

  const cap = context.maxUsd
  if (cap !== null) {
    const verdict = (worst: number): string =>
      `${worst <= cap ? 'fits' : 'refused'} (worst case ${formatUsd(worst)})`
    lines.push(
      `  Under --max-usd=${String(cap)}: Message Batch ${verdict(usd.batch.worst)}, ` +
        `synchronous ${verdict(usd.standard.worst)}.`,
    )
  }
  return lines.join('\n')
}

const number = (n: number): string => n.toLocaleString('en-US')

// ---------------------------------------------------------------------------
// What was paid for
// ---------------------------------------------------------------------------

/**
 * Everything a run was billed for, recorded where it is billed.
 *
 * The run's own ledger cannot say. It holds one entry per answer the classifier
 * read, and under `reuse` most of those came from recordings paid for long ago.
 * So this ledger sits behind the recordings: a batch adds its results to it as
 * they are read, and the live transport adds each request it answers. The cap,
 * the token budget and the line printed after a run all read it.
 *
 * A resumed batch is counted in full, including the results an interrupted run
 * had already recorded, so a cap means the same thing however many times the
 * command had to be run.
 */
class Payments {
  readonly ledger = new UsageLedger()
  private readonly budget: TokenBudget

  constructor(
    limit: number,
    /** What the run asked for, whatever answered. */
    private readonly requestModel: string,
    private readonly promptVersion: string,
  ) {
    this.budget = new TokenBudget(limit, this.ledger)
  }

  /** Dollars billed. Throws for a model with no price: a cap that missed its share would not hold. */
  get usd(): number {
    const { usd, unpricedModels } = this.ledger.spend
    if (unpricedModels.length > 0) {
      throw new Error(
        `a response came from ${unpricedModels.join(', ')}, which agents/pricing.ts has no price for, ` +
          'so the spending cap cannot know what has been spent; add the price before going on',
      )
    }
    return usd
  }

  /** The batch API, with every billed result noted as it is read. */
  batches(live: BatchTransport): BatchTransport {
    const note = (outcome: BatchOutcome): void => {
      if (outcome.type === 'succeeded') this.note(outcome.response, 'answered')
      if (outcome.type === 'unusable') this.noteFailure(outcome.error)
    }
    return {
      submitBatch: (entries) => live.submitBatch(entries),
      retrieveBatch: (id) => live.retrieveBatch(id),
      async *batchResults(id): AsyncGenerator<BatchResult> {
        for await (const result of live.batchResults(id)) {
          note(result.outcome)
          yield result
        }
      },
    }
  }

  /** The live transport, held to the token budget and noted request by request. */
  requests(live: Transport): Transport {
    const counted = new Map<string, number>()
    const count = async (request: ModelRequest): Promise<number> => {
      const tokens = await live.countInputTokens(request)
      counted.set(cassetteKey(request), tokens)
      return tokens
    }
    return {
      countInputTokens: count,
      send: async (request) => {
        const release = this.budget.reserve(
          counted.get(cassetteKey(request)) ?? (await count(request)),
        )
        try {
          const response = await live.send(request)
          this.note(response, 'answered')
          return response
        } catch (error) {
          // A request the cap refused was never sent, so it was never billed.
          if (!(error instanceof SpendCapExceededError)) this.noteFailure(error)
          throw error
        } finally {
          release()
        }
      },
    }
  }

  private note(billed: BilledResponse, result: DispatchResult): void {
    this.ledger.record({
      promptVersion: this.promptVersion,
      requestModel: this.requestModel,
      model: billed.model,
      result,
      ...billed.usage,
      ...(billed.tier === 'batch' && { tier: billed.tier }),
    })
  }

  /** A refusal and a reply with nothing to read were billed like any answer. A failure with no response was not. */
  private noteFailure(error: unknown): void {
    if (!(error instanceof TransportError) || error.response === undefined) return
    this.note(error.response, error.kind === 'refusal' ? 'refused' : 'unreadable')
  }
}

/**
 * Recordings first, then whatever pays.
 *
 * Only a run that was told to spend is ever given one of these. ADR-0005 forbids
 * a replay that falls through to a live call, and that still holds: in replay
 * nothing here is built, and a miss is an error. This is the other direction, a
 * paid run that does not pay for what is already on disk.
 *
 * An answer bought during the run is kept as well, for a run that records
 * nothing and asks the same question again under another variant.
 */
export class ReusingTransport implements Transport {
  private readonly bought = new Map<string, ModelResponse>()

  constructor(
    private readonly recorded: Transport,
    private readonly paying: Transport,
  ) {}

  async countInputTokens(request: ModelRequest): Promise<number> {
    const held = this.bought.get(cassetteKey(request))
    if (held !== undefined) return held.usage.inputTokens
    return this.orPay(
      () => this.recorded.countInputTokens(request),
      () => this.paying.countInputTokens(request),
    )
  }

  async send(request: ModelRequest): Promise<ModelResponse> {
    const held = this.bought.get(cassetteKey(request))
    if (held !== undefined) return held
    return this.orPay(
      () => this.recorded.send(request),
      async () => {
        const response = await this.paying.send(request)
        this.bought.set(cassetteKey(request), response)
        return response
      },
    )
  }

  /** Only a miss is paid for. A recording that cannot be read is a fault, and stops the run. */
  private async orPay<T>(recorded: () => Promise<T>, paid: () => Promise<T>): Promise<T> {
    try {
      return await recorded()
    } catch (error) {
      if (!(error instanceof CassetteMissError)) throw error
      return paid()
    }
  }
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

/** Where a batched `npm run eval` keeps the ids of the batches it paid for, one file per slice. */
export const batchStatePath = (slice: Options['slice']): string => `.sentra/batch-${slice}.json`

export interface PaidRunDeps {
  env?: NodeJS.ProcessEnv
  /**
   * The live API, as both ports. The default — the one place a real client is
   * built on this path — is constructed only after the environment has been
   * judged to be a run that is meant to reach the network.
   */
  connect?: () => Transport & BatchTransport
  /** Recorded cassettes, for the expected output. */
  cassettes?: () => Cassette[]
  /** Where recordings are read and written, for tests; the committed directory otherwise. */
  cassetteDir?: string
  store?: StateStore
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  log?: (line: string) => void
}

/** A transport to score the run through, and what it was billed. */
export interface Prepared {
  transport: Transport
  /** Every request billed to this run so far, batched or not, and nothing that was replayed. */
  paid: UsageLedger
  /** Called once the run has been scored. */
  settle: () => void
}

export class NeedsCredentialsError extends Error {
  constructor(flag: string, what: readonly string[]) {
    super(
      [
        `${flag} ${what[0] ?? ''}`,
        ...what.slice(1),
        '',
        'This environment resolves to replay: there are no credentials, or SENTRA_REPLAY=1',
        'is asking for no network at all.',
        '',
        'Set ANTHROPIC_API_KEY (or SENTRA_LIVE=1 for an `ant auth login` profile) and run',
        'again. There is no fallback: a figure made up offline is exactly what this replaces.',
        'Nothing was counted, sent or spent.',
      ].join('\n'),
    )
    this.name = 'NeedsCredentialsError'
  }
}

/** `--estimate`: the figures, and nothing sent. The only call made is `count_tokens`. */
export async function runEstimate(run: PaidRun, deps: PaidRunDeps = {}): Promise<string> {
  const env = deps.env ?? process.env
  if (resolveMode(env) === 'replay') {
    throw new NeedsCredentialsError('--estimate', [
      'counts every request with count_tokens, which is free but is still an API call.',
    ])
  }
  const live = connect(deps)
  const { pending, parts } = splitRun(run, deps.cassetteDir)
  return renderEstimate(await price(pending, live, deps, run), {
    heading: `Estimate for ${run.name}.`,
    ...described(run, parts),
    maxUsd: run.maxUsd,
    budget: tokenBudget(env),
  })
}

/**
 * The transport a run is scored through, after whatever it has to do first.
 *
 * Null when there is nothing to prepare: a replay, or a synchronous run that
 * was given no ceiling and has no recordings to prefer. Those score through the
 * classifier's own transport.
 */
export async function prepareRun(run: PaidRun, deps: PaidRunDeps = {}): Promise<Prepared | null> {
  return run.batch ? prepareBatch(run, deps) : prepareSynchronous(run, deps)
}

/**
 * A synchronous run. Under `--max-usd` it is estimated first, refused if its
 * worst case does not fit, and capped request by request if it does.
 *
 * Null in replay, which spends nothing and has nothing to cap.
 */
async function prepareSynchronous(run: PaidRun, deps: PaidRunDeps = {}): Promise<Prepared | null> {
  const env = deps.env ?? process.env
  const mode = resolveMode(env)
  if (mode === 'replay' || (run.maxUsd === null && !run.reuse)) return null
  const log = deps.log ?? console.log

  const live = connect(deps)
  const { pending, parts } = splitRun(run, deps.cassetteDir)
  const budget = tokenBudget(env)
  const payments = new Payments(budget, modelOf(run), promptOf(run))

  if (run.maxUsd === null) {
    log(`\n${renderParts(parts)}\n`)
    return {
      transport: stack(run, payments.requests(live), mode, deps),
      paid: payments.ledger,
      settle: () => undefined,
    }
  }

  const figures = await price(pending, live, deps, run)
  log(
    `\n${renderEstimate(figures, {
      heading: `Before a synchronous run under --max-usd=${String(run.maxUsd)}.`,
      ...described(run, parts),
      maxUsd: run.maxUsd,
      budget,
    })}\n`,
  )
  refuseOverBudget(figures.inputTokens, budget)

  const cap = new SpendCap(run.maxUsd, () => payments.usd)
  // Admitted and released at once: this is the refusal to start. From here
  // every request is admitted on its own worst case, against what was billed
  // so far — which is where a retry the estimate could not foresee is stopped.
  cap.admit('this run, sent synchronously,', figures.usd.standard.worst)()

  return {
    transport: stack(run, payments.requests(new CappedTransport(live, cap)), mode, deps),
    paid: payments.ledger,
    settle: () => undefined,
  }
}

/**
 * A run as one Message Batch: collected — submitted first if nothing saved
 * answers it — and handed back as a transport the ordinary loop reads from.
 *
 * The transport is the same decorator stack a synchronous run gets — cassettes
 * on the outside, so a recording run records exactly what it would have
 * recorded — with the batch's results in place of the network, and the network,
 * capped, behind them for the requests no batch could carry.
 *
 * One batch for the whole run, an ablation's variants included. They share one
 * wait, one ceiling and one saved id, and each result finds its request by
 * `custom_id`, so no variant can be handed another's answer.
 */
export async function prepareBatch(run: PaidRun, deps: PaidRunDeps = {}): Promise<Prepared> {
  const env = deps.env ?? process.env
  const mode = resolveMode(env)
  if (mode === 'replay') {
    throw new NeedsCredentialsError('--batch', [
      'submits a Message Batch. A replay reads the cassettes a batch recorded exactly',
      'as it reads any others, so drop --batch to replay.',
    ])
  }
  const log = deps.log ?? console.log
  const live = connect(deps)
  const { whole, pending, parts } = splitRun(run, deps.cassetteDir)
  const budget = tokenBudget(env)
  const payments = new Payments(budget, modelOf(run), promptOf(run))
  const store = storeForRun(deps.store ?? fileStore(run.statePath), whole, pending)
  const cap = run.maxUsd === null ? null : new SpendCap(run.maxUsd, () => payments.usd)
  if (run.reuse) log(`\n${renderParts(parts)}\n`)

  const collected = await collectBatch(pending, {
    transport: payments.batches(live),
    store,
    maxWaitMs: run.waitMinutes * 60_000,
    model: modelOf(run),
    promptVersion: promptOf(run),
    admit: async (entries) => {
      const figures = await price(entries, live, deps, run)
      const alreadyBilledInput = payments.ledger.inputTokens
      log(
        `\n${renderEstimate(figures, {
          heading: `Submitting ${String(entries.length)} request(s) as one Message Batch.`,
          maxUsd: run.maxUsd,
          budget,
          alreadyBilledInput,
        })}\n`,
      )
      refuseOverBudget(alreadyBilledInput + figures.inputTokens, budget)
      return cap === null
        ? () => undefined
        : cap.admit(`a batch of ${String(entries.length)} request(s)`, figures.usd.batch.worst)
    },
    log,
    ...(deps.sleep !== undefined && { sleep: deps.sleep }),
    ...(deps.now !== undefined && { now: deps.now }),
  })
  log(
    `  ${String(pending.length)} request(s) answered by ${String(collected.batches.length)} batch(es), ${formatUsd(payments.usd)} billed at the batch rate.\n`,
  )

  const behind = payments.requests(cap === null ? live : new CappedTransport(live, cap))
  return {
    transport: stack(run, new BatchResultsTransport(collected.outcomes, behind), mode, deps),
    paid: payments.ledger,
    // Only once the run is scored: until then the saved ids are what lets a
    // failed scoring be re-run without paying for the batch again.
    settle: () => {
      store.clear()
    },
  }
}

/**
 * A saved batch belongs to the run that submitted it, not to what is left of it.
 *
 * `collectBatch` knows a batch by the digest of the requests it is given. Under
 * `reuse` those shrink as answers are recorded, so a run killed half-way through
 * scoring would come back with fewer of them, fail to recognise the batch it
 * paid for, and stop. Here the file carries the digest of the whole run, which
 * recording an answer does not change. For a run that reuses nothing the two
 * digests are the same.
 */
function storeForRun(
  store: StateStore,
  whole: readonly PlannedRequest[],
  pending: readonly PlannedRequest[],
): StateStore {
  const [run, left] = [planDigest(whole), planDigest(pending)]
  return {
    path: store.path,
    read: () => {
      const saved = store.read()
      return saved?.plan === run ? { ...saved, plan: left } : saved
    },
    write: (state) => {
      store.write({ ...state, plan: run })
    },
    clear: () => {
      store.clear()
    },
  }
}

/** The cassette decorator around what pays, and the recordings in front of it when the run reuses them. */
function stack(
  run: PaidRun,
  paying: Transport,
  mode: 'record' | 'live',
  deps: PaidRunDeps,
): Transport {
  const dir = deps.cassetteDir === undefined ? {} : { dir: deps.cassetteDir }
  const recording = new CassetteTransport(paying, { mode, ...dir })
  return run.reuse
    ? new ReusingTransport(
        new CassetteTransport(unreachable(), { mode: 'replay', ...dir }),
        recording,
      )
    : recording
}

/**
 * Refuse a run the token budget would stop part-way.
 *
 * Checked before anything is spent, because the budget would otherwise be
 * found out only after paying for the part of the run that fits — and for a
 * batch, after paying for all of it.
 */
function refuseOverBudget(needed: number, budget: number): void {
  if (needed <= budget) return
  throw new Error(
    `the run needs ${number(needed)} input tokens and the token budget is ${number(budget)} ` +
      `(SENTRA_TOKEN_BUDGET). It would stop part-way, after paying for what it reached. ` +
      `Raise SENTRA_TOKEN_BUDGET to at least ${number(needed)}. Nothing was sent.`,
  )
}

const price = (
  requests: readonly { request: ModelRequest }[],
  live: Transport,
  deps: PaidRunDeps,
  run: Pick<PaidRun, 'model' | 'expectLike'>,
): Promise<Estimate> =>
  estimate(
    requests.map(({ request }) => request),
    {
      count: (request) => live.countInputTokens(request),
      cassettes: (deps.cassettes ?? listCassettes)(),
      model: modelOf(run),
      ...(run.expectLike !== undefined && { expectLike: run.expectLike }),
      ...(deps.sleep !== undefined && { sleep: deps.sleep }),
    },
  )

/** A run that reuses recordings is described part by part; one that does not, in words. */
const described = (
  run: PaidRun,
  parts: readonly PartCount[],
): Pick<EstimateContext, 'composition' | 'parts'> =>
  run.reuse ? { parts } : { composition: run.composition }

const connect = (deps: PaidRunDeps): Transport & BatchTransport =>
  deps.connect === undefined ? new AnthropicTransport() : deps.connect()

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))
