import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { parseAnalysis, selectForTriage, type Analysis } from '@sentra/contracts'
import { loadPrompt, TRIAGE_WITHOUT_PRODUCT } from '@sentra/prompts'
import {
  measuredAccuracy,
  measuredThreshold,
  METRICS_WITHOUT_PRODUCT,
  metricsFileFor,
} from './accuracy.js'
import { agentsOn, inputsFrom, modelsBehind, promptsBehind, promptsFor } from './assembly.js'
import { CassetteTransport, listCassettes, resolveMode } from './cassettes.js'
import { classifyWithBaseline } from './baseline.js'
import { checkoutAt } from './checkout.js'
import { readDiff } from './diff.js'
import { findingsOf, testsOf } from './findings.js'
import { openRepository, type GitReader } from './git.js'
import { NO_SPEND, spendLine, UsageLedger, type Spend } from './ledger.js'
import { TokenBudget } from './model-client.js'
import { DEFAULT_CONCURRENCY, hasWork, workList } from './orchestrate.js'
import { runPipeline, type PipelineDeps } from './pipeline.js'
import { redactSecrets } from './redact.js'
import { renderHtmlReport } from './report-html.js'
import { BASELINE_MODEL, DEGRADATIONS, renderReport, type ReportInput } from './report.js'
import {
  collectorFrom,
  RunSpans,
  SPANS_FILE,
  type CollectorOptions,
  type IdGenerator,
} from './spans.js'
import { AnthropicTransport, type Transport } from './transport.js'

/**
 * `npm run agents:analyze` — `analysis.json` in, `report.md` out.
 *
 * The one module in `agents/` that reads and writes, and it writes exactly two
 * files: the report, and `otel-spans.json` beside it recording how the report
 * was produced (`agents/spans.ts`). `--html` asks for one more, the same report as a
 * page to open (`agents/report-html.ts`). That is a guardrail rather than a
 * coincidence: `docs/limitations-and-guardrails.md` promises the pipeline never
 * modifies the working tree, and #69 asserts the whole-run version of that claim.
 *
 * **It exits 0 whenever the pipeline itself worked**, whatever the classifier
 * managed. A run where every model call rate-limited still produced a correct
 * report — one that says every test went unclassified and why — and exiting
 * non-zero there would fail a build over the weather. A non-zero exit here means
 * this program is broken, and nothing else. The one exception is exit 2, for a
 * flag it does not understand: that is refused before anything is read, written
 * or sent.
 *
 * **A run with nothing to triage writes nothing at all.** Not an empty report: a
 * comment saying nothing went wrong, posted on every green pull request, is
 * noise that trains people to skip the one that matters.
 */

const ANALYSIS = 'analysis.json'
const REPORT = 'report.md'

/** `report.md` → `report-full.md`. */
const fullReportPath = (out: string): string => `${out.replace(/\.md$/, '')}-full.md`

/**
 * A generous default. The point is a ceiling, not a tight one.
 *
 * It was 200,000, and the 17 failures of #410 ran out of it: triage took three
 * quarters, and half of the verdicts that blame the product got no root cause.
 * This holds 20 failures, 11 of them explained, at the largest average request
 * measured. docs/agent-design.md has the figures.
 */
const DEFAULT_BUDGET = 500_000

export interface RunDeps {
  env?: NodeJS.ProcessEnv
  read?: (path: string) => string
  write?: (path: string, contents: string) => void
  exists?: (path: string) => boolean
  log?: (message: string) => void
  transport?: Transport
  /** Injected so a test can drive a whole run without a clock or a network. */
  cassetteCount?: () => number
  /**
   * The read-only git facade, opened once per run. Injected so a test needs no
   * repository; production opens the checkout it runs in.
   */
  git?: () => GitReader
  /** Epoch milliseconds for the run's span. Injected for the same reason. */
  now?: () => number
  /** Trace and span ids. Injected so a test can pin them; random otherwise. */
  spanIds?: IdGenerator
  /**
   * Builds the exporter for `SENTRA_OTLP_ENDPOINT`. Injected so a test needs no
   * collector; OTLP over HTTP otherwise. Never consulted when the variable is unset.
   */
  collectorExporter?: CollectorOptions['exporter']
}

export interface RunOptions {
  analysis: string
  out: string
  spans: string
  budget: number
  /** Where the interactive report goes. Without it there is none. */
  html?: string
  concurrency?: number
  /** The repository the failures are of, when it is not the working directory. */
  root?: string
  /** What the repository says is test code. See `testPaths` in the contract. */
  testPaths?: string[]
}

export class UsageError extends Error {}

/** Printed with every usage error. The defaults are the parser's own, so the two cannot differ. */
export const USAGE = `
  npm run agents:analyze -- [options]

    --analysis <path>       the analysis to triage           (default: ${ANALYSIS})
    --root <path>           the repository it is of          (default: the working directory)
    --tests <glob>          test code its name does not show (repeat for more; none by default)
    --out <path>            where the report is written      (default: ${REPORT})
    --html <path>           an interactive report as well    (none by default)
    --spans <path>          where the spans are written      (default: ${SPANS_FILE})
    --budget <tokens>       input tokens the run may spend   (default: ${String(DEFAULT_BUDGET)})
    --concurrency <calls>   model calls in flight at once    (default: ${String(DEFAULT_CONCURRENCY)})

  Every flag is also accepted as --flag=value.
`

const PATH_FLAGS = ['analysis', 'root', 'tests', 'out', 'html', 'spans']
const NUMBER_FLAGS = ['budget', 'concurrency']

function wholeNumber(flag: string, value: string): number {
  if (!/^[0-9]+$/.test(value) || Number(value) < 1) {
    throw new UsageError(`--${flag} must be a whole number of 1 or more, got "${value}"`)
  }
  return Number(value)
}

/**
 * Parse `--flag value` and `--flag=value` arguments.
 *
 * A flag it does not know and a number it cannot read are errors rather than
 * being skipped. `--budget 200k` used to give a limit of `NaN`, which no
 * dispatch ever exceeds, and `--concurrency four` started no worker at all, so
 * every test came back not dispatched (#304).
 */
export function parseArgs(argv: string[]): RunOptions {
  let analysis = ANALYSIS
  let out = REPORT
  let spans = SPANS_FILE
  let budget = DEFAULT_BUDGET
  let html: string | undefined
  let concurrency: number | undefined
  let root: string | undefined
  const testPaths: string[] = []
  let taken = -1

  for (const [i, arg] of argv.entries()) {
    if (i === taken) continue
    if (!arg.startsWith('--')) throw new UsageError(`unexpected argument "${arg}"`)
    const equals = arg.indexOf('=')
    const flag = equals === -1 ? arg.slice(2) : arg.slice(2, equals)
    const inline = equals === -1 ? undefined : arg.slice(equals + 1)

    const numeric = NUMBER_FLAGS.includes(flag)
    if (!numeric && !PATH_FLAGS.includes(flag)) throw new UsageError(`unknown flag "--${flag}"`)

    // A flag with no value is refused rather than taking the next flag for one.
    const next = argv[i + 1]
    const value = inline ?? (next?.startsWith('--') === true ? undefined : next)
    if (value === undefined || value === '') {
      throw new UsageError(`--${flag} needs a ${numeric ? 'number' : 'path'}`)
    }
    if (inline === undefined) taken = i + 1

    if (flag === 'analysis') analysis = value
    else if (flag === 'root') root = value
    else if (flag === 'tests') testPaths.push(value)
    else if (flag === 'out') out = value
    else if (flag === 'html') html = value
    else if (flag === 'spans') spans = value
    else if (flag === 'budget') budget = wholeNumber(flag, value)
    else concurrency = wholeNumber(flag, value)
  }

  return {
    analysis,
    out,
    spans,
    budget,
    ...(html === undefined ? {} : { html }),
    ...(concurrency === undefined ? {} : { concurrency }),
    ...(root === undefined ? {} : { root }),
    ...(testPaths.length === 0 ? {} : { testPaths }),
  }
}

/**
 * Whether this run can call a model at all, and what to say if not.
 *
 * Checked before any work rather than discovered one call at a time. Without
 * credentials and without cassettes every test would fail identically, and forty
 * rows saying "no cassette for triage.v1" tell a reader nothing they could not
 * have been told once, at the top.
 *
 * Cassettes count only when replay was asked for. The committed ones answer the
 * golden dataset and the demo, so a job that is in replay merely for want of a
 * key would miss on every real failure and report none of them classified. The
 * baseline answers all of them.
 */
export function credentialState(
  env: NodeJS.ProcessEnv,
  cassettes: number,
): { canRun: boolean; notice?: string } {
  const mode = resolveMode(env)
  const hasKey = (env.ANTHROPIC_API_KEY ?? '') !== '' || (env.ANTHROPIC_AUTH_TOKEN ?? '') !== ''

  if (mode === 'replay' && env.SENTRA_REPLAY === '1') {
    return cassettes > 0
      ? { canRun: true }
      : {
          canRun: false,
          notice: 'The model did not run: replay mode is in force and no cassettes are recorded.',
        }
  }

  // `ant auth login` leaves no environment variable, so an absent key is not
  // proof of absent credentials. `SENTRA_LIVE=1` is how somebody signed in that
  // way says so (ADR-0005). Without it an absent key is the only evidence there
  // is, and in CI it is the right one: no workflow sets the variable.
  return hasKey || env.SENTRA_LIVE === '1'
    ? { canRun: true }
    : {
        canRun: false,
        notice:
          'The model did not run: this job was given no ANTHROPIC_API_KEY. A live run costs money, ' +
          'so a workflow passes the key only when its maintainers ask for one. A pull request from a ' +
          'fork never gets it, because GitHub does not expose secrets to them.',
      }
}

export async function main(argv: string[], deps: RunDeps = {}): Promise<number> {
  let options: RunOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n${USAGE}`)
    return 2
  }
  const env = deps.env ?? process.env
  const read = deps.read ?? ((p: string) => readFileSync(p, 'utf8'))
  // A file, not whatever has the name: a report can call a test after a directory.
  const exists =
    deps.exists ?? ((p: string) => statSync(p, { throwIfNoEntry: false })?.isFile() === true)
  const log =
    deps.log ??
    ((m: string) => {
      console.log(m)
    })
  const write =
    deps.write ??
    ((p: string, contents: string) => {
      mkdirSync(dirname(p) === '' ? '.' : dirname(p), { recursive: true })
      writeFileSync(p, contents)
    })

  if (!exists(options.analysis)) {
    console.error(`\n  ${options.analysis} does not exist. Run npm run flakemetry:analyze first.\n`)
    return 1
  }

  let analysis: Analysis
  try {
    analysis = parseAnalysis(JSON.parse(read(options.analysis)), options.analysis)
  } catch (error) {
    console.error(`\n  ${(error as Error).message}\n`)
    return 1
  }

  if (!hasWork(analysis)) {
    log('  nothing to triage — no report written')
    return 0
  }

  // The tool reads its prompts and its own scores from the working directory. The code
  // under test is somewhere else when the tool was brought to it: see scripts/action.ts.
  const root = resolve(options.root ?? process.cwd())
  const elsewhere = root !== process.cwd()

  const countCassettes = deps.cassetteCount ?? ((): number => listCassettes().length)
  const credentials = credentialState(env, countCassettes())

  // Read once, handed to every classifier. A failed read is reported, not fatal.
  const ofAnotherUser =
    env.GITHUB_ACTIONS === 'true' && resolve(env.GITHUB_WORKSPACE ?? '') === root
  const change = await readDiff(
    deps.git ?? (() => openRepository({ cwd: root, ofAnotherUser })),
    env,
  )
  if (change.failure !== undefined) log(`  no diff for ${change.range}: ${change.failure}`)
  if (change.leftOut !== undefined)
    log(`  ${String(change.leftOut)} file(s) of recorded answers are left out of the diff`)

  // Every notice comes from one table, so the report and the command cannot
  // describe the same degradation in two different sets of words.
  const notices: string[] = []
  if (analysis.historySource === 'unreadable') notices.push(DEGRADATIONS.unreadableHistory)
  else if (!analysis.historyAvailable) notices.push(DEGRADATIONS.noHistory)
  if (change.failure !== undefined) notices.push(DEGRADATIONS.noDiff)

  const prompts = promptsFor(options.testPaths)
  const triagePrompt = loadPrompt(prompts.triage)

  // Quoted only when the committed metrics describe the classifier that ran;
  // anything else leaves the footer saying it is unscored.
  const metricsFile =
    prompts.triage === TRIAGE_WITHOUT_PRODUCT ? METRICS_WITHOUT_PRODUCT : metricsFileFor('agent')
  const metrics = readOptional(metricsFile)
  const scored = (ran: 'agent' | 'baseline'): Pick<ReportInput, 'accuracy' | 'elsewhere'> => {
    const accuracy =
      ran === 'agent'
        ? measuredAccuracy(metrics, { classifier: 'agent', promptVersion: triagePrompt.version })
        : measuredAccuracy(readOptional(metricsFileFor('baseline')), { classifier: 'baseline' })
    return accuracy === undefined ? {} : { accuracy, elsewhere }
  }

  const checkout = checkoutAt(root, { exists, read })
  const { inputFor, sourceFor } = inputsFrom(analysis, change, checkout, options.testPaths)

  // Opened only once there is work: a run with nothing to triage writes
  // nothing, spans included. A collector is opt-in and off in CI; see
  // agents/spans.ts and observability/docker-compose.yml.
  const collector = collectorFrom(env)
  const spans = new RunSpans(analysis, {
    path: options.spans,
    budgetLimit: options.budget,
    ...(deps.write === undefined ? {} : { write: deps.write }),
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.spanIds === undefined ? {} : { idGenerator: deps.spanIds }),
    ...(deps.transport === undefined ? { cassetteMode: resolveMode(env) } : {}),
    ...(collector === undefined
      ? {}
      : {
          collector: {
            ...collector,
            ...(deps.collectorExporter === undefined ? {} : { exporter: deps.collectorExporter }),
          },
        }),
  })

  try {
    return await renderAndWrite()
  } finally {
    // Whatever happened to the report. `close` never throws, so a failure to
    // write spans cannot replace the pipeline's exit code or its exception.
    await spans.close(log)
  }

  async function renderAndWrite(): Promise<number> {
    if (!credentials.canRun) {
      baselineReport(credentials.notice ?? DEGRADATIONS.noKey, NO_SPEND, 0)
      return 0
    }

    // Awaited, not fired and forgotten. A report written after the process has
    // decided to exit is a report nobody gets — and the exit code would say the
    // run succeeded either way, which is the worst of both.
    await dispatch()
    return 0
  }

  /**
   * Without credentials, or without one answer, the baseline heuristic classifies.
   *
   * ADR-0007 chose degrading over escalating, and this is where that stops
   * being a slogan. A fork pull request gets rows with real verdicts on them
   * rather than a page of "unclassified" — the same control the evaluation
   * measures the model against, which is also what keeps that control honest:
   * a baseline nobody would read is not a fair comparison.
   */
  function baselineReport(why: string, spend: Spend, budgetUsed: number): void {
    const work = workList(analysis)
    const said = [...notices, why, DEGRADATIONS.baselineOnly]
    writeReport({
      triaged: findingsOf(selectForTriage(analysis)).map((finding) => ({
        ...finding,
        classification: classifyWithBaseline(inputFor(finding.test)),
      })),
      commitSha: analysis.commitSha,
      branch: analysis.branch,
      runId: analysis.runId,
      models: [BASELINE_MODEL],
      promptVersions: { triage: triagePrompt.version },
      spend,
      notices: said,
      ...scored('baseline'),
    })
    log(`  wrote ${options.out} (degraded: ${String(said.length)} notice(s))`)
    log(spendLine(spend))
    spans.complete({
      classifier: 'baseline',
      degraded: true,
      notices: said.length,
      considered: work.length,
      classified: work.length,
      budgetUsed,
    })
  }

  async function dispatch(): Promise<void> {
    const inner = deps.transport ?? new AnthropicTransport({ allowModelFallback: true })
    const transport =
      deps.transport === undefined
        ? new CassetteTransport(inner, { mode: resolveMode(env) })
        : inner

    // The run's one record of what it was billed. The budget is charged from it,
    // each call's span sums its share of it, and the footer and the console line
    // below total it — see agents/ledger.ts.
    const ledger = new UsageLedger()

    // Read off the evaluation of this very prompt, or null, and then root cause
    // and fix suggestion do not run — see shouldInvestigate. A threshold nobody
    // measured is a guess with a decimal.
    const threshold = measuredThreshold(metrics, triagePrompt.version)
    log(
      threshold === null
        ? `  root cause and fix suggestion are off: ${metricsFile} has no threshold for ${triagePrompt.version}`
        : `  root cause and fix suggestion run on app_code verdicts at ${threshold.toFixed(2)} or above`,
    )

    const pipelineDeps: PipelineDeps = {
      ...agentsOn(transport, checkout, prompts),
      threshold,
      budget: new TokenBudget(options.budget, ledger),
      inputFor,
      sourceFor,
      ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
      onCall: spans.onCall,
      ...(deps.now === undefined ? {} : { now: deps.now }),
    }

    const result = await runPipeline(analysis, pipelineDeps)

    if (result.unanswered !== undefined) {
      // From the API, so one line of it, without whatever it may have echoed.
      const line = redactSecrets(result.unanswered).text.replace(/\s+/g, ' ')
      const error = line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line
      log(`  no call was answered: ${error}`)
      baselineReport(DEGRADATIONS.noAnswer(error), ledger.spend, pipelineDeps.budget.spent)
      return
    }

    // Only the model reads the patch text. The baseline reads the paths, and has them all.
    if (change.cutFrom !== undefined) notices.push(DEGRADATIONS.diffCut(change.cutFrom))
    writeReport({
      triaged: result.triaged,
      commitSha: analysis.commitSha,
      branch: analysis.branch,
      runId: analysis.runId,
      models: modelsBehind(result.telemetry),
      promptVersions: promptsBehind(result.triaged, prompts),
      spend: ledger.spend,
      notices,
      ...scored('agent'),
    })
    const considered = testsOf(result.triaged).length
    log(
      `  wrote ${options.out} (${String(considered)} tests, degraded: ${String(result.degraded)})`,
    )
    log(spendLine(ledger.spend))
    spans.complete({
      classifier: 'model',
      degraded: result.degraded || notices.length > 0,
      notices: notices.length,
      considered,
      classified: testsOf(result.triaged.filter((row) => row.classification !== undefined)).length,
      budgetUsed: pipelineDeps.budget.spent,
    })
  }

  /**
   * The report, cut to what a comment holds. When that loses something, a finding
   * or only the steps, the whole of it goes beside it, because the notice in the
   * cut one says where it is.
   */
  function writeReport(input: ReportInput): void {
    const report = renderReport(input)
    write(options.out, report)
    const full = renderReport({ ...input, limit: Infinity })
    if (full !== report) write(fullReportPath(options.out), full)
    if (options.html !== undefined) writeHtml(options.html, input)
  }

  /** After the other one, and never at its cost: that is the report a pull request waits for. */
  function writeHtml(path: string, input: ReportInput): void {
    try {
      write(path, renderHtmlReport(input))
      log(`  wrote ${path}`)
    } catch (error) {
      log(`  the interactive report could not be written: ${String(error)}`)
    }
  }

  /** Null when absent or unreadable — a footer is never worth failing the run over. */
  function readOptional(path: string): string | null {
    try {
      return exists(path) ? read(path) : null
    } catch {
      return null
    }
  }
}

if (process.argv[1]?.endsWith('run.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
