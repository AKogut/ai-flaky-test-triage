import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalisePlaywrightReport, TestRunSchema, type TestRun } from '@sentra/contracts'
import { stepsFrom } from '../../contracts/reporters/playwright-trace.js'

const fixtures = 'tests/fixtures/reporters'
const { devDependencies } = JSON.parse(readFileSync('package.json', 'utf8')) as {
  devDependencies: Record<string, string>
}
const pinned = devDependencies['@playwright/test'] ?? ''

/** A real trace. Named by the pinned version, so a bump that changes the format cannot pass on it. */
const real = () => {
  const dir = join(fixtures, `playwright-${pinned}.trace`)
  const read = (name: string): string => readFileSync(join(dir, name), 'utf8')
  const contexts = readdirSync(dir).filter((name) => name !== 'test.trace')
  return { test: read('test.trace'), contexts: contexts.map(read) }
}

const lines = (...events: unknown[]): string =>
  events.map((event) => JSON.stringify(event)).join('\n')

const step = (callId: string, title: string, rest: object = {}) => ({
  type: 'before',
  callId,
  method: 'pw:api',
  title,
  ...rest,
})
const resolved = (callId: string, element: string) => ({
  type: 'log',
  callId,
  message: `  locator resolved to ${element}`,
})
const page = (callId: string, html: unknown, frameId = 'frame') => ({
  type: 'frame-snapshot',
  snapshot: { callId, frameId, html },
})
const target = { __playwright_target__: 'a' }

describe('the steps of a test, from a real trace', () => {
  it('say which element each one acted on, and where that is', () => {
    expect(stepsFrom(real())).toBe(
      [
        '1. Navigate /',
        '2. Expect "toBeHidden" getByTestId(\'loading-state\')',
        "3. Click getByRole('button', { name: 'Complete' }).first()",
        '   matched <button type="button" aria-pressed="false">Completed</button>',
        '   in group "Filter tasks"',
        "4. Expect \"toHaveText\" getByTestId('task-item').filter({ has: getByText('Write the incident postmortem', { exact: true }) }).getByTestId('task-status') (failed)",
      ].join('\n'),
    )
  })

  it('are in the result of the test the report attaches the trace to', () => {
    const raw = JSON.parse(readFileSync(join(fixtures, 'playwright-1.65.2.json'), 'utf8')) as {
      suites: unknown[]
    }
    const asked: string[] = []
    const withTrace = JSON.parse(
      JSON.stringify(raw)
        .replaceAll(
          '"attachments":[',
          '"attachments":[{"name":"trace","contentType":"application/zip","path":"/repo/test-results/a/trace.zip"},',
        )
        .replaceAll('},]', '}]'),
    ) as unknown
    const meta = { runId: '1', commitSha: 'abc1234', branch: 'main', repositoryRoot: '/repo' }
    const steps = (run: TestRun) => run.results.flatMap(({ error }) => error?.steps ?? [])
    const run = normalisePlaywrightReport(withTrace, {
      ...meta,
      readTrace: (path) => {
        asked.push(path)
        return { test: lines(step('1', 'Upload', { subtitle: '/repo/app/a.txt' })), contexts: [] }
      },
    })
    expect(new Set(asked)).toEqual(new Set(['/repo/test-results/a/trace.zip']))
    // Relative, like every other text of the error.
    expect(new Set(steps(run))).toEqual(new Set(['1. Upload app/a.txt']))
    expect(() => TestRunSchema.parse(run)).not.toThrow()

    expect(steps(normalisePlaywrightReport(withTrace, meta))).toEqual([])
    expect(steps(normalisePlaywrightReport(withTrace, { ...meta, readTrace: () => null }))).toEqual(
      [],
    )
  })
})

describe('which steps are listed', () => {
  it('leaves out what fixtures do and what comes after the failure', () => {
    const test = lines(
      { type: 'before', callId: 'before', method: 'hook', title: 'Before Hooks' },
      {
        type: 'before',
        callId: 'each',
        parentId: 'before',
        method: 'hook',
        title: 'beforeEach hook',
      },
      {
        type: 'before',
        callId: 'own',
        parentId: 'each',
        method: 'fixture',
        title: 'Fixture "page"',
      },
      step('launch', 'Launch browser', { parentId: 'own' }),
      step('open', 'Navigate', { parentId: 'each', subtitle: '/' }),
      { type: 'before', callId: 'group', method: 'test.step', title: 'finish the task' },
      step('click', 'Click', { parentId: 'group' }),
      { type: 'after', callId: 'click', error: { message: 'no' } },
      { type: 'before', callId: 'after', method: 'hook', title: 'After Hooks' },
      step('close', 'Close context', { parentId: 'after' }),
    )
    expect(stepsFrom({ test, contexts: [] })).toBe('1. Navigate /\n2. Click (failed)')
  })

  it('does not go round for ever in steps that are inside each other', () => {
    const test = lines(step('a', 'Click', { parentId: 'b' }), step('b', 'Hover', { parentId: 'a' }))
    expect(stepsFrom({ test, contexts: [] })).toBe('1. Click\n2. Hover')
  })

  it('drops whole steps from the middle of a long test, and says how many', () => {
    const many = Array.from({ length: 400 }, (_, i) => step(String(i), `Click ${String(i)}`))
    const steps = stepsFrom({ test: lines(...many), contexts: [] }) ?? ''
    expect(steps.length).toBeLessThanOrEqual(4_500 + '\n[999 steps left out]'.length)
    expect(steps.startsWith('1. Click 0\n2. Click 1\n')).toBe(true)
    expect(steps.endsWith('\n399. Click 398\n400. Click 399')).toBe(true)
    const listed = steps.split('\n')
    const gap = listed.findIndex((line) => line.startsWith('['))
    expect(listed[gap]).toBe(`[${String(400 - (listed.length - 1))} steps left out]`)
    expect(listed.filter((line) => !/^\d+\. Click \d+$/.test(line))).toHaveLength(1)
  })
})

describe('what a step does not say', () => {
  const said = (title: string, element?: string) =>
    stepsFrom({
      test: lines(step('1', title, { subtitle: "getByLabel('Password')" })),
      contexts: element === undefined ? [] : [lines(resolved('1', element))],
    })

  it.each(['Fill "hunter2"', 'Type "hunter2"', 'Fill "two\nlines"'])(
    'is what was typed: %j',
    (title) => {
      expect(said(title)).toBe(`1. ${title.slice(0, 4)} getByLabel('Password')`)
    },
  )

  it('is what a password field holds', () => {
    const element = '<input id="p" value="hunter2" type="password" name="password"/>'
    expect(said('Press "Enter"', element)).toBe(
      '1. Press "Enter" getByLabel(\'Password\')\n   matched <input type="password"/>',
    )
  })
})

describe('the element of a step', () => {
  const test = lines(step('1', 'Click', { subtitle: 'it' }))
  const steps = (...events: unknown[]) => stepsFrom({ test, contexts: [lines(...events)] })

  it('is given twice where it was replaced while the step waited', () => {
    const [a, b] = ['<p>old</p>', '<p>new</p>']
    expect(steps(resolved('1', a), resolved('1', a), resolved('1', b), resolved('1', b))).toBe(
      `1. Click it\n   matched ${a}\n   matched ${b}`,
    )
  })

  it('is not the count an assertion logs', () => {
    expect(steps(resolved('1', '3 elements'))).toBe('1. Click it')
  })

  const row = (title: string, button: object) => [
    'LI',
    {},
    ['P', {}, title],
    ['FORM', {}, ['BUTTON', button, 'Edit']],
  ]

  it('is said to be in its row and not in the form inside it, without the names of the buttons', () => {
    const list = ['UL', {}, row('Write', {}), row('Review', target)]
    expect(steps(page('1', ['HTML', {}, list]))).toBe('1. Click it\n   in listitem "Review"')
  })

  it('is in what the page itself calls a group, by its label', () => {
    const group = { role: 'group', 'aria-label': 'Filter' }
    expect(steps(page('1', ['DIV', group, ['BUTTON', target, 'All']]))).toBe(
      '1. Click it\n   in group "Filter"',
    )
  })

  it('is in nothing when nothing holds it', () => {
    expect(steps(page('1', ['DIV', {}, ['BUTTON', target, 'All']]))).toBe('1. Click it')
  })

  it('is found in a page that refers to an earlier one', () => {
    // Counted from the innermost: the text is 0, the paragraph 1, the row 2.
    const first = ['LI', {}, ['P', {}, 'Review']]
    const second = ['LI', {}, [[1, 1]], ['BUTTON', target, 'Edit']]
    expect(steps(page('0', first), page('0', ['P', {}], 'other'), page('1', second))).toBe(
      '1. Click it\n   in listitem "Review"',
    )
  })

  it('does not follow references that lead to themselves, or run out of control', () => {
    expect(steps(page('1', ['LI', {}, [[0, 1]], ['B', target]]))).toBe(
      '1. Click it\n   in listitem',
    )
    const doubled = Array.from({ length: 60 }, () => page('0', ['P', {}, [[1, 0]], [[1, 0]]]))
    const last = page('1', ['LI', {}, [[1, 0]], ['B', target]])
    expect(steps(page('0', ['P', {}]), ...doubled, last)).toBe('1. Click it\n   in listitem')
  })
})

describe('a trace that is not understood', () => {
  it.each([
    ['is empty', ''],
    ['is not JSON', 'PK'],
    ['has no steps', lines({ type: 'context-options', version: 99 })],
    ['has events of another shape', lines({ type: 'before', id: 1 }, 'x', null)],
  ])('gives nothing when it %s', (_name, test) => {
    expect(stepsFrom({ test, contexts: [] })).toBeUndefined()
  })

  it('gives nothing when a page in it is broken', () => {
    const test = lines(step('1', 'Click'))
    expect(stepsFrom({ test, contexts: [lines(page('1', ['LI', 'x']))] })).toBeUndefined()
  })
})
