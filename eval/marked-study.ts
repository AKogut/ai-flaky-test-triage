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
import { loadPayload } from './dataset.js'
import { prepareRun, runEstimate, type PaidRun, type PaidRunDeps } from './paid-run.js'
import {
  DEFAULT_SAMPLES,
  failureMessage,
  indent,
  PAID_DEFAULTS,
  PAID_FLAGS_USAGE,
  type PaidOptions,
} from './run-eval.js'
import { parseArgs, type StudyOptions } from './source-study.js'

/**
 * A study of one change to what triage is shown, where somebody has to read the
 * answers: a verdict can be counted, and whether the cause was named cannot.
 *
 * The question, the key and the rule are a plan, in a file of its own, and they are
 * committed before any answer is bought. What is the same for every plan is here.
 *
 * 1. `--estimate` prices it, and `--buy` pays for the answers.
 * 2. `--sheet` writes the reasoning of every answer, shuffled, without its version.
 * 3. `marks.json` is filled in from the sheet.
 * 4. With no options, the command says what the rule says.
 */

export const ANSWERS = 'answers'
export const FAILURES = 'failures'
const SHEET = 'sheet.md'
const MARKS = 'marks.json'

const SAMPLES = DEFAULT_SAMPLES.agent

export interface Verdict {
  owner: Owner
  determinism: Determinism
}

export interface Failure {
  /** What an answer has to say went wrong. */
  cause: string
  /** Null where the rules of the taxonomy leave the owner open, so nobody is marked on it. */
  verdict: Verdict | null
}

interface Plan<V extends string> {
  /** The study lives in `eval/<slug>.ts` and `eval/<slug>/`. */
  slug: string
  issue: number
  /** Named by each plan and not read from `MODEL_CONFIG`: another model is another question. */
  model: string
  /** The one with recorded answers first: the estimate expects the length of those. */
  versions: readonly V[]
  /** What to buy. */
  asks: () => readonly (readonly [name: string, version: V])[]
  /** The failures whose answers are marked, in the order of the sheet, with the cause of each. */
  causes: Readonly<Record<string, string>>
  payloadsIn: (name: string) => string
  /** Where the answers are recorded, given the study's own. Undefined: with those of the dataset. */
  answersIn: (name: string, version: V, own: string) => string | undefined
}

export interface Question<V extends string = string> {
  /** Says nothing about the version, and puts the answers of one failure in an order nobody chose. */
  id: string
  name: string
  version: V
  sample: number
  options: CallOptions<Classification>
}

export type Answered<V extends string = string> = Question<V> & { answer: Classification | null }

const MarkSchema = z.union([z.literal(0), z.literal(1)])
export type Marks = Readonly<Record<string, 0 | 1>>

export interface Condition {
  asks: string
  found: string
  met: boolean
}

/** The study a plan describes. `dir` is always where its answers and marks are: a test has its own. */
export function markedStudy<V extends string>(plan: Plan<V>) {
  const home = `eval/${plan.slug}`
  const name = plan.slug.replaceAll('-', ' ')
  const config = withModel(plan.model)

  const ask = (failure: string, version: V): Question<V>[] => {
    const { system } = loadPrompt(version)
    const { payload } = loadPayload(failure, plan.payloadsIn(failure))
    return Array.from({ length: SAMPLES }, (_, sample) => {
      const { options } = triageOptions(payload, { system, promptVersion: version, sample })
      const id = createHash('sha256')
        .update(cassetteKey(buildRequest(options, config)))
        .digest('hex')
      return { id: id.slice(0, 8), name: failure, version, sample, options }
    })
  }

  const questions = (): Question<V>[] => plan.asks().flatMap((asked) => ask(...asked))

  const paidRun = (
    asked: readonly Question<V>[],
    options: PaidOptions = PAID_DEFAULTS,
  ): PaidRun => ({
    name: `the ${name} (#${String(plan.issue)})`,
    composition: `${String(asked.length / SAMPLES)} questions × ${String(SAMPLES)} samples`,
    parts: plan.versions.map((version) => ({
      name: version,
      requests: asked
        .filter((question) => question.version === version)
        .map(({ name: failure, sample, options: call }) => ({
          label: `${failure} ${version} #${String(sample)}`,
          request: buildRequest(call, config),
        })),
    })),
    reuse: true,
    batch: options.batch,
    maxUsd: options.maxUsd,
    waitMinutes: options.waitMinutes,
    statePath: `.sentra/batch-${plan.slug}.json`,
    model: plan.model,
  })

  /** Null for an answer that failed its schema twice. */
  const answerTo = async (
    { options }: Question<V>,
    transport: Transport,
  ): Promise<Classification | null> => {
    try {
      return (await callModel(options, { transport, config })).value
    } catch (error) {
      if (callOutcome(error) === 'schema-invalid') return null
      throw error
    }
  }

  /** The recorded answers of one version on one failure, from wherever they were bought. */
  const recorded = (failure: string, version: V, dir: string = home): Promise<Answered<V>[]> => {
    const bought = plan.answersIn(failure, version, join(dir, ANSWERS))
    const transport = new CassetteTransport(unreachable(), {
      mode: 'replay',
      ...(bought !== undefined && { dir: bought }),
    })
    return Promise.all(
      ask(failure, version).map(async (question) => ({
        ...question,
        answer: await answerTo(question, transport),
      })),
    )
  }

  const toMark = async (dir: string): Promise<Answered<V>[]> =>
    (
      await Promise.all(
        Object.keys(plan.causes).flatMap((failure) =>
          plan.versions.map((version) => recorded(failure, version, dir)),
        ),
      )
    ).flat()

  /** For one failure and one version, how many of its answers name the cause. */
  const named = async (dir: string = home): Promise<(failure: string, version: V) => number> => {
    const answers = await toMark(dir)
    const marks = readMarks(
      answers.map(({ id }) => id),
      dir,
    )
    return (failure, version) =>
      answers.filter(
        (one) => one.name === failure && one.version === version && marks[one.id] === 1,
      ).length
  }

  const sheet = (
    answers: readonly (Pick<Answered<V>, 'id' | 'name'> & {
      answer: Pick<Classification, 'reasoning'> | null
    })[],
  ): string => {
    const lines = [
      `# The answers of the ${name}, without their versions`,
      '',
      `One mark each in \`${MARKS}\`, by the rule in \`docs/eval-methodology.md\`.`,
    ]
    for (const [failure, cause] of Object.entries(plan.causes)) {
      // Only the reasoning. The quotes would say who was shown what.
      lines.push('', `## ${failure}`, '', `**Cause:** ${cause}`)
      const own = answers.filter((one) => one.name === failure)
      for (const { id, answer } of own.toSorted((a, b) => (a.id < b.id ? -1 : 1))) {
        const said = answer === null ? 'No answer. Mark it 0.' : flat(answer.reasoning)
        lines.push('', `### ${id}`, '', `> ${said}`)
      }
    }
    return `${lines.join('\n')}\n`
  }

  const writeSheet = async (dir: string): Promise<void> => {
    const answers = await toMark(dir)
    writeFileSync(join(dir, SHEET), await format(sheet(answers), { parser: 'markdown' }))
    // Never over marks that are already given.
    if (existsSync(join(dir, MARKS))) return
    const ids = answers.map(({ id }) => id).toSorted()
    const blank = Object.fromEntries(ids.map((id) => [id, null]))
    writeFileSync(join(dir, MARKS), `${JSON.stringify(blank, null, 2)}\n`)
  }

  const buy = async (options: StudyOptions, deps: PaidRunDeps, dir: string): Promise<void> => {
    const mode = resolveMode(deps.env ?? process.env)
    if (mode !== 'record') {
      throw new Error(
        `--buy takes SENTRA_RECORD=1, and this environment resolves to ${mode}. Nothing was sent or spent.`,
      )
    }
    const asked = questions()
    const prepared = await prepareRun(paidRun(asked, options), {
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

  const usage = `
  npx tsx ${home}.ts [options]

    (no options)                  read ${MARKS} and say what the rule says; calls no model
    --buy                         buy the answers that are not recorded; needs SENTRA_RECORD=1
                                  and --max-usd
    --sheet                       write the reasoning of the answers to ${home}/${SHEET},
                                  shuffled and without their versions; calls no model

${PAID_FLAGS_USAGE}
`

  /** The command. `rule` reads the answers and the marks in a directory, and says what they decide. */
  const run = async (
    argv: string[],
    rule: (dir: string) => Promise<{ conditions: readonly Condition[]; verdict: string }>,
    deps: PaidRunDeps = {},
    dir: string = home,
  ): Promise<number> => {
    let options: StudyOptions
    try {
      options = parseArgs(argv)
    } catch (error) {
      console.error(`\n  ${error instanceof Error ? error.message : String(error)}\n${usage}`)
      return 2
    }

    try {
      switch (options.step) {
        case 'estimate': {
          const cassetteDir = join(dir, ANSWERS)
          const estimate = await runEstimate(paidRun(questions(), options), {
            ...deps,
            cassetteDir,
          })
          console.log(`\n${estimate}\n`)
          break
        }
        case 'buy':
          console.log(`\n  Buying the missing answers of ${plan.model}. This costs money.\n`)
          await buy(options, deps, dir)
          break
        case 'sheet':
          await writeSheet(dir)
          console.log(`\n  Wrote ${join(dir, SHEET)}. Fill in ${join(dir, MARKS)} next.\n`)
          break
        case 'decide': {
          const { conditions, verdict } = await rule(dir)
          console.log(`\n${renderConditions(conditions)}\n\n${verdict}\n`)
        }
      }
      return 0
    } catch (error) {
      const said = indent(failureMessage(error, options))
      console.error(`\n  The study could not finish.\n\n${said}\n`)
      return 1
    }
  }

  return { home, causes: plan.causes, questions, paidRun, recorded, named, sheet, run }
}

const renderConditions = (conditions: readonly Condition[]): string =>
  markdownTable(
    ['Condition', 'Result', 'Met'],
    conditions.map(({ asks, found, met }) => [asks, found, met ? 'yes' : 'no']),
    ['left', 'left', 'left'],
  )

/** The marks, or an error that counts the answers without one. */
export function readMarks(ids: readonly string[], dir: string): Marks {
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

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The quotes that are in one field of the request and nowhere else in it. */
export function quotesOf(field: string, prompt: string, evidence: readonly string[]): string[] {
  const block = new RegExp(`\\[BEGIN UNTRUSTED DATA: ${field}\\]([^]*?)\\[END UNTRUSTED DATA`)
  const own = flat(block.exec(prompt)?.[1] ?? '')
  const rest = flat(prompt.replace(block, ''))
  return evidence.map(flat).filter((quote) => own.includes(quote) && !rest.includes(quote))
}

export const most = (answers: number): boolean => answers * 2 > SAMPLES

/** Whether the consensus of the answers is the verdict. */
export function isRight(answers: readonly Answered[], truth: Verdict): boolean {
  const given = answers.flatMap(({ answer }) => (answer === null ? [] : [answer]))
  if (given.length === 0) return false
  const { owner, determinism } = consensus(given)
  return owner === truth.owner && determinism === truth.determinism
}
