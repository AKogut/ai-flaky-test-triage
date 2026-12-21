import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  contradictsVerdict,
  MODEL_CONFIG,
  STEPS_NOTE,
  rootCauseOptions,
  shouldInvestigate,
} from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import {
  APPLICATION,
  decide,
  main,
  NEITHER,
  payloadsIn,
  study,
  THIRD_FIVE,
  THRESHOLD,
  VERDICTS,
  WRONG_ELEMENT,
  WRONG_SIDE,
  type Findings,
} from './cause-study.js'
import { listFixtures, loadPayload } from './dataset.js'
import { askingTriage, FAILURES, markedStudy } from './marked-study.js'
import { NEW_FAILURES as FIRST_FIVE } from './page-note-study.js'
import { inSlice } from './slices.js'
import { NEW_FAILURES as SECOND_FIVE, study as stepsStudy } from './steps-study.js'

/**
 * What the study asks, what its sheet gives away and what its rule says of every kind
 * of result were tested before any answer was bought. The result came after.
 */

const V1 = 'root-cause.v1'
const V3 = 'root-cause.v3'
const OWN = join(study.home, FAILURES)
const ALL = [...Object.keys(WRONG_ELEMENT), ...Object.keys(APPLICATION), ...Object.keys(NEITHER)]
const errorOf = (name: string) => loadPayload(name, payloadsIn(name)).payload.subject.result.error

/** The answers of triage on the five failures run for this study, kept with its own. */
const triaged = markedStudy({
  slug: 'cause-study',
  issue: 438,
  model: 'claude-haiku-5-5',
  versions: ['triage.v2'] as const,
  asks: () => [],
  causes: {},
  ...askingTriage<'triage.v2'>(() => OWN),
  answersIn: (_name, _version, own) => own,
})
const RUN_FOR_THIS = [
  ...Object.keys(THIRD_FIVE),
  'reopen-takes-a-finished-task-up-again',
  'second-thoughts-keeps-the-old-title-after-second-thoughts',
]

describe('the failures', () => {
  /** Every one with steps that reaches the agent, and no other: none was left out for its answer. */
  it('are all those with steps that triage gives to the application', async () => {
    const withSteps = [
      ...listFixtures().filter((name) => inSlice(name, 'dev') && errorOf(name)?.steps),
      ...Object.keys(FIRST_FIVE),
      ...Object.keys(SECOND_FIVE),
    ]
    const verdicts: Record<string, unknown> = {}
    for (const name of [...withSteps, ...RUN_FOR_THIS]) {
      const answers = RUN_FOR_THIS.includes(name)
        ? await triaged.recorded(name, 'triage.v2')
        : await stepsStudy.recorded(name, 'triage.v2')
      const first = answers.find(
        ({ answer }) => answer !== null && shouldInvestigate(answer, THRESHOLD),
      )
      if (first !== undefined) verdicts[name] = first.answer
    }
    expect(VERDICTS).toEqual(verdicts)
    expect(ALL.toSorted()).toEqual(Object.keys(verdicts).toSorted())
  })

  it('are 23, each of one kind', () => {
    expect(ALL).toHaveLength(23)
    expect(new Set(ALL).size).toBe(23)
    expect(Object.keys(WRONG_ELEMENT)).toHaveLength(6)
    expect(Object.keys(APPLICATION)).toHaveLength(12)
    expect(Object.keys(NEITHER)).toHaveLength(5)
  })

  it('are new to the dataset where they were run for this, and failed every time', () => {
    for (const name of RUN_FOR_THIS) {
      const { payload } = loadPayload(name, OWN)
      expect(listFixtures()).not.toContain(name)
      expect(payload.subject.result.error?.steps).toBeTruthy()
      expect(payload.subject.signal.statusHistory).toBe('FFFFF')
    }
  })

  /** Else the pipeline would send a file with them, and the study would not. */
  it('name no file of the application in their stacks', () => {
    for (const name of ALL) expect(errorOf(name)?.stack ?? '').not.toMatch(/\bapp\//)
  })
})

describe('what the study asks', () => {
  const asked = study.questions()

  it('is every failure, five times under each version, of the model root cause runs on', () => {
    expect(asked).toHaveLength(23 * 2 * 5)
    expect(new Set(asked.map(({ id }) => id)).size).toBe(asked.length)
    expect(study.paidRun(asked).model).toBe(MODEL_CONFIG.models['root-cause'])
  })

  it('differs between the versions in the steps and their note, and in nothing else', () => {
    for (const name of ALL) {
      const [before, after] = [V1, V3].map((version) =>
        asked.find((one) => one.name === name && one.version === version && one.sample === 0),
      )
      expect(after?.options.system).toBe(before?.options.system)
      const [short, long] = [before?.options.prompt ?? '', after?.options.prompt ?? '']
      expect(short).not.toMatch(/testSteps|pageSnapshot/)
      expect(long).toContain(STEPS_NOTE)
      expect(long).not.toContain('pageSnapshot')
      const at = long.indexOf(STEPS_NOTE)
      const added = long.length - short.length
      expect(long.slice(0, at) + long.slice(at + added)).toBe(short)
    }
  })

  it('sends no cause from the key', () => {
    for (const { options } of asked)
      for (const cause of Object.values(study.causes))
        expect(options.prompt).not.toContain(cause.slice(0, 30))
  })
})

describe('a failure without steps', () => {
  it('is asked by root-cause.v3 what root-cause.v1 asks, to the character', () => {
    const blind = listFixtures().filter((name) => errorOf(name)?.steps === undefined)
    expect(blind.length).toBeGreaterThan(30)
    const [verdict] = Object.values(VERDICTS)
    if (verdict === undefined) throw new Error('no verdict')
    const ask = (name: string, promptVersion: string) => {
      const { promptVersion: _, ...rest } = rootCauseOptions(
        { ...loadPayload(name).payload, classification: verdict },
        { system: loadPrompt(promptVersion).system, promptVersion },
      ).options
      return rest
    }
    for (const name of blind) expect(ask(name, V3)).toEqual(ask(name, V1))
  })
})

describe('the sheet', () => {
  const [name = ''] = ALL
  const sheet = study.sheet([{ id: 'aaaa', name, said: 'It clicked\nanother button.' }])

  it('has the hypothesis alone, under the cause to compare with', () => {
    expect(sheet).toContain('> It clicked another button.')
    expect(sheet).not.toContain('root-cause.v')
    expect(sheet.match(/\*\*Cause:\*\* \S/g)).toHaveLength(23)
  })

  it('says what the three marks are', () => {
    for (const mark of ['1: it gives', '-1: it is not 1', '0: anything else'])
      expect(sheet).toContain(mark)
  })
})

describe('the rule', () => {
  type Marks = Readonly<Record<string, { yes: number; wrong: number }>>
  const [w1 = '', w2 = '', w3 = '', w4 = ''] = Object.keys(WRONG_ELEMENT)
  const others = [...Object.keys(APPLICATION), ...Object.keys(NEITHER)]
  const [a1 = '', a2 = ''] = Object.keys(APPLICATION)
  const [n1 = '', n2 = ''] = Object.keys(NEITHER)
  const every = (names: readonly string[], yes: number): Marks =>
    Object.fromEntries(names.map((one) => [one, { yes, wrong: 0 }]))
  const before: Marks = { ...every(others, 5), [w1]: { yes: 3, wrong: 2 } }
  const after: Marks = {
    ...before,
    ...every([w1, w2, w3, w4], 3),
    [a1]: { yes: 2, wrong: 2 },
    [n2]: { yes: 4, wrong: 0 },
  }
  const findings = (over: { before?: Marks; after?: Marks } = {}): Findings => {
    const marks = { [V1]: { ...before, ...over.before }, [V3]: { ...after, ...over.after } }
    return {
      named: (failure, version, mark = 1) =>
        marks[version][failure]?.[mark === WRONG_SIDE ? 'wrong' : 'yes'] ?? 0,
    }
  }
  const met = (over?: { before?: Marks; after?: Marks }): boolean[] =>
    decide(findings(over)).map((condition) => condition.met)

  it('says yes when all four conditions hold, each at its edge', () => {
    expect(met()).toEqual([true, true, true, true])
  })

  it.each<[string, { before?: Marks; after?: Marks }, number]>([
    ['three wrong elements are named', { after: every([w4], 2) }, 0],
    ['the steps add two', { before: every([w2], 3) }, 0],
    ['five answers name a cause no more', { after: every([n1], 4) }, 1],
    [
      'one failure is lost and others gain as much',
      {
        before: every([n1, n2], 3),
        after: { ...every([a1, n1, n2], 5), [a2]: { yes: 1, wrong: 0 } },
      },
      2,
    ],
    [
      'an application is cleared',
      { after: { [a1]: { yes: 5, wrong: 0 }, [a2]: { yes: 2, wrong: 3 } } },
      3,
    ],
  ])('says no when %s', (_name, over, failed) => {
    expect(met(over)).toEqual([0, 1, 2, 3].map((i) => i !== failed))
  })

  it('holds nothing against the steps that was there without them', () => {
    const cleared = { [a2]: { yes: 2, wrong: 3 } }
    const first = { [a1]: { yes: 5, wrong: 0 } }
    expect(met({ before: cleared, after: { ...cleared, ...first } })).toEqual([
      true,
      true,
      true,
      true,
    ])
  })
})

/** The numbers in "What the steps did for root cause" (docs/eval-methodology.md), from the answers and the marks. */
describe('the result', () => {
  it('meets every condition, so root-cause.v3 is in force', async () => {
    const found = decide({ named: await study.named() })
    expect(found.map(({ met }) => met)).toEqual([true, true, true, true])
    expect(found.map((condition) => condition.found)).toEqual([
      'on 6, and on 1 before',
      '54, and 50 before',
      'none',
      'none',
    ])
    expect(CURRENT_PROMPT['root-cause']).toBe(V3)
  })

  /** Named before and after, then blamed on a side the key clears, before and after. */
  const expected: Readonly<Record<string, readonly [number, number, number, number]>> = {
    rename: [0, 5, 2, 0],
    describe: [0, 5, 4, 0],
    'finish-': [0, 5, 5, 0],
    'finished-only': [0, 5, 3, 0],
    reword: [0, 5, 3, 0],
    'third-task': [4, 5, 0, 0],
    'added-task': [3, 5, 0, 0],
    'refused-title': [4, 5, 0, 0],
    'finished-work': [2, 4, 0, 0],
    'oversized-body': [0, 0, 0, 0],
    remove: [0, 0, 3, 5],
    'board-shows': [1, 0, 4, 3],
    'board-opens': [0, 0, 0, 0],
    'descriptive-title': [0, 0, 0, 0],
    'starting-tasks': [0, 0, 0, 0],
  }

  it('is these many answers of five, and five of five on the other eight', async () => {
    const named = await study.named()
    const row = (name: string) => [
      named(name, V1),
      named(name, V3),
      named(name, V1, WRONG_SIDE),
      named(name, V3, WRONG_SIDE),
    ]
    const others = ALL.filter((name) => !Object.keys(expected).some((one) => name.startsWith(one)))
    expect(others).toHaveLength(8)
    for (const name of others) expect(row(name)).toEqual([5, 5, 0, 0])
    for (const [start, counts] of Object.entries(expected)) {
      const [name = '', ...rest] = ALL.filter((one) => one.startsWith(start))
      expect(rest).toEqual([])
      expect([start, row(name)]).toEqual([start, counts])
    }
  })

  it('has an agent that is surer where a step went elsewhere, and as sure as it was of the application', async () => {
    const mean = async (names: object, version: typeof V1 | typeof V3) => {
      const answers = await Promise.all(Object.keys(names).map((n) => study.recorded(n, version)))
      const given = answers.flat().map(({ answer }) => answer?.confidence ?? 0)
      return Number((given.reduce((a, b) => a + b, 0) / given.length).toFixed(2))
    }
    expect([await mean(WRONG_ELEMENT, V1), await mean(WRONG_ELEMENT, V3)]).toEqual([0.33, 0.59])
    expect([await mean(APPLICATION, V1), await mean(APPLICATION, V3)]).toEqual([0.44, 0.47])
  })

  /** What the mark in the report's table (#445) can be trusted with. Counted after the study, so no condition. */
  it('has answers that say they contradict the verdict only where it is wrong', async () => {
    const saying = async (names: object) => {
      const answers = await Promise.all(Object.keys(names).map((name) => study.recorded(name, V3)))
      const given = answers.flat().map(({ answer }) => answer)
      return [given.filter((one) => one !== null && contradictsVerdict(one)).length, given.length]
    }
    expect(await saying(WRONG_ELEMENT)).toEqual([27, 30])
    expect(await saying(APPLICATION)).toEqual([0, 60])
    expect(await saying(NEITHER)).toEqual([0, 25])
  })

  it('is read from a sheet that says nothing about the versions', () => {
    const sheet = readFileSync(join(study.home, 'sheet.md'), 'utf8')
    expect(sheet.match(/^### [0-9a-f]{8}$/gm)).toHaveLength(230)
    expect(sheet).not.toMatch(/root-cause\.v\d/)
  })
})

describe('the command', () => {
  const empty = () => mkdtempSync(join(tmpdir(), 'sentra-cause-'))

  it('says nothing without the answers, and asks nobody for them', async () => {
    expect(await main([], {}, empty())).not.toBe(0)
  })

  it('buys nothing without a ceiling', async () => {
    expect(await main(['--buy'], {}, empty())).toBe(2)
  })
})
