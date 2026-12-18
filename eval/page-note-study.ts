import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildRequest,
  callModel,
  callOutcome,
  cassetteKey,
  CassetteTransport,
  resolveMode,
  triageOptions,
  withModel,
  type CallOptions,
  type Transport,
} from '@sentra/agents'
import type { Classification, Determinism, Owner } from '@sentra/contracts'
import { loadPrompt } from '@sentra/prompts'
import { format } from 'prettier'
import { z } from 'zod'
import { billedLine } from './ablation.js'
import { unreachable } from './classifier.js'
import { markdownTable } from './confusion.js'
import { consensus } from './consistency.js'
import { DATASET_DIR, listFixtures, loadLabels, loadPayload } from './dataset.js'
import { prepareRun, runEstimate, type PaidRun, type PaidRunDeps } from './paid-run.js'
import {
  DEFAULT_SAMPLES,
  failureMessage,
  indent,
  PAID_DEFAULTS,
  PAID_FLAGS_USAGE,
  type PaidOptions,
} from './run-eval.js'
import { inSlice } from './slices.js'
import { parseArgs, type StudyOptions } from './source-study.js'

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
 *
 * 1. `--estimate` prices it, and `--buy` pays for the answers.
 * 2. `--sheet` writes the reasoning of every answer, shuffled, without its version.
 * 3. `marks.json` is filled in from the sheet.
 * 4. With no options, the command says what the rule says.
 */

export const STUDY_DIR = 'eval/page-note-study'
const ANSWERS = 'answers'
const FAILURES = 'failures'
const SHEET = 'sheet.md'
const MARKS = 'marks.json'

const BEFORE = 'triage.v2'
const AFTER = 'triage.v4'
const VERSIONS = [BEFORE, AFTER] as const
type Version = (typeof VERSIONS)[number]

/** Named here and not read from `MODEL_CONFIG`: another model is another question. */
const STUDY_MODEL = 'claude-haiku-5-5'
const STUDY_CONFIG = withModel(STUDY_MODEL)
const SAMPLES = DEFAULT_SAMPLES.agent

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

interface Failure {
  /** What an answer has to say went wrong. */
  cause: string
  /** Null where the rules of the taxonomy leave the owner open, so nobody is marked on it. */
  verdict: { owner: Owner; determinism: Determinism } | null
}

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

export interface Question {
  /** Says nothing about the version, and puts the answers of one failure in an order nobody chose. */
  id: string
  name: string
  version: Version
  sample: number
  options: CallOptions<Classification>
}

const dirOf = (name: string): string =>
  name in NEW_FAILURES ? join(STUDY_DIR, FAILURES) : DATASET_DIR

const pageOf = (name: string): string | undefined =>
  loadPayload(name, dirOf(name)).payload.subject.result.error?.page

/** The fixtures of the development slice that have a page. */
export const pageFixtures = (): string[] =>
  listFixtures().filter((name) => inSlice(name, 'dev') && pageOf(name) !== undefined)

function ask(name: string, version: Version): Question[] {
  const { system } = loadPrompt(version)
  const { payload } = loadPayload(name, dirOf(name))
  return Array.from({ length: SAMPLES }, (_, sample) => {
    const { options } = triageOptions(payload, { system, promptVersion: version, sample })
    const id = createHash('sha256')
      .update(cassetteKey(buildRequest(options, STUDY_CONFIG)))
      .digest('hex')
    return { id: id.slice(0, 8), name, version, sample, options }
  })
}

/** Every answer the study has to buy. `triage.v2` already answered the fixtures of the dataset. */
export const questions = (): Question[] => [
  ...NEW_NAMES.flatMap((name) => ask(name, BEFORE)),
  ...[...pageFixtures(), ...NEW_NAMES].flatMap((name) => ask(name, AFTER)),
]

/** `triage.v2` is first: the estimate expects the length of its recorded answers. */
export const studyRun = (
  asked: readonly Question[],
  options: PaidOptions = PAID_DEFAULTS,
): PaidRun => ({
  name: 'the page note study (#428)',
  composition: `${String(asked.length / SAMPLES)} questions × ${String(SAMPLES)} samples`,
  parts: VERSIONS.map((version) => ({
    name: version,
    requests: asked
      .filter((question) => question.version === version)
      .map(({ name, sample, options: call }) => ({
        label: `${name} ${version} #${String(sample)}`,
        request: buildRequest(call, STUDY_CONFIG),
      })),
  })),
  reuse: true,
  batch: options.batch,
  maxUsd: options.maxUsd,
  waitMinutes: options.waitMinutes,
  statePath: '.sentra/batch-page-note-study.json',
  model: STUDY_MODEL,
})

/** Null for an answer that failed its schema twice. */
async function answerTo(
  { options }: Question,
  transport: Transport,
): Promise<Classification | null> {
  try {
    return (await callModel(options, { transport, config: STUDY_CONFIG })).value
  } catch (error) {
    if (callOutcome(error) === 'schema-invalid') return null
    throw error
  }
}

type Answered = Question & { answer: Classification | null }

/** The recorded answers of one version on one failure, from wherever they were bought. */
async function recorded(name: string, version: Version, dir: string): Promise<Answered[]> {
  const bought = version === AFTER || name in NEW_FAILURES
  const transport = new CassetteTransport(unreachable(), {
    mode: 'replay',
    ...(bought && { dir: join(dir, ANSWERS) }),
  })
  return Promise.all(
    ask(name, version).map(async (question) => ({
      ...question,
      answer: await answerTo(question, transport),
    })),
  )
}

// ---------------------------------------------------------------------------
// What is read off the answers
// ---------------------------------------------------------------------------

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
const BLOCK = /\[BEGIN UNTRUSTED DATA: pageSnapshot\]([^]*?)\[END UNTRUSTED DATA/

/** The quotes that are in the page and nowhere else in the request. */
export function quotesOfThePage(prompt: string, evidence: readonly string[]): string[] {
  const page = flat(BLOCK.exec(prompt)?.[1] ?? '')
  const rest = flat(prompt.replace(BLOCK, ''))
  return evidence.map(flat).filter((quote) => page.includes(quote) && !rest.includes(quote))
}

const most = (answers: number): boolean => answers * 2 > SAMPLES

const isRight = (
  answers: readonly Answered[],
  truth: { owner: Owner; determinism: Determinism },
): boolean => {
  const given = answers.flatMap(({ answer }) => (answer === null ? [] : [answer]))
  if (given.length === 0) return false
  const { owner, determinism } = consensus(given)
  return owner === truth.owner && determinism === truth.determinism
}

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

const MarkSchema = z.union([z.literal(0), z.literal(1)])
export type Marks = Readonly<Record<string, 0 | 1>>

/** The marks, or an error that counts the answers without one. */
export function readMarks(ids: readonly string[], dir: string = STUDY_DIR): Marks {
  const given = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(readFileSync(join(dir, MARKS), 'utf8')))
  const marks = ids.flatMap((id) => {
    const mark = MarkSchema.safeParse(given[id])
    return mark.success ? [[id, mark.data] as const] : []
  })
  if (marks.length < ids.length) {
    throw new Error(
      `${String(ids.length - marks.length)} answer(s) in ${join(dir, MARKS)} have no mark, or one other than 0 and 1`,
    )
  }
  return Object.fromEntries(marks)
}

const MARKED = [FIRST, ...NEW_NAMES]

const markedAnswers = async (dir: string): Promise<Answered[]> =>
  (
    await Promise.all(
      MARKED.flatMap((name) => VERSIONS.map((version) => recorded(name, version, dir))),
    )
  ).flat()

export async function findings(dir: string = STUDY_DIR): Promise<Findings> {
  const marked = await markedAnswers(dir)
  const marks = readMarks(
    marked.map(({ id }) => id),
    dir,
  )
  const of = (name: string, version: Version): Answered[] =>
    marked.filter((one) => one.name === name && one.version === version)
  const each = (has: (version: Version) => string[]): Record<Version, string[]> => ({
    [BEFORE]: has(BEFORE),
    [AFTER]: has(AFTER),
  })

  const fixtures = await Promise.all(
    pageFixtures().map(async (name) => ({
      name,
      labels: loadLabels(name),
      before: await recorded(name, BEFORE, dir),
      after: await recorded(name, AFTER, dir),
    })),
  )
  return {
    lost: fixtures
      .filter(({ labels }) => !labels.lowConfidenceGroundTruth)
      .filter(({ labels, before, after }) => isRight(before, labels) && !isRight(after, labels))
      .map(({ name }) => name),
    right: each((version) =>
      NEW_NAMES.filter((name) => {
        const verdict = NEW_FAILURES[name]?.verdict ?? null
        return verdict !== null && isRight(of(name, version), verdict)
      }),
    ),
    named: each((version) =>
      MARKED.filter((name) => most(of(name, version).filter(({ id }) => marks[id] === 1).length)),
    ),
    read: fixtures
      .filter(({ name }) => pageOf(name)?.startsWith('- main') === true)
      .filter(({ after }) =>
        most(
          after.filter(
            ({ answer, options }) =>
              quotesOfThePage(options.prompt, answer?.evidence ?? []).length > 0,
          ).length,
        ),
      )
      .map(({ name }) => name),
  }
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

export interface Condition {
  asks: string
  found: string
  met: boolean
}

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

const renderDecision = (conditions: readonly Condition[]): string =>
  [
    markdownTable(
      ['Condition', 'Result', 'Met'],
      conditions.map(({ asks, found, met }) => [asks, found, met ? 'yes' : 'no']),
      ['left', 'left', 'left'],
    ),
    '',
    conditions.every(({ met }) => met)
      ? `The rule is met: ${AFTER} goes into force.`
      : `The rule is not met: ${BEFORE} stays in force.`,
  ].join('\n')

// ---------------------------------------------------------------------------
// The sheet
// ---------------------------------------------------------------------------

/** Only the reasoning. The quotes would say who was shown the page. */
export function renderSheet(
  answers: readonly (Pick<Answered, 'id' | 'name'> & {
    answer: Pick<Classification, 'reasoning'> | null
  })[],
): string {
  const lines = [
    '# The answers of the page note study, without their versions',
    '',
    `One mark each in \`${MARKS}\`, by the rule in \`docs/eval-methodology.md\`.`,
  ]
  for (const name of MARKED) {
    lines.push('', `## ${name}`, '', `**Cause:** ${NEW_FAILURES[name]?.cause ?? FIRST_CAUSE}`)
    const own = answers.filter((one) => one.name === name)
    for (const { id, answer } of own.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
      const said = answer === null ? 'No answer. Mark it 0.' : flat(answer.reasoning)
      lines.push('', `### ${id}`, '', `> ${said}`)
    }
  }
  return `${lines.join('\n')}\n`
}

async function writeSheet(dir: string): Promise<void> {
  const answers = await markedAnswers(dir)
  writeFileSync(join(dir, SHEET), await format(renderSheet(answers), { parser: 'markdown' }))
  // Never over marks that are already given.
  if (existsSync(join(dir, MARKS))) return
  const ids = answers.map(({ id }) => id).toSorted()
  const blank = Object.fromEntries(ids.map((id) => [id, null]))
  writeFileSync(join(dir, MARKS), `${JSON.stringify(blank, null, 2)}\n`)
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

const USAGE = `
  npx tsx eval/page-note-study.ts [options]

    (no options)                  read ${MARKS} and say what the rule says; calls no model
    --buy                         buy the answers that are not recorded; needs SENTRA_RECORD=1
                                  and --max-usd
    --sheet                       write the reasoning of the answers to ${STUDY_DIR}/${SHEET},
                                  shuffled and without their versions; calls no model

${PAID_FLAGS_USAGE}
`

async function buy(options: StudyOptions, deps: PaidRunDeps, dir: string): Promise<void> {
  const mode = resolveMode(deps.env ?? process.env)
  if (mode !== 'record') {
    throw new Error(
      `--buy takes SENTRA_RECORD=1, and this environment resolves to ${mode}. Nothing was sent or spent.`,
    )
  }
  const asked = questions()
  const prepared = await prepareRun(studyRun(asked, options), {
    ...deps,
    cassetteDir: join(dir, ANSWERS),
  })
  if (prepared === null) throw new Error('nothing was prepared to buy with')
  try {
    for (const question of asked) await answerTo(question, prepared.transport)
    prepared.settle()
  } finally {
    // The money is spent whether or not the last answer arrived.
    console.log(`  ${billedLine(prepared.paid.spend)}\n`)
  }
}

export async function main(
  argv: string[],
  deps: PaidRunDeps = {},
  dir: string = STUDY_DIR,
): Promise<number> {
  let options: StudyOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`\n  ${error instanceof Error ? error.message : String(error)}\n${USAGE}`)
    return 2
  }

  try {
    switch (options.step) {
      case 'estimate': {
        const cassetteDir = join(dir, ANSWERS)
        console.log(
          `\n${await runEstimate(studyRun(questions(), options), { ...deps, cassetteDir })}\n`,
        )
        break
      }
      case 'buy':
        console.log(`\n  Buying the missing answers of ${STUDY_MODEL}. This costs money.\n`)
        await buy(options, deps, dir)
        break
      case 'sheet':
        await writeSheet(dir)
        console.log(`\n  Wrote ${join(dir, SHEET)}. Fill in ${join(dir, MARKS)} next.\n`)
        break
      case 'decide':
        console.log(`\n${renderDecision(decide(await findings(dir)))}\n`)
    }
    return 0
  } catch (error) {
    console.error(`\n  The study could not finish.\n\n${indent(failureMessage(error, options))}\n`)
    return 1
  }
}

if (process.argv[1]?.endsWith('page-note-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
