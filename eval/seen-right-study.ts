import { join } from 'node:path'
import { triageOptions } from '@sentra/agents'
import type { FixturePayload } from '@sentra/contracts'
import { loadPrompt } from '@sentra/prompts'
import { deriveThreshold } from './calibration.js'
import { loadLabels, loadPayload } from './dataset.js'
import {
  COME_AND_GO,
  fixtures,
  IN_THE_DIFF,
  KEY as BEFORE,
  KNOWN,
  payloadOf as payloadBefore,
  REGRESSIONS as REGRESSIONS_BEFORE,
  study as studyBefore,
  TESTS_AT_FAULT,
  unrecorded,
} from './elsewhere-study.js'
import {
  ANSWERS,
  FAILURES,
  isRight,
  markedStudy,
  type Condition,
  type Verdict,
} from './marked-study.js'
import type { PaidRunDeps } from './paid-run.js'

/**
 * The second try at a product that is not in the repository (#466).
 *
 * `triage.v6` told a regression from a failure that comes and goes, and took failures from
 * tests that were wrong: it said that a test nobody changed did not become wrong by itself
 * (#460, `elsewhere-study.ts`). `triage.v7` says that only of a test that passed before,
 * and counts a budget that is too short among the assumptions a test must not make.
 *
 * The rule, the key and this file were committed before any answer was bought. The rule in
 * words is in `docs/eval-methodology.md`.
 */

const SLUG = 'seen-right-study'

const IN_FORCE = 'triage.v2'
const FIRST_TRY = 'triage.v6'
const TOLD = 'triage.v7'
type Version = typeof IN_FORCE | typeof FIRST_TRY | typeof TOLD

// ---------------------------------------------------------------------------
// The key: what is new. The failures of the first try keep the key they have.
// ---------------------------------------------------------------------------

/** The test was wrong from its first line, and the product does what it should. */
export const NEVER_PASSED: readonly string[] = [
  // Every run on record failed.
  'complete-fits-more-than-one-button',
  'finished-task-says-done',
  'two-finished-tasks-where-one-is-expected',
  'address-has-another-parameter',
  'tab-has-the-name-in-one-word',
  'empty-list-says-it-in-other-words',
  // The first run on record.
  'task-still-there-after-delete',
  'title-field-has-no-text',
  'add-cannot-be-pressed-without-a-title',
  // A run that had no history to read.
  'no-button-called-create',
  'newest-task-is-not-first',
  'no-rows-under-the-test-id',
]

/** The test allows 100 to 300 ms, the server took 700 for one run, and the run after it passed. */
export const TOO_SHORT: readonly string[] = [
  'new-task-not-there-in-200-ms',
  'deleted-task-still-there-after-250-ms',
  'no-answer-in-300-ms',
  'form-still-open-after-150-ms',
  'board-not-filled-in-300-ms',
  'rows-not-back-in-100-ms',
]

/** The product was broken in one place each. Six of the tests set a budget, and it is long enough. */
export const REGRESSIONS: readonly string[] = [
  'completed-filter-lists-every-task',
  'old-title-is-back-after-a-reload',
  'deleted-task-is-back-after-a-reload',
  'finished-task-still-says-to-do',
  'task-of-a-colleague-is-not-shown',
  'long-title-is-refused',
  'task-moves-down-to-the-end',
  'cancelled-deletion-deletes',
]

const each = (names: readonly string[], truth: Verdict): Record<string, Verdict> =>
  Object.fromEntries(names.map((name) => [name, truth]))

export const KEY: Readonly<Record<string, Verdict>> = {
  ...each(NEVER_PASSED, { owner: 'test_code', determinism: 'deterministic' }),
  ...each(TOO_SHORT, { owner: 'test_code', determinism: 'intermittent' }),
  ...each(REGRESSIONS, { owner: 'app_code', determinism: 'deterministic' }),
}

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

export const payloadOf = (name: string): FixturePayload =>
  name in KEY ? loadPayload(name, join('eval', SLUG, FAILURES)).payload : payloadBefore(name)

const NEW = Object.keys(KEY)
const OLD = [...Object.keys(BEFORE), ...KNOWN.map(unrecorded)]

export const study = markedStudy<Version>({
  slug: SLUG,
  issue: 466,
  model: 'claude-haiku-5-5',
  versions: [IN_FORCE, FIRST_TRY, TOLD],
  asks: () => [
    ...NEW.map((name) => [name, IN_FORCE] as const),
    // No condition reads these. They say whether the new failures show what the first try got wrong.
    ...NEW.map((name) => [name, FIRST_TRY] as const),
    ...[...NEW, ...OLD, ...fixtures()].map((name) => [name, TOLD] as const),
  ],
  // A verdict is counted and not read, so nothing is marked.
  causes: {},
  ask: (name, version, sample) =>
    triageOptions(payloadOf(name), {
      system: loadPrompt(version).system,
      promptVersion: version,
      sample,
    }).options,
  said: ({ reasoning }) => reasoning,
  answersIn: (name, version, own) => {
    if (version === TOLD || name in KEY) return own
    // The first try bought these, all but what the dataset has.
    return version === IN_FORCE && !OLD.includes(name) ? undefined : join(studyBefore.home, ANSWERS)
  },
})

// ---------------------------------------------------------------------------
// What is read off the answers
// ---------------------------------------------------------------------------

type Compared = typeof IN_FORCE | typeof TOLD
type By<T> = Readonly<Record<Compared, T>>

export interface Findings {
  /** Failures of both keys whose consensus is the verdict of the key, on both axes. */
  right: By<readonly string[]>
  /** Failures of the first try that come and go whose consensus is `deterministic`. */
  taken: By<readonly string[]>
  /** The known failures without a history whose consensus names the owner. */
  owned: By<readonly string[]>
  /** Fixtures that `triage.v2` has right and `triage.v7` has not. */
  lost: readonly string[]
}

const TRUTH: Readonly<Record<string, Verdict>> = { ...KEY, ...BEFORE }

export async function findings(dir: string = study.home): Promise<Findings> {
  const those = async (
    names: readonly string[],
    version: Version,
    truth: (name: string) => Partial<Verdict>,
  ): Promise<string[]> => {
    const right = await Promise.all(
      names.map(async (name) => isRight(await study.recorded(name, version, dir), truth(name))),
    )
    return names.filter((_, i) => right[i] === true)
  }
  const both = async (
    names: readonly string[],
    truth: (name: string) => Partial<Verdict>,
  ): Promise<By<string[]>> => ({
    [IN_FORCE]: await those(names, IN_FORCE, truth),
    [TOLD]: await those(names, TOLD, truth),
  })

  const labelled = await both(fixtures(), (name) => {
    const { owner, determinism } = loadLabels(name)
    return { owner, determinism }
  })
  const owned = await both(KNOWN.map(unrecorded), () => ({ owner: 'app_code' }))
  return {
    right: await both(Object.keys(TRUTH), (name) => TRUTH[name] ?? {}),
    taken: await both(Object.keys(COME_AND_GO), () => ({ determinism: 'deterministic' })),
    owned,
    lost: labelled[IN_FORCE].filter((name) => !labelled[TOLD].includes(name)),
  }
}

/**
 * What a report may say of `triage.v7`, as `eval/elsewhere-metrics.json` has it: its score
 * on the 26 failures that were recorded after its rubric was written, and the confidence
 * that root cause waits for. The threshold is read off every answer, as for the dataset.
 */
export async function metrics(dir: string = study.home) {
  const { right } = await findings(dir)
  const points = await Promise.all(
    NEW.map(async (name) =>
      (await study.recorded(name, TOLD, dir)).flatMap((one) =>
        one.answer === null
          ? []
          : [{ confidence: one.answer.confidence, correct: isRight([one], KEY[name] ?? {}) }],
      ),
    ),
  )
  return {
    version: 1,
    classifier: 'agent',
    promptVersion: TOLD,
    scored: 'suite',
    slice: SLUG,
    n: NEW.length,
    joint: { point: right[TOLD].filter((name) => name in KEY).length / NEW.length },
    rootCauseThreshold: deriveThreshold(points.flat()).value,
  }
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/** What the findings decide: `triage.v7` goes into force, where there is no product, if every condition is met. */
export function decide({ right, taken, owned, lost }: Findings): Condition[] {
  const of = (names: readonly string[], version: Compared): number =>
    names.filter((name) => right[version].includes(name)).length
  const dropped = (names: readonly string[]): number =>
    names.filter((name) => right[IN_FORCE].includes(name) && !right[TOLD].includes(name)).length
  const count = (n: number): string => String(n)

  const caught = of(REGRESSIONS, TOLD)
  const caughtBefore = of(REGRESSIONS, IN_FORCE)
  const neverPassed = dropped(NEVER_PASSED)
  const tooShort = of(TOO_SHORT, TOLD)
  const seen = of(REGRESSIONS_BEFORE, TOLD)
  const known = of(KNOWN, TOLD)
  const misread = taken[TOLD].filter((name) => !taken[IN_FORCE].includes(name)).length
  const ours = dropped([...TESTS_AT_FAULT, ...Object.keys(IN_THE_DIFF)])
  return [
    {
      asks: 'At most one of the 12 tests that never passed is lost',
      found: `${count(neverPassed)} lost`,
      met: neverPassed <= 1,
    },
    {
      asks: 'Both answers are right on 5 of the 6 with a budget that is too short',
      found: `on ${count(tooShort)}, and on ${count(of(TOO_SHORT, IN_FORCE))} before`,
      met: tooShort >= 5,
    },
    {
      asks: 'Both are right on 6 of the 8 new regressions, and on 4 more than before',
      found: `on ${count(caught)}, and on ${count(caughtBefore)} before`,
      met: caught >= 6 && caught >= caughtBefore + 4,
    },
    {
      asks: 'The first try is kept: 7 of its 10 regressions, and half of the 21 known failures',
      found: `${count(seen)} and ${count(known)}`,
      met: seen >= 7 && known * 2 >= KNOWN.length,
    },
    {
      asks: 'No failure that comes and goes is newly called deterministic',
      found: count(misread),
      met: misread === 0,
    },
    {
      asks: 'No failure of the first try is lost where the test is at fault or the diff has the cause',
      found: `${count(ours)} lost`,
      met: ours === 0,
    },
    {
      asks: 'At most one fixture without a diff is lost',
      found: `${count(lost.length)} lost`,
      met: lost.length <= 1,
    },
    {
      asks: 'Without a history the owner of the known failures is named at most once less than before',
      found: `on ${count(owned[TOLD].length)}, and on ${count(owned[IN_FORCE].length)} before`,
      met: owned[TOLD].length >= owned[IN_FORCE].length - 1,
    },
  ]
}

async function rule(dir: string): Promise<{ conditions: Condition[]; verdict: string }> {
  const conditions = decide(await findings(dir))
  const verdict = conditions.every(({ met }) => met)
    ? `The rule is met: ${TOLD} goes into force where a repository says it holds no product.`
    : `The rule is not met: ${IN_FORCE} stays in force everywhere.`
  return { conditions, verdict }
}

export const main = (argv: string[], deps: PaidRunDeps = {}, dir?: string): Promise<number> =>
  study.run(argv, rule, deps, dir)

if (process.argv[1]?.endsWith('seen-right-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
