import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODEL_CONFIG, triageOptions } from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt, loadRubric } from '@sentra/prompts'
import { listFixtures, loadLabels, loadPayload } from './dataset.js'
import {
  COME_AND_GO,
  decide,
  findings,
  FIRST_TIME,
  fixtures,
  IN_THE_DIFF,
  KEY,
  KNOWN,
  main,
  payloadOf,
  REGRESSIONS,
  study,
  TESTS_AT_FAULT,
  unrecorded,
  type Findings,
} from './elsewhere-study.js'
import { inSlice } from './slices.js'

/**
 * What the study asks and what its rule says of every kind of result were tested before
 * any answer was bought. The result is read off the answers here, so that the tables in
 * docs/eval-methodology.md cannot say anything else.
 */

const NAMES = Object.keys(KEY)
const v2 = 'triage.v2'
const v6 = 'triage.v6'
const SIGNAL = 'product under test: not in this repository'

const asked = (name: string, version: string, payload = payloadOf(name)) => {
  const { system } = loadPrompt(version)
  return triageOptions(payload, { system, promptVersion: version }).options
}

describe('triage.v6', () => {
  it('adds to the rubric and takes nothing from it', () => {
    const before = loadRubric('prompts', 'rubric.v2.md').split('\n')
    const after = loadRubric('prompts', 'rubric.v3.md').split('\n')
    const start = after.indexOf('### When the product is not in the repository')
    const end = after.indexOf('### Deciding the axes independently')
    expect(start).toBeGreaterThan(0)
    expect(after.toSpliced(start, end - start)).toEqual(before)
  })

  it('says of a fixture of the dataset what triage.v2 says, to the character', () => {
    for (const name of listFixtures()) {
      const { payload } = loadPayload(name)
      expect(asked(name, v6, payload).prompt).toBe(asked(name, v2, payload).prompt)
    }
  })

  it('has the signal that its rubric speaks of, and only where the repository says so', () => {
    expect(loadPrompt(v6).system).toContain(`\`${SIGNAL}\``)
    for (const name of NAMES) {
      expect(asked(name, v6).prompt).toContain(`- ${SIGNAL}`)
      expect(asked(name, v2).prompt).not.toContain('product under test')
      const { testPaths: _, ...silent } = payloadOf(name)
      expect(asked(name, v6, silent).prompt).not.toContain('product under test')
    }
  })

  it('is not in force', () => {
    expect(CURRENT_PROMPT.triage).toBe(v2)
  })
})

describe('what the study asks', () => {
  const questions = study.questions()
  const of = (version: string) =>
    new Set(questions.filter((one) => one.version === version).map(({ name }) => name))

  it('is every failure of the key in both versions, and the fixtures in the new one', () => {
    const failures = [...NAMES, ...KNOWN.map(unrecorded)]
    expect(of(v2)).toEqual(new Set(failures))
    expect(of(v6)).toEqual(new Set([...failures, ...fixtures()]))
    expect(questions).toHaveLength((67 + 67 + 20) * 5)
    expect(new Set(questions.map(({ id }) => id)).size).toBe(questions.length)
  })

  it('is asked of the model triage runs on, with the version that has answers first', () => {
    const run = study.paidRun(questions)
    expect(run.model).toBe(MODEL_CONFIG.models.triage)
    expect(run.parts[0]?.requests[0]?.request.promptVersion).toBe(v2)
  })

  /** Why nobody has to pay for the answers of `triage.v2` to these again. */
  it('changes nothing in a fixture that triage.v2 would notice', () => {
    expect(fixtures()).toHaveLength(20)
    for (const name of fixtures()) {
      expect(inSlice(name, 'dev')).toBe(true)
      expect(asked(name, v2).prompt).toBe(asked(name, v2, loadPayload(name).payload).prompt)
    }
  })

  it('sorts every failure into one kind', () => {
    const kinds = [
      REGRESSIONS,
      TESTS_AT_FAULT,
      Object.keys(COME_AND_GO),
      [FIRST_TIME],
      KNOWN,
      Object.keys(IN_THE_DIFF),
    ]
    expect(kinds.map((kind) => kind.length)).toEqual([10, 4, 6, 1, 21, 4])
    expect(kinds.flat()).toEqual(NAMES)
    expect(listFixtures().filter((name) => name in KEY)).toEqual([])
  })

  it('takes failures of which every attempt failed, in a suite that holds no product', () => {
    for (const name of NAMES) {
      const { subject, testPaths } = payloadOf(name)
      expect(testPaths).toEqual(['.'])
      expect(subject.result.attempts).toBeGreaterThanOrEqual(2)
      expect(subject.result.flakyWithinRun).toBe(false)
    }
  })

  it('gives a regression green runs before it, and most that come and go a mixed history', () => {
    const history = (name: string) => payloadOf(name).subject.signal.statusHistory
    for (const name of [...REGRESSIONS, ...TESTS_AT_FAULT, ...KNOWN, ...Object.keys(IN_THE_DIFF)])
      expect(history(name)).toMatch(/^P+[FT]+$/)
    const mixed = Object.keys(COME_AND_GO).filter((name) => /F.*P/.test(history(name)))
    expect(mixed).toEqual([
      'reopened-task-shows-as-done',
      'one-row-more-than-expected',
      'added-task-gone-after-a-refresh',
    ])
    expect(history(FIRST_TIME)).toBe('PPPF')
  })

  it('leaves the history out as a run without one does', () => {
    const { historyAvailable, subject } = payloadOf(unrecorded('problem-checkout'))
    expect(historyAvailable).toBe(false)
    expect(subject.signal).toMatchObject({ statusHistory: 'T', totalRuns: 1, isNew: true })
    expect(payloadOf(unrecorded('problem-images')).subject.signal.statusHistory).toBe('F')
  })

  it('shows no failure where it was recorded', () => {
    for (const name of NAMES)
      expect(JSON.stringify(payloadOf(name))).not.toMatch(/\/Users\/|\/tmp\//)
  })
})

describe('the rule', () => {
  const ours = [...TESTS_AT_FAULT, ...Object.keys(IN_THE_DIFF)]
  const [mixed = ''] = Object.keys(COME_AND_GO)
  const good: Findings = {
    right: {
      [v2]: [...REGRESSIONS.slice(0, 2), ...ours],
      [v6]: [...REGRESSIONS.slice(0, 7), ...KNOWN.slice(0, 11), ...ours],
    },
    taken: { [v2]: [mixed], [v6]: [mixed] },
    owned: { [v2]: KNOWN.slice(0, 5), [v6]: KNOWN.slice(5, 10) },
    lost: ['one'],
  }
  const met = (over: Partial<Findings>): boolean[] =>
    decide({ ...good, ...over }).map((condition) => condition.met)
  const rightUnder = (names: readonly string[]) => ({ right: { ...good.right, [v6]: names } })

  it('says yes when all six conditions hold, each at its edge', () => {
    expect(met({})).toEqual([true, true, true, true, true, true])
  })

  it.each<[string, Partial<Findings>, number]>([
    [
      'six regressions are caught',
      rightUnder([...REGRESSIONS.slice(0, 6), ...KNOWN.slice(0, 11), ...ours]),
      0,
    ],
    [
      'only four more are caught than before',
      { right: { ...good.right, [v2]: [...REGRESSIONS.slice(0, 3), ...ours] } },
      0,
    ],
    [
      'fewer than half of the known failures are right',
      rightUnder([...REGRESSIONS, ...KNOWN.slice(0, 10), ...ours]),
      1,
    ],
    [
      'an owner is named less often without a history',
      { owned: { [v2]: KNOWN.slice(0, 5), [v6]: KNOWN.slice(0, 4) } },
      2,
    ],
    ['one that comes and goes is called deterministic', { taken: { [v2]: [], [v6]: [mixed] } }, 3],
    ['a failure of the suite is lost', rightUnder([...REGRESSIONS, ...KNOWN, ...ours.slice(1)]), 4],
    ['two fixtures are lost', { lost: ['one', 'two'] }, 5],
  ])('says no when %s', (_name, over, failed) => {
    expect(met(over)).toEqual([0, 1, 2, 3, 4, 5].map((i) => i !== failed))
  })
})

describe('the result', () => {
  type Version = typeof v2 | typeof v6
  /** Answers with both right, with the owner right and with the determinism right. */
  const right = async (name: string, version: Version): Promise<[number, number, number]> => {
    const truth = KEY[name.replace(/ without a history$/, '')] ?? loadLabels(name)
    const answers = (await study.recorded(name, version)).map(({ answer }) => answer)
    const owner = answers.map((answer) => answer?.owner === truth.owner)
    const determinism = answers.map((answer) => answer?.determinism === truth.determinism)
    const count = (all: readonly boolean[]): number => all.filter(Boolean).length
    return [
      count(owner.map((ok, i) => ok && determinism[i] === true)),
      count(owner),
      count(determinism),
    ]
  }
  const total = async (names: readonly string[], version: Version) =>
    (await Promise.all(names.map((name) => right(name, version)))).reduce((a, b) => [
      a[0] + b[0],
      a[1] + b[1],
      a[2] + b[2],
    ])
  const LOST = [
    'added-row-not-on-screen-inside-the-allowed-time',
    'board-opens-with-a-row-the-list-leaves-out',
    'top-row-missing-after-it-is-completed',
  ]

  it('meets every condition but the last, so triage.v2 stays in force', async () => {
    const found = await findings()
    expect(decide(found).map(({ met }) => met)).toEqual([true, true, true, true, true, false])
    expect(found.lost).toEqual(LOST)
    const of = (names: readonly string[], version: Version) =>
      names.filter((name) => found.right[version].includes(name)).length
    expect([of(REGRESSIONS, v2), of(REGRESSIONS, v6)]).toEqual([0, 10])
    expect([of(KNOWN, v2), of(KNOWN, v6)]).toEqual([0, 19])
    expect([of(TESTS_AT_FAULT, v2), of(TESTS_AT_FAULT, v6)]).toEqual([1, 3])
    expect([found.owned[v2].length, found.owned[v6].length]).toEqual([13, 18])
    expect(CURRENT_PROMPT.triage).toBe(v2)
  })

  it.each<[string, readonly string[], number, number[], number[]]>([
    ['new regressions', REGRESSIONS, 50, [1, 32, 1], [49, 49, 50]],
    ['tests at fault', TESTS_AT_FAULT, 20, [7, 10, 15], [14, 14, 20]],
    ['come and go', Object.keys(COME_AND_GO), 30, [20, 20, 30], [20, 20, 30]],
    ['known, after green runs', KNOWN, 105, [0, 51, 0], [94, 95, 101]],
    ['known, without a history', KNOWN.map(unrecorded), 105, [70, 70, 105], [90, 90, 102]],
    ['the cause is in the diff', Object.keys(IN_THE_DIFF), 20, [20, 20, 20], [20, 20, 20]],
    ['fixtures without a diff', fixtures(), 100, [98, 98, 100], [85, 85, 100]],
    ['comes back later', [FIRST_TIME], 5, [4, 4, 5], [0, 5, 0]],
  ])('has these many right answers: %s', async (_name, names, of, before, after) => {
    expect(names.length * 5).toBe(of)
    expect([await total(names, v2), await total(names, v6)]).toEqual([before, after])
  })

  it('takes all three from the test, and two of them never passed', async () => {
    for (const name of LOST) {
      expect(loadLabels(name).owner).toBe('test_code')
      const wrong = (await study.recorded(name, v6)).filter(
        ({ answer }) => answer?.owner !== 'test_code',
      )
      expect(wrong.map(({ answer }) => answer?.owner)).toEqual(wrong.map(() => 'app_code'))
    }
    const passed = (name: string) =>
      loadPayload(name).payload.subject.signal.statusHistory.includes('P')
    expect(LOST.map(passed)).toEqual([true, false, false])
    expect(await Promise.all(LOST.map(async (name) => (await right(name, v2))[0]))).toEqual([
      5, 3, 5,
    ])
    expect(await Promise.all(LOST.map(async (name) => (await right(name, v6))[0]))).toEqual([
      0, 0, 1,
    ])
  })

  it('leaves five questions without an answer, all of them under triage.v6', async () => {
    const silent = async (version: Version) =>
      (
        await Promise.all(
          [...NAMES, ...KNOWN.map(unrecorded)].map((n) => study.recorded(n, version)),
        )
      )
        .flat()
        .filter(({ answer }) => answer === null).length
    expect([await silent(v2), await silent(v6)]).toEqual([0, 5])
  })
})

describe('the command', () => {
  const empty = () => mkdtempSync(join(tmpdir(), 'sentra-elsewhere-'))

  it('finds nothing without the answers, and asks nobody for them', async () => {
    await expect(findings(empty())).rejects.toThrow(/cassette/i)
  })

  it('buys nothing without a ceiling', async () => {
    expect(await main(['--buy'], {}, empty())).toBe(2)
  })
})
