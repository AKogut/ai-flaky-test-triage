import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODEL_CONFIG, PAGE_NOTE, STEPS_NOTE, triageOptions } from '@sentra/agents'
import { loadPrompt } from '@sentra/prompts'
import { listFixtures, loadLabels, loadPayload } from './dataset.js'
import { FIRST, NEW_FAILURES as EARLIER } from './page-note-study.js'
import { inSlice } from './slices.js'
import {
  decide,
  findings,
  GIVEN_BY_THE_PAGE,
  main,
  NEW_FAILURES,
  shownFixtures,
  study,
  TRAPS,
  WRONG_ELEMENT,
  type Findings,
} from './steps-study.js'

/**
 * What the study asks, what its sheet gives away and what its rule says of every kind
 * of result, tested before any answer was bought.
 */

const NEW_NAMES = Object.keys(NEW_FAILURES)
const EARLIER_NAMES = Object.keys(EARLIER)

describe('a failure with neither steps nor a page', () => {
  const error = (name: string) => loadPayload(name).payload.subject.result.error
  const blind = listFixtures().filter(
    (name) => error(name)?.page === undefined && error(name)?.steps === undefined,
  )
  const asked = (name: string, promptVersion: string) => {
    const { system } = loadPrompt(promptVersion)
    const { promptVersion: _, ...rest } = triageOptions(loadPayload(name).payload, {
      system,
      promptVersion,
    }).options
    return rest
  }

  /** What lets the recorded answers of `triage.v2` stand for those of `triage.v5`. */
  it('is asked by triage.v5 what triage.v2 asks, to the character', () => {
    expect(blind).toHaveLength(37)
    for (const name of blind) expect(asked(name, 'triage.v5')).toEqual(asked(name, 'triage.v2'))
  })
})

describe('what the study asks', () => {
  const asked = study.questions()
  const of = (version: string) => asked.filter((question) => question.version === version)

  it('is every fixture of the development slice that has something new, and both sets of failures', () => {
    expect(shownFixtures()).toHaveLength(15)
    expect(shownFixtures()).toContain(FIRST)
    expect(shownFixtures().every((name) => inSlice(name, 'dev'))).toBe(true)
    expect(new Set(of('triage.v5').map(({ name }) => name))).toEqual(
      new Set([...shownFixtures(), ...EARLIER_NAMES, ...NEW_NAMES]),
    )
    for (const version of ['triage.v2', 'triage.v4'])
      expect(new Set(of(version).map(({ name }) => name))).toEqual(new Set(NEW_NAMES))
    expect(asked).toHaveLength((15 + 5 + 5 + 5 + 5) * 5)
    expect(new Set(asked.map(({ id }) => id)).size).toBe(asked.length)
  })

  it('sends the steps in one version, and the page in the same words in two', () => {
    for (const { options } of of('triage.v5')) {
      expect(options.prompt).toContain(STEPS_NOTE)
    }
    for (const { options } of of('triage.v4')) {
      expect(options.prompt).toContain(PAGE_NOTE)
      expect(options.prompt).not.toContain('testSteps')
    }
    for (const { options } of of('triage.v2'))
      expect(options.prompt).not.toMatch(/testSteps|pageSnapshot/)
  })

  it('sends no cause from the key', () => {
    for (const { options } of asked)
      for (const cause of Object.values(study.causes))
        expect(options.prompt).not.toContain(cause.slice(0, 30))
  })

  it('is asked of the model triage runs on, with a version that has answers first', () => {
    const run = study.paidRun(asked)
    expect(run.model).toBe(MODEL_CONFIG.models.triage)
    expect(run.parts.map(({ requests }) => requests.length)).toEqual([25, 25, 125])
    expect(run.parts[0]?.requests[0]?.request.promptVersion).toBe('triage.v2')
  })

  it('takes new failures from outside the dataset, each with its steps and its page', () => {
    for (const name of NEW_NAMES) {
      expect([...listFixtures(), ...EARLIER_NAMES]).not.toContain(name)
      const { payload } = loadPayload(name, join(study.home, 'failures'))
      expect(payload.subject.result.error?.steps).toBeTruthy()
      expect(payload.subject.result.error?.page).toBeTruthy()
      expect(payload.subject.signal.statusHistory).toBe('FFFFF')
    }
  })

  /** The first condition can only see harm: there is none left to gain. */
  it('can lose fourteen fixtures of the headline', () => {
    const counted = shownFixtures().filter((name) => !loadLabels(name).lowConfidenceGroundTruth)
    expect(counted).toHaveLength(14)
  })

  it('sorts every failure into one kind', () => {
    expect([FIRST, ...EARLIER_NAMES, ...NEW_NAMES]).toEqual(Object.keys(study.causes))
    expect(new Set([...WRONG_ELEMENT, ...TRAPS, ...GIVEN_BY_THE_PAGE])).toEqual(
      new Set([...EARLIER_NAMES, ...NEW_NAMES]),
    )
  })
})

describe('the sheet', () => {
  it('has the reasoning alone, under the cause to compare with', () => {
    const sheet = study.sheet([{ id: 'aaaa', name: FIRST, answer: { reasoning: 'A\nfilter.' } }])
    expect(sheet).toContain('> A filter.')
    expect(sheet).not.toContain('triage.v')
    expect(sheet.match(/\*\*Cause:\*\* \S/g)).toHaveLength(11)
  })
})

describe('the rule', () => {
  const [w1 = '', w2 = '', w3 = '', w4 = ''] = WRONG_ELEMENT
  const v2 = 'triage.v2'
  const v5 = 'triage.v5'
  const good: Findings = {
    lost: [],
    right: { [v2]: TRAPS, [v5]: TRAPS },
    named: { [v2]: [w1], [v5]: [FIRST, w1, w2, w3, ...GIVEN_BY_THE_PAGE] },
  }
  const met = (over: Partial<Findings>): boolean[] =>
    decide({ ...good, ...over }).map((condition) => condition.met)

  it('says yes when all five conditions hold, each at its edge', () => {
    expect(met({})).toEqual([true, true, true, true, true])
  })

  it.each<[string, Partial<Findings>, number]>([
    ['one fixture is lost', { lost: ['x'] }, 0],
    ['one trap is wrong', { right: { [v2]: [], [v5]: [w1, w2, ...TRAPS.slice(1)] } }, 1],
    ['fewer verdicts are right', { right: { [v2]: [w1, ...TRAPS], [v5]: TRAPS } }, 1],
    [
      'the first failure keeps its secret',
      { named: { ...good.named, [v5]: [w1, w2, w3, w4, ...GIVEN_BY_THE_PAGE] } },
      2,
    ],
    [
      'two wrong elements are named',
      { named: { [v2]: [], [v5]: [FIRST, w1, w2, ...GIVEN_BY_THE_PAGE] } },
      3,
    ],
    ['the steps add one', { named: { ...good.named, [v2]: [w1, w2] } }, 3],
    [
      'a cause the page gave is gone',
      { named: { ...good.named, [v5]: [FIRST, w1, w2, w3, ...GIVEN_BY_THE_PAGE.slice(1)] } },
      4,
    ],
  ])('says no when %s', (_name, over, failed) => {
    expect(met(over)).toEqual([0, 1, 2, 3, 4].map((i) => i !== failed))
  })
})

describe('the command', () => {
  const empty = () => mkdtempSync(join(tmpdir(), 'sentra-steps-'))

  it('finds nothing without the answers, and asks nobody for them', async () => {
    await expect(findings(empty())).rejects.toThrow(/cassette/i)
  })

  it('buys nothing without a ceiling', async () => {
    expect(await main(['--buy'], {}, empty())).toBe(2)
  })
})
