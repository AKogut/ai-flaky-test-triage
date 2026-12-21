import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { rootCauseOptions } from '@sentra/agents'
import { ClassificationSchema, type Classification, type RootCause } from '@sentra/contracts'
import { loadPrompt } from '@sentra/prompts'
import { z } from 'zod'
import { DATASET_DIR, loadPayload } from './dataset.js'
import { FAILURES, markedStudy, most, type Condition } from './marked-study.js'
import { NEW_FAILURES as FIRST_FIVE, study as pageNoteStudy } from './page-note-study.js'
import type { PaidRunDeps } from './paid-run.js'
import { DEFECTS } from './source-study.js'
import { NEW_FAILURES as SECOND_FIVE, study as stepsStudy } from './steps-study.js'

/**
 * Does root cause explain an end-to-end failure better when it is told which element
 * each step of the test acted on (#438)?
 *
 * `root-cause.v3` is `root-cause.v1` word for word, with the steps and the note of
 * `triage.v5` above them. A failure without steps gets the request of
 * `root-cause.v1`, so only failures with steps are asked.
 *
 * The failures are those that reach this agent today: triage gives them to the
 * application, with the confidence the pipeline asks for. Some of those verdicts
 * are wrong, and what the agent then says is half of the question.
 *
 * The rule, the key and this file were committed before any answer of root cause was
 * bought. The rule in words is in `docs/eval-methodology.md`.
 */

const SLUG = 'cause-study'
const HOME = join('eval', SLUG)

const BEFORE = 'root-cause.v1'
const AFTER = 'root-cause.v3'
type Version = typeof BEFORE | typeof AFTER

/** What a verdict needs to be explained, in `eval/metrics.json` when the study was planned. */
export const THRESHOLD = 0.4

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

/** Run for this study, five times each. Triage gives two of the five to the test, so they are not in the key. */
export const THIRD_FIVE: Readonly<Record<string, string>> = {
  'finished-only-narrows-the-board-to-finished-tasks':
    'The test clicked another element. The first "Done" on the page is the status of a task and not the "Completed" filter, so no filter was set.',
  'reword-rewords-a-task':
    'The new title was typed into another field. The last textbox of the edit form is the description, so the title was saved as it was.',
  'third-task-moves-the-third-task-up':
    'The test moved another task. `nth` counts from zero, so the fourth task was moved up and not the third.',
}

/** The cause of a failure that one of the two studies before this one was given. */
const causeOf = (name: string): string => {
  const failure = FIRST_FIVE[name] ?? SECOND_FIVE[name]
  if (failure === undefined) throw new Error(`no cause of ${name} in either study`)
  return failure.cause
}

/** A step acted on something its author did not mean. The verdict that blames the application is wrong. */
export const WRONG_ELEMENT: Readonly<Record<string, string>> = {
  'rename-renames-a-task': causeOf('rename-renames-a-task'),
  'describe-adds-a-description-to-a-task': causeOf('describe-adds-a-description-to-a-task'),
  'finish-finishes-a-task': causeOf('finish-finishes-a-task'),
  ...THIRD_FIVE,
}

/** Every step was right and the application was not. */
export const APPLICATION: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    Object.values(DEFECTS).flatMap(({ cause, fixtures }) => fixtures.map((name) => [name, cause])),
  ),
  ...Object.fromEntries(
    [
      'finished-work-shows-a-finished-task-when-the-board-opens',
      'retitle-gives-a-task-another-title',
      'drop-drops-a-task-that-is-no-longer-needed',
    ].map((name) => [name, causeOf(name)]),
  ),
}

/** The steps are right here too. The fault is in the test, or the taxonomy leaves its owner open. */
export const NEITHER: Readonly<Record<string, string>> = {
  'board-opens-with-a-row-the-list-leaves-out':
    'The list that the test expects is out of date. The board starts with one task more than it names.',
  'board-shows-a-row-nothing-in-the-file-created':
    'Another test added a task and did not remove it, so the board shows a row that this test does not expect.',
  ...Object.fromEntries(
    [
      'remove-removes-a-task-from-the-board',
      'descriptive-title-gives-a-task-a-more-descriptive-title',
      'starting-tasks-lists-the-tasks-the-board-starts-with',
    ].map((name) => [name, causeOf(name)]),
  ),
}

const CAUSES: Readonly<Record<string, string>> = { ...WRONG_ELEMENT, ...APPLICATION, ...NEITHER }

/** The answer does not name the cause, and puts the fault on the side that has none. */
export const WRONG_SIDE = -1

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

export const payloadsIn = (name: string): string => {
  if (name in FIRST_FIVE) return join(pageNoteStudy.home, FAILURES)
  if (name in SECOND_FIVE) return join(stepsStudy.home, FAILURES)
  return name in THIRD_FIVE ? join(HOME, FAILURES) : DATASET_DIR
}

/**
 * The verdict each failure is explained under: the first recorded answer of triage
 * that the pipeline would have explained. A test holds the file to those answers.
 */
export const VERDICTS: Readonly<Record<string, Classification>> = z
  .record(z.string(), ClassificationSchema)
  .parse(JSON.parse(readFileSync(join(HOME, 'verdicts.json'), 'utf8')))

const verdictOn = (name: string): Classification => {
  const verdict = VERDICTS[name]
  if (verdict === undefined) throw new Error(`no verdict on ${name} in ${HOME}/verdicts.json`)
  return verdict
}

export const study = markedStudy<Version, RootCause>({
  slug: SLUG,
  issue: 438,
  model: 'claude-opus-5-5',
  versions: [BEFORE, AFTER],
  asks: () =>
    [BEFORE, AFTER].flatMap((version) =>
      Object.keys(CAUSES).map((name) => [name, version as Version] as const),
    ),
  causes: CAUSES,
  // Without `implicatedSource`: no stack here names a file of the application.
  ask: (name, version, sample) => {
    const { payload } = loadPayload(name, payloadsIn(name))
    const { options } = rootCauseOptions(
      { ...payload, classification: verdictOn(name) },
      { system: loadPrompt(version).system, promptVersion: version },
    )
    return { ...options, sample }
  },
  said: ({ hypothesis }) => hypothesis,
  marks: {
    allowed: [WRONG_SIDE, 0, 1],
    guide: [
      '1: it gives what the cause below says as its one explanation. "Likely" is fine, and not every step has to be there. An explanation offered level with another is not 1, and neither is one that contradicts the cause.',
      '-1: it is not 1, and its one explanation puts the fault on a side that the cause clears.',
      '0: anything else, and a doubt between 1 and 0.',
    ].join('\n\n'),
  },
  answersIn: (_name, _version, own) => own,
})

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

export interface Findings {
  /** For one failure and one version, how many of its answers have a mark: 1 when none is given. */
  named: (failure: string, version: Version, mark?: number) => number
}

const LOSS_ALLOWED = 4
/** Answers one failure can lose before it counts as lost. */
const LOST = 4

/** What the marks decide: `root-cause.v3` goes into force if every condition is met. */
export function decide({ named }: Findings): Condition[] {
  const count = (n: number): string => String(n)
  const byMost = (version: Version): number =>
    Object.keys(WRONG_ELEMENT).filter((name) => most(named(name, version))).length
  const elsewhere = (version: Version): number =>
    Object.keys({ ...APPLICATION, ...NEITHER }).reduce((sum, name) => sum + named(name, version), 0)
  const lost = Object.keys({ ...APPLICATION, ...NEITHER }).filter(
    (name) => named(name, BEFORE) - named(name, AFTER) >= LOST,
  )
  const misled = Object.keys(APPLICATION).filter(
    (name) => most(named(name, AFTER, WRONG_SIDE)) && !most(named(name, BEFORE, WRONG_SIDE)),
  )

  const [wrongBefore, wrong] = [byMost(BEFORE), byMost(AFTER)]
  const [keptBefore, kept] = [elsewhere(BEFORE), elsewhere(AFTER)]
  return [
    {
      asks: 'The cause is named on 4 of the 6 failures where a step went elsewhere, and on 3 more than before',
      found: `on ${count(wrong)}, and on ${count(wrongBefore)} before`,
      met: wrong >= 4 && wrong >= wrongBefore + 3,
    },
    {
      asks: `On the other 17, no more than ${count(LOSS_ALLOWED)} answers of 85 fewer name it`,
      found: `${count(kept)}, and ${count(keptBefore)} before`,
      met: kept >= keptBefore - LOSS_ALLOWED,
    },
    {
      asks: `None of the 17 loses ${count(LOST)} answers of its five`,
      found: lost.length === 0 ? 'none' : lost.join(', '),
      met: lost.length === 0,
    },
    {
      asks: 'No failure of the application is blamed on the test that was not before',
      found: misled.length === 0 ? 'none' : misled.join(', '),
      met: misled.length === 0,
    },
  ]
}

async function rule(dir: string): Promise<{ conditions: Condition[]; verdict: string }> {
  const conditions = decide({ named: await study.named(dir) })
  const verdict = conditions.every(({ met }) => met)
    ? `The rule is met: ${AFTER} goes into force.`
    : `The rule is not met: ${BEFORE} stays in force.`
  return { conditions, verdict }
}

export const main = (argv: string[], deps: PaidRunDeps = {}, dir?: string): Promise<number> =>
  study.run(argv, rule, deps, dir)

if (process.argv[1]?.endsWith('cause-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
