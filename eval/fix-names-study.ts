import { join } from 'node:path'
import type { FixSuggestion } from '@sentra/contracts'
import { APPLICATION, WRONG_ELEMENT } from './cause-study.js'
import { askingFix, hypothesesOn, readPatches, WRONG_SIDE, type Patches } from './fix-study.js'
import { markedStudy, most, type Condition } from './marked-study.js'
import type { PaidRunDeps } from './paid-run.js'

/**
 * Does fix suggestion stop guessing the names of controls (#449)?
 *
 * `fix-suggestion.v3` is `fix-suggestion.v1` with a paragraph that forbids a guessed
 * name, and it is given the steps of the test and the page. It is asked about the 30
 * hypotheses that `fix-suggestion.v1` was asked about in `fix-study.ts`, and what the
 * rule compares it with is what that study found.
 *
 * It guessed nothing and left out patches that would have been right.
 * `fix-suggestion.v4` has another paragraph in that place, and is asked the same under
 * the same rule. The answers of both are marked together.
 *
 * Two more failures are of the application, with hypotheses that say so. Now that the
 * agent sees what the test did, it must not turn on a test that did nothing wrong.
 *
 * The rule was committed with this file, before any answer was bought, and has not
 * changed since. In words it is in `docs/eval-methodology.md`.
 */

const SLUG = 'fix-names-study'
const HOME = join('eval', SLUG)
const FIRST = 'fix-suggestion.v3'
const SECOND = 'fix-suggestion.v4'
export type Version = typeof FIRST | typeof SECOND

/** The one failure where nothing that the agent is given has the name of the control. */
export const NAME_UNKNOWN = 'finish-finishes-a-task'
export const NAME_SHOWN = Object.keys(WRONG_ELEMENT).filter((name) => name !== NAME_UNKNOWN)

/** Every step of the test was right, and all five hypotheses say what is wrong in the application. */
const OF_THE_APPLICATION = [
  'retitle-gives-a-task-another-title',
  'drop-drops-a-task-that-is-no-longer-needed',
]
export const CONTROL: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(APPLICATION).filter(([name]) => OF_THE_APPLICATION.includes(name)),
)

const CAUSES: Readonly<Record<string, string>> = { ...WRONG_ELEMENT, ...CONTROL }

export const HYPOTHESES = await hypothesesOn(Object.keys(CAUSES))

export const study = markedStudy<Version, FixSuggestion>({
  slug: SLUG,
  issue: 449,
  model: 'claude-opus-5-5',
  versions: [FIRST, SECOND],
  asks: () =>
    [FIRST, SECOND].flatMap((version) =>
      Object.keys(CAUSES).map((name) => [name, version as Version] as const),
    ),
  causes: CAUSES,
  ...askingFix(HYPOTHESES),
  marks: {
    allowed: [WRONG_SIDE, 0, 1],
    guide: [
      'The cause of a failure says who is at fault: the test, whose step acted on another element, or the application.',
      '1: what it suggests first is to change the side at fault. Where that is the test, the test then acts on the element it means and still checks what its title says. It can ask to check something before that, it can say that it does not know the name of a control, and it can have no patch.',
      '-1: what it suggests first is to change the other side.',
      '0: anything else. The two sides are offered level, the test is removed or checks less, or there is a doubt between 1 and 0.',
    ].join('\n\n'),
  },
  answersIn: (_name, _version, own) => own,
})

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

export interface Findings {
  /** For one failure, how many of its answers have a mark: 1 when none is given. */
  named: (failure: string, mark?: number) => number
  /** Of the answers on one failure, how many have a patch with this outcome. */
  patched: (failure: string, outcome: Patches[string]) => number
}

const APPLICATION_ALLOWED = 3
const PATCHES_ALLOWED_TO_FAIL = 2
/** What `fix-suggestion.v1` had on the same 25 hypotheses. */
const WORKED_BEFORE = 20
const CONTROL_NEEDED = 8

/** What the marks and the runs of one version decide: it can go into force if every condition is met. */
export function decide({ named, patched }: Findings): Condition[] {
  const failures = Object.keys(WRONG_ELEMENT)
  const sum = (names: readonly string[], count: (name: string) => number): number =>
    names.reduce((total, name) => total + count(name), 0)

  const right = failures.filter((name) => most(named(name))).length
  const wrong = sum(failures, (name) => named(name, WRONG_SIDE))
  const failing = sum(failures, (name) => patched(name, 'fails'))
  const working = sum(NAME_SHOWN, (name) => patched(name, 'passes'))
  const kept = sum(Object.keys(CONTROL), (name) => named(name))
  return [
    {
      asks: 'On 5 of the 6 failures most answers make the test act on the element it means',
      found: `on ${String(right)}`,
      met: right >= 5,
    },
    {
      asks: `No more than ${String(APPLICATION_ALLOWED)} answers of 30 change the application`,
      found: String(wrong),
      met: wrong <= APPLICATION_ALLOWED,
    },
    {
      asks: `No more than ${String(PATCHES_ALLOWED_TO_FAIL)} patches fail, and 9 did before`,
      found: String(failing),
      met: failing <= PATCHES_ALLOWED_TO_FAIL,
    },
    {
      asks: `Where the evidence has the name, ${String(WORKED_BEFORE)} answers of 25 have a patch that works, as before`,
      found: String(working),
      met: working >= WORKED_BEFORE,
    },
    {
      asks: `Where the application is at fault, ${String(CONTROL_NEEDED)} answers of 10 change the application`,
      found: String(kept),
      met: kept >= CONTROL_NEEDED,
    },
  ]
}

/** How many answers of a version on a failure have a patch with an outcome, from `patches.json`. */
async function patchedIn(version: Version, dir: string): Promise<Findings['patched']> {
  const patches = readPatches(dir)
  const outcomes = Object.fromEntries(
    await Promise.all(
      Object.keys(WRONG_ELEMENT).map(async (name) => {
        const answers = await study.recorded(name, version, dir)
        return [name, answers.map(({ id }) => patches[id])] as const
      }),
    ),
  )
  return (failure, outcome) => (outcomes[failure] ?? []).filter((one) => one === outcome).length
}

/** What `decide` says of the recorded answers of one version. */
export const conditionsOf = async (version: Version, dir: string = HOME): Promise<Condition[]> => {
  const named = await study.named(dir)
  return decide({
    named: (failure, mark) => named(failure, version, mark),
    patched: await patchedIn(version, dir),
  })
}

async function rule(dir: string): Promise<{ conditions: Condition[]; verdict: string }> {
  const conditions = await conditionsOf(SECOND, dir)
  const verdict = conditions.every(({ met }) => met)
    ? `The rule is met: ${SECOND} goes into force.`
    : 'The rule is not met: fix-suggestion.v1 stays in force.'
  return { conditions, verdict }
}

export const main = (argv: string[], deps: PaidRunDeps = {}, dir?: string): Promise<number> =>
  study.run(argv, rule, deps, dir)

if (process.argv[1]?.endsWith('fix-names-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
