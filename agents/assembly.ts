import type { AnalysedTest, Analysis, ClassificationInput } from '@sentra/contracts'
import { CURRENT_PROMPT, loadPrompt, TRIAGE_WITHOUT_PRODUCT } from '@sentra/prompts'
import { chooseApplicationSource } from './application-source.js'
import { holdsNoProduct, isTestPath } from './baseline.js'
import { coveredPaths, runContextFor, siblingImplementation, type SourceFile } from './context.js'
import type { CallTelemetry } from './model-client.js'
import type { PipelineDeps, TriagedTest } from './pipeline.js'
import type { Transport } from './transport.js'

/**
 * Putting a run together: which evidence each test gets, and which prompts the
 * agents run under.
 *
 * Shared because three programs have to agree on it to the character.
 * `agents:analyze` sends these requests, `npm run demo` replays them, and
 * `cassettes:check` says whether the recordings still answer them. Each of the
 * last two used to assemble its own copy, which was bearable while the triage
 * input was four fields. Two more agents and a file reader later, a difference
 * between the copies would read as a recording gone stale.
 *
 * It reads nothing itself. The checkout arrives as two functions, so the demo
 * can hand in a bundle and a test can hand in an object.
 */

/** The repository the failures came from, by repository-relative path. */
export interface Checkout {
  exists: (path: string) => boolean
  read: (path: string) => string
  /**
   * The application's files, for a failure whose stack names none of them.
   * Absent for a checkout that cannot be searched, like the demo's bundle, and
   * then nothing is ever chosen.
   */
  files?: () => readonly string[]
}

/** The commit under test, as `agents/diff.ts` reads it. */
export interface Change {
  diff?: string
  changedPaths?: string[]
}

/**
 * Files of source a hypothesis is given.
 *
 * The frame that threw and its two callers. `sanitise.ts` caps the field as a
 * whole, so a longer list would not send more: it would cut the first file,
 * which is the one that matters, to make room for the seventh.
 */
export const IMPLICATED_FILES = 3

/**
 * Whether a path stays inside the checkout.
 *
 * A stack trace is text the pull request's own code printed, and a hypothesis is
 * text a model wrote after reading it. Neither may name a file above the
 * repository, or one by its absolute path, and have it opened.
 */
const inside = (path: string): boolean =>
  path !== '' && !path.startsWith('/') && !path.split(/[\\/]/).includes('..')

/** The same checkout, refusing every path that leaves it. */
export const confined = (checkout: Checkout): Checkout => ({
  exists: (path) => inside(path) && checkout.exists(path),
  read: (path) => {
    if (!inside(path)) throw new Error(`${path} is outside the checkout`)
    return checkout.read(path)
  },
  files: () => (checkout.files?.() ?? []).filter(inside),
})

/**
 * The file in this checkout that a stack frame means, or null.
 *
 * Reporters print absolute paths, and the machine that ran the tests is often
 * not the one reading them: a frame from CI names
 * `/home/runner/work/repo/repo/app/x.ts`. So the longest tail of the path that
 * exists here is taken. A tail of one segment is not tried, because a bare
 * `index.ts` at the root would then answer for every `index.ts` in a trace.
 */
export function locate(path: string, checkout: Checkout): string | null {
  const segments = path.split('/')
  for (let from = 0; from < Math.max(1, segments.length - 1); from++) {
    const tail = segments.slice(from).join('/')
    if (checkout.exists(tail)) return tail
  }
  return null
}

/**
 * The prompts that call everything in `sourceUnderTest` code the failure ran
 * through. Under one of them a chosen file would be read as a traced one, so it
 * is not sent. The second versions tell the two apart.
 */
const READS_EVERY_FILE_AS_TRACED: ReadonlySet<string> = new Set([
  'root-cause.v1',
  'root-cause.v3',
  'fix-suggestion.v1',
  'fix-suggestion.v3',
  'fix-suggestion.v4',
])

/** Both, because the two agents are given the same files. */
const tellsThemApart = (prompts: typeof CURRENT_PROMPT): boolean =>
  ![prompts['root-cause'], prompts['fix-suggestion']].some((version) =>
    READS_EVERY_FILE_AS_TRACED.has(version),
  )

/**
 * The source of the code a failure ran through, as far as that can be known
 * without asking a model.
 *
 * The product files its stack names, nearest frame first, then the file the test
 * is named after. The same two sources `diffSignal` uses to say whether the
 * change touches the code under test, so the prompt cannot say a file is
 * implicated in one place and leave it out in the other. Whole files, not a
 * window around the line: secrets are redacted before anything is cut, and a
 * window could open in the middle of one.
 *
 * When those lead nowhere, the files `application-source.ts` chooses, for a
 * prompt that says they were chosen. `testSource` is what it goes by, with the error.
 */
export function implicatedSource(
  subject: AnalysedTest,
  checkout: Checkout,
  testSource?: string,
  prompts: typeof CURRENT_PROMPT = CURRENT_PROMPT,
  testPaths?: readonly string[],
): SourceFile[] {
  const covered = coveredPaths(subject, testPaths)
  // The last of them is the file the test is named after, when its name gives one.
  const frames =
    siblingImplementation(subject.result.file) === null ? covered : covered.slice(0, -1)
  const here = (paths: readonly string[]): string[] =>
    paths
      .map((path) => locate(path, checkout))
      // `board.spec.ts` beside a helper called `board.ts` is named after a part of the test.
      .filter((path): path is string => path !== null && !isTestPath(path, testPaths))

  const explained = tellsThemApart(prompts)
  const inStack = here(frames)
  const traced = [...new Set([...inStack, ...here(covered)])]
    .slice(0, IMPLICATED_FILES)
    .map((path): SourceFile => {
      const why = inStack.includes(path) ? 'named in the stack' : 'the test is named after it'
      return { path, text: checkout.read(path), ...(explained && { found: { traced: true, why } }) }
    })
  if (traced.length > 0 || !explained) return traced

  const { error } = subject.result
  return chooseApplicationSource(
    { testSource, errorMessage: error?.message, errorSnippet: error?.snippet },
    checkout,
    IMPLICATED_FILES,
  )
}

/** What each agent is told about a test, from the run, the commit and the checkout. */
export function inputsFrom(
  analysis: Analysis,
  change: Change,
  checkout: Checkout,
  testPaths: readonly string[] = [],
): Required<Pick<PipelineDeps, 'inputFor' | 'sourceFor'>> {
  const repository = confined(checkout)
  const testSource = ({ result }: AnalysedTest): string | undefined =>
    repository.exists(result.file) ? repository.read(result.file) : undefined
  return {
    inputFor: (test): ClassificationInput => {
      const source = testSource(test)
      const { testId } = test.result
      const runContext = runContextFor(analysis.tests, testId)
      return {
        subject: test,
        historyAvailable: analysis.historyAvailable,
        ...(change.diff === undefined ? {} : { diff: change.diff }),
        ...(change.changedPaths === undefined ? {} : { changedPaths: change.changedPaths }),
        ...(testPaths.length === 0 ? {} : { testPaths: [...testPaths] }),
        ...(runContext === null ? {} : { runContext }),
        ...(source === undefined ? {} : { testSource: source }),
      }
    },
    sourceFor: (test) =>
      implicatedSource(test, repository, testSource(test), CURRENT_PROMPT, testPaths),
  }
}

/**
 * The prompt of each agent for a repository, by what it says is test code. Where that is
 * all of it, the product changes without a commit, and triage has rules for that.
 */
export const promptsFor = (testPaths?: readonly string[]): typeof CURRENT_PROMPT =>
  holdsNoProduct(testPaths) ? { ...CURRENT_PROMPT, triage: TRIAGE_WITHOUT_PRODUCT } : CURRENT_PROMPT

/** The three agents on one transport, each under the prompt version in use. */
export function agentsOn(
  transport: Transport,
  checkout: Checkout,
  prompts: typeof CURRENT_PROMPT = CURRENT_PROMPT,
): Pick<PipelineDeps, 'triage' | 'rootCause' | 'fixSuggestion'> {
  const under = (version: string) => {
    const prompt = loadPrompt(version)
    return { transport, system: prompt.system, promptVersion: prompt.version }
  }
  return {
    triage: under(prompts.triage),
    rootCause: { ...under(prompts['root-cause']), exists: confined(checkout).exists },
    fixSuggestion: under(prompts['fix-suggestion']),
  }
}

/**
 * The models a report's answers came from, each once. Triage is answered before
 * the other two agents are asked, so its model is first. A call the API handed to
 * a fallback adds the model that answered it.
 */
export function modelsBehind(telemetry: readonly Pick<CallTelemetry, 'model'>[]): string[] {
  const models = [...new Set(telemetry.map(({ model }) => model))]
  return models.length === 0 ? ['unknown'] : models
}

/**
 * The prompt each part of a report was written under. Triage always; the other
 * two only when something in the report is theirs, because a version named in the
 * footer of a report they took no part in reads as though they had.
 */
export function promptsBehind(
  triaged: readonly TriagedTest[],
  prompts: typeof CURRENT_PROMPT = CURRENT_PROMPT,
): Record<string, string> {
  const { triage, 'root-cause': cause, 'fix-suggestion': fix } = prompts
  return {
    triage,
    ...(triaged.some((row) => row.rootCause !== undefined) && { 'root-cause': cause }),
    ...(triaged.some((row) => row.fixSuggestion !== undefined) && { 'fix-suggestion': fix }),
  }
}
