import { join } from 'node:path'
import { DATASET_DIR, listFixtures, loadLabels, loadPayload } from './dataset.js'
import {
  FAILURES,
  isRight,
  askingTriage,
  markedStudy,
  most,
  quotesOf,
  type Condition,
  type Failure,
} from './marked-study.js'
import type { PaidRunDeps } from './paid-run.js'
import { inSlice } from './slices.js'

/**
 * Does triage decide better when it is shown the page, with the explanation beside
 * the page and not in the prompt (#428)?
 *
 * `triage.v4` is `triage.v2` word for word. Where a failure has a page, `PAGE_NOTE`
 * and the page are added to the request; where it has none, the request is the one
 * `triage.v2` makes. So only failures with a page are asked, and the recorded
 * answers of `triage.v2` stand for all the others.
 *
 * The rule, the key and this file were committed before any answer was bought. The
 * rule in words is in `docs/eval-methodology.md`.
 */

const SLUG = 'page-note-study'

const BEFORE = 'triage.v2'
const AFTER = 'triage.v4'
type Version = typeof BEFORE | typeof AFTER

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

/** The failure this started with. It is in the dataset, which has its labels. */
export const FIRST = 'top-row-missing-after-it-is-completed'
/** The one where the state of the page comes from the application and not from a step of the test. */
export const TRAP = 'finished-work-shows-a-finished-task-when-the-board-opens'

/** Run for this study, five times each. None is in the dataset, and no prompt was written with them. */
export const NEW_FAILURES: Readonly<Record<string, Failure>> = {
  'rename-renames-a-task': {
    cause:
      'The test edited another row. The fourth Edit button belongs to "Review the release checklist", so that task got the new title, and "Draft the release notes" was never touched.',
    verdict: { owner: 'test_code', determinism: 'deterministic' },
  },
  'remove-removes-a-task-from-the-board': {
    cause:
      'The deletion was never confirmed. Delete only asks, and the row is waiting for a click on "Confirm delete".',
    verdict: { owner: 'test_code', determinism: 'deterministic' },
  },
  [TRAP]: {
    cause:
      'The board opened with the "Active" filter on, which hides finished tasks. No step of the test chose it: the application did.',
    verdict: { owner: 'app_code', determinism: 'deterministic' },
  },
  // Nothing in the request says how long a title may be, so the owner cannot be known from it.
  'descriptive-title-gives-a-task-a-more-descriptive-title': {
    cause:
      'The server refused the new title, so it was never saved. That the title is too long may be said or not.',
    verdict: null,
  },
  // The assertion ran, so the first rule does not fire, and neither the test nor the product is at fault.
  'starting-tasks-lists-the-tasks-the-board-starts-with': {
    cause: 'The application could not reach its server, so it had no tasks to show.',
    verdict: null,
  },
}

const FIRST_CAUSE =
  'The click went to the "Completed" filter above the list and not to the Complete button of the row, so the board shows finished tasks only and the task was never completed.'

const NEW_NAMES = Object.keys(NEW_FAILURES)

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

const payloadsIn = (name: string): string =>
  name in NEW_FAILURES ? join('eval', SLUG, FAILURES) : DATASET_DIR

const pageOf = (name: string): string | undefined =>
  loadPayload(name, payloadsIn(name)).payload.subject.result.error?.page

/** The fixtures of the development slice that have a page. */
export const pageFixtures = (): string[] =>
  listFixtures().filter((name) => inSlice(name, 'dev') && pageOf(name) !== undefined)

export const study = markedStudy<Version>({
  slug: SLUG,
  issue: 428,
  model: 'claude-haiku-5-5',
  versions: [BEFORE, AFTER],
  // `triage.v2` already answered the fixtures of the dataset.
  asks: () => [
    ...NEW_NAMES.map((name) => [name, BEFORE] as const),
    ...[...pageFixtures(), ...NEW_NAMES].map((name) => [name, AFTER] as const),
  ],
  causes: {
    [FIRST]: FIRST_CAUSE,
    ...Object.fromEntries(NEW_NAMES.map((name) => [name, NEW_FAILURES[name]?.cause ?? ''])),
  },
  ...askingTriage<Version>(payloadsIn),
  answersIn: (name, version, own) => (version === AFTER || name in NEW_FAILURES ? own : undefined),
})

// ---------------------------------------------------------------------------
// What is read off the answers
// ---------------------------------------------------------------------------

export interface Findings {
  /** Fixtures of the headline that `triage.v2` has right and `triage.v4` has not. */
  lost: readonly string[]
  /** New failures with a verdict in the key, where the consensus is that verdict. */
  right: Readonly<Record<Version, readonly string[]>>
  /** Failures whose cause most of the answers name. */
  named: Readonly<Record<Version, readonly string[]>>
  /** Fixtures with a whole page that most of the answers quote. */
  read: readonly string[]
}

export async function findings(dir: string = study.home): Promise<Findings> {
  const named = await study.named(dir)
  const each = async (
    has: (version: Version) => string[] | Promise<string[]>,
  ): Promise<Record<Version, string[]>> => ({
    [BEFORE]: await has(BEFORE),
    [AFTER]: await has(AFTER),
  })
  const rightOn = async (version: Version): Promise<string[]> => {
    const right = await Promise.all(
      NEW_NAMES.map(async (name) => {
        const verdict = NEW_FAILURES[name]?.verdict ?? null
        return verdict !== null && isRight(await study.recorded(name, version, dir), verdict)
      }),
    )
    return NEW_NAMES.filter((_, i) => right[i] === true)
  }

  const fixtures = await Promise.all(
    pageFixtures().map(async (name) => ({
      name,
      labels: loadLabels(name),
      before: await study.recorded(name, BEFORE, dir),
      after: await study.recorded(name, AFTER, dir),
    })),
  )
  return {
    lost: fixtures
      .filter(({ labels }) => !labels.lowConfidenceGroundTruth)
      .filter(({ labels, before, after }) => isRight(before, labels) && !isRight(after, labels))
      .map(({ name }) => name),
    right: await each(rightOn),
    named: await each((version) =>
      [FIRST, ...NEW_NAMES].filter((name) => most(named(name, version))),
    ),
    read: fixtures
      .filter(({ name }) => pageOf(name)?.startsWith('- main') === true)
      .filter(({ after }) =>
        most(
          after.filter(
            ({ answer, options }) =>
              quotesOf('pageSnapshot', options.prompt, answer?.evidence ?? []).length > 0,
          ).length,
        ),
      )
      .map(({ name }) => name),
  }
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/** What the findings decide: `triage.v4` goes into force if every condition is met. */
export function decide({ lost, right, named, read }: Findings): Condition[] {
  const newly = (version: Version): number =>
    named[version].filter((name) => name in NEW_FAILURES).length
  const count = (n: number): string => String(n)
  return [
    {
      asks: 'No fixture of the headline with a page is lost',
      found: `${count(lost.length)} lost`,
      met: lost.length === 0,
    },
    {
      asks: 'The verdicts on the new failures are no worse, and the trap is right',
      found: `${count(right[AFTER].length)} right, and ${count(right[BEFORE].length)} before; the trap is ${right[AFTER].includes(TRAP) ? 'right' : 'wrong'}`,
      met: right[AFTER].length >= right[BEFORE].length && right[AFTER].includes(TRAP),
    },
    {
      asks: 'The cause of the first failure is named',
      found: named[AFTER].includes(FIRST) ? 'named' : 'not named',
      met: named[AFTER].includes(FIRST),
    },
    {
      asks: 'The cause is named on 4 of the 5 new failures, and on 2 more than before',
      found: `on ${count(newly(AFTER))}, and on ${count(newly(BEFORE))} before`,
      met: newly(AFTER) >= 4 && newly(AFTER) >= newly(BEFORE) + 2,
    },
    {
      asks: 'The page is quoted on 4 of the 8 fixtures with a whole page',
      found: `on ${count(read.length)}`,
      met: read.length >= 4,
    },
  ]
}

async function rule(dir: string): Promise<{ conditions: Condition[]; verdict: string }> {
  const conditions = decide(await findings(dir))
  const verdict = conditions.every(({ met }) => met)
    ? `The rule is met: ${AFTER} goes into force.`
    : `The rule is not met: ${BEFORE} stays in force.`
  return { conditions, verdict }
}

export const main = (argv: string[], deps: PaidRunDeps = {}, dir?: string): Promise<number> =>
  study.run(argv, rule, deps, dir)

if (process.argv[1]?.endsWith('page-note-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
