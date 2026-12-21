import { join } from 'node:path'
import { DATASET_DIR, listFixtures, loadLabels, loadPayload } from './dataset.js'
import {
  ANSWERS,
  askingTriage,
  FAILURES,
  isRight,
  markedStudy,
  most,
  type Condition,
  type Failure,
} from './marked-study.js'
import {
  FIRST,
  NEW_FAILURES as EARLIER,
  study as earlier,
  TRAP as EARLIER_TRAP,
} from './page-note-study.js'
import type { PaidRunDeps } from './paid-run.js'
import { inSlice } from './slices.js'

/**
 * Does triage name the cause of an end-to-end failure when it is told which element
 * each step of the test acted on (#431)?
 *
 * `triage.v5` is `triage.v4` with the steps of the test beside the page. The rule
 * compares it with `triage.v2`, which is in force. The answers of `triage.v4` are
 * there to tell the steps from the page, and no condition reads them.
 *
 * The rule, the key and this file were committed before any answer was bought. The
 * rule in words is in `docs/eval-methodology.md`.
 */

const SLUG = 'steps-study'

const IN_FORCE = 'triage.v2'
const PAGE_ALONE = 'triage.v4'
const STEPS = 'triage.v5'
type Version = typeof IN_FORCE | typeof PAGE_ALONE | typeof STEPS

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

/** Run for this study, five times each, after the note about the steps was written. */
export const NEW_FAILURES: Readonly<Record<string, Failure>> = {
  'describe-adds-a-description-to-a-task': {
    cause:
      'The description was typed into another field. The first textbox of the page is the one for a new task above the list, so the task was saved without a description.',
    verdict: { owner: 'test_code', determinism: 'deterministic' },
  },
  'finish-finishes-a-task': {
    cause:
      'The test clicked another button. The second button of the row is "Move down" and not "Complete", so the task was moved and never finished.',
    verdict: { owner: 'test_code', determinism: 'deterministic' },
  },
  'clear-review-clears-a-finished-review': {
    cause:
      'The test deleted another task. The first row with "Review" in it is "Review the migration plan", so that one was removed and "Review the release checklist" was never touched.',
    verdict: { owner: 'test_code', determinism: 'deterministic' },
  },
  'retitle-gives-a-task-another-title': {
    cause:
      'The application did not keep the new title. The test edited the right task, typed into its title field and saved.',
    verdict: { owner: 'app_code', determinism: 'deterministic' },
  },
  'drop-drops-a-task-that-is-no-longer-needed': {
    cause:
      'The application kept the task on the board after the test had deleted the right one and confirmed it.',
    verdict: { owner: 'app_code', determinism: 'deterministic' },
  },
}

const RENAME = 'rename-renames-a-task'

/** A locator matched something its author did not mean. Only the steps say so outright. */
export const WRONG_ELEMENT = [
  RENAME,
  'describe-adds-a-description-to-a-task',
  'finish-finishes-a-task',
  'clear-review-clears-a-finished-review',
]

/** Every step was right and the application was not. The note could send a reader to the steps. */
export const TRAPS = [
  EARLIER_TRAP,
  'retitle-gives-a-task-another-title',
  'drop-drops-a-task-that-is-no-longer-needed',
]

/** The causes that the page alone already gave away in the study before this one. */
export const GIVEN_BY_THE_PAGE = Object.keys(EARLIER).filter((name) => name !== RENAME)

const ALL: Readonly<Record<string, Failure>> = { ...EARLIER, ...NEW_FAILURES }
const NEW_NAMES = Object.keys(NEW_FAILURES)

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

const payloadsIn = (name: string): string => {
  if (name in NEW_FAILURES) return join('eval', SLUG, FAILURES)
  return name in EARLIER ? join(earlier.home, FAILURES) : DATASET_DIR
}

const errorOf = (name: string) => loadPayload(name, payloadsIn(name)).payload.subject.result.error

/** The fixtures of the development slice that `triage.v5` is asked about in other words than `triage.v2`. */
export const shownFixtures = (): string[] =>
  listFixtures().filter((name) => {
    const error = errorOf(name)
    return inSlice(name, 'dev') && (error?.page ?? error?.steps) !== undefined
  })

export const study = markedStudy<Version>({
  slug: SLUG,
  issue: 431,
  model: 'claude-haiku-5-5',
  versions: [IN_FORCE, PAGE_ALONE, STEPS],
  asks: () => [
    ...NEW_NAMES.map((name) => [name, IN_FORCE] as const),
    ...NEW_NAMES.map((name) => [name, PAGE_ALONE] as const),
    ...[...shownFixtures(), ...Object.keys(ALL)].map((name) => [name, STEPS] as const),
  ],
  causes: {
    [FIRST]: earlier.causes[FIRST] ?? '',
    ...Object.fromEntries(Object.entries(ALL).map(([name, { cause }]) => [name, cause])),
  },
  ...askingTriage<Version>(payloadsIn),
  answersIn: (name, version, own) => {
    if (version === STEPS || name in NEW_FAILURES) return own
    // The study before this one bought what it did not find with the dataset.
    return version === PAGE_ALONE || name in EARLIER ? join(earlier.home, ANSWERS) : undefined
  },
})

// ---------------------------------------------------------------------------
// What is read off the answers
// ---------------------------------------------------------------------------

type Compared = typeof IN_FORCE | typeof STEPS

export interface Findings {
  /** Fixtures of the headline that `triage.v2` has right and `triage.v5` has not. */
  lost: readonly string[]
  /** The failures of both studies with a verdict in the key, where the consensus is that verdict. */
  right: Readonly<Record<Compared, readonly string[]>>
  /** Failures whose cause most of the answers name. */
  named: Readonly<Record<Compared, readonly string[]>>
}

export async function findings(dir: string = study.home): Promise<Findings> {
  const named = await study.named(dir)
  const namedBy = (version: Compared): string[] =>
    [FIRST, ...Object.keys(ALL)].filter((name) => most(named(name, version)))
  const rightBy = async (version: Compared): Promise<string[]> => {
    const right = await Promise.all(
      Object.entries(ALL).map(
        async ([name, { verdict }]) =>
          verdict !== null && isRight(await study.recorded(name, version, dir), verdict),
      ),
    )
    return Object.keys(ALL).filter((_, i) => right[i] === true)
  }

  const fixtures = await Promise.all(
    shownFixtures().map(async (name) => ({
      name,
      labels: loadLabels(name),
      before: await study.recorded(name, IN_FORCE, dir),
      after: await study.recorded(name, STEPS, dir),
    })),
  )
  return {
    lost: fixtures
      .filter(({ labels }) => !labels.lowConfidenceGroundTruth)
      .filter(({ labels, before, after }) => isRight(before, labels) && !isRight(after, labels))
      .map(({ name }) => name),
    right: { [IN_FORCE]: await rightBy(IN_FORCE), [STEPS]: await rightBy(STEPS) },
    named: { [IN_FORCE]: namedBy(IN_FORCE), [STEPS]: namedBy(STEPS) },
  }
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/** What the findings decide: `triage.v5` goes into force if every condition is met. */
export function decide({ lost, right, named }: Findings): Condition[] {
  const of = (names: readonly string[], all: readonly string[]): number =>
    names.filter((name) => all.includes(name)).length
  const count = (n: number): string => String(n)
  const wrong = of(WRONG_ELEMENT, named[STEPS])
  const wrongBefore = of(WRONG_ELEMENT, named[IN_FORCE])
  const traps = of(TRAPS, right[STEPS])
  const kept = of(GIVEN_BY_THE_PAGE, named[STEPS])
  return [
    {
      asks: 'No fixture of the headline with steps or a page is lost',
      found: `${count(lost.length)} lost`,
      met: lost.length === 0,
    },
    {
      asks: 'The verdicts on the failures of both studies are no worse, and the 3 traps are right',
      found: `${count(right[STEPS].length)} right, and ${count(right[IN_FORCE].length)} before; ${count(traps)} of the traps`,
      met: right[STEPS].length >= right[IN_FORCE].length && traps === TRAPS.length,
    },
    {
      asks: 'The cause of the first failure is named',
      found: named[STEPS].includes(FIRST) ? 'named' : 'not named',
      met: named[STEPS].includes(FIRST),
    },
    {
      asks: 'The cause is named on 3 of the 4 other wrong elements, and on 2 more than before',
      found: `on ${count(wrong)}, and on ${count(wrongBefore)} before`,
      met: wrong >= 3 && wrong >= wrongBefore + 2,
    },
    {
      asks: 'The cause is still named on the 4 failures that the page explains',
      found: `on ${count(kept)}`,
      met: kept === GIVEN_BY_THE_PAGE.length,
    },
  ]
}

async function rule(dir: string): Promise<{ conditions: Condition[]; verdict: string }> {
  const conditions = decide(await findings(dir))
  const verdict = conditions.every(({ met }) => met)
    ? `The rule is met: ${STEPS} goes into force.`
    : `The rule is not met: ${IN_FORCE} stays in force.`
  return { conditions, verdict }
}

export const main = (argv: string[], deps: PaidRunDeps = {}, dir?: string): Promise<number> =>
  study.run(argv, rule, deps, dir)

if (process.argv[1]?.endsWith('steps-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
