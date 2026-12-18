import { z } from 'zod'
import {
  deriveTestId,
  normaliseFilePath,
  type TestError,
  type TestResult,
  type TestRun,
  type TestStatus,
} from '../test-run.js'
import { stepsFrom, type Trace } from './playwright-trace.js'

/**
 * Playwright JSON reporter → `TestRun`.
 *
 * Everything Playwright-specific lives in this file. That is the whole point: a
 * major version bump breaks one module with a legible error, rather than
 * corrupting `analysis.json` three stages downstream where the symptom is
 * "every test suddenly looks new".
 *
 * Three things in the source format carry signal that is easy to lose:
 *
 *  - Suites nest recursively, and a test's identity is its **full** title. Taking
 *    only the leaf would merge `reorder › moves up` with any other `moves up`.
 *  - Retries are separate entries in `results[]`. A test that failed and then
 *    passed is the strongest within-run intermittency evidence there is, and it
 *    exists nowhere else once the run is over.
 *  - The final result of a flaky test is the *passing* one, so its error is
 *    absent. The error worth reporting comes from the attempt that failed.
 */

// ---------------------------------------------------------------------------
// Source format
//
// Loose objects, not strict: Playwright adds fields between minor versions and
// failing on an addition would be noise. What must fail is a change to a field
// this module reads — those are required below.
// ---------------------------------------------------------------------------

const PlaywrightErrorSchema = z.looseObject({
  message: z.string().optional(),
  stack: z.string().optional(),
  snippet: z.string().optional(),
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
  workerIndex: z.number().int().min(0).optional(),
  startTime: z.string().optional(),
  error: PlaywrightErrorSchema.optional(),
  attachments: z.array(PlaywrightAttachmentSchema).optional(),
})

const PlaywrightAnnotationSchema = z.looseObject({
  type: z.string(),
  description: z.string().optional(),
})

const PlaywrightTestSchema = z.looseObject({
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
  suites: z.array(PlaywrightSuiteSchema),
  stats: z.looseObject({
    startTime: z.string(),
    duration: z.number(),
  }),
})

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

/**
 * `interrupted` maps to `timedOut` rather than `failed`.
 *
 * Both mean the assertion was never reached, which is the distinction the
 * `TestStatus` enum exists to preserve. Mapping it to `failed` would tell the
 * classifier an assertion ran and disagreed, which is not what happened.
 */
const STATUS: Record<z.infer<typeof PlaywrightResultSchema>['status'], TestStatus> = {
  passed: 'passed',
  failed: 'failed',
  timedOut: 'timedOut',
  skipped: 'skipped',
  interrupted: 'timedOut',
}

export interface RunMetadata {
  runId: string
  commitSha: string
  branch: string
}

/**
 * Strip the checkout's absolute path out of free text.
 *
 * Playwright relativises `spec.file`; it does not touch the stack, the snippet
 * or the message, which carry `/Users/someone/work/repo/tests/e2e/…` exactly as
 * the machine saw it. Three consequences, and none of them announces itself:
 *
 * - the text goes into a prompt, and later into a **public** pull-request
 *   comment, carrying somebody's home directory with it;
 * - a fixture captured from a real run is then specific to the machine that
 *   captured it, so two people's fixtures differ by their usernames;
 * - and the golden dataset's leakage lint reads every string in a payload,
 *   where an absolute path is a sentence nobody wrote.
 *
 * The last one is how this was found: the repository's own directory name
 * contains a word from the label vocabulary, and the check fired on a path
 * rather than on prose.
 */
export function relativise(text: string, root: string): string {
  const trimmed = withoutTrailingSlashes(root)
  if (trimmed === '') return text
  // A stack names an ES module by its URL, so that form goes first.
  return text.replaceAll(`file://${trimmed}/`, '').replaceAll(`${trimmed}/`, '')
}

/**
 * By index, not `/\/+$/`. The expression tried every slash in the path as the
 * start of the trailing run and read on to the next non-slash to find out it was
 * not, so a root of 100,000 slashes and a letter took 3.9 seconds. The pipeline
 * passes the checkout, but `scripts/capture.ts` takes the root from the report's
 * `config.rootDir`, which the run under test wrote.
 */
function withoutTrailingSlashes(path: string): string {
  let end = path.length
  while (end > 0 && path[end - 1] === '/') end -= 1
  return path.slice(0, end)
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

/** The title Playwright itself displays: suite path below the file, then the spec. */
const TITLE_SEPARATOR = ' › '

interface Source {
  root: string
  readAttachment: ReadAttachment
  readTrace: ReadTrace
}

function toError(
  failing: z.infer<typeof PlaywrightResultSchema> | undefined,
  { root, readAttachment, readTrace }: Source,
): TestError | undefined {
  const raw = failing?.error
  if (raw === undefined) return undefined
  const error: TestError = {
    message: relativise(raw.message ?? 'Playwright reported a failure with no message', root),
  }
  if (raw.stack !== undefined) error.stack = relativise(raw.stack, root)
  if (raw.snippet !== undefined) error.snippet = relativise(raw.snippet, root)

  const pathOf = (attachment: string): string | undefined =>
    failing?.attachments?.find(({ name }) => name === attachment)?.path

  const context = pathOf(ERROR_CONTEXT)
  const page = context === undefined ? undefined : pageFrom(readAttachment(context) ?? '')
  if (page !== undefined) error.page = relativise(page, root)

  const archive = pathOf(TRACE)
  const trace = archive === undefined ? null : readTrace(archive)
  const steps = trace === null ? undefined : stepsFrom(trace)
  if (steps !== undefined) error.steps = relativise(steps, root)
  return error
}

function toResult(
  spec: z.infer<typeof PlaywrightSpecSchema>,
  test: z.infer<typeof PlaywrightTestSchema>,
  suitePath: string[],
  source: Source,
): TestResult {
  const title = [...suitePath, spec.title].join(TITLE_SEPARATOR)
  const file = normaliseFilePath(spec.file)

  const attempts = test.results
  const last = attempts.at(-1)
  const status: TestStatus = last === undefined ? 'skipped' : STATUS[last.status]

  // A flaky test's final attempt passed, so its error is gone. Report the
  // failure that actually happened.
  const failing = [...attempts].reverse().find((r) => r.error !== undefined)

  const passedAfterFailing =
    status === 'passed' && attempts.some((r) => r.status === 'failed' || r.status === 'timedOut')

  const normalised: TestResult = {
    testId: deriveTestId(file, title),
    title,
    file,
    status,
    attempts: Math.max(attempts.length, 1),
    // From the last attempt: the one whose outcome `status` reports. A retry can
    // land on a different worker, and attributing this test to the worker it
    // *started* on would put it in the wrong sequence.
    ...(last?.workerIndex === undefined ? {} : { workerIndex: last.workerIndex }),
    ...(last?.startTime === undefined ? {} : { startedAt: last.startTime }),
    flakyWithinRun: test.status === 'flaky' || passedAfterFailing,
    durationMs: attempts.reduce((total, r) => total + r.duration, 0),
    annotations: test.annotations.map((a) =>
      a.description === undefined ? a.type : `${a.type}: ${a.description}`,
    ),
  }

  const error = toError(failing, source)
  if (error !== undefined) normalised.error = error

  return normalised
}

function collect(
  suite: PlaywrightSuite,
  suitePath: string[],
  out: TestResult[],
  depth: number,
  source: Source,
): void {
  // The outermost suite is the file itself; its title is the filename and would
  // duplicate `file` in every test title.
  const path = depth === 0 ? [] : [...suitePath, suite.title]

  for (const spec of suite.specs) {
    for (const test of spec.tests) out.push(toResult(spec, test, path, source))
  }
  for (const child of suite.suites ?? []) collect(child, path, out, depth + 1, source)
}

/**
 * Validate a Playwright JSON report and normalise it.
 *
 * `meta` is supplied by the caller because the reporter records none of it — the
 * run identity comes from CI, not from the test tool. `repositoryRoot` is
 * optional and, when given, is stripped out of every error's free text — see
 * `relativise` for why that is normalisation rather than editing. Without
 * `readAttachment` no error carries its page, and without `readTrace` its steps.
 */
export function normalisePlaywrightReport(
  raw: unknown,
  meta: RunMetadata & {
    repositoryRoot?: string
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

  const results: TestResult[] = []
  const source: Source = {
    root: meta.repositoryRoot ?? '',
    readAttachment: meta.readAttachment ?? (() => null),
    readTrace: meta.readTrace ?? (() => null),
  }
  for (const suite of parsed.data.suites) collect(suite, [], results, 0, source)

  return {
    runId: meta.runId,
    commitSha: meta.commitSha,
    branch: meta.branch,
    startedAt: new Date(parsed.data.stats.startTime).toISOString(),
    durationMs: parsed.data.stats.duration,
    source: 'playwright',
    results,
  }
}
