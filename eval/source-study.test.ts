import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BatchTransport, ModelRequest, Transport } from '@sentra/agents'
import type { RootCause } from '@sentra/contracts'
import { listFixtures, loadLabels } from './dataset.js'
import { inSlice } from './slices.js'
import {
  decide,
  DEFECTS,
  main,
  masked,
  parseArgs,
  questions,
  readScores,
  renderSheet,
  signTest,
  STUDY_DIR,
  STUDY_SAMPLES,
  studyRun,
  type Arm,
  type Marks,
  type Scored,
} from './source-study.js'

/**
 * The study is committed before any answer is bought, so what can be wrong with
 * it has to be found without one: what it would send, what the sheet gives away,
 * and what the rule says of every kind of result.
 */

const FAILURES = Object.values(DEFECTS).flatMap(({ fixtures }) => fixtures)

describe('the failures of the study', () => {
  /** Chosen by a rule and not by hand, so none is missing because it looked hard. */
  it('are every captured application failure of the development slice', () => {
    const captured = listFixtures()
      .filter((name) => inSlice(name, 'dev'))
      .filter((name) => {
        const labels = loadLabels(name)
        return labels.owner === 'app_code' && labels.provenance === 'captured'
      })
    expect(FAILURES.toSorted()).toEqual(captured.toSorted())
  })

  it('each take their cause from a section of the page that holds the causes', () => {
    const page = readFileSync('tests/e2e/README.md', 'utf8')
    for (const { spec } of Object.values(DEFECTS)) expect(page).toContain(`\n## \`${spec}\`\n`)
  })
})

describe('what the study asks', async () => {
  const asked = await questions()
  const promptsOf = (arm: Arm): string[] =>
    asked.filter((one) => one.arm === arm).map(({ options }) => options.prompt)

  it('is every failure, in both arms, the same number of times', () => {
    expect(asked).toHaveLength(FAILURES.length * 2 * STUDY_SAMPLES)
    expect(new Set(asked.map(({ id }) => id)).size).toBe(asked.length)
    expect(promptsOf('before')).toHaveLength(promptsOf('after').length)
  })

  it('sends source in one arm only, and says there that it was chosen', () => {
    for (const prompt of promptsOf('before')) {
      expect(prompt).not.toContain('===== app/')
      expect(prompt).toMatch(/Not available for this failure: .*sourceUnderTest/)
    }
    for (const prompt of promptsOf('after')) {
      expect(prompt).toContain('===== app/')
      expect(prompt).toContain('chosen, not traced')
    }
  })

  it('gives both arms the same verdict, and nothing else that differs', () => {
    const verdictOf = (prompt: string): string =>
      prompt.slice(prompt.indexOf('THE VERDICT YOU ARE ELABORATING ON'))
    expect(promptsOf('after').map(verdictOf)).toEqual(promptsOf('before').map(verdictOf))
    for (const prompt of promptsOf('before')) expect(verdictOf(prompt)).toContain('app_code')
  })

  /** The answers are on that page, and in the key above. */
  it('sends neither the causes nor a name that gives one away', () => {
    for (const { options } of asked) {
      expect(options.prompt).not.toContain('===== tests/')
      for (const [name, { cause }] of Object.entries(DEFECTS)) {
        expect(options.prompt).not.toContain(name)
        expect(options.prompt).not.toContain(cause.slice(0, 40))
      }
    }
  })

  it('is one run, with the arm whose answers are recorded first', () => {
    const run = studyRun(asked)
    expect(run.parts.map(({ requests }) => requests.length)).toEqual([27, 27])
    expect(run.parts[0]?.requests[0]?.request.promptVersion).toBe('root-cause.v1')
    expect(run.parts[1]?.requests[0]?.request.promptVersion).toBe('root-cause.v2')
  })
})

const ANSWER: RootCause = {
  hypothesis:
    'The client applies a late answer in app/client/useTasks.ts:12, and the list goes back.',
  implicatedFiles: ['app/client/useTasks.ts'],
  implicatedSymbols: ['move'],
  mechanism: 'race',
  confidence: 0.6,
  alternativeHypothesis: 'The server in `app/server/db.ts` stores a tie.',
}

describe('the sheet', () => {
  const [defect = '', { fixtures: [fixture = ''] = [] } = {}] = Object.entries(DEFECTS)[0] ?? []
  const sheet = renderSheet([
    { id: 'bbbb', defect, fixture, answer: ANSWER },
    { id: 'aaaa', defect, fixture, answer: null },
  ])

  it('shows the answer without its files, its confidence or its arm', () => {
    expect(sheet).toContain('> The client applies a late answer in [file], and the list goes back.')
    expect(sheet).toContain('- alternative: The server in `[file]` stores a tie.')
    expect(sheet).toContain('- symbols: move')
    expect(sheet).not.toMatch(/app\/|0\.6|\bbefore\b.*root-cause|root-cause\.v/)
  })

  it('puts the answers in the order of their ids', () => {
    expect(sheet.indexOf('#### aaaa')).toBeLessThan(sheet.indexOf('#### bbbb'))
    expect(sheet).toContain('No answer: it failed its schema twice.')
  })

  it('masks a path however it is written, and leaves names alone', () => {
    expect(masked('see db.ts, ./App.tsx:10:2 and move() in useTasks')).toBe(
      'see [file], [file] and move() in useTasks',
    )
    expect(masked('the helpers in tests/e2e, and PATCH /api/tasks/reorder')).toBe(
      'the helpers in [file], and PATCH /api/tasks/reorder',
    )
  })

  /** Most answers say whether they were shown the source, and that is the arm. */
  it.each([
    ['No app source or diff was shown, so this is inferred.', '[evidence], so this is inferred.'],
    [
      'A race in useTasks (traced by reading the chosen source).',
      'A race in useTasks ([evidence]).',
    ],
    ['The source was chosen, not traced.', 'The [evidence].'],
    ['I cannot trace this: there is no app source.', '[evidence].'],
  ])('covers what an answer says it was shown: %s', (said, covered) => {
    expect(masked(said)).toBe(covered)
  })

  /** A name decides `place`, and a guess worded as a guess decides `false`. */
  it.each([
    [
      'The reorder handler was not shown, so I cannot tell whether it merges.',
      'The reorder handler [evidence], so I cannot tell whether it merges.',
    ],
    [
      "The form's save handler is needed to confirm whether the reset sits there.",
      "The form's save handler [evidence] whether the reset sits there.",
    ],
    [
      'The fault is in the update handler, which I was not shown and which replaces the record.',
      'The fault is in the update handler, [evidence] and which replaces the record.',
    ],
  ])('keeps the code that is named and what is said of it: %s', (said, covered) => {
    expect(masked(said)).toBe(covered)
  })

  it.each([
    'The error is shown in the banner, and the field is empty.',
    'create() appends the row with no check for an existing id.',
    'The client never confirms that the answer is the newest one.',
  ])('leaves a claim about the application alone: %s', (claim) => {
    expect(masked(claim)).toBe(claim)
  })
})

/** Holds before the marks, after them, and after the prompts or the application have changed. */
describe('the sheet in the repository', () => {
  const read = (file: string): string => readFileSync(join(STUDY_DIR, file), 'utf8')
  const ids = (file: string): string[] =>
    Object.keys(JSON.parse(read(file)) as Record<string, unknown>).toSorted()

  it('has every answer once, and a place for the marks of each', () => {
    const shown = [...read('sheet.md').matchAll(/^#### ([0-9a-f]{8})$/gm)].map(([, id]) => id)
    expect(shown).toHaveLength(54)
    expect(shown.toSorted()).toEqual(ids('arms.json'))
    expect(ids('scores.json')).toEqual(ids('arms.json'))
  })

  it('shows no path and no prompt version', () => {
    const answers = read('sheet.md')
      .split('\n')
      .filter((line) => /^(?:> |- (?:symbols|alternative):)/.test(line))
    expect(answers.length).toBeGreaterThan(100)
    expect(answers.filter((line) => masked(line) !== line)).toEqual([])
    expect(answers.filter((line) => /\b(?:app|tests)\/|\.tsx?\b|\.v[12]\b/.test(line))).toEqual([])
  })
})

describe('the rule', () => {
  const marks = (cause: 0 | 1, place: 0 | 1, wrong: 0 | 1 = 0): Marks => ({
    cause,
    place,
    false: wrong,
  })
  const NONE = marks(0, 0)
  const CAUSE = marks(1, 0)
  const USEFUL = marks(1, 1)

  /** Eight defects, three answers an arm, by what `before` and `after` say on each. */
  const study = (each: (defect: number) => { before: Marks; after: Marks }): Scored[] =>
    Array.from({ length: 8 }, (_, i) =>
      (['before', 'after'] as const).flatMap((arm) =>
        Array.from({ length: 3 }, () => ({ ...each(i)[arm], defect: `d${String(i)}`, arm })),
      ),
    ).flat()

  it('computes the one-sided sign test exactly', () => {
    expect(signTest(5, 0)).toBeCloseTo(1 / 32)
    expect(signTest(4, 0)).toBeCloseTo(1 / 16)
    expect(signTest(7, 1)).toBeCloseTo(9 / 256)
    expect(signTest(6, 1)).toBeCloseTo(8 / 128)
    expect(signTest(0, 0)).toBe(1)
    expect(signTest(0, 3)).toBe(1)
  })

  it('changes the prompt for five defects won and none lost', () => {
    const result = decide(study((i) => ({ before: CAUSE, after: i < 5 ? USEFUL : CAUSE })))
    expect(result).toMatchObject({ wins: 5, losses: 0, change: true })
  })

  it('does not for four', () => {
    const result = decide(study((i) => ({ before: CAUSE, after: i < 4 ? USEFUL : CAUSE })))
    expect(result).toMatchObject({ wins: 4, losses: 0, change: false })
  })

  it('does not when the cause is right less often, whatever else is better', () => {
    const result = decide(
      study((i) => (i < 5 ? { before: CAUSE, after: USEFUL } : { before: CAUSE, after: NONE })),
    )
    expect(result).toMatchObject({ wins: 5, losses: 0, change: false })
  })

  it('does not when more is said that is false', () => {
    const result = decide(
      study((i) => ({ before: CAUSE, after: i === 0 ? marks(1, 1, 1) : USEFUL })),
    )
    expect(result).toMatchObject({ wins: 8, false: { before: 0, after: 1 }, change: false })
  })

  it('does not when both arms are equally good', () => {
    expect(decide(study(() => ({ before: USEFUL, after: USEFUL })))).toMatchObject({
      p: 1,
      change: false,
    })
  })

  /** Two failures of one defect give it six answers, and three of six is no majority. */
  it('needs more than half of the answers on a defect', () => {
    const six = (useful: number): Scored[] =>
      Array.from({ length: 6 }, (_, i) => ({
        ...(i < useful ? USEFUL : CAUSE),
        defect: 'd',
        arm: 'after' as const,
      }))
    expect(decide(six(3)).useful.after).toBe(0)
    expect(decide(six(4)).useful.after).toBe(1)
  })
})

describe('the command', () => {
  let dir: string
  let out: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sentra-source-study-'))
    out = ''
    const keep = (line: unknown): void => {
      out += `${String(line)}\n`
    }
    vi.spyOn(console, 'log').mockImplementation(keep)
    vi.spyOn(console, 'error').mockImplementation(keep)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const sent: ModelRequest[] = []
  const live = (): Transport & BatchTransport => ({
    countInputTokens: () => Promise.resolve(1_000),
    send: (request) => {
      sent.push(request)
      return Promise.resolve({
        raw: ANSWER,
        stopReason: 'end_turn',
        model: request.model,
        usage: { inputTokens: 1_000, outputTokens: 500 },
      })
    },
    submitBatch: () => Promise.reject(new Error('not batched')),
    retrieveBatch: () => Promise.reject(new Error('not batched')),
    batchResults: () => {
      throw new Error('not batched')
    },
  })

  it('refuses a purchase with no ceiling, and flags that mean nothing', () => {
    expect(() => parseArgs(['--buy'])).toThrow('--max-usd')
    expect(() => parseArgs(['--batch'])).toThrow('--buy')
    expect(() => parseArgs(['--sheet', '--max-usd=5'])).toThrow('--sheet')
    expect(() => parseArgs(['--buy', '--sheet'])).toThrow('separate steps')
    expect(() => parseArgs(['--slice=holdout'])).toThrow('unknown flag')
    expect(parseArgs(['--buy', '--batch', '--max-usd=6'])).toMatchObject({
      step: 'buy',
      batch: true,
      maxUsd: 6,
    })
  })

  it.each([
    ['a replay', { SENTRA_REPLAY: '1' }],
    ['a run that records nothing', { SENTRA_LIVE: '1' }],
  ])('buys nothing in %s', async (_name, env) => {
    const connect = vi.fn(live)
    expect(await main(['--buy', '--max-usd=100'], { env, connect }, dir)).toBe(1)
    expect(connect).not.toHaveBeenCalled()
    expect(out).toContain('Nothing was sent or spent')
  })

  it('estimates both arms, and sends nothing', async () => {
    sent.length = 0
    const deps = { env: { SENTRA_LIVE: '1' }, connect: live }
    expect(await main(['--estimate'], deps, dir)).toBe(0)
    expect(out).toContain('before, root-cause.v1')
    expect(out).toContain('after, root-cause.v2')
    expect(out).toContain('Nothing has been sent to the model')
    expect(sent).toEqual([])
  })

  it('goes from the purchase to the decision, and pays for an answer once', async () => {
    sent.length = 0
    const deps = {
      env: { SENTRA_RECORD: '1', SENTRA_TOKEN_BUDGET: '1000000' },
      connect: live,
      log: () => undefined,
    }
    expect(await main(['--buy', '--max-usd=100'], deps, dir)).toBe(0)
    expect(sent).toHaveLength(54)
    expect(await main(['--buy', '--max-usd=100'], deps, dir)).toBe(0)
    expect(sent).toHaveLength(54)

    expect(await main(['--sheet'], {}, dir)).toBe(0)
    const sheet = readFileSync(join(dir, 'sheet.md'), 'utf8')
    const ids = [...sheet.matchAll(/^#### ([0-9a-f]{8})$/gm)].map(([, id]) => id ?? '')
    expect(ids).toHaveLength(54)
    // The marks are in the order of the sheet. Their text, because an object puts a key of digits first.
    const lines = readFileSync(join(dir, 'scores.json'), 'utf8')
    const ordinary = ids.filter((id) => !/^\d+$/.test(id))
    const positions = ordinary.map((id) => lines.indexOf(id))
    expect(positions).toEqual(positions.toSorted((a, b) => a - b))

    // Every mark is still blank, and a blank is not a zero.
    expect(await main([], {}, dir)).toBe(1)
    expect(out).toContain('54 answer(s)')

    const scores = join(dir, 'scores.json')
    const blank = JSON.parse(readFileSync(scores, 'utf8')) as Record<string, unknown>
    const given = Object.keys(blank).map((id) => [id, { cause: 1, place: 1, false: 0 }])
    writeFileSync(scores, JSON.stringify(Object.fromEntries(given)))
    expect(readScores(dir)).toHaveLength(54)

    // A second sheet does not erase the marks.
    expect(await main(['--sheet'], {}, dir)).toBe(0)
    expect(await main([], {}, dir)).toBe(0)
    expect(out).toContain('The rule is not met')
  })

  it('says plainly that there is nothing to decide yet', async () => {
    expect(await main([], {}, dir)).toBe(1)
    expect(existsSync(join(dir, 'scores.json'))).toBe(false)
  })
})
