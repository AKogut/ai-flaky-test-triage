import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODEL_CONFIG } from '@sentra/agents'
import { CURRENT_PROMPT } from '@sentra/prompts'
import { WRONG_ELEMENT } from './cause-study.js'
import {
  decide,
  HYPOTHESES,
  main,
  readPatches,
  study,
  WRONG_SIDE,
  type Patches,
} from './fix-study.js'

/**
 * What the study asks and what its rule says of every kind of result were tested
 * before any answer was bought. The result came after.
 */

const ALL = Object.keys(WRONG_ELEMENT)

describe('what the study asks', () => {
  const asked = study.questions()

  it('is about every recorded hypothesis on the six failures, once', () => {
    for (const name of ALL) expect(HYPOTHESES[name]).toHaveLength(5)
    expect(asked).toHaveLength(30)
    expect(new Set(asked.map(({ options }) => options.prompt)).size).toBe(30)
  })

  it('is what the pipeline asks, of the model it asks', () => {
    expect(study.paidRun(asked).model).toBe(MODEL_CONFIG.models['fix-suggestion'])
    for (const { version, options } of asked) {
      expect(version).toBe(CURRENT_PROMPT['fix-suggestion'])
      expect(options.prompt).toContain('- classified as: app_code / ')
      expect(options.prompt).toContain('- hypothesis (another model')
      expect(options.prompt).not.toContain('testSteps')
    }
  })

  it('sends no cause from the key', () => {
    for (const { options } of asked)
      for (const cause of Object.values(study.causes))
        expect(options.prompt).not.toContain(cause.slice(0, 30))
  })
})

describe('the rule', () => {
  const [f1 = '', f2 = ''] = ALL
  const patches = (passes: number, fails: number): Patches =>
    Object.fromEntries([
      ...Array.from({ length: passes }, (_, i) => [`p${String(i)}`, 'passes'] as const),
      ...Array.from({ length: fails }, (_, i) => [`f${String(i)}`, 'fails'] as const),
      ['n', 'none'],
    ])
  /** Five right answers on every failure but those named here. */
  const met = (over: Readonly<Record<string, [right: number, wrong: number]>>, ran: Patches) =>
    decide({
      named: (name, mark) => (over[name] ?? [5, 0])[mark === WRONG_SIDE ? 1 : 0],
      patches: ran,
    }).map((condition) => condition.met)

  it('says yes when all three conditions hold, each at its edge', () => {
    expect(met({ [f1]: [2, 3], [f2]: [3, 0] }, patches(8, 2))).toEqual([true, true, true])
  })

  it('says no to one condition at a time', () => {
    expect(met({ [f1]: [2, 0], [f2]: [2, 0] }, patches(8, 2))).toEqual([false, true, true])
    expect(met({ [f1]: [3, 2], [f2]: [3, 2] }, patches(8, 2))).toEqual([true, false, true])
    expect(met({}, patches(7, 2))).toEqual([true, true, false])
  })
})

describe('the result', () => {
  const VERSION = 'fix-suggestion.v1'

  it('is that the test is always what changes, and that too few patches work', async () => {
    const named = await study.named()
    const conditions = decide({
      named: (failure, mark) => named(failure, VERSION, mark),
      patches: readPatches(),
    })
    expect(conditions.map(({ found, met }) => [found, met])).toEqual([
      ['on 6', true],
      ['0', true],
      ['21 of 30', false],
    ])
  })

  it('has patches that fail on two failures alone, whose control has a name the agent was not told', async () => {
    const patches = readPatches()
    const passing = await Promise.all(
      ALL.map(async (name) => {
        const answers = await study.recorded(name, VERSION)
        return [name, answers.filter(({ id }) => patches[id] === 'passes').length]
      }),
    )
    const [finish = '', finishedOnly = ''] = ALL.filter((name) => name.startsWith('finish'))
    expect(Object.fromEntries(passing)).toEqual({
      ...Object.fromEntries(ALL.map((name) => [name, 5])),
      [finish]: 1,
      [finishedOnly]: 0,
    })
    for (const { name, options } of study.questions())
      if (name === finish || name === finishedOnly)
        expect(options.prompt).not.toMatch(/\bCompleted?\b/)
  })

  it('counts each answer once', () => {
    expect(Object.keys(readPatches()).toSorted()).toEqual(
      study
        .questions()
        .map(({ id }) => id)
        .toSorted(),
    )
  })
})

describe('the command', () => {
  const empty = () => mkdtempSync(join(tmpdir(), 'sentra-fix-'))

  it('says nothing without the answers, and asks nobody for them', async () => {
    expect(await main([], {}, empty())).not.toBe(0)
  })

  it('buys nothing without a ceiling', async () => {
    expect(await main(['--buy'], {}, empty())).toBe(2)
  })
})
