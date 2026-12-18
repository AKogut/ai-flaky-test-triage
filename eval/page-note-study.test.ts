import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  callModel,
  CassetteTransport,
  MODEL_CONFIG,
  PAGE_NOTE,
  triageOptions,
  withModel,
} from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { unreachable } from './classifier.js'
import { listFixtures, loadLabels, loadPayload } from './dataset.js'
import { quotesOf, readMarks, type Marks } from './marked-study.js'
import {
  decide,
  findings,
  FIRST,
  main,
  NEW_FAILURES,
  pageFixtures,
  study,
  TRAP,
  type Findings,
} from './page-note-study.js'
import { inSlice } from './slices.js'

/**
 * What the study asks, what its sheet gives away and what its rule says of every kind
 * of result were tested before any answer was bought. The result came after.
 */

const NEW_NAMES = Object.keys(NEW_FAILURES)

describe('a failure without a page', () => {
  const blind = listFixtures().filter(
    (name) => loadPayload(name).payload.subject.result.error?.page === undefined,
  )
  const asked = (name: string, promptVersion: string) => {
    const { system } = loadPrompt(promptVersion)
    const { promptVersion: _, ...rest } = triageOptions(loadPayload(name).payload, {
      system,
      promptVersion,
    }).options
    return rest
  }

  /** What lets the recorded answers of `triage.v2` stand for those of `triage.v4`. */
  it('is asked by triage.v4 what triage.v2 asks, to the character', () => {
    expect(blind).toHaveLength(39)
    for (const name of blind) expect(asked(name, 'triage.v4')).toEqual(asked(name, 'triage.v2'))
  })
})

describe('what the study asks', () => {
  const asked = study.questions()
  const of = (version: string) => asked.filter((question) => question.version === version)

  it('is every fixture of the development slice that has a page, and the five new failures', () => {
    expect(pageFixtures()).toHaveLength(13)
    expect(pageFixtures()).toContain(FIRST)
    expect(pageFixtures().every((name) => inSlice(name, 'dev'))).toBe(true)
    expect(new Set(of('triage.v4').map(({ name }) => name))).toEqual(
      new Set([...pageFixtures(), ...NEW_NAMES]),
    )
    expect(new Set(of('triage.v2').map(({ name }) => name))).toEqual(new Set(NEW_NAMES))
    expect(asked).toHaveLength((13 + 5 + 5) * 5)
    expect(new Set(asked.map(({ id }) => id)).size).toBe(asked.length)
  })

  it('sends the page and its explanation in one version only', () => {
    for (const { options } of of('triage.v4')) expect(options.prompt).toContain(PAGE_NOTE)
    for (const { options } of of('triage.v2')) expect(options.prompt).not.toContain('pageSnapshot')
  })

  it('sends no cause from the key', () => {
    for (const { options } of asked)
      for (const { cause } of Object.values(NEW_FAILURES))
        expect(options.prompt).not.toContain(cause.slice(0, 30))
  })

  it('is asked of the model triage runs on, with the version that has answers first', () => {
    const run = study.paidRun(asked)
    expect(run.model).toBe(MODEL_CONFIG.models.triage)
    expect(run.parts.map(({ requests }) => requests.length)).toEqual([25, 90])
    expect(run.parts[0]?.requests[0]?.request.promptVersion).toBe('triage.v2')
  })

  it('takes new failures from outside the dataset, each with a page', () => {
    for (const name of NEW_NAMES) {
      expect(listFixtures()).not.toContain(name)
      const { payload } = loadPayload(name, join(study.home, 'failures'))
      expect(payload.subject.result.error?.page).toBeTruthy()
      expect(payload.subject.signal.statusHistory).toBe('FFFFF')
    }
  })

  /** The first condition can only see harm: with all twelve right, there is none left to gain. */
  it('can lose twelve fixtures of the headline', () => {
    const counted = pageFixtures().filter((name) => !loadLabels(name).lowConfidenceGroundTruth)
    expect(counted).toHaveLength(12)
  })
})

describe('a quote of the page', () => {
  const prompt =
    'the click on "Complete"\n[BEGIN UNTRUSTED DATA: pageSnapshot]\n- button "Completed" [pressed]\n- text: To do\n[END UNTRUSTED DATA: pageSnapshot]\nTo do'

  it('is in the page, however it is wrapped, and in no other part of the request', () => {
    expect(
      quotesOf('pageSnapshot', prompt, ['button "Completed"\n  [pressed]', 'To do', 'Done']),
    ).toEqual(['button "Completed" [pressed]'])
  })
})

describe('the rule', () => {
  const [a = '', b = '', c = '', d = ''] = NEW_NAMES
  const good: Findings = {
    lost: [],
    right: { 'triage.v2': [TRAP], 'triage.v4': [TRAP] },
    named: { 'triage.v2': [a, b], 'triage.v4': [FIRST, a, b, c, d] },
    read: ['1', '2', '3', '4'],
  }
  const met = (over: Partial<Findings>): boolean[] =>
    decide({ ...good, ...over }).map((condition) => condition.met)

  it('says yes when all five conditions hold, each at its edge', () => {
    expect(met({})).toEqual([true, true, true, true, true])
  })

  it.each<[string, Partial<Findings>, number]>([
    ['one fixture is lost', { lost: ['x'] }, 0],
    ['the trap is wrong', { right: { 'triage.v2': [], 'triage.v4': [a, b] } }, 1],
    ['fewer verdicts are right', { right: { 'triage.v2': [TRAP, a], 'triage.v4': [TRAP] } }, 1],
    ['the first failure keeps its secret', { named: { ...good.named, 'triage.v4': NEW_NAMES } }, 2],
    [
      'three new causes are named',
      { named: { 'triage.v2': [], 'triage.v4': [FIRST, a, b, c] } },
      3,
    ],
    [
      'the page adds one new cause',
      { named: { 'triage.v2': [a, b, c], 'triage.v4': [FIRST, a, b, c, d] } },
      3,
    ],
    ['three pages are quoted', { read: ['1', '2', '3'] }, 4],
  ])('says no when %s', (_name, over, failed) => {
    expect(met(over)).toEqual([0, 1, 2, 3, 4].map((i) => i !== failed))
  })
})

/** The numbers in "What the note did" (docs/eval-methodology.md), from the answers and the marks. */
describe('the result', () => {
  const FULL = (name: string): string => NEW_NAMES.find((one) => one.startsWith(name)) ?? name

  it('meets every condition but the third, so triage.v2 stays in force', async () => {
    const found = await findings()
    expect(found).toEqual({
      lost: [],
      right: {
        'triage.v2': [FULL('rename'), TRAP],
        'triage.v4': [FULL('rename'), TRAP],
      },
      named: {
        'triage.v2': [],
        'triage.v4': ['remove', 'finished-work', 'descriptive-title', 'starting-tasks'].map(FULL),
      },
      read: expect.arrayContaining([FIRST]) as unknown,
    })
    expect(found.read).toHaveLength(6)
    expect(decide(found).map(({ met }) => met)).toEqual([true, true, false, true, true])
    expect(CURRENT_PROMPT.triage).toBe('triage.v2')
  })

  it('names the cause in these many answers of five, and in none without the page', () => {
    const marks = JSON.parse(readFileSync(join(study.home, 'marks.json'), 'utf8')) as Marks
    const shown = study.questions().filter(({ version }) => version === 'triage.v4')
    const named = (name: string): number =>
      shown.filter((question) => question.name === FULL(name) && marks[question.id] === 1).length
    const count = {
      'descriptive-title': 5,
      'starting-tasks': 5,
      remove: 5,
      'finished-work': 4,
      [FIRST]: 2,
      rename: 1,
    }
    for (const [name, answers] of Object.entries(count))
      expect([name, named(name)]).toEqual([name, answers])
    expect(Object.keys(marks)).toHaveLength(60)
    expect(Object.values(marks).filter((mark) => mark === 1)).toHaveLength(22)
  })

  it('moves the verdict on the unreachable server, and not the one on the confirmation', async () => {
    const transport = new CassetteTransport(unreachable(), {
      mode: 'replay',
      dir: join(study.home, 'answers'),
    })
    const config = withModel('claude-haiku-5-5')
    const owners = (name: string, version: string) =>
      Promise.all(
        study
          .questions()
          .filter((question) => question.name === FULL(name) && question.version === version)
          .map(
            async ({ options }) => (await callModel(options, { transport, config })).value.owner,
          ),
      )
    const five = (owner: string) => Array.from({ length: 5 }, () => owner)
    expect(await owners('starting-tasks', 'triage.v2')).toEqual(five('app_code'))
    expect(await owners('starting-tasks', 'triage.v4')).toEqual(five('environment'))
    expect(await owners('remove', 'triage.v2')).toEqual(five('app_code'))
    expect(await owners('remove', 'triage.v4')).toEqual(five('app_code'))
  })

  it('is read from a sheet that says nothing about the versions', () => {
    const sheet = readFileSync(join(study.home, 'sheet.md'), 'utf8')
    expect(sheet.match(/^### [0-9a-f]{8}$/gm)).toHaveLength(60)
    expect(sheet).not.toMatch(/triage\.v\d/)
  })
})

describe('the sheet', () => {
  const sheet = study.sheet([
    { id: 'bbbb', name: FIRST, answer: { reasoning: 'The click\nchose a filter.' } },
    { id: 'aaaa', name: FIRST, answer: null },
  ])

  it('has the reasoning alone, in the order of the ids', () => {
    expect(sheet).toContain('> The click chose a filter.')
    expect(sheet.indexOf('### aaaa')).toBeLessThan(sheet.indexOf('### bbbb'))
    expect(sheet).not.toContain('triage.v')
  })

  it('gives the cause to compare with, for every failure', () => {
    expect(sheet.match(/\*\*Cause:\*\*/g)).toHaveLength(6)
  })
})

describe('the command', () => {
  let dir: string
  let out: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sentra-page-note-'))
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

  it.each([
    ['a replay', { SENTRA_REPLAY: '1' }],
    ['a run that records nothing', { SENTRA_LIVE: '1' }],
  ])('buys nothing in %s', async (_name, env) => {
    const connect = vi.fn()
    expect(await main(['--buy', '--max-usd=1'], { env, connect }, dir)).toBe(1)
    expect(connect).not.toHaveBeenCalled()
    expect(out).toContain('Nothing was sent or spent')
  })

  it('takes no purchase without a ceiling', async () => {
    expect(await main(['--buy'], {}, dir)).toBe(2)
    expect(out).toContain('--max-usd')
  })

  it('finds nothing without the answers, and asks nobody for them', async () => {
    await expect(findings(dir)).rejects.toThrow(/cassette/i)
  })

  it('decides nothing until every answer has a mark', () => {
    writeFileSync(join(dir, 'marks.json'), '{"a": 1, "b": null, "c": 2}')
    expect(() => readMarks(['a', 'b', 'c'], dir)).toThrow('2 answer(s)')
    expect(readMarks(['a'], dir)).toEqual({ a: 1 })
  })
})
