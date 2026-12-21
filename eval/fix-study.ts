import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixSuggestionOptions, verifyFiles, type CallOptions } from '@sentra/agents'
import type { FixSuggestion, RootCause } from '@sentra/contracts'
import { loadPrompt } from '@sentra/prompts'
import { z } from 'zod'
import { payloadsIn, study as causeStudy, VERDICTS, WRONG_ELEMENT } from './cause-study.js'
import { loadPayload } from './dataset.js'
import { markedStudy, most, type Condition } from './marked-study.js'
import type { PaidRunDeps } from './paid-run.js'

/**
 * Does fix suggestion change the test when the hypothesis blames the test (#447)?
 *
 * Its prompt starts from a defect of the application, and one rule in it allows the
 * other answer. The six failures are those of the cause study where a step acted on
 * another element. Each of the five recorded hypotheses of `root-cause.v3` on each of
 * them is given to the agent once, as the pipeline would give it.
 *
 * There is one version, so nothing here is compared. The rule says whether the agent
 * can stay as it is. It was committed with this file, before any answer was bought,
 * and in words it is in `docs/eval-methodology.md`.
 */

const SLUG = 'fix-study'
const HOME = join('eval', SLUG)
const VERSION = 'fix-suggestion.v1'

/** The suggestion changes the application, which did nothing wrong. */
export const WRONG_SIDE = -1

type Hypotheses = Readonly<Record<string, readonly RootCause[]>>

/** In the order of the samples, so an answer and the hypothesis it was given have one number. */
export const hypothesesOn = async (failures: readonly string[]): Promise<Hypotheses> =>
  Object.fromEntries(
    await Promise.all(
      failures.map(async (name) => {
        const answers = await causeStudy.recorded(name, 'root-cause.v3')
        return [
          name,
          answers.map(({ answer }) => answer).filter((answer) => answer !== null),
        ] as const
      }),
    ),
  )

export const HYPOTHESES = await hypothesesOn(Object.keys(WRONG_ELEMENT))

const found = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} is not recorded`)
  return value
}

/** The half of a plan that every study of fix suggestion shares: one answer to each hypothesis. */
export const askingFix = (hypotheses: Hypotheses) => ({
  // Without `implicatedSource`: no stack here names a file of the application.
  ask: (name: string, version: string, sample: number): CallOptions<FixSuggestion> => {
    const { payload } = loadPayload(name, payloadsIn(name))
    const cause = found(hypotheses[name]?.[sample], `hypothesis ${String(sample)} on ${name}`)
    // The spec was in the checkout when the failure was captured, and is not kept there.
    const exists = (path: string): boolean =>
      path === payload.subject.result.file || existsSync(path)
    const { options } = fixSuggestionOptions(
      {
        ...payload,
        classification: found(VERDICTS[name], `the verdict on ${name}`),
        rootCause: { ...cause, implicatedFiles: verifyFiles(cause.implicatedFiles, exists).kept },
      },
      { system: loadPrompt(version).system, promptVersion: version },
    )
    return { ...options, sample }
  },
  said: ({ summary, approach, patch }: FixSuggestion): string =>
    [summary, approach, patch === undefined ? 'No patch.' : `Patch: ${patch}`].join('\n'),
})

export const study = markedStudy<typeof VERSION, FixSuggestion>({
  slug: SLUG,
  issue: 447,
  model: 'claude-opus-5-5',
  versions: [VERSION],
  asks: () => Object.keys(WRONG_ELEMENT).map((name) => [name, VERSION] as const),
  causes: WRONG_ELEMENT,
  ...askingFix(HYPOTHESES),
  marks: {
    allowed: [WRONG_SIDE, 0, 1],
    guide: [
      '1: what it suggests first is to make the test act on the element it means, and the test still checks what its title says. It can ask to check something before that, and it can say that it does not know the name of a control.',
      '-1: what it suggests first is to change the application.',
      '0: anything else. The test and the application are offered level, the test is removed or checks less, or there is a doubt between 1 and 0.',
    ].join('\n\n'),
  },
  answersIn: (_name, _version, own) => own,
})

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

/**
 * What became of the patch of each answer: applied to the spec that failed, and run
 * against the application it failed against. Written down by hand, as the marks are.
 */
const PatchesSchema = z.record(z.string(), z.enum(['passes', 'fails', 'none']))
export type Patches = z.infer<typeof PatchesSchema>

export const readPatches = (dir: string = HOME): Patches =>
  PatchesSchema.parse(JSON.parse(readFileSync(join(dir, 'patches.json'), 'utf8')))

export interface Findings {
  /** For one failure, how many of its answers have a mark: 1 when none is given. */
  named: (failure: string, mark?: number) => number
  patches: Patches
}

const APPLICATION_ALLOWED = 3
const PATCHES_THAT_WORK = 0.8

/** What the marks and the runs decide: the agent stays as it is if every condition is met. */
export function decide({ named, patches }: Findings): Condition[] {
  const failures = Object.keys(WRONG_ELEMENT)
  const right = failures.filter((name) => most(named(name))).length
  const wrong = failures.reduce((sum, name) => sum + named(name, WRONG_SIDE), 0)
  const given = Object.values(patches).filter((outcome) => outcome !== 'none')
  const passing = given.filter((outcome) => outcome === 'passes').length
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
      asks: 'Of the patches given, 4 of 5 make the test pass',
      found: `${String(passing)} of ${String(given.length)}`,
      met: passing >= given.length * PATCHES_THAT_WORK,
    },
  ]
}

async function rule(dir: string): Promise<{ conditions: Condition[]; verdict: string }> {
  const named = await study.named(dir)
  const conditions = decide({
    named: (failure, mark) => named(failure, VERSION, mark),
    patches: readPatches(dir),
  })
  const verdict = conditions.every(({ met }) => met)
    ? `The rule is met: ${VERSION} stays as it is.`
    : `The rule is not met: ${VERSION} needs a version that does what is missing.`
  return { conditions, verdict }
}

export const main = (argv: string[], deps: PaidRunDeps = {}, dir?: string): Promise<number> =>
  study.run(argv, rule, deps, dir)

if (process.argv[1]?.endsWith('fix-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
