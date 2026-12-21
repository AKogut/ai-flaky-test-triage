import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MODEL_CONFIG, PAGE_NOTE, STEPS_NOTE } from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { WRONG_ELEMENT } from './cause-study.js'
import {
  conditionsOf,
  CONTROL,
  decide,
  HYPOTHESES,
  main,
  NAME_SHOWN,
  NAME_UNKNOWN,
  study,
} from './fix-names-study.js'
import { readPatches, study as before, WRONG_SIDE, type Patches } from './fix-study.js'

/**
 * What the study asks and what its rule says of every kind of result were tested
 * before any answer was bought. The second version was written after the answers of
 * the first, and the rule was not touched.
 */

const ALL = Object.keys(WRONG_ELEMENT)
const VERSIONS = ['fix-suggestion.v3', 'fix-suggestion.v4'] as const
const asked = study.questions()
const on = (name: string) => asked.filter((question) => question.name === name)

describe('what the study asks', () => {
  it('is about the hypotheses of the study before it, and ten that blame the application', () => {
    expect(Object.keys(CONTROL)).toHaveLength(2)
    expect(asked).toHaveLength(80)
    for (const name of [...ALL, ...Object.keys(CONTROL)]) expect(HYPOTHESES[name]).toHaveLength(5)
    for (const { name, sample, options } of before.questions()) {
      const line = /^- hypothesis .*$/m.exec(options.prompt)?.[0] ?? 'none'
      const same = on(name).filter((question) => question.sample === sample)
      expect(same.map(({ version }) => version)).toEqual(VERSIONS)
      for (const question of same) expect(question.options.prompt).toContain(line)
    }
  })

  it('is asked of the model the pipeline asks, with the steps and their note', () => {
    expect(study.paidRun(asked).model).toBe(MODEL_CONFIG.models['fix-suggestion'])
    for (const { options } of asked) {
      expect(options.prompt).toContain('- classified as: app_code / ')
      expect(options.prompt).toContain(STEPS_NOTE)
      expect(options.prompt).toContain(PAGE_NOTE)
    }
  })

  it.each([
    ['rename-renames-a-task', 'in listitem "To do Draft the release notes'],
    ['describe-adds-a-description-to-a-task', 'Title Description'],
    ['reword-rewords-a-task', 'Title Description'],
    ['third-task-moves-the-third-task-up', 'Move up'],
    ['finished-only-narrows-the-board-to-finished-tasks', 'button "Completed"'],
  ])('has on %s the name that a patch needs', (name, shown) => {
    expect(NAME_SHOWN).toContain(name)
    for (const { options } of on(name)) expect(options.prompt).toContain(shown)
  })

  it('has it nowhere on the sixth', () => {
    expect(on(NAME_UNKNOWN)).toHaveLength(10)
    for (const { options } of on(NAME_UNKNOWN)) expect(options.prompt).not.toMatch(/\bComplete/)
  })

  it('sends no cause from the key, and no prompt has a name from it', () => {
    for (const version of VERSIONS)
      expect(loadPrompt(version).system).not.toMatch(/Complete|Finish|"Done"|Description/)
    for (const { options } of asked)
      for (const cause of Object.values(study.causes))
        expect(options.prompt).not.toContain(cause.slice(0, 30))
  })
})

describe('the rule', () => {
  const [f1 = '', f2 = '', f3 = ''] = NAME_SHOWN
  const [c1 = ''] = Object.keys(CONTROL)
  type Outcomes = Partial<Record<Patches[string], number>>

  /** Five right answers on every failure, with patches that work where the name is known. */
  const met = (
    marks: Readonly<Record<string, [right: number, wrong: number]>> = {},
    patches: Readonly<Record<string, Outcomes>> = {},
  ): boolean[] =>
    decide({
      named: (name, mark) => (marks[name] ?? [5, 0])[mark === WRONG_SIDE ? 1 : 0],
      patched: (name, outcome) =>
        (patches[name] ?? (name === NAME_UNKNOWN ? { none: 5 } : { passes: 5 }))[outcome] ?? 0,
    }).map((condition) => condition.met)

  it('says yes when every condition holds, each at its edge', () => {
    expect(met()).toEqual([true, true, true, true, true])
    expect(
      met(
        { [f1]: [2, 3], [f2]: [3, 0], [c1]: [3, 2] },
        { [f1]: { none: 5 }, [NAME_UNKNOWN]: { fails: 2, none: 3 } },
      ),
    ).toEqual([true, true, true, true, true])
  })

  it('says no to one condition at a time', () => {
    expect(met({ [f1]: [2, 0], [f2]: [2, 0] })).toEqual([false, true, true, true, true])
    expect(met({ [f1]: [3, 2], [f2]: [3, 2] })).toEqual([true, false, true, true, true])
    expect(met({}, { [NAME_UNKNOWN]: { fails: 3 } })).toEqual([true, true, false, true, true])
    expect(met({}, { [f1]: { none: 5 }, [f3]: { passes: 4, none: 1 } })).toEqual([
      true,
      true,
      true,
      false,
      true,
    ])
    expect(met({ [c1]: [2, 3] })).toEqual([true, true, true, true, false])
  })

  it('does not count a patch on the sixth failure among those that were possible', () => {
    const patches = { [f1]: { none: 5 }, [f2]: { passes: 4, none: 1 } }
    expect(met({}, { ...patches, [NAME_UNKNOWN]: { passes: 5 } })[3]).toBe(false)
  })
})

describe('the result', () => {
  const result = async (version: (typeof VERSIONS)[number]) =>
    (await conditionsOf(version)).map(({ found, met }) => [found, met])

  it('is that the first version left out patches it could have written', async () => {
    expect(await result('fix-suggestion.v3')).toEqual([
      ['on 6', true],
      ['0', true],
      ['0', true],
      ['14', false],
      ['10', true],
    ])
  })

  it('is that the second meets the rule, and it is in force', async () => {
    expect(await result('fix-suggestion.v4')).toEqual([
      ['on 6', true],
      ['0', true],
      ['0', true],
      ['25', true],
      ['10', true],
    ])
    expect(CURRENT_PROMPT['fix-suggestion']).toBe('fix-suggestion.v4')
  })

  it('has an outcome for every answer on a test at fault, and calls none a patch that has none', async () => {
    const patches = readPatches(study.home)
    const answers = (
      await Promise.all(ALL.flatMap((name) => VERSIONS.map((v) => study.recorded(name, v))))
    ).flat()
    expect(Object.keys(patches).toSorted()).toEqual(answers.map(({ id }) => id).toSorted())
    for (const { id, answer } of answers)
      expect(patches[id] === 'none').toBe(answer?.patch === undefined)
  })
})

describe('the command', () => {
  const empty = (): string => mkdtempSync(join(tmpdir(), 'fix-names-study-'))

  it('buys nothing without being told that it may', async () => {
    expect(await main(['--buy', '--max-usd=1'], { env: { SENTRA_REPLAY: '1' } }, empty())).toBe(1)
  })
})
