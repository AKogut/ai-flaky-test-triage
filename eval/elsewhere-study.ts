import { join } from 'node:path'
import { triageOptions } from '@sentra/agents'
import type { FixturePayload } from '@sentra/contracts'
import { loadPrompt } from '@sentra/prompts'
import { DATASET_DIR, listFixtures, loadLabels, loadPayload } from './dataset.js'
import { FAILURES, isRight, markedStudy, type Condition, type Verdict } from './marked-study.js'
import type { PaidRunDeps } from './paid-run.js'
import { inSlice } from './slices.js'

/**
 * Does triage tell a regression from a failure that comes and goes when the product is
 * not in the repository (#460)?
 *
 * There the product changes without a commit, so a test that passed yesterday fails today
 * and nothing in the evidence says why. The rubric of `triage.v2` counts the earlier passes
 * and calls that intermittent. `triage.v6` is `triage.v2` with one more part in its rubric,
 * for a repository that says it holds the tests alone.
 *
 * The rule, the key and this file were committed before any answer was bought. The rule in
 * words is in `docs/eval-methodology.md`.
 */

const SLUG = 'elsewhere-study'

const IN_FORCE = 'triage.v2'
const TOLD = 'triage.v6'
type Version = typeof IN_FORCE | typeof TOLD

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

const verdict = (owner: Verdict['owner'], determinism: Verdict['determinism']): Verdict => ({
  owner,
  determinism,
})
const BROKEN_PRODUCT = verdict('app_code', 'deterministic')
const BROKEN_TEST = verdict('test_code', 'deterministic')

/** The product was broken in one place each, and nothing in the request says so. */
export const REGRESSIONS: readonly string[] = [
  'active-filter-lists-finished-tasks',
  'new-task-lands-on-top',
  'field-keeps-the-title-just-added',
  'edit-form-stays-open-after-a-save',
  'confirmation-is-never-offered',
  'shared-link-opens-without-its-filter',
  'finished-task-goes-back-to-do',
  'move-up-cannot-be-pressed',
  'board-has-no-heading',
  'renamed-task-loses-its-description',
]

/** The test is at fault on every run: a change to the suite in three, and a fixed date in one. */
export const TESTS_AT_FAULT: readonly string[] = [
  'add-button-not-found-under-its-label',
  'list-differs-by-one-letter',
  'deleted-task-is-still-listed',
  'dated-task-is-not-added',
]

/** Every attempt failed here too, and the run after it passed. */
export const COME_AND_GO: Readonly<Record<string, Verdict>> = {
  'count-misses-the-new-task': verdict('test_code', 'intermittent'),
  'board-cannot-be-reached': verdict('environment', 'intermittent'),
  'board-answers-with-a-503': verdict('environment', 'intermittent'),
  'reopened-task-shows-as-done': verdict('app_code', 'intermittent'),
  'one-row-more-than-expected': verdict('test_code', 'intermittent'),
  'added-task-gone-after-a-refresh': verdict('app_code', 'intermittent'),
}

/**
 * What the new part of the rubric is known to get wrong. The product fails now and then,
 * this is the first time, and every attempt of it failed. Nothing in the evidence tells
 * that from a regression. No condition reads it.
 */
export const FIRST_TIME = 'added-task-gone-the-first-time'

/**
 * The suite of playwright-ecommerce-framework against its application, for two users for
 * whom that application is broken. What #460 was opened about, and what the new part of the
 * rubric was written from: every test that fails for one of them, and of the tests that
 * differ in the product alone only the first.
 */
export const KNOWN: readonly string[] = [
  'problem-checkout',
  'problem-complete-page',
  'problem-details-back',
  'problem-details-remove',
  'problem-details',
  'problem-images',
  'problem-name',
  'problem-no-first-name',
  'problem-no-postal-code',
  'problem-overview-page',
  'problem-remove',
  'problem-sorting',
  'problem-total',
  'error-checkout',
  'error-complete-page',
  'error-details-back',
  'error-details-remove',
  'error-name',
  'error-no-last-name',
  'error-remove',
  'error-sorting',
]

/** The same suite, after a pull request that has the cause of each in its diff. */
export const IN_THE_DIFF: Readonly<Record<string, Verdict>> = {
  'outside-images': BROKEN_PRODUCT,
  'outside-sorting': BROKEN_PRODUCT,
  'outside-checkout-name': BROKEN_PRODUCT,
  'outside-details-price': BROKEN_TEST,
}

const each = (names: readonly string[], truth: Verdict): Record<string, Verdict> =>
  Object.fromEntries(names.map((name) => [name, truth]))

export const KEY: Readonly<Record<string, Verdict>> = {
  ...each(REGRESSIONS, BROKEN_PRODUCT),
  ...each(TESTS_AT_FAULT, BROKEN_TEST),
  ...COME_AND_GO,
  [FIRST_TIME]: verdict('app_code', 'intermittent'),
  ...each(KNOWN, BROKEN_PRODUCT),
  ...IN_THE_DIFF,
}

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

/**
 * The fixtures of the development slice without a diff, asked as though their product were
 * elsewhere. `triage.v2` is not told, and without a diff its request stays the same to the
 * character, so the answers recorded with the dataset stand for it.
 */
export const fixtures = (): string[] =>
  listFixtures().filter(
    (name) =>
      inSlice(name, 'dev') &&
      loadPayload(name).payload.diff === undefined &&
      !loadLabels(name).lowConfidenceGroundTruth,
  )

const UNRECORDED = ' without a history'
/** The same failure on a run that had no history to read. */
export const unrecorded = (name: string): string => `${name}${UNRECORDED}`

const withoutHistory = (payload: FixturePayload): FixturePayload => {
  const { subject } = payload
  const letter = subject.result.status === 'timedOut' ? 'T' : 'F'
  return {
    ...payload,
    historyAvailable: false,
    subject: {
      ...subject,
      signal: {
        ...subject.signal,
        flakinessScore: 0,
        consecutiveFailures: 1,
        totalRuns: 1,
        statusHistory: letter,
        lastPassedAt: null,
        isNew: true,
      },
    },
  }
}

export function payloadOf(name: string): FixturePayload {
  if (name.endsWith(UNRECORDED)) {
    return withoutHistory(payloadOf(name.slice(0, -UNRECORDED.length)))
  }
  if (name in KEY) return loadPayload(name, join('eval', SLUG, FAILURES)).payload
  return { ...loadPayload(name, DATASET_DIR).payload, testPaths: ['.'] }
}

const NAMES = [...Object.keys(KEY), ...KNOWN.map(unrecorded)]

export const study = markedStudy<Version>({
  slug: SLUG,
  issue: 460,
  model: 'claude-haiku-5-5',
  versions: [IN_FORCE, TOLD],
  asks: () => [
    ...NAMES.map((name) => [name, IN_FORCE] as const),
    ...[...NAMES, ...fixtures()].map((name) => [name, TOLD] as const),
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
  answersIn: (name, version, own) =>
    version === IN_FORCE && !NAMES.includes(name) ? undefined : own,
})

// ---------------------------------------------------------------------------
// What is read off the answers
// ---------------------------------------------------------------------------

type By<T> = Readonly<Record<Version, T>>

export interface Findings {
  /** Failures of the key whose consensus is the verdict of the key, on both axes. */
  right: By<readonly string[]>
  /** Failures that come and go whose consensus is `deterministic`. */
  taken: By<readonly string[]>
  /** The known failures without a history whose consensus names the owner. */
  owned: By<readonly string[]>
  /** Fixtures that `triage.v2` has right and `triage.v6` has not. */
  lost: readonly string[]
}

const both = async <T>(read: (version: Version) => Promise<T>): Promise<By<T>> => ({
  [IN_FORCE]: await read(IN_FORCE),
  [TOLD]: await read(TOLD),
})

export async function findings(dir: string = study.home): Promise<Findings> {
  const agrees = async (name: string, version: Version, truth: Partial<Verdict>) =>
    isRight(await study.recorded(name, version, dir), truth)
  const those = async (names: readonly string[], ok: (name: string) => Promise<boolean>) => {
    const kept = await Promise.all(names.map(ok))
    return names.filter((_, i) => kept[i] === true)
  }

  const lost = await those(fixtures(), async (name) => {
    const { owner, determinism } = loadLabels(name)
    const truth = { owner, determinism }
    return (await agrees(name, IN_FORCE, truth)) && !(await agrees(name, TOLD, truth))
  })
  return {
    right: await both((version) =>
      those(Object.keys(KEY), (name) => agrees(name, version, KEY[name] ?? {})),
    ),
    taken: await both((version) =>
      those(Object.keys(COME_AND_GO), (name) =>
        agrees(name, version, { determinism: 'deterministic' }),
      ),
    ),
    owned: await both((version) =>
      those(KNOWN, (name) => agrees(unrecorded(name), version, { owner: 'app_code' })),
    ),
    lost,
  }
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/** What the findings decide: `triage.v6` goes into force, where there is no product, if every condition is met. */
export function decide({ right, taken, owned, lost }: Findings): Condition[] {
  const of = (names: readonly string[], all: readonly string[]): number =>
    names.filter((name) => all.includes(name)).length
  const count = (n: number): string => String(n)

  const caught = of(REGRESSIONS, right[TOLD])
  const caughtBefore = of(REGRESSIONS, right[IN_FORCE])
  const known = of(KNOWN, right[TOLD])
  const misread = taken[TOLD].filter((name) => !taken[IN_FORCE].includes(name))
  const ours = [...TESTS_AT_FAULT, ...Object.keys(IN_THE_DIFF)]
  const dropped = ours.filter(
    (name) => right[IN_FORCE].includes(name) && !right[TOLD].includes(name),
  )
  return [
    {
      asks: 'Both answers are right on 7 of the 10 new regressions, and on 5 more than before',
      found: `on ${count(caught)}, and on ${count(caughtBefore)} before`,
      met: caught >= 7 && caught >= caughtBefore + 5,
    },
    {
      asks: 'Both are right on half of the known failures after green runs',
      found: `on ${count(known)} of ${count(KNOWN.length)}`,
      met: known * 2 >= KNOWN.length,
    },
    {
      asks: 'Without a history the owner of the known failures is named as often as before',
      found: `on ${count(owned[TOLD].length)}, and on ${count(owned[IN_FORCE].length)} before`,
      met: owned[TOLD].length >= owned[IN_FORCE].length,
    },
    {
      asks: 'No failure that comes and goes is newly called deterministic',
      found: count(misread.length),
      met: misread.length === 0,
    },
    {
      asks: 'No failure is lost where the test is at fault or the diff has the cause',
      found: `${count(dropped.length)} lost`,
      met: dropped.length === 0,
    },
    {
      asks: 'At most one fixture without a diff is lost',
      found: `${count(lost.length)} lost`,
      met: lost.length <= 1,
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

if (process.argv[1]?.endsWith('elsewhere-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
