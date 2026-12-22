import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODEL_CONFIG, triageOptions } from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt, loadRubric } from '@sentra/prompts'
import { listFixtures, loadPayload } from './dataset.js'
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
 * any answer was bought.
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

describe('the command', () => {
  const empty = () => mkdtempSync(join(tmpdir(), 'sentra-elsewhere-'))

  it('finds nothing without the answers, and asks nobody for them', async () => {
    await expect(findings(empty())).rejects.toThrow(/cassette/i)
  })

  it('buys nothing without a ceiling', async () => {
    expect(await main(['--buy'], {}, empty())).toBe(2)
  })
})
