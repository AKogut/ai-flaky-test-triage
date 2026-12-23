import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { METRICS_WITHOUT_PRODUCT, MODEL_CONFIG, triageOptions } from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt, loadRubric, TRIAGE_WITHOUT_PRODUCT } from '@sentra/prompts'
import { listFixtures, loadLabels, loadPayload } from './dataset.js'
import {
  COME_AND_GO,
  FIRST_TIME,
  fixtures,
  IN_THE_DIFF,
  KEY as BEFORE,
  KNOWN,
  REGRESSIONS as REGRESSIONS_BEFORE,
  TESTS_AT_FAULT,
  unrecorded,
} from './elsewhere-study.js'
import {
  decide,
  findings,
  KEY,
  main,
  metrics,
  NEVER_PASSED,
  payloadOf,
  REGRESSIONS,
  study,
  TOO_SHORT,
  type Findings,
} from './seen-right-study.js'

/**
 * What the study asks and what its rule says of every kind of result were tested before
 * any answer was bought. The result is read off the answers here, so that the tables in
 * docs/eval-methodology.md and the figure in a report cannot say anything else.
 */

const NAMES = Object.keys(KEY)
const v2 = 'triage.v2'
const v6 = 'triage.v6'
const v7 = 'triage.v7'

const asked = (name: string, version: string, payload = payloadOf(name)) => {
  const { system } = loadPrompt(version)
  return triageOptions(payload, { system, promptVersion: version }).options
}
const history = (name: string) => payloadOf(name).subject.signal.statusHistory

describe('triage.v7', () => {
  it('changes one part of the rubric of the first try, and nothing else', () => {
    const part = (rubric: string): [string[], string[]] => {
      const lines = loadRubric('prompts', rubric).split('\n')
      const start = lines.indexOf('### When the product is not in the repository')
      const end = lines.indexOf('### Deciding the axes independently')
      expect(start).toBeGreaterThan(0)
      return [lines.slice(start, end), lines.toSpliced(start, end - start)]
    }
    const [before, rest] = part('rubric.v3.md')
    const [after, same] = part('rubric.v4.md')
    expect(same).toEqual(rest)
    expect(after).not.toEqual(before)
  })

  it('asks what the first try asked, to the character', () => {
    for (const name of [...NAMES, ...Object.keys(BEFORE)])
      expect(asked(name, v7).prompt).toBe(asked(name, v6).prompt)
  })

  it('says of a fixture of the dataset what triage.v2 says', () => {
    for (const name of listFixtures()) {
      const { payload } = loadPayload(name)
      expect(asked(name, v7, payload).prompt).toBe(asked(name, v2, payload).prompt)
    }
  })

  it('is in force where a repository holds no product, and nowhere else', () => {
    expect(TRIAGE_WITHOUT_PRODUCT).toBe(v7)
    expect(CURRENT_PROMPT.triage).toBe(v2)
  })
})

describe('what the study asks', () => {
  const questions = study.questions()
  const of = (version: string) =>
    new Set(questions.filter((one) => one.version === version).map(({ name }) => name))

  it('is the new failures in three versions, and what the first try asked in the new one', () => {
    const old = [...Object.keys(BEFORE), ...KNOWN.map(unrecorded), ...fixtures()]
    expect(of(v2)).toEqual(new Set(NAMES))
    expect(of(v6)).toEqual(new Set(NAMES))
    expect(of(v7)).toEqual(new Set([...NAMES, ...old]))
    expect(questions).toHaveLength((26 * 3 + 67 + 20) * 5)
    expect(new Set(questions.map(({ id }) => id)).size).toBe(questions.length)
  })

  it('is asked of the model triage runs on', () => {
    expect(study.paidRun(questions).model).toBe(MODEL_CONFIG.models.triage)
  })

  /** Why nobody has to pay for the answers of the first try again. */
  it('reads what is bought already where it was bought', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'sentra-seen-right-'))
    for (const [name, version] of [
      ['problem-checkout', v2],
      ['problem-checkout', v6],
      [unrecorded('problem-checkout'), v2],
      [fixtures()[0] ?? '', v2],
      [fixtures()[0] ?? '', v6],
    ] as const)
      expect(await study.recorded(name, version, empty)).toHaveLength(5)
  })

  it('has failures that no study and no dataset has', () => {
    expect([NEVER_PASSED, TOO_SHORT, REGRESSIONS].map((kind) => kind.length)).toEqual([12, 6, 8])
    expect(new Set(NAMES).size).toBe(26)
    const others = new Set([...listFixtures(), ...Object.keys(BEFORE)])
    expect(NAMES.filter((name) => others.has(name))).toEqual([])
    const titles = (names: readonly string[]) =>
      names.map((name) => payloadOf(name).subject.result.title)
    const old = new Set(titles(Object.keys(BEFORE)))
    expect(titles(NAMES).filter((title) => old.has(title))).toEqual([])
  })

  it('takes failures of which every attempt failed, in a suite that holds no product', () => {
    for (const name of NAMES) {
      const { subject, testPaths } = payloadOf(name)
      expect(testPaths).toEqual(['.'])
      expect(subject.result.attempts).toBe(3)
      expect(subject.result.flakyWithinRun).toBe(false)
    }
  })

  it('has no pass on record where the test never passed, in three ways', () => {
    for (const name of NEVER_PASSED) expect(history(name)).toMatch(/^[FT]+$/)
    const kinds = NEVER_PASSED.map((name) => {
      const { historyAvailable, subject } = payloadOf(name)
      if (!historyAvailable) return 'none'
      return subject.signal.totalRuns === 1 ? 'first' : 'streak'
    })
    const count = (kind: string) => kinds.filter((one) => one === kind).length
    expect([count('streak'), count('first'), count('none')]).toEqual([6, 3, 3])
  })

  it('has a pass before the streak everywhere else, and a mixed history for half of the short ones', () => {
    for (const name of REGRESSIONS) expect(history(name)).toMatch(/^P+[FT]+$/)
    for (const name of TOO_SHORT) expect(history(name)).toMatch(/P[FT]$/)
    expect(TOO_SHORT.filter((name) => /[FT].*P/.test(history(name)))).toHaveLength(3)
  })

  /** The rubric calls well under a second too short, and a second or more long enough. */
  it('sets no budget between the two that the rubric tells apart', () => {
    const budgets = (names: readonly string[]) =>
      names.flatMap((name) =>
        [...(payloadOf(name).testSource ?? '').matchAll(/timeout: ([\d_]+)/g)].map(([, ms]) =>
          Number(ms?.replaceAll('_', '')),
        ),
      )
    // The sixth is a constant of another file, and only the error says how long it is.
    expect(budgets(TOO_SHORT)).toEqual([200, 250, 300, 150, 300])
    expect(asked('rows-not-back-in-100-ms', v7).prompt).toContain('100ms')
    expect(budgets(REGRESSIONS).toSorted((a, b) => a - b)).toEqual([
      2_000, 2_000, 3_000, 3_000, 5_000, 10_000,
    ])
    expect(budgets(NEVER_PASSED)).toEqual([])
  })

  it('has no diff where the test is at fault, and one that explains nothing in three others', () => {
    const changed = NAMES.filter((name) => payloadOf(name).diff !== undefined)
    expect(changed).toHaveLength(3)
    expect(changed.filter((name) => !REGRESSIONS.includes(name))).toEqual([])
  })

  it('shows no failure where it was recorded', () => {
    for (const name of NAMES)
      expect(JSON.stringify(payloadOf(name))).not.toMatch(/\/Users\/|\/tmp\//)
  })
})

describe('the rule', () => {
  const ours = [...TESTS_AT_FAULT, ...Object.keys(IN_THE_DIFF)]
  const [mixed = ''] = Object.keys(COME_AND_GO)
  const kept = [...REGRESSIONS_BEFORE.slice(0, 7), ...KNOWN.slice(0, 11), ...ours]
  const good: Findings = {
    right: {
      [v2]: [...NEVER_PASSED, ...TOO_SHORT, ...REGRESSIONS.slice(0, 2), ...ours],
      [v7]: [...NEVER_PASSED.slice(1), ...TOO_SHORT.slice(1), ...REGRESSIONS.slice(0, 6), ...kept],
    },
    taken: { [v2]: [mixed], [v7]: [mixed] },
    owned: { [v2]: KNOWN.slice(0, 5), [v7]: KNOWN.slice(5, 9) },
    lost: ['one'],
  }
  const met = (over: Partial<Findings>): boolean[] =>
    decide({ ...good, ...over }).map((condition) => condition.met)
  const without = (...names: string[]): Partial<Findings> => ({
    right: { ...good.right, [v7]: good.right[v7].filter((name) => !names.includes(name)) },
  })

  it('says yes when all eight conditions hold, each at its edge', () => {
    expect(met({})).toEqual(Array.from({ length: 8 }, () => true))
  })

  it.each<[string, Partial<Findings>, number]>([
    ['two tests that never passed are lost', without(NEVER_PASSED[1] ?? ''), 0],
    ['two with a short budget are wrong', without(TOO_SHORT[1] ?? ''), 1],
    ['five new regressions are caught', without(REGRESSIONS[0] ?? ''), 2],
    [
      'only three more are caught than before',
      { right: { ...good.right, [v2]: [...good.right[v2], REGRESSIONS[2] ?? ''] } },
      2,
    ],
    ['six regressions of the first try are caught', without(REGRESSIONS_BEFORE[0] ?? ''), 3],
    ['fewer than half of the known failures are right', without(KNOWN[0] ?? ''), 3],
    ['one that comes and goes is called deterministic', { taken: { [v2]: [], [v7]: [mixed] } }, 4],
    ['a failure of the suite is lost', without(ours[0] ?? ''), 5],
    ['two fixtures are lost', { lost: ['one', 'two'] }, 6],
    [
      'an owner is named two times less without a history',
      { owned: { [v2]: KNOWN.slice(0, 5), [v7]: KNOWN.slice(0, 3) } },
      7,
    ],
  ])('says no when %s', (_name, over, failed) => {
    expect(met(over)).toEqual(Array.from({ length: 8 }, (_, i) => i !== failed))
  })

  /** A failure that triage.v2 has wrong as well was not taken from the test by the new rubric. */
  it('counts as lost only what was right before', () => {
    const never = NEVER_PASSED.slice(0, 4)
    const right = {
      [v2]: good.right[v2].filter((name) => !never.includes(name)),
      [v7]: good.right[v7].filter((name) => !never.includes(name)),
    }
    expect(met({ right })[0]).toBe(true)
  })
})

describe('the result', () => {
  type Version = typeof v2 | typeof v6 | typeof v7
  const TRUTH = { ...KEY, ...BEFORE }
  /** Answers with both right, with the owner right and with the determinism right. */
  const total = async (names: readonly string[], version: Version) => {
    const sum = [0, 0, 0]
    for (const name of names) {
      const truth = TRUTH[name.replace(/ without a history$/, '')] ?? loadLabels(name)
      for (const { answer } of await study.recorded(name, version)) {
        const owner = answer?.owner === truth.owner
        const determinism = answer?.determinism === truth.determinism
        sum.forEach((n, i) => (sum[i] = n + Number([owner && determinism, owner, determinism][i])))
      }
    }
    return sum
  }

  it('meets all eight conditions, two of them with nothing to spare', async () => {
    const found = await findings()
    expect(decide(found).map(({ met }) => met)).toEqual(Array.from({ length: 8 }, () => true))
    const of = (names: readonly string[], version: typeof v2 | typeof v7) =>
      names.filter((name) => found.right[version].includes(name)).length
    expect([of(NEVER_PASSED, v2), of(NEVER_PASSED, v7)]).toEqual([4, 3])
    expect([of(TOO_SHORT, v2), of(TOO_SHORT, v7)]).toEqual([6, 6])
    expect([of(REGRESSIONS, v2), of(REGRESSIONS, v7)]).toEqual([2, 8])
    expect([of(REGRESSIONS_BEFORE, v7), of(KNOWN, v7)]).toEqual([10, 19])
    expect([found.owned[v2].length, found.owned[v7].length]).toEqual([13, 17])
    expect(found.lost).toEqual(['board-opens-with-a-row-the-list-leaves-out'])
  })

  it.each<[string, readonly string[], number[], number[], number[]]>([
    ['the test never passed', NEVER_PASSED, [19, 19, 60], [10, 10, 60], [19, 19, 60]],
    ['the budget is too short', TOO_SHORT, [29, 29, 30], [9, 12, 15], [29, 30, 29]],
    ['new regressions', REGRESSIONS, [6, 34, 8], [40, 40, 40], [40, 40, 40]],
    ['first regressions', REGRESSIONS_BEFORE, [1, 32, 1], [49, 49, 50], [49, 49, 50]],
    ['tests at fault', TESTS_AT_FAULT, [7, 10, 15], [14, 14, 20], [16, 16, 20]],
    ['come and go', Object.keys(COME_AND_GO), [20, 20, 30], [20, 20, 30], [21, 21, 30]],
    ['known, after green runs', KNOWN, [0, 51, 0], [94, 95, 101], [94, 94, 104]],
    ['known, no history', KNOWN.map(unrecorded), [70, 70, 105], [90, 90, 102], [84, 84, 105]],
    [
      'the cause is in the diff',
      Object.keys(IN_THE_DIFF),
      [20, 20, 20],
      [20, 20, 20],
      [20, 20, 20],
    ],
    ['fixtures without a diff', fixtures(), [98, 98, 100], [85, 85, 100], [93, 93, 100]],
    ['comes back later', [FIRST_TIME], [4, 4, 5], [0, 5, 0], [1, 5, 1]],
  ])('has these many right answers: %s', async (_name, names, ...expected) => {
    const versions = [v2, v6, v7] as const
    expect(await Promise.all(versions.map((version) => total(names, version)))).toEqual(expected)
  })

  /** What no rubric changed: a test that was wrong from the start is mostly blamed on the product. */
  it('has six tests that never passed and that no version blames once', async () => {
    const all = await Promise.all(
      NEVER_PASSED.map(async (name) =>
        [await total([name], v2), await total([name], v6), await total([name], v7)].every(
          ([both]) => both === 0,
        ),
      ),
    )
    expect(NEVER_PASSED.filter((_, i) => all[i])).toHaveLength(6)
  })

  it('leaves no question of the new version without an answer', async () => {
    const names = [...NAMES, ...Object.keys(BEFORE), ...KNOWN.map(unrecorded), ...fixtures()]
    const answers = await Promise.all(names.map((name) => study.recorded(name, v7)))
    expect(answers.flat().filter(({ answer }) => answer === null)).toEqual([])
  })

  it('is what a report quotes, and what root cause waits for', async () => {
    const committed: unknown = JSON.parse(readFileSync(METRICS_WITHOUT_PRODUCT, 'utf8'))
    expect(committed).toEqual(await metrics())
    expect(committed).toMatchObject({ n: 26, joint: { point: 17 / 26 }, rootCauseThreshold: 0.6 })
  })
})

describe('the command', () => {
  const empty = () => mkdtempSync(join(tmpdir(), 'sentra-seen-right-'))

  it('finds nothing without the answers, and asks nobody for them', async () => {
    await expect(findings(empty())).rejects.toThrow(/cassette/i)
  })

  it('buys nothing without a ceiling', async () => {
    expect(await main(['--buy'], {}, empty())).toBe(2)
  })
})
