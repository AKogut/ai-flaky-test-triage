import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODEL_CONFIG, triageOptions } from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt, loadRubric } from '@sentra/prompts'
import { listFixtures, loadPayload } from './dataset.js'
import {
  COME_AND_GO,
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
  NEVER_PASSED,
  payloadOf,
  REGRESSIONS,
  study,
  TOO_SHORT,
  type Findings,
} from './seen-right-study.js'

/**
 * What the study asks and what its rule says of every kind of result were tested before
 * any answer was bought.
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

  it('is not in force', () => {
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

describe('the command', () => {
  const empty = () => mkdtempSync(join(tmpdir(), 'sentra-seen-right-'))

  it('finds nothing without the answers, and asks nobody for them', async () => {
    await expect(findings(empty())).rejects.toThrow(/cassette/i)
  })

  it('buys nothing without a ceiling', async () => {
    expect(await main(['--buy'], {}, empty())).toBe(2)
  })
})
