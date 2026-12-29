import { stripVTControlCharacters } from 'node:util'
import { z } from 'zod'
import {
  deriveTestId,
  normaliseFilePath,
  outsideTest,
  titleOf,
  type TestError,
  type TestResult,
  type TestRun,
  type TestStatus,
} from '../test-run.js'
import { stepsFrom, type Trace } from './playwright-trace.js'
import { checkoutOf, homeOf, relativiser, under, type InCheckout } from './suite-home.js'

/**
 * Playwright JSON reporter → `TestRun`.
 *
 * Everything Playwright-specific lives in this file. That is the whole point: a
 * major version bump breaks one module with a legible error, rather than
 * corrupting `analysis.json` three stages downstream where the symptom is
 * "every test suddenly looks new".
 *
 * Five things in the source format carry signal that is easy to lose:
 *
 *  - Suites nest recursively, and a test's identity is its **full** title. Taking
 *    only the leaf would merge `reorder › moves up` with any other `moves up`.
 *  - Retries are separate entries in `results[]`. A test that failed and then
 *    passed is the strongest within-run intermittency evidence there is, and it
 *    exists nowhere else once the run is over.
 *  - The final result of a flaky test is the *passing* one, so its error is
 *    absent. The error worth reporting comes from the attempt that failed.
 *  - One spec runs once per browser project. Those are different tests to a history:
 *    one can fail on every run while the other never does.
 *  - A suite that never started has no tests at all, and says why in `errors`.
 */

// ---------------------------------------------------------------------------
// Source format
//
// Loose objects, not strict: Playwright adds fields between minor versions and
// failing on an addition would be noise. What must fail is a change to a field
// this module reads — those are required below.
// ---------------------------------------------------------------------------

interface PlaywrightCause {
  message?: string | undefined
  value?: string | undefined
  stack?: string | undefined
  cause?: PlaywrightCause | undefined
}

/** Never a reason to refuse a report, whatever is in it: the error above it is still one. */
const PlaywrightCauseSchema: z.ZodType<PlaywrightCause | undefined> = z
  .lazy(() =>
    z.looseObject({
      message: z.string().optional(),
      value: z.string().optional(),
      stack: z.string().optional(),
      cause: PlaywrightCauseSchema,
    }),
  )
  .optional()
  .catch(undefined)

const PlaywrightErrorSchema = z.looseObject({
  message: z.string().optional(),
  /** What was thrown, in place of a message, when it was not an `Error`. */
  value: z.string().optional(),
  /** `fetch failed` says nothing, and the cause under it says ECONNREFUSED. */
  cause: PlaywrightCauseSchema,
  stack: z.string().optional(),
  snippet: z.string().optional(),
  /** Read only for an error outside any test, which has no spec to name its file. */
  location: z.looseObject({ file: z.string().optional() }).optional(),
})

const PlaywrightAttachmentSchema = z.looseObject({
  name: z.string(),
  path: z.string().optional(),
})

const PlaywrightResultSchema = z.looseObject({
  status: z.enum(['passed', 'failed', 'timedOut', 'skipped', 'interrupted']),
  duration: z.number(),
  retry: z.number(),
  /**
   * Optional because a reporter that drops them should degrade rather than fail
   * the run — they buy one failure shape, not the whole pipeline. Playwright has
   * emitted both for years; declaring them required would turn a reporter
   * regression into a hard stop on evidence the classifier can do without.
   */
  workerIndex: z.number().int().optional(),
  startTime: z.string().optional(),
  error: PlaywrightErrorSchema.optional(),
  /** Every error of the attempt, the one above first, each as Playwright prints it. */
  errors: z.array(PlaywrightErrorSchema).optional(),
  attachments: z.array(PlaywrightAttachmentSchema).optional(),
})

const PlaywrightAnnotationSchema = z.looseObject({
  type: z.string(),
  description: z.string().optional(),
})

const PlaywrightTestSchema = z.looseObject({
  projectName: z.string().optional(),
  status: z.enum(['expected', 'unexpected', 'flaky', 'skipped']),
  annotations: z.array(PlaywrightAnnotationSchema).default([]),
  results: z.array(PlaywrightResultSchema),
})

const PlaywrightSpecSchema = z.looseObject({
  title: z.string(),
  file: z.string(),
  tests: z.array(PlaywrightTestSchema),
})

/** Suites nest arbitrarily deep; the recursion has to be explicit for Zod. */
interface PlaywrightSuite {
  title: string
  // Explicit `| undefined` because exactOptionalPropertyTypes is on and Zod's
  // inferred optionals include it; without this the recursive type does not
  // match the schema it describes.
  file?: string | undefined
  specs: z.infer<typeof PlaywrightSpecSchema>[]
  suites?: PlaywrightSuite[] | undefined
}

const PlaywrightSuiteSchema: z.ZodType<PlaywrightSuite> = z.lazy(() =>
  z.looseObject({
    title: z.string(),
    file: z.string().optional(),
    specs: z.array(PlaywrightSpecSchema),
    suites: z.array(PlaywrightSuiteSchema).optional(),
  }),
)

const PlaywrightReportSchema = z.looseObject({
  // Optional, like the worker and the start above: without them a report is read as
  // one of a single project whose files are named from the repository.
  config: z
    .looseObject({
      rootDir: z.string().optional(),
      projects: z.array(z.looseObject({ name: z.string().optional() })).optional(),
    })
    .optional(),
  suites: z.array(PlaywrightSuiteSchema),
  /** What went wrong outside any test: a server that did not start, a spec that does not load. */
  errors: z.array(PlaywrightErrorSchema).optional(),
  stats: z.looseObject({
    startTime: z.string(),
    duration: z.number(),
  }),
})

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

export interface RunMetadata {
  runId: string
  commitSha: string
  branch: string
}

/** The attachments Playwright writes for a failed test, the second where the config asks for it. */
const ERROR_CONTEXT = 'error-context'
const TRACE = 'trace'

/**
 * The page out of Playwright's `error-context.md`, and nothing else of that file.
 *
 * The rest must not reach a prompt. The file opens with instructions to an AI, to
 * explain the failure and to propose a fix, and it ends with the test's source,
 * comments included. Both are Playwright's own text around the one part that is
 * evidence.
 *
 * The page is the last `yaml` block before the source, whichever of the two
 * headings Playwright put it under. The last, because the error message comes
 * first and a test can print a block of its own there. The source cannot be taken
 * for the heading: each of its lines starts with a number.
 *
 * Under its own heading each element also carries a handle for a tool to click it
 * by, and whether the cursor is a hand there. Neither says anything about the
 * failure, and together they are a third of the text.
 */
export function pageFrom(errorContext: string): string | undefined {
  const text = errorContext.replaceAll('\r\n', '\n')
  const source = text.lastIndexOf('\n# Test source\n')
  const before = source === -1 ? text : text.slice(0, source)

  const open = before.lastIndexOf(PAGE_OPENS)
  if (open === -1) return undefined
  const close = before.lastIndexOf('\n```')
  if (close <= open) return undefined
  const page = before
    .slice(open + PAGE_OPENS.length, close)
    .replaceAll(HANDLES, '')
    .trim()
  return page === '' ? undefined : page
}

const PAGE_OPENS = '\n```yaml\n'
const HANDLES = / \[(?:ref=\w+|cursor=pointer)\]/g

/**
 * Reads an attachment by the path the report gives it, or says there is none.
 *
 * Supplied by the caller, because this module touches no disk. The path is text the
 * run under test wrote, so what it may open is the caller's to limit.
 */
export type ReadAttachment = (path: string) => string | null

/** The same for a trace, which is an archive, so the caller unpacks it as well. */
export type ReadTrace = (path: string) => Trace | null

interface Source {
  /** Where the specs are in the repository, when the report names them from somewhere else. */
  directory: string
  /** Takes the checkout's own path out of free text. */
  relative: (text: string) => string
  /** Whether a title has to say which browser project the result is of. */
  severalProjects: boolean
  inCheckout: InCheckout
  readAttachment: ReadAttachment
  readTrace: ReadTrace
}

/**
 * An error as Playwright prints it, in its parts: what it says, the code it points at and
 * the frames. The JSON report has the first error of an attempt in parts, and the others
 * only like this.
 */
function printed(text: string): Pick<TestError, 'message' | 'snippet' | 'stack'> {
  const lines = stripVTControlCharacters(text).split('\n')
  const at = (pattern: RegExp): number => {
    const found = lines.findIndex((line) => pattern.test(line))
    return found === -1 ? lines.length : found
  }
  const frames = at(/^ {4}at .+:\d+:\d+\)?$/)
  const code = Math.min(frames, at(/^ *(?:> *)?\d+ \|/))
  // Playwright names the file above the code when it is not the file of the test.
  const message = lines.slice(0, Math.min(code, at(/^ {3}at \S.*:\d+$/)))
  const error: TestError = { message: message.join('\n').trim() }
  if (code < frames) error.snippet = lines.slice(code, frames).join('\n').trimEnd()
  if (frames < lines.length) error.stack = [error.message, ...lines.slice(frames)].join('\n')
  return error
}

/**
 * The command that started the browser: some 1,800 characters of flags, at the head of
 * the log that Playwright adds to some errors. The rest of that log stays, because a
 * browser that crashed says so there.
 */
const LAUNCH = /^[ -]*<launching> .*\n/gm

type Attempt = z.infer<typeof PlaywrightResultSchema>

/**
 * The last attempt that failed, with the reason of an earlier one where it has none.
 *
 * Whether a timeout comes with a second error, which says what was waited for, is a race
 * inside Playwright: of six attempts at one click, two had it (#471). Everything else is
 * of the last attempt, because its page and its trace belong to it.
 */
function lastFailure(attempts: readonly Attempt[]): Attempt | undefined {
  const failing = attempts.findLast(({ error }) => error !== undefined)
  if (failing?.status !== 'timedOut' || (failing.errors ?? []).length > 1) return failing
  const told = attempts.findLast(
    ({ status, error, errors = [] }) =>
      status === 'timedOut' && errors.length > 1 && error?.message === failing.error?.message,
  )
  return told === undefined ? failing : { ...failing, errors: told.errors }
}

/** What an error says, whether it was an `Error` or not. */
const saidBy = ({ message, value }: PlaywrightCause): string | undefined => message ?? value

/** The causes of an error, the nearest first. */
function causesOf({ cause }: PlaywrightCause): PlaywrightCause[] {
  return cause === undefined ? [] : [cause, ...causesOf(cause)]
}

/** The frames of an error are lines of their own, and some errors have none. */
const hasFrames = ({ stack }: { stack?: string | undefined }): boolean =>
  /^ +at /m.test(stack ?? '')

function toError(
  failing:
    Pick<z.infer<typeof PlaywrightResultSchema>, 'error' | 'errors' | 'attachments'> | undefined,
  { readAttachment, readTrace, ...source }: Source,
): TestError | undefined {
  const relative = (text: string): string => source.relative(text.replace(LAUNCH, ''))
  const raw = failing?.error
  if (raw === undefined) return undefined

  // A test that ran out of time says only that, and the next error says what it was waiting
  // for and where (#459). The other errors of `expect.soft` are found nowhere else either.
  const others = (failing?.errors ?? []).slice(1).map(({ message }) => printed(message ?? ''))
  const causes = causesOf(raw)
  const messages = [
    // The causes as Playwright prints them.
    [
      saidBy(raw) ?? 'Playwright reported a failure with no message',
      ...causes.flatMap((cause) => saidBy(cause) ?? []).map((said) => `[cause]: ${said}`),
    ].join('\n'),
    ...others.map(({ message }) => message),
  ]
  const error: TestError = { message: relative(messages.filter((m) => m !== '').join('\n\n')) }

  const placed = hasFrames(raw)
    ? raw
    : { ...raw, ...(others.find(({ stack }) => stack !== undefined) ?? causes.find(hasFrames)) }
  if (placed.stack !== undefined) error.stack = relative(placed.stack)
  if (placed.snippet !== undefined) error.snippet = relative(placed.snippet)

  const pathOf = (attachment: string): string | undefined =>
    failing?.attachments?.find(({ name }) => name === attachment)?.path

  const context = pathOf(ERROR_CONTEXT)
  const page = context === undefined ? undefined : pageFrom(readAttachment(context) ?? '')
  if (page !== undefined) error.page = relative(page)

  const archive = pathOf(TRACE)
  const trace = archive === undefined ? null : readTrace(archive)
  const steps = trace === null ? undefined : stepsFrom(trace)
  if (steps !== undefined) error.steps = relative(steps)
  return error
}

/**
 * Playwright's own verdict, which it made of every attempt and of what was expected.
 *
 * No single attempt has it. `test.fail()` turns failed and passed around, and the last
 * attempt of a test that failed may be one that never ran, because `maxFailures` ended the
 * run first. A test that was only cut short is skipped: nothing is known of it.
 *
 * `timedOut` is kept apart from `failed`, because no assertion was reached there.
 */
function statusOf({ status, results }: z.infer<typeof PlaywrightTestSchema>): TestStatus {
  if (results.length === 0) return 'skipped'
  if (status === 'skipped') return 'skipped'
  if (status !== 'unexpected') return 'passed'
  const ran = results.filter((r) => r.status !== 'skipped' && r.status !== 'interrupted')
  return ran.at(-1)?.status === 'timedOut' ? 'timedOut' : 'failed'
}

function toResult(
  spec: z.infer<typeof PlaywrightSpecSchema>,
  test: z.infer<typeof PlaywrightTestSchema>,
  suitePath: string[],
  source: Source,
): TestResult {
  // In front and in brackets, as Playwright itself prints it.
  const project = source.severalProjects ? (test.projectName ?? '') : ''
  const title = titleOf([...(project === '' ? [] : [`[${project}]`]), ...suitePath], spec.title)
  const file = under(source.directory, normaliseFilePath(spec.file))

  const attempts = test.results
  const last = attempts.at(-1)
  const status = statusOf(test)

  // A flaky test's final attempt passed, so its error is gone. Report the
  // failure that actually happened.
  const failing = lastFailure(attempts)

  const flaky = test.status === 'flaky'

  const normalised: TestResult = {
    testId: deriveTestId(file, title),
    title,
    file,
    ...(project === '' ? {} : { project }),
    status,
    attempts: Math.max(attempts.length, 1),
    // From the last attempt: the one whose outcome `status` reports. A retry can
    // land on a different worker, and attributing this test to the worker it
    // *started* on would put it in the wrong sequence.
    // -1 is a test that no worker took, after the hook before it had failed.
    ...(last?.workerIndex === undefined || last.workerIndex < 0
      ? {}
      : { workerIndex: last.workerIndex }),
    ...(last?.startTime === undefined ? {} : { startedAt: last.startTime }),
    flakyWithinRun: flaky,
    // -1 is an attempt that began and never ended, in a report merged from several.
    durationMs: attempts.reduce((total, r) => total + Math.max(0, r.duration), 0),
    annotations: test.annotations.map((a) =>
      a.description === undefined ? a.type : `${a.type}: ${a.description}`,
    ),
  }

  // A test that is expected to fail and did has an error, and nothing is wrong.
  const error = status === 'passed' && !flaky ? undefined : toError(failing, source)
  if (error !== undefined) normalised.error = error
  // One that was expected to fail and did not has none, and this is what Playwright prints.
  else if (status === 'failed' && last?.status === 'passed')
    normalised.error = { message: 'Expected to fail, but passed.' }

  return normalised
}

function collect(
  suite: PlaywrightSuite,
  suitePath: string[],
  out: TestResult[],
  depth: number,
  source: Source,
  specFile?: string,
): void {
  // The outermost suite is the file itself; its title is the filename and would
  // duplicate `file` in every test title.
  const path = depth === 0 ? [] : [...suitePath, suite.title]
  const from = depth === 0 ? suite.file : specFile

  for (const spec of suite.specs) {
    // `file` is where `test()` was called. In a helper that several specs share, their
    // tests would be one test with one history, so the title says whose this is.
    const called = from === undefined || from === spec.file ? path : [from, ...path]
    for (const test of spec.tests) out.push(toResult(spec, test, called, source))
  }
  for (const child of suite.suites ?? []) collect(child, path, out, depth + 1, source, from)
}

/** Every spec, for its file and its projects, before any of them is read. */
function* specsOf(
  suites: readonly PlaywrightSuite[],
): Generator<z.infer<typeof PlaywrightSpecSchema>> {
  for (const suite of suites) {
    yield* suite.specs
    yield* specsOf(suite.suites ?? [])
  }
}

/** Said after the reason why a suite has no tests, and true of it as well. */
const NO_TESTS = 'Error: No tests found'
/** Said when `maxFailures` ended the run. The failures it counted are in the report. */
const STOPPED_EARLY = 'Testing stopped early after '

/**
 * What went wrong outside any test, as results of their own.
 *
 * Without them a run whose server did not start is a run with nothing to triage. Most
 * of these have no file. A spec that does not compile has one.
 */
function outsideTests(
  errors: readonly z.infer<typeof PlaywrightErrorSchema>[],
  source: Source,
): TestResult[] {
  // Where the run has colours, these have them too.
  const says = ({ message = '' }: (typeof errors)[number], opening: string): boolean =>
    stripVTControlCharacters(message).startsWith(opening)
  const wrong = errors.filter((error) => !says(error, STOPPED_EARLY))
  const reasons = wrong.filter((error) => !says(error, NO_TESTS))
  return (reasons.length > 0 ? reasons : wrong).map((error, index) => {
    const named = normaliseFilePath(source.relative(error.location?.file ?? ''))
    return outsideTest(
      source.inCheckout(named) ? named : '(no file)',
      `Playwright failed outside any test${index === 0 ? '' : ` (${String(index + 1)})`}`,
      toError({ error }, source),
    )
  })
}

/**
 * Validate a Playwright JSON report and normalise it.
 *
 * `meta` is supplied by the caller because the reporter records none of it — the
 * run identity comes from CI, not from the test tool. `repositoryRoot` is
 * optional and, when given, is stripped out of every error's free text — see
 * `relativise` for why that is normalisation rather than editing. With `inCheckout`
 * the same is done for the checkout of another machine, and a spec gets the directory
 * that the report leaves out: see `suite-home.ts`. Without `readAttachment` no error
 * carries its page, and without `readTrace` its steps.
 */
export function normalisePlaywrightReport(
  raw: unknown,
  meta: RunMetadata & {
    repositoryRoot?: string
    inCheckout?: InCheckout
    readAttachment?: ReadAttachment
    readTrace?: ReadTrace
  },
): TestRun {
  const parsed = PlaywrightReportSchema.safeParse(raw)
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 5)
      .map((i) => `  ${i.path.join('.') || '<root>'}: ${i.message}`)
      .join('\n')
    throw new Error(
      `Not a Playwright JSON report. The reporter format may have changed:\n${issues}\n` +
        `Update contracts/reporters/playwright.ts and the fixture in tests/fixtures/reporters/.`,
    )
  }

  const { config, suites, errors = [] } = parsed.data
  const specs = [...specsOf(suites)]
  const files = [...new Set(specs.map(({ file }) => normaliseFilePath(file)))]
  const checkout = meta.repositoryRoot ?? ''
  const rootDir = config?.rootDir ?? ''
  // A spec that does not load can leave a report without specs, and then the error names it.
  const named = errors.flatMap(({ location }) => location?.file ?? [])
  const home =
    homeOf(rootDir, files, checkout, meta.inCheckout) ??
    homeOf(rootDir, [], checkoutOf(named, checkout, meta.inCheckout))
  // One without a name counts: beside a named one it is another project.
  const projects = new Set(
    [
      ...(config?.projects ?? []).map(({ name }) => name),
      ...specs.flatMap(({ tests }) => tests.map(({ projectName }) => projectName)),
    ].filter((name) => name !== undefined),
  )

  const results: TestResult[] = []
  const source: Source = {
    directory: home?.directory ?? '',
    relative: relativiser([checkout, home?.root ?? '']),
    severalProjects: projects.size > 1,
    inCheckout: meta.inCheckout ?? (() => false),
    readAttachment: meta.readAttachment ?? (() => null),
    readTrace: meta.readTrace ?? (() => null),
  }
  for (const suite of suites) collect(suite, [], results, 0, source)
  results.push(...outsideTests(errors, source))

  return {
    runId: meta.runId,
    commitSha: meta.commitSha,
    branch: meta.branch,
    startedAt: new Date(parsed.data.stats.startTime).toISOString(),
    durationMs: Math.max(0, parsed.data.stats.duration),
    source: 'playwright',
    results,
  }
}
