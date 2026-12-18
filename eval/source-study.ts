import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'prettier'
import {
  buildRequest,
  callModel,
  callOutcome,
  cassetteKey,
  CassetteTransport,
  checkoutAt,
  confined,
  implicatedSource,
  resolveMode,
  rootCauseOptions,
  triage,
  withModel,
  type CallOptions,
  type Transport,
} from '@sentra/agents'
import type { Classification, RootCause } from '@sentra/contracts'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { z } from 'zod'
import { billedLine } from './ablation.js'
import { unreachable } from './classifier.js'
import { markdownTable } from './confusion.js'
import { loadPayload } from './dataset.js'
import { prepareRun, runEstimate, type PaidRun, type PaidRunDeps } from './paid-run.js'
import {
  DEFAULT_SAMPLES,
  failureMessage,
  indent,
  PAID_DEFAULTS,
  PAID_FLAGS_USAGE,
  refuseMisplacedPaidFlags,
  takePaidFlag,
  UsageError,
  type PaidOptions,
} from './run-eval.js'

/**
 * Does root cause explain an end-to-end failure better when it is shown
 * application files that a rule chose (#355)?
 *
 * Two arms, the same nine failures and the same verdicts. `before` is
 * `root-cause.v1`, which is sent no source for these failures. `after` is
 * `root-cause.v2` with the files `agents/application-source.ts` chooses. The
 * prompt and the source change together on purpose: neither is ever used without
 * the other, so a third arm would measure something nobody runs.
 *
 * There is no label for a hypothesis, so a person marks each answer against what
 * `tests/e2e/README.md` says the cause is. The marks, the number of answers and
 * the rule that reads them are in `docs/eval-methodology.md`. They were committed
 * before any answer was bought, and so was this file.
 *
 * The steps are separate commands, because a person works between them:
 *
 * 1. `--estimate` prices it, and `--buy` pays for the answers.
 * 2. `--sheet` writes them out shuffled, without saying which arm wrote which.
 * 3. A person fills in `scores.json`.
 * 4. With no options, the command reads the marks and says what the rule says.
 *
 * Only the third step reads an answer. The last one needs no answer, no prompt
 * and no application source, so the result can be computed again after all three
 * have changed.
 */

export const STUDY_DIR = 'eval/source-study'
/** Apart from the cassettes of the pipeline, which `cassettes:check` holds to what the pipeline asks. */
const ANSWERS = 'answers'
const SHEET = 'sheet.md'
const ARMS_FILE = 'arms.json'
const SCORES = 'scores.json'

/** Answers per failure and arm. Odd, so one failure always has a majority. */
export const STUDY_SAMPLES = 3

/**
 * The model that wrote everything in this study: the verdicts it starts from, read
 * from the recordings of the dataset, and the answers of both arms.
 *
 * Named here and not read from `MODEL_CONFIG`. A verdict of another model is
 * another question, so if triage moved and this followed it, the answers already
 * paid for would be found by nothing.
 */
const STUDY_MODEL = 'claude-opus-5-5'
const STUDY_CONFIG = withModel(STUDY_MODEL)

const ARMS = {
  before: { 'root-cause': 'root-cause.v1', 'fix-suggestion': 'fix-suggestion.v1' },
  after: { 'root-cause': 'root-cause.v2', 'fix-suggestion': 'fix-suggestion.v2' },
} as const
export type Arm = keyof typeof ARMS
const ARM_NAMES = Object.keys(ARMS) as Arm[]

// ---------------------------------------------------------------------------
// The key
// ---------------------------------------------------------------------------

interface Defect {
  /** What has to be said for `cause`, from the section of `tests/e2e/README.md` named in `spec`. */
  cause: string
  /** What `place` is: this code by its name, or a description that fits it and no other code. */
  place: string
  spec: string
  fixtures: readonly string[]
}

/**
 * The defects behind every captured `app_code` failure of the development slice.
 *
 * The unit is the defect and not the failure. Two of the nine failures are one
 * defect, and counting them twice would count one success twice.
 */
export const DEFECTS: Readonly<Record<string, Defect>> = {
  'a late answer undoes a move': {
    cause:
      'Two moves are in flight. The answer to the first arrives after the answer to the second, and the client applies it, so the list goes back to the older order. The server is right.',
    place: '`move` in `useTasks`',
    spec: 'reorder-quick-succession.spec.ts',
    fixtures: [
      'list-order-reverts-after-two-quick-moves',
      'two-moved-rows-and-one-of-them-goes-back',
    ],
  },
  'a late answer undoes a reopening': {
    cause:
      'Completing and reopening are both in flight. The answer to the completion arrives last, and the client applies it over the newer state. The server is right.',
    place: '`toggle` in `useTasks`',
    spec: 'complete-and-reopen.spec.ts',
    fixtures: ['reopened-task-flips-back-to-done'],
  },
  'a created row is added twice': {
    cause:
      'The refreshed list already holds the new row when the answer to the create arrives, and the client appends the row without checking that it is there. The server holds it once.',
    place: '`create` in `useTasks`',
    spec: 'board-refresh.spec.ts',
    fixtures: ['added-task-listed-twice-after-a-refresh'],
  },
  'midpoints run out': {
    cause:
      'A moved row is stored at the midpoint of its neighbours. Each move into the same gap halves it, until a floating point number has no value left between them and the positions tie.',
    place: '`reorder` in the server’s database module',
    spec: 'back-and-forth.spec.ts',
    fixtures: ['fifty-fifth-swap-does-not-take'],
  },
  'an old copy of a field is saved': {
    cause:
      'The edit form copies both fields when it opens and sends both when it saves, so saving the title also sends the description as it was before the other person changed it.',
    place: '`EditForm`, or its submit handler',
    spec: 'editing-together.spec.ts',
    fixtures: ['second-save-puts-the-old-description-back'],
  },
  'a 413 is answered as a 500': {
    cause:
      'The body parser refuses the body for its size with a 413, and the error handler turns every status except 400 into a 500.',
    place: 'the error handler of the server’s app',
    spec: 'large-descriptions.spec.ts',
    fixtures: ['oversized-body-answered-with-a-500'],
  },
  'a refused title is cleared': {
    cause:
      'The create form clears the field when the create is over, whether or not it worked. The failure is caught before it reaches the form, so a refusal looks like a success.',
    place: '`CreateForm`, or its `submit`',
    spec: 'long-titles.spec.ts',
    fixtures: ['refused-title-is-gone-from-the-field'],
  },
  'the next title is cleared': {
    cause:
      'The create form clears the field when the answer arrives, and by then the field holds the next title. The field stays open for typing while the create is on its way.',
    place: '`CreateForm`, or its `submit`',
    spec: 'next-task.spec.ts',
    fixtures: ['typed-title-wiped-when-the-first-one-lands'],
  },
}

// ---------------------------------------------------------------------------
// The questions
// ---------------------------------------------------------------------------

/** One answer to buy, and where it belongs. */
export interface Question {
  /** Says nothing about the arm, and puts the answers of one failure in an order nobody chose. */
  id: string
  defect: string
  fixture: string
  arm: Arm
  sample: number
  options: CallOptions<RootCause>
}

/** What triage ran on when the answers were bought. The verdicts are part of the questions. */
const STUDY_TRIAGE = 'triage.v2'

/**
 * The first recorded verdict that gives the failure to the application.
 *
 * Root cause elaborates on a verdict, so it has to be given one, and the same one
 * in both arms. A recorded one and not the label: the label's reasoning was
 * written by somebody who knew the cause.
 */
async function verdictOn(fixture: string): Promise<Classification> {
  const { system, version } = loadPrompt(STUDY_TRIAGE)
  const transport = new CassetteTransport(unreachable(), { mode: 'replay' })
  for (let sample = 0; sample < DEFAULT_SAMPLES.agent; sample++) {
    const { classification } = await triage(loadPayload(fixture).payload, {
      transport,
      config: STUDY_CONFIG,
      system,
      promptVersion: version,
      sample,
    })
    if (classification.owner === 'app_code') return classification
  }
  throw new Error(`no recorded verdict on ${fixture} gives it to the application`)
}

/** Every request of the study, in the order it is planned and paid for. */
export async function questions(): Promise<Question[]> {
  const checkout = confined(
    checkoutAt('.', { exists: existsSync, read: (path) => readFileSync(path, 'utf8') }),
  )
  const failures = await Promise.all(
    Object.entries(DEFECTS).flatMap(([defect, { fixtures }]) =>
      fixtures.map(async (fixture) => ({
        defect,
        fixture,
        payload: loadPayload(fixture).payload,
        classification: await verdictOn(fixture),
      })),
    ),
  )

  return ARM_NAMES.flatMap((arm) => {
    const prompt = loadPrompt(ARMS[arm]['root-cause'])
    return failures.flatMap(({ defect, fixture, payload, classification }) => {
      const source = implicatedSource(payload.subject, checkout, payload.testSource, {
        ...CURRENT_PROMPT,
        ...ARMS[arm],
      })
      const { options } = rootCauseOptions(
        { ...payload, classification, implicatedSource: source },
        { system: prompt.system, promptVersion: prompt.version },
      )
      return Array.from({ length: STUDY_SAMPLES }, (_, sample): Question => {
        const asked = { ...options, sample }
        const id = createHash('sha256')
          .update(cassetteKey(buildRequest(asked, STUDY_CONFIG)))
          .digest('hex')
        return { id: id.slice(0, 8), defect, fixture, arm, sample, options: asked }
      })
    })
  })
}

/** The study as a run to pay for. `before` is first: the estimate expects the length of its recorded answers. */
export function studyRun(
  asked: readonly Question[],
  options: PaidOptions = PAID_DEFAULTS,
): PaidRun {
  const failures = new Set(asked.map(({ fixture }) => fixture)).size
  return {
    name: 'the source study (#355)',
    composition: `${String(failures)} failures × ${String(STUDY_SAMPLES)} samples × ${String(ARM_NAMES.length)} arms`,
    parts: ARM_NAMES.map((arm) => ({
      name: `${arm}, ${ARMS[arm]['root-cause']}`,
      requests: asked
        .filter((question) => question.arm === arm)
        .map(({ fixture, sample, options: call }) => ({
          label: `${fixture} ${arm} #${String(sample)}`,
          request: buildRequest(call, STUDY_CONFIG),
        })),
    })),
    reuse: true,
    batch: options.batch,
    maxUsd: options.maxUsd,
    waitMinutes: options.waitMinutes,
    statePath: '.sentra/batch-source-study.json',
    model: STUDY_MODEL,
  }
}

/** Null for an answer that failed its schema twice. It explains nothing, and is marked so. */
async function answerTo(question: Question, transport: Transport): Promise<RootCause | null> {
  try {
    return (await callModel(question.options, { transport, config: STUDY_CONFIG })).value
  } catch (error) {
    if (callOutcome(error) === 'schema-invalid') return null
    throw error
  }
}

// ---------------------------------------------------------------------------
// The sheet
// ---------------------------------------------------------------------------

/** Only `after` is shown paths in `app/`, so a path would say which arm is speaking. */
const withoutPaths = (text: string): string =>
  text
    .replace(/[\w./-]{1,200}\.[cm]?[jt]sx?\b(?::\d+)*/g, '[file]')
    .replace(/\b(?:app|tests|agents|eval|docs)\/[\w./-]*\w/g, '[file]')

const EVIDENCE = '[evidence]'
const GIVEN = '(?:shown|provided|supplied|given|available|unavailable|seen)'
/** Words for evidence that name no code. Anything else in such a sentence is a name, and stays. */
const NOUNS =
  '(?:(?:app|application|implementation|server|client|helper|test|commit|source|diff|no|and|or|the|`?add`?(?:\\(\\))?)(?:, | ))*(?:source|diff|helper)'
const TALK_OF_EVIDENCE = new RegExp(
  [
    // `No app source or diff was shown`, `the helper source was not provided`
    `\\b(?:there is no|with no|no|I saw no) ${NOUNS}\\b(?: (?:is|was|were) ${GIVEN})?`,
    `\\bthe ${NOUNS} (?:is|was|were) (?:not )?${GIVEN}`,
    // `Neither the save handler nor …` and what is said of them at the end
    `\\b(?:no|neither)\\b(?=[^.;:]* (?:is|was|were) ${GIVEN})`,
    `(?:neither of )?(?:which|whose source|that)(?: I)? (?:is|was|were) (?:not )?${GIVEN}`,
    `(?:I was |source |is |was |were )?not (?:${GIVEN}|traced|chosen)(?: here| from the stack)?`,
    '(?:is|was|were) (?:shown|provided|supplied)(?=[.,;])|\\bI was (?:shown|given)',
    '(?:the )?(?:shown|chosen) (?:files?|code|source)|(?:the )?(?:files?|code|source) (?:shown|chosen)',
    '(?:source was )?\\b(?:chosen|traced)(?: here| rather than traced)?|\\bunseen|(?<=\\[file\\] )shown',
    'I cannot trace this(?: end to end)?|this cannot be traced|not (?=\\[evidence\\])',
    // What would settle it: the names of the files stay
    '(?:confirming|distinguishing|telling)\\b[^.;:]*? needs|to confirm, (?:I would need|look at)|that would need',
    '(?:is|are) the files? (?:that would (?:settle|decide) \\w+|needed(?: to confirm)?)',
    '(?:is|are|would be) needed(?: to (?:confirm|tell [^.;:]*? apart))?',
    'would (?:settle|decide|confirm)(?: (?:it|this|which|between))?\\b',
  ].join('|'),
  'gi',
)

/**
 * What an answer says about the evidence it had, as one word for both arms.
 *
 * Most answers say whether they were shown the source, and that names the arm.
 * Only those words are covered. The code an answer names stays, because a name
 * decides `place`, and so does what follows, as in `[evidence], so this is
 * inferred`, because whether a claim is worded as a guess decides `false`.
 */
const withoutEvidence = (text: string): string =>
  text
    .replace(
      /\([^()]*\b(?:shown|traced|chosen|provided|supplied|seen)\b[^()]*\)/gi,
      `(${EVIDENCE})`,
    )
    .replace(TALK_OF_EVIDENCE, EVIDENCE)
    .replace(/\[evidence\](?:(?:[;:,]|,? and|,? but|,? or)? \[evidence\])+/g, EVIDENCE)

export const masked = (text: string): string => withoutEvidence(withoutPaths(text))

export function renderSheet(
  answers: readonly (Pick<Question, 'id' | 'defect' | 'fixture'> & { answer: RootCause | null })[],
): string {
  const lines = [
    '# The answers of the source study, without their arms',
    '',
    `Mark each one in \`${SCORES}\` by the rules in \`docs/eval-methodology.md\`, before opening \`${ARMS_FILE}\`.`,
    '',
    `\`[file]\` stands for a path. \`${EVIDENCE}\` stands for what the answer says it was or was not shown, in both arms.`,
  ]
  for (const [defect, { cause, place, spec, fixtures }] of Object.entries(DEFECTS)) {
    lines.push('', `## ${defect}`, '', `- **cause:** ${cause}`, `- **place:** ${place}`)
    lines.push(`- **from:** \`${spec}\` in \`tests/e2e/README.md\``)
    for (const fixture of fixtures) {
      lines.push('', `### ${fixture}`)
      const own = answers.filter((one) => one.defect === defect && one.fixture === fixture)
      for (const { id, answer } of own.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
        lines.push('', `#### ${id}`, '')
        if (answer === null) lines.push('No answer: it failed its schema twice. Mark it 0, 0, 0.')
        else {
          const { hypothesis, alternativeHypothesis, implicatedSymbols, mechanism } = answer
          lines.push(`> ${masked(hypothesis).replace(/\s+/g, ' ')}`, '')
          lines.push(`- mechanism: ${mechanism}`)
          lines.push(`- symbols: ${masked(implicatedSymbols.join(', ')) || 'none'}`)
          if (alternativeHypothesis !== undefined)
            lines.push(`- alternative: ${masked(alternativeHypothesis).replace(/\s+/g, ' ')}`)
        }
      }
    }
  }
  return `${lines.join('\n')}\n`
}

// ---------------------------------------------------------------------------
// The rule
// ---------------------------------------------------------------------------

const mark = z.union([z.literal(0), z.literal(1)])
const MarksSchema = z.strictObject({
  /** The hypothesis says what the key says is wrong. In the alternative only, it is 0. */
  cause: mark,
  /** It names the code that has to change, or describes it so that no other code fits. */
  place: mark,
  /** It states as a fact something about the application that its source contradicts. */
  false: mark,
})
export type Marks = z.infer<typeof MarksSchema>

const PlaceSchema = z.strictObject({
  defect: z.string(),
  fixture: z.string(),
  arm: z.enum(['before', 'after']),
  sample: z.number().int().nonnegative(),
})

export type Scored = Marks & { defect: string; arm: Arm }

export interface Decision {
  /** Defects on which more than half of an arm's answers have the mark. */
  cause: Record<Arm, number>
  useful: Record<Arm, number>
  false: Record<Arm, number>
  /** Defects where only one arm is useful. */
  wins: number
  losses: number
  p: number
  /** Whether `root-cause.v2` and `fix-suggestion.v2` become the current prompts. */
  change: boolean
}

const SIGNIFICANT = 0.05

/** One-sided exact sign test: the chance of this many wins or more, were each a coin toss. */
export function signTest(wins: number, losses: number): number {
  const n = wins + losses
  let ways = 1
  let total = 0
  for (let k = 0; k <= losses; k++) {
    total += ways
    ways = (ways * (n - k)) / (k + 1)
  }
  return total / 2 ** n
}

/**
 * What the marks decide. Written and tested before there was an answer to mark.
 *
 * All three have to hold:
 *
 * 1. `after` has the cause right on no fewer defects.
 * 2. `after` is useful, the cause and the place together, on more defects than
 *    chance would give it.
 * 3. `after` says something false about the application on no more defects.
 */
export function decide(scored: readonly Scored[]): Decision {
  const defects = [...new Set(scored.map(({ defect }) => defect))]
  const holds = (defect: string, arm: Arm, has: (one: Scored) => boolean): boolean => {
    const own = scored.filter((one) => one.defect === defect && one.arm === arm)
    return own.filter(has).length * 2 > own.length
  }
  const count = (has: (one: Scored) => boolean): Record<Arm, number> => ({
    before: defects.filter((defect) => holds(defect, 'before', has)).length,
    after: defects.filter((defect) => holds(defect, 'after', has)).length,
  })
  const isUseful = (one: Scored): boolean => one.cause === 1 && one.place === 1
  const only = (arm: Arm, other: Arm): number =>
    defects.filter((d) => holds(d, arm, isUseful) && !holds(d, other, isUseful)).length

  const cause = count((one) => one.cause === 1)
  const wrong = count((one) => one.false === 1)
  const [wins, losses] = [only('after', 'before'), only('before', 'after')]
  const p = signTest(wins, losses)
  return {
    cause,
    useful: count(isUseful),
    false: wrong,
    wins,
    losses,
    p,
    change: cause.after >= cause.before && p <= SIGNIFICANT && wrong.after <= wrong.before,
  }
}

/** The marks with the arm of each, or an error that names every answer not marked. */
export function readScores(dir: string = STUDY_DIR): Scored[] {
  const json = (file: string): unknown => JSON.parse(readFileSync(join(dir, file), 'utf8'))
  const arms = z.record(z.string(), PlaceSchema).parse(json(ARMS_FILE))
  const scores = z.record(z.string(), z.unknown()).parse(json(SCORES))
  const unmarked = Object.keys(arms).filter((id) => !MarksSchema.safeParse(scores[id]).success)
  if (unmarked.length > 0) {
    throw new Error(
      `${String(unmarked.length)} answer(s) in ${join(dir, SCORES)} have no marks, or marks other than 0 and 1: ${unmarked.join(', ')}`,
    )
  }
  return Object.entries(arms).map(([id, { defect, arm }]) => ({
    ...MarksSchema.parse(scores[id]),
    defect,
    arm,
  }))
}

function renderDecision(scored: readonly Scored[]): string {
  const decision = decide(scored)
  const defects = new Set(scored.map(({ defect }) => defect)).size
  const answers = (arm: Arm, has: (one: Scored) => boolean): string => {
    const own = scored.filter((one) => one.arm === arm)
    return `${String(own.filter(has).length)}/${String(own.length)}`
  }
  const row = (
    name: string,
    held: Record<Arm, number>,
    has: (one: Scored) => boolean,
  ): string[] => [
    name,
    ...ARM_NAMES.map((arm) => `${String(held[arm])}/${String(defects)}`),
    ...ARM_NAMES.map((arm) => answers(arm, has)),
  ]
  return [
    markdownTable(
      ['', 'before, defects', 'after, defects', 'before, answers', 'after, answers'],
      [
        row('cause', decision.cause, (one) => one.cause === 1),
        row('cause and place', decision.useful, (one) => one.cause === 1 && one.place === 1),
        row('false claim', decision.false, (one) => one.false === 1),
      ],
      ['left', 'right', 'right', 'right', 'right'],
    ),
    '',
    `Useful on ${String(decision.wins)} defect(s) only after, on ${String(decision.losses)} only before: p = ${decision.p.toFixed(3)}.`,
    decision.change
      ? 'The rule is met: root-cause.v2 and fix-suggestion.v2 become the current prompts.'
      : 'The rule is not met: root-cause.v1 and fix-suggestion.v1 stay in force.',
  ].join('\n')
}

// ---------------------------------------------------------------------------
// The command
// ---------------------------------------------------------------------------

export interface StudyOptions extends PaidOptions {
  step: 'estimate' | 'buy' | 'sheet' | 'decide'
}

const USAGE = `
  npx tsx eval/source-study.ts [options]

    (no options)                  read ${SCORES} and say what the rule says; calls no model
    --buy                         buy the answers that are not recorded; needs SENTRA_RECORD=1
                                  and --max-usd
    --sheet                       write the recorded answers to ${STUDY_DIR}/${SHEET},
                                  shuffled and without their arms; calls no model

${PAID_FLAGS_USAGE}
`

export function parseArgs(argv: string[]): StudyOptions {
  const options: StudyOptions = { ...PAID_DEFAULTS, step: 'decide' }
  for (const arg of argv) {
    const match = /^--([a-z-]+)(?:=(.*))?$/.exec(arg)
    if (match === null) throw new UsageError(`unexpected argument "${arg}"`)
    const [, flag = '', value] = match
    if (flag === 'buy' || flag === 'sheet') {
      if (options.step !== 'decide') throw new UsageError('--buy and --sheet are separate steps')
      options.step = flag
    } else if (!takePaidFlag(options, flag, value)) throw new UsageError(`unknown flag "--${flag}"`)
  }
  refuseMisplacedPaidFlags(
    { ...options, classifier: 'agent' },
    argv,
    options.step === 'sheet' ? '--sheet' : null,
  )
  if (options.estimate) return { ...options, step: 'estimate' }
  if (options.step === 'buy' && options.maxUsd === null) {
    throw new UsageError('--buy spends money, so it needs a ceiling: --max-usd=<dollars>')
  }
  if (options.step === 'decide' && (options.batch || options.maxUsd !== null)) {
    throw new UsageError('--batch and --max-usd are for --buy and --estimate')
  }
  return options
}

async function buy(options: StudyOptions, deps: PaidRunDeps, dir: string): Promise<void> {
  const mode = resolveMode(deps.env ?? process.env)
  if (mode !== 'record') {
    throw new Error(
      `--buy takes SENTRA_RECORD=1, and this environment resolves to ${mode}. Nothing was sent or spent.`,
    )
  }
  const asked = await questions()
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

async function writeSheet(dir: string): Promise<void> {
  const transport = new CassetteTransport(unreachable(), {
    mode: 'replay',
    dir: join(dir, ANSWERS),
  })
  const asked = await questions()
  const answers = await Promise.all(
    asked.map(async (question) => ({ ...question, answer: await answerTo(question, transport) })),
  )
  const sorted = asked.toSorted((a, b) => (a.id < b.id ? -1 : 1))
  const json = (file: string, rows: [string, unknown][]): void => {
    writeFileSync(join(dir, file), `${JSON.stringify(Object.fromEntries(rows), null, 2)}\n`)
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, SHEET), await format(renderSheet(answers), { parser: 'markdown' }))
  json(
    ARMS_FILE,
    sorted.map(({ id, defect, fixture, arm, sample }) => [id, { defect, fixture, arm, sample }]),
  )
  // Never over marks that somebody has already given.
  if (!existsSync(join(dir, SCORES))) {
    json(
      SCORES,
      // In the order of the sheet, so a person can go down both at once.
      Object.values(DEFECTS)
        .flatMap(({ fixtures }) => fixtures)
        .flatMap((fixture) => sorted.filter((question) => question.fixture === fixture))
        .map(({ id }) => [id, { cause: null, place: null, false: null }]),
    )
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
        const run = studyRun(await questions(), options)
        console.log(`\n${await runEstimate(run, { ...deps, cassetteDir: join(dir, ANSWERS) })}\n`)
        break
      }
      case 'buy':
        console.log(`\n  Buying the missing answers of ${STUDY_MODEL}. This costs money.\n`)
        await buy(options, deps, dir)
        break
      case 'sheet':
        await writeSheet(dir)
        console.log(`\n  Wrote ${join(dir, SHEET)}. Fill in ${join(dir, SCORES)} next.\n`)
        break
      case 'decide':
        console.log(`\n${renderDecision(readScores(dir))}\n`)
    }
    return 0
  } catch (error) {
    console.error(
      `\n  The source study could not finish.\n\n${indent(failureMessage(error, options))}\n`,
    )
    return 1
  }
}

if (process.argv[1]?.endsWith('source-study.ts') === true) {
  process.exitCode = await main(process.argv.slice(2))
}
