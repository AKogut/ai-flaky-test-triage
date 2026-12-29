import { quadrantOf } from '@sentra/contracts'
import { flakyDebt, type FlakyDebt } from './debt.js'
import { idOf, projectsOf, testsOf, titleOf } from './findings.js'
import { GIT_OUTPUT_CAP } from './git.js'
import { formatSpend, type Spend } from './ledger.js'
import type { Gap, TriagedTest } from './pipeline.js'
import { contradictsVerdict } from './root-cause.js'
import { scrub } from './redact.js'
import { FIELD_CAPS, sanitiseField, shown } from './sanitise.js'

/**
 * The one document this pipeline writes, and the only thing most people read.
 *
 * Two properties separate it from an ordinary report generator, and both are
 * about not being trusted more than it has earned.
 *
 * **It states the classifier's own measured accuracy inline.** A verdict in a
 * pull-request comment reads as ground truth unless the comment says otherwise,
 * and this one says otherwise in the footer, next to a link to how the number
 * was arrived at.
 *
 * **Everything a model produced is escaped before rendering.** The agents are
 * fed strings a contributor controls — test titles, error messages, diffs — and
 * a model that repeats one back can carry markdown with it. Unescaped, a
 * hypothesis containing a `##` heading or a `</details>` forges the report's own
 * structure, and a reader has no way to tell which parts the pipeline wrote.
 *
 * Two things in it come from the run as they are: the error and the steps of the test.
 * See `errorLines` and `stepLines`.
 *
 * **Everything is searched for secrets before anything is done with it.** See `printable`.
 */

/**
 * GitHub refuses an issue comment above 65,536 characters. Being refused is worse than being
 * short, and `scripts/comment.mjs` may add two things: the name of a workflow, which is the
 * name of a file and so no longer than 255, and a line with the address of the interactive
 * report, whose longest parts are the owner (39), the repository (100) and a host.
 */
export const COMMENT_LIMIT = 65_536 - 1_000

/** Room kept for the footer and the truncation notice, so the cap never cuts them off. */
const RESERVE = 2_000

export const TRUNCATION_NOTICE =
  '\n\n> **This report was truncated** to fit GitHub’s comment limit. ' +
  'The full version is `report-full.md` in the `triage-report` artifact of the workflow run.\n'

/**
 * Neutralise markdown a model may have carried out of its input.
 *
 * Not an HTML escape and not a code fence — the text has to stay readable prose.
 * Two things are removed, and each escape was checked against GitHub's renderer:
 *
 * - the ability to *forge structure*: a leading `#` that would open a section, a
 *   rule or an underline, a table pipe that would split a cell, a fence of either
 *   kind that would swallow what follows, and any HTML tag, since `<details>` is
 *   how this report groups things and a forged one moves everything after it;
 * - the ability to *reach out of the page*: a link, an image fetched from
 *   somebody's server, and a mention, which sends that person an email.
 *
 * An entity and a backslash are escaped first. `&#64;name` is a mention once it is
 * rendered, and a backslash before a bracket would break the entity put in its place.
 * Only where they are one of the two, so that ordinary text stays what it was.
 *
 * Not for text inside a code span, where an entity is printed as it is written:
 * see `codeSpan`.
 */
export function escapeAgentText(text: string): string {
  return text
    .replace(/&(?=#?[a-z0-9]+;)/gi, '&amp;')
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/gm, '&#92;')
    .replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'))
    .replace(/`/g, '&#96;')
    .replace(/\|/g, '&#124;')
    .replace(/\[/g, '&#91;')
    .replaceAll('://', '&#58;//')
    .replace(/\bwww\./gi, (www) => `${www.slice(0, 3)}&#46;`)
    .replace(/@(?=[a-z0-9])/gi, '@&#8203;')
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map((line) =>
      line.replace(
        /^(\s*(?:(?:[-*+]|\d{1,9}[.)])\s+){0,9})(#{1,6}\s|>\s|~{3}|-+\s*$|=+\s*$|([-*_])(?:[ \t]*\3){2,}[ \t]*$)/,
        '$1\\$2',
      ),
    )
    .join('\n')
}

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Escaped and on one line: one item of a list. */
const flat = (text: string): string => escapeAgentText(oneLine(text))

/** Cut before it is escaped, so that a cut never lands inside an entity. */
const shortened = (text: string, max: number): string => {
  const line = oneLine(text)
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`
}

/** One cell of a table: escaped, single-line, and short enough to read. */
const cell = (text: string, max = 120): string => escapeAgentText(shortened(text, max))

/** A code span. Nothing inside one is markup except the backtick that ends it. */
const codeSpan = (text: string, max = 120): string =>
  `\`${shortened(text, max).replaceAll('`', "'")}\``

/** Whether `cell(text, max)` has to cut, and so loses the end of `text`. */
const cut = (text: string, max: number): boolean => oneLine(text).length > max

/**
 * How much of a test's id and of its reason a table row shows.
 *
 * Most findings appear in the table and nowhere else, so a cut here is a cut
 * from the report, not from a summary of it. The name is as wide as a section
 * heading's title, and every test id in this repository's suites fits in it.
 * The reason fits every sentence the baseline heuristic writes: the baseline is
 * what runs on a pull request without a key, and a section that exists only to
 * finish its sentence is the repetition `addsToRow` is there to stop. A model's
 * reasoning runs to 400 characters and is cut; its section carries the rest.
 */
const ROW_NAME = 120
const ROW_REASON = 160

/**
 * Every way this pipeline can produce partial output, and what each one costs
 * the reader.
 *
 * Silent degradation is the specific behaviour that turns a useful tool into a
 * misleading one: the output looks the same, it is just quietly worse. So each
 * notice says not only what happened but what it means for the reliability of
 * what follows — "no history" alone invites absence to be read as stability,
 * which is exactly the misreading that costs the most.
 *
 * The block is absent entirely when the run was clean. A permanent banner is a
 * banner people learn to skip, and then the one that mattered goes with it.
 */
export const DEGRADATIONS = {
  noKey:
    'The classifier did not run: no credentials were available to this job. Every failure below ' +
    'is listed with the pipeline’s own signals and no verdict — nothing here has been classified.',
  noAnswer: (error: string): string =>
    'The model did not answer any call of this run, so the baseline classified these failures ' +
    `instead. Run the job again for a model’s verdicts. The first error was: ${error}`,
  noHistory:
    'The run had no history to read, so every test reads as new. The determinism axis rests on this ' +
    'run alone, which is much weaker evidence than a sequence of runs.',
  unreadableHistory:
    'The run history existed and could not be read, so every test reads as new. That is a ' +
    'stronger signal than a cache miss: something is writing that file wrongly.',
  noDiff:
    'The diff could not be read from git, so every verdict below was reached without knowing ' +
    'what this change touched. A product change is unproven here, not ruled out. The job log ' +
    'names the git error.',
  diffCut: (chars: number): string =>
    `The diff is ${chars > GIT_OUTPUT_CAP ? `more than ${String(GIT_OUTPUT_CAP)}` : String(chars)} ` +
    `characters long, and the model read at most ${String(FIELD_CAPS.diffHunks)} of them. The ` +
    'measured signals count every changed file, but a verdict may have missed what was cut.',
  budget:
    'The run reached its token budget. Tests it never reached are listed as unclassified rather ' +
    'than omitted — a missing row would read as "nothing was wrong with this test".',
  unclassified: (n: number): string =>
    `${String(n)} test(s) went unclassified. Their rows say why. Read the counts above as covering ` +
    'the rest of the run, not all of it.',
  unexplained: (n: number): string =>
    `${String(n)} verdict(s) that should have come with a root cause and a suggested fix are missing ` +
    'one or both. The verdicts themselves are unaffected, and their sections say what happened.',
  baselineOnly:
    'These verdicts come from the baseline heuristic — a set of rules over the error text, the ' +
    'diff and the flakiness signal. It is the control the model is measured against, not the ' +
    'model. Expect it to be right about the obvious cases and wrong about the interesting ones. It ' +
    'calls a failure intermittent until the test has failed in two runs in a row, whatever its retries did.',
  stepsLeftOut:
    'The steps of the tests are left out, to fit GitHub’s comment limit. Every finding is here in ' +
    'full. The version with the steps is report-full.md, in the triage-report artifact of the workflow run.',
  errorsLeftOut:
    'The errors and the steps of the tests are left out, to fit GitHub’s comment limit. Every finding is ' +
    'here in full. The version with both is report-full.md, in the triage-report artifact of the workflow run.',
  truncated:
    'This report was truncated to fit GitHub’s comment limit. The full version is report-full.md, ' +
    'in the triage-report artifact of the workflow run.',
} as const

/**
 * A figure `npm run eval` recorded, quoted only for the classifier it describes.
 *
 * Carries what was scored as well as the score. "62% joint" from the model's
 * prompt and "35% joint" from the baseline are different claims, and a footer
 * that drops the distinction makes one of them a lie whenever the other ran.
 */
export interface MeasuredAccuracy {
  /** Owner and determinism both right, as a point estimate in [0, 1]. */
  joint: number
  /** Fixtures scored. */
  n: number
  /** The golden-dataset slice the figure comes from — `dev` or `held-out`. */
  slice: string
  classifier: 'baseline' | 'agent'
  /** The triage prompt that produced the figure; null for the baseline, which has none. */
  promptVersion: string | null
  /** Scored on failures of a suite without its product, and not on the golden dataset. */
  ofASuite?: boolean
}

/** The footer's model line when the baseline heuristic classified and no model was called. */
export const BASELINE_MODEL = 'none — the baseline heuristic, no model call'

export interface ReportInput {
  triaged: readonly TriagedTest[]
  commitSha: string
  branch: string
  runId: string
  /** Every model that answered, in the order the agents run. One per agent, or fewer. */
  models: readonly string[]
  promptVersions: Record<string, string>
  /**
   * What the run was billed, from the usage ledger: every response that arrived,
   * including the ones it could not use, which the footer names separately.
   * `NO_SPEND` when no model was called.
   */
  spend: Spend
  /**
   * How well this classifier scored on the golden dataset, and where that came
   * from. Absent when no evaluation describes the classifier that ran, which the
   * footer says rather than omitting the line — a report with no accuracy figure
   * and no explanation reads as a report from a system that does not measure itself.
   */
  accuracy?: MeasuredAccuracy
  /**
   * Set when the failures are of another repository than the one the figure was
   * measured in. The footer then says what it is not a measurement of.
   */
  elsewhere?: boolean
  /** Degradations the run already knows about — no key, no history, budget hit. */
  notices?: readonly string[]
  limit?: number
}

const QUADRANTS = [
  'app_code+deterministic',
  'app_code+intermittent',
  'test_code+deterministic',
  'test_code+intermittent',
  'environment+deterministic',
  'environment+intermittent',
] as const

export function quadrantCounts(triaged: readonly TriagedTest[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(QUADRANTS.map((q) => [q, 0]))
  for (const row of triaged) {
    if (row.classification === undefined) continue
    counts[quadrantOf(row.classification)] = (counts[quadrantOf(row.classification)] ?? 0) + 1
  }
  return counts
}

/**
 * The run with every string in it as a reader may see it. Both reports start with this.
 *
 * It was done where a text was printed, and so only where somebody had thought of it: the
 * error and the steps, and not the title or the answers of a model (#496). It also has to be
 * before a text is cut to fit a row or split at a separator, because half a key matches
 * nothing. And it is not done to the finished document: a private key that nothing closes is
 * removed to the end of its text, which would be the rest of the report.
 */
export const printable = (input: ReportInput): ReportInput => scrub(input, shown)

export function renderReport(run: ReportInput): string {
  const input = printable(run)
  const limit = input.limit ?? COMMENT_LIMIT
  const notices = noticesOf(input)

  // Rendered once to find out whether it fits, then again with less in it and a
  // notice that says so. Cheap, and the alternative is guessing at the length of
  // a document that has not been written yet. The steps go first, then the errors, which are
  // in the log as well, and both before any finding.
  const whole = assemble(input, notices, limit)
  if (!whole.truncated) return whole.text
  if (input.triaged.some((entry) => stepsOf(entry) !== undefined)) {
    const bare = assemble(input, [...notices, DEGRADATIONS.stepsLeftOut], limit, 'errors')
    if (!bare.truncated) return bare.text
  }
  if (input.triaged.some((entry) => errorOf(entry) !== undefined)) {
    const bare = assemble(input, [...notices, DEGRADATIONS.errorsLeftOut], limit, 'findings')
    if (!bare.truncated) return bare.text
  }
  return assemble(input, [...notices, DEGRADATIONS.truncated], limit, 'findings').text
}

/** How much of the run itself a report shows: its errors and its steps, its errors, or nothing. */
type Extent = 'everything' | 'errors' | 'findings'

/** Every degradation of the run: what it was told, and what the report can see for itself. */
export function noticesOf(input: ReportInput): string[] {
  const gaps = input.triaged.filter((r) => r.unclassified !== undefined)
  const notices = [...(input.notices ?? [])]
  if (gaps.length > 0 && gaps.length < input.triaged.length)
    notices.push(DEGRADATIONS.unclassified(testsOf(gaps).length))
  if (input.triaged.some((r) => r.unclassified?.reason === 'budget')) {
    notices.push(DEGRADATIONS.budget)
  }
  const unexplained = input.triaged.filter((r) => r.unexplained !== undefined).length
  if (unexplained > 0) notices.push(DEGRADATIONS.unexplained(unexplained))
  return notices
}

function assemble(
  input: ReportInput,
  notices: readonly string[],
  limit: number,
  has: Extent = 'everything',
): { text: string; truncated: boolean } {
  const gaps = input.triaged.filter((r) => r.unclassified !== undefined)
  const debt = flakyDebt(input.triaged)
  const tests = testsOf(input.triaged).length

  const header = [
    '<!-- sentra:report -->',
    '## Flaky-test triage',
    '',
    `${String(tests)} failing or newly-unstable tests on ${codeSpan(input.branch)} at \`${input.commitSha.slice(0, 7)}\`.` +
      (tests === input.triaged.length ? '' : ` ${findingsNote(input.triaged.length)}`),
    '',
    ...quadrantLines(input.triaged),
    ...debtLines(debt),
    ...gapLines(gaps),
    ...notices.map((n) => `> ⚠️ ${escapeAgentText(n)}`),
    '',
  ]

  const table = [
    '| Test | Quadrant | Confidence | Reason |',
    '| --- | --- | --- | --- |',
    ...input.triaged.map(row),
    '',
    ...(input.triaged.some(isContradicted) ? [`> ${CONTRADICTED_NOTE}`, ''] : []),
  ]

  // `app_code` is what a reader has to act on, so it is open. Everything else is
  // information they may want and did not ask for, which is what <details> is for.
  // So are the error and the steps, whoever owns the failure.
  const steps = (r: TriagedTest): string | undefined =>
    has === 'everything' ? stepsOf(r) : undefined
  const error = (r: TriagedTest): string | undefined =>
    has === 'findings' ? undefined : errorOf(r)
  const isOpen = (r: TriagedTest): boolean => r.classification?.owner === 'app_code' && addsToRow(r)
  const sectioned = input.triaged.filter(
    // The row counts the projects of a finding, and only its section names them.
    (r) =>
      addsToRow(r) || r.alsoIn !== undefined || steps(r) !== undefined || error(r) !== undefined,
  )
  const write = (open: boolean) => (r: TriagedTest) => section(r, open, error(r), steps(r))
  const detailed = sectioned.filter(isOpen).map(write(true))
  const collapsed = sectioned.filter((r) => !isOpen(r)).map(write(false))

  const body = [...header, ...table, ...detailed, ...collapsed, ...debtSection(debt)].join('\n')
  const footer = renderFooter(input)

  // Asked of the lengths and not of the text: a test can print the notice.
  return { text: fit(body, footer, limit), truncated: body.length + footer.length > limit }
}

/** Why the table has fewer rows than the line above it has tests. */
export const findingsNote = (rows: number): string =>
  `The table has ${String(rows)} row${rows === 1 ? '' : 's'}, because the same failure of a test in several projects is one finding.`

function quadrantLines(triaged: readonly TriagedTest[]): string[] {
  const counts = quadrantCounts(triaged)
  const present = QUADRANTS.filter((q) => (counts[q] ?? 0) > 0)
  if (present.length === 0) return []
  return [present.map((q) => `**${q}** ${String(counts[q] ?? 0)}`).join(' · '), '']
}

function debtLines(debt: FlakyDebt): string[] {
  if (debt.count === 0) return []
  return [`**${String(debt.count)} of ${String(debt.total)}** ${DEBT_NOTE}`, '']
}

export const DEBT_NOTE = 'failed before this run too, in the history restored for it.'

export const DEBT_CAVEAT =
  'Each of these failed, timed out or was flaky in an earlier run of the history restored for ' +
  'this run. On a pull request that history comes from the default branch’s cache, and it keeps ' +
  'at most 50 runs per test by default, so a date is the earliest it holds. Nothing here says a ' +
  'failure has nothing to do with this change.'

function debtSection(debt: FlakyDebt): string[] {
  if (debt.count === 0) return []
  return [
    [
      '<details>',
      `<summary>Flaky debt (${String(debt.count)})</summary>`,
      '',
      DEBT_CAVEAT,
      '',
      '| Test | Unstable since | Runs on record | Recent history |',
      '| --- | --- | --- | --- |',
      ...debt.rows.map(
        (r) =>
          `| ${cell(r.testId, ROW_NAME)} | ${cell(r.unstableSince.slice(0, 10), 10)} | ${String(r.totalRuns)} | ${cell(r.statusHistory, 60)} |`,
      ),
      '',
      '</details>',
      '',
    ].join('\n'),
  ]
}

/** Why tests have no verdict, and how many for each reason. */
export function gapReasons(gaps: readonly TriagedTest[]): string {
  const byReason = new Map<string, number>()
  for (const gap of gaps) {
    const reason = gap.unclassified?.reason ?? 'error'
    byReason.set(reason, (byReason.get(reason) ?? 0) + testsOf([gap]).length)
  }
  const words: Record<string, string> = {
    budget: 'the run reached its token budget',
    error: 'the classifier call failed',
    'not-dispatched': 'never reached, for the reason in their rows',
    'not-run': 'the classifier never ran — see the notice above',
  }
  return [...byReason].map(([r, n]) => `${String(n)} — ${words[r] ?? r}`).join('; ')
}

function gapLines(gaps: readonly TriagedTest[]): string[] {
  if (gaps.length === 0) return []
  return [
    `> **${String(testsOf(gaps).length)} unclassified.** ` +
      gapReasons(gaps) +
      '. A missing row would read as "nothing was wrong with this test", so they are listed below.',
    '',
  ]
}

/**
 * Beside the quadrant of a verdict that its own root cause contradicts.
 *
 * The table is what most people read, and there the verdict looked settled while the
 * hypothesis under it said that the test was at fault (#445). A mark and not another
 * quadrant: the measured accuracy is the classifier's, and nothing measures how
 * often the other agent is right to disagree.
 */
export const CONTRADICTED = '⚠️'
export const CONTRADICTED_NOTE =
  `${CONTRADICTED} beside a quadrant: the root cause of that test contradicts the verdict, or says that it may. ` +
  'The verdict and the counts above stay as the classifier gave them. The section of the test has the reason.'

export const isContradicted = ({ rootCause }: TriagedTest): boolean =>
  rootCause !== undefined && contradictsVerdict(rootCause)

function row(entry: TriagedTest): string {
  const name = cell(idOf(entry), ROW_NAME)
  if (entry.classification === undefined) {
    return `| ${name} | — | — | unclassified: ${cell(entry.unclassified?.detail ?? '', 60)} |`
  }
  return [
    '',
    name,
    `${quadrantOf(entry.classification)}${isContradicted(entry) ? ` ${CONTRADICTED}` : ''}`,
    entry.classification.confidence.toFixed(2),
    cell(entry.classification.reasoning, ROW_REASON),
    '',
  ].join(' | ')
}

/**
 * Whether a test's section says anything its table row does not.
 *
 * A section opens by restating the row — file, quadrant, confidence, reason —
 * and for a finding nobody explained further that restatement was all a section
 * held, so every finding was said twice. One is written now only for what a row
 * has no room for:
 *
 * - a root-cause hypothesis, with its mechanism and confidence, any alternative,
 *   the files it implicates and a count of the paths it named that do not exist;
 * - a fix suggestion: summary, approach, illustrative patch, risks, test gap;
 * - why either of them is missing, when the verdict qualified for both;
 * - what was cut or redacted from the evidence the verdict was made on;
 * - a quotation the verdict rests on that is not in that evidence;
 * - the whole reason, when the row had to cut it;
 * - the title and the file in full, when the row had to cut the test's id.
 *
 * A finding with none of these gets a collapsed section for its projects, its error and
 * its steps, and is in the table and nowhere else when it has none of the three.
 */
function addsToRow(entry: TriagedTest): boolean {
  const c = entry.classification
  if (c === undefined) return false
  return (
    entry.rootCause !== undefined ||
    entry.fixSuggestion !== undefined ||
    entry.unexplained !== undefined ||
    (entry.evidenceNotes ?? []).length > 0 ||
    (entry.unverifiedEvidence ?? []).length > 0 ||
    cut(c.reasoning, ROW_REASON) ||
    cut(idOf(entry), ROW_NAME)
  )
}

/** What the test failed with. A test that only came and went may have none. */
export const errorOf = (entry: TriagedTest): string | undefined => entry.test.result.error?.message

/** Of an error, enough for what was expected and what was there instead. The log has the rest. */
const ERROR_CAP = 800

/** That it failed, and in how many attempts. */
export function failedIn({ test: { result } }: TriagedTest): string {
  if (result.attempts < 2) return 'Failed'
  return result.flakyWithinRun
    ? `Failed, and passed on attempt ${String(result.attempts)}`
    : `Failed in each of ${String(result.attempts)} attempts`
}

/**
 * The error as the runner wrote it, and how many attempts had one.
 *
 * Without it a reader had a verdict on a failure and not the failure (#459). A pull request
 * writes this text, so it is treated as the steps are: see `stepLines`.
 */
function errorLines(message: string, entry: TriagedTest): string[] {
  const { text } = sanitiseField('errorMessage', message, ERROR_CAP)
  return [`${failedIn(entry)}:`, '', '```text', text.trim().replace(/```/g, "'''"), '```', '']
}

/**
 * That one verdict speaks for several projects, and which of them it was reached on.
 *
 * The rows were three before, and a reader could see three answers agree. Now one was
 * asked, so the report says so, with every project by name: a row only counts them.
 */
function projectLines(entry: TriagedTest, classified: boolean): string[] {
  const projects = projectsOf(entry)
  if (projects.length < 2) return []
  const names = projects.map((project) => codeSpan(project)).join(', ')
  const verdict = classified
    ? ` The verdict was reached once, on ${codeSpan(entry.test.result.project ?? '')}.`
    : ''
  return [`The same failure in ${String(projects.length)} projects: ${names}.${verdict}`, '']
}

/** What Playwright recorded the test doing. Only a failed end-to-end test has any. */
export const stepsOf = (entry: TriagedTest): string | undefined => entry.test.result.error?.steps

/**
 * What stands above the steps.
 *
 * Beside a verdict they read as what it rests on, and they are not: triage is not
 * given them (#431). The agent that looks for the cause is (#438), so a section with
 * a hypothesis says that too. A test holds both sentences to the prompts in force.
 */
export const STEPS_CAPTION =
  'What the test did up to the failure, as Playwright recorded it. Under a step is the element its ' +
  'locator matched, and the part of the page that holds it. The classifier was not shown these steps.'
export const STEPS_SHOWN = 'The agent that wrote the hypothesis was.'
export const STEPS_SHOWN_TO_BOTH =
  'The agents that wrote the hypothesis and the suggested fix were.'

/** What stands above the steps of this test: who was shown them depends on what it has. */
export function stepsCaption({ rootCause, fixSuggestion }: TriagedTest): string {
  if (rootCause === undefined) return STEPS_CAPTION
  return `${STEPS_CAPTION} ${fixSuggestion === undefined ? STEPS_SHOWN : STEPS_SHOWN_TO_BOTH}`
}

/**
 * The steps as they were recorded, in a fence, where nothing is markup.
 *
 * They quote the page and the test, and a pull request writes both. No model
 * stands between them and this document, so they get here what a prompt would
 * have given them: secrets and invisible characters removed, and the same cap.
 */
function stepLines(steps: string, entry: TriagedTest): string[] {
  const { text } = sanitiseField('testSteps', steps)
  return [stepsCaption(entry), '', '```text', text.replace(/```/g, "'''"), '```', '']
}

const collapsible = (summary: string, lines: readonly string[]): string[] => [
  '<details>',
  `<summary>${summary}</summary>`,
  '',
  ...lines,
  '</details>',
  '',
]

function section(
  entry: TriagedTest,
  open: boolean,
  error: string | undefined,
  steps: string | undefined,
): string {
  const c = entry.classification
  const file = codeSpan(entry.test.result.file)
  const lines: string[] =
    c === undefined
      ? [`${file} — **unclassified**: ${cell(entry.unclassified?.detail ?? '', ROW_REASON)}`, '']
      : [
          `${file} — **${quadrantOf(c)}**, confidence ${c.confidence.toFixed(2)}`,
          '',
          escapeAgentText(c.reasoning),
          '',
        ]

  lines.push(...projectLines(entry, c !== undefined))
  if (error !== undefined) lines.push(...errorLines(error, entry))

  if (entry.evidenceNotes !== undefined && entry.evidenceNotes.length > 0) {
    lines.push(
      `> **Evidence changed before the model read it** — ${escapeAgentText(entry.evidenceNotes.join('; '))}.`,
      '',
    )
  }

  // Beside the verdict it props up: an invented quotation reads exactly like a real one.
  if (entry.unverifiedEvidence !== undefined && entry.unverifiedEvidence.length > 0) {
    const quotes = entry.unverifiedEvidence.map((quote) => `“${cell(quote)}”`)
    lines.push(`> **Quoted, but not in what the model was shown:** ${quotes.join(', ')}.`, '')
  }

  // Before the hypothesis, which can be checked against them. One click away in
  // either kind of section, so they are not folded twice.
  if (steps !== undefined) {
    const said = stepLines(steps, entry)
    lines.push(...(open ? collapsible('What the test did', said) : said))
  }

  if (entry.rootCause !== undefined) {
    const rc = entry.rootCause
    lines.push(
      `**Hypothesis** (${rc.mechanism}, confidence ${rc.confidence.toFixed(2)}): ${escapeAgentText(rc.hypothesis)}`,
      '',
    )
    if (rc.alternativeHypothesis !== undefined) {
      lines.push(`**Alternative:** ${escapeAgentText(rc.alternativeHypothesis)}`, '')
    }
    if (rc.implicatedFiles.length > 0) {
      lines.push(`**Files:** ${rc.implicatedFiles.map((f) => codeSpan(f)).join(', ')}`, '')
    }
    if (entry.droppedFiles !== undefined && entry.droppedFiles.length > 0) {
      lines.push(
        `> ${String(entry.droppedFiles.length)} named path(s) are not in the checkout and were dropped.`,
        '',
      )
    }
  }

  if (entry.fixSuggestion !== undefined) {
    const fix = entry.fixSuggestion
    lines.push(
      `**Suggested fix:** ${escapeAgentText(fix.summary)}`,
      '',
      escapeAgentText(fix.approach),
      '',
    )
    if (fix.patch !== undefined) {
      // Fenced, and labelled as not applied. Nothing in this pipeline can apply it.
      lines.push(
        '_Illustrative only — nothing applies this._',
        '',
        '```diff',
        fix.patch.replace(/```/g, "'''"),
        '```',
        '',
      )
    }
    // `flat`, so that a risk with a line break in it stays one item of the list.
    lines.push('**Risks:**', '', ...fix.risks.map((risk) => `- ${flat(risk)}`), '')
    if (fix.testGap !== undefined) lines.push(`**Test gap:** ${escapeAgentText(fix.testGap)}`, '')
  }

  if (entry.unexplained !== undefined) {
    const missing = entry.rootCause === undefined ? 'No root cause' : 'No suggested fix'
    lines.push(`> **${missing}** — ${whyUnexplained(entry.unexplained)}.`, '')
  }

  const title = cell(titleOf(entry), 120)
  return (open ? [`### ${title}`, '', ...lines] : collapsible(title, lines)).join('\n')
}

/**
 * How a document quotes a string it did not write. Each of the two has its own way: `cell` for
 * Markdown, and for HTML nothing here, because there whatever is put in the page is escaped.
 */
type Quote = (text: string, max?: number) => string

/** The detail is an error's message, which can quote what the model was sent. */
export const whyUnexplained = ({ reason, detail }: Gap, quote: Quote = cell): string => {
  if (reason === 'budget') return 'the run reached its token budget first'
  return `${reason === 'error' ? 'the call failed: ' : ''}${quote(detail, ROW_REASON)}`
}

export const METHODOLOGY_URL =
  'https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md'

function renderFooter(input: ReportInput): string {
  const { spend } = input
  const versions = Object.entries(input.promptVersions)
    .map(([agent, version]) => `${agent} \`${version}\``)
    .join(', ')
  const { claim, rest } = accuracyStatement(input)

  return [
    '',
    '---',
    '',
    `Model${input.models.length > 1 ? 's' : ''} ${input.models.map((model) => `\`${model}\``).join(', ')} · ${versions} · ${String(spend.inputTokens + spend.outputTokens)} tokens · ${formatSpend(spend)}`,
    '',
    `**${claim}** ${rest} [Methodology](${METHODOLOGY_URL})`,
    '',
  ].join('\n')
}

/**
 * The accuracy line, naming what was scored and on what.
 *
 * The slice and the prompt version come from a committed file that a pull
 * request can edit, so they go through `cell` like any other repository string.
 * The two percentages are derived from one rounded number, so they always sum
 * to 100.
 *
 * Where the report explains a verdict too, the line says the figure stops at the
 * verdict. The dataset labels who owns a failure and how it behaves, not why it
 * happened, so a root cause under "81% joint" would borrow a number nobody
 * measured for it.
 *
 * And where the failures are another repository's, it says so. The dataset is made of
 * this one's, and "wrong about 8% of failures" would be a promise about code that
 * nothing here has ever seen.
 */
export function accuracyStatement(
  { accuracy, triaged, elsewhere = false }: ReportInput,
  quote: Quote = cell,
): { claim: string; rest: string } {
  if (accuracy === undefined) {
    return {
      claim: 'This classifier has not been scored yet.',
      rest:
        'No accuracy figure exists, so none is quoted — ' +
        'read every verdict above as a suggestion from an unmeasured system.',
    }
  }
  const right = Math.round(accuracy.joint * 100)
  const scored =
    accuracy.classifier === 'baseline'
      ? 'baseline heuristic'
      : `prompt ${quote(accuracy.promptVersion ?? 'unversioned', 40)}`
  const on =
    accuracy.ofASuite === true
      ? `${String(accuracy.n)} failures of a test suite whose product is not in its repository (${scored}). `
      : `${elsewhere ? 'Sentra’s own' : 'the'} golden dataset ` +
        `(${scored}, ${quote(accuracy.slice, 40)} slice, n=${String(accuracy.n)}). `
  const explains = triaged.some((entry) => entry.rootCause !== undefined)
  return {
    claim: `Measured accuracy of this classifier: ${String(right)}% joint`,
    rest:
      `on ${on}` +
      (elsewhere
        ? 'Nobody has measured it on this repository, and it has seen none of its failures before: ' +
          'expect less, and read the verdicts above as a hint about where to look first.'
        : `It is wrong about ${String(100 - right)}% of failures — read the verdicts above with that in mind.`) +
      (explains ? ' Root causes and suggested fixes are not scored at all.' : ''),
  }
}

/**
 * Fit the document under the limit without losing the footer.
 *
 * The footer carries the accuracy figure, which is the line that stops a reader
 * treating the rest as ground truth — so it is the one part that must survive
 * truncation. Sections are dropped from the end, where the flaky debt and then
 * the collapsed non-`app_code` findings are, rather than characters from the
 * middle.
 *
 * A collapsed section starts at `<details>`, not at a heading. Cut anywhere
 * inside one and the notice and the footer render inside a `<details>` that
 * never closes, folded under the last test's summary, so a footer that is
 * still in the text is no longer on the page.
 */
export function fit(body: string, footer: string, limit: number): string {
  const whole = body + footer
  if (whole.length <= limit) return whole

  const room = limit - footer.length - TRUNCATION_NOTICE.length - RESERVE
  const kept = body.slice(0, Math.max(0, room))
  // Cut at a section boundary so the document does not end mid-sentence.
  const boundary = Math.max(kept.lastIndexOf('\n### '), kept.lastIndexOf('\n<details>'))
  return (boundary > 0 ? kept.slice(0, boundary) : kept) + TRUNCATION_NOTICE + footer
}
