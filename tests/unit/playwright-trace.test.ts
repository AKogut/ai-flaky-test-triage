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
/** What the browser is asked to do for a step, and the end of it. */
const call = (callId: string, method = 'click', params: object = { selector: 'it' }) => ({
  type: 'before',
  callId,
  class: 'Frame',
  method,
  params,
})
const done = (callId: string) => ({ type: 'after', callId })
const page = (callId: string, phase: string, html: unknown, frameId = 'frame') => ({
  type: 'frame-snapshot',
  snapshot: { callId, phase, frameId, html },
})
const target = { __playwright_target__: '' }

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

  it('leaves out the attempts of an assertion that polls, and keeps what a retried block asserts', () => {
    const expects = (callId: string, title: string, rest: object = {}) =>
      step(callId, title, { method: 'expect', ...rest })
    const test = lines(
      expects('poll', 'Expect "poll toBe"'),
      expects('1', 'Expect "toBe"', { parentId: 'poll' }),
      { type: 'after', callId: '1', error: { message: 'no' } },
      expects('2', 'Expect "toBe"', { parentId: 'poll' }),
      expects('block', 'Expect "toPass"'),
      expects('3', 'Expect "toBeVisible"', { parentId: 'block', subtitle: 'it' }),
      step('4', 'Click', { parentId: 'block', subtitle: 'it' }),
    )
    expect(stepsFrom({ test, contexts: [] })).toBe(
      '1. Expect "poll toBe"\n2. Expect "toPass"\n3. Expect "toBeVisible" it\n4. Click it',
    )
  })

  it('is not slowed by steps nested without end', () => {
    const nested = Array.from({ length: 50_000 }, (_, i) =>
      step(String(i), 'Click', { parentId: String(i - 1) }),
    )
    expect(stepsFrom({ test: lines(...nested), contexts: [] })).toContain('50000. Click')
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

  it.each([
    ['Fill "hunter2"', 'Fill'],
    ['Type "hunter2"', 'Type'],
    ['Insert "hunter2"', 'Insert'],
    ['Fill "two\nlines"', 'Fill'],
    ['Press "4"', 'Press'],
    ['Press "ї"', 'Press'],
    ['Key down "4"', 'Key down'],
    ['Press "Enter"', 'Press "Enter"'],
  ])('is what was typed: %j', (title, left) => {
    expect(said(title)).toBe(`1. ${left} getByLabel('Password')`)
  })

  it.each([
    [
      '<input id="p" value="hunter2" type="password"/>',
      '<input id="p" value="…" type="password"/>',
    ],
    ['<input id="p" type="text" value="a "b" c"/>', '<input id="p" type="text" value="…"/>'],
    [
      '<x-field id="p" value="hunter2" type="password">',
      '<x-field id="p" value="…" type="password">',
    ],
    // Cut by Playwright, so the value has no end.
    ['<input id="p" value="hunter2 and mo', '<input id="p" value="…"'],
    ['<textarea id="n">hunter2</textarea>', '<textarea id="n">…</textarea>'],
    ['<p contenteditable="true">hunter2</p>', '<p contenteditable="true">…</p>'],
  ])('is the same text where the page has it: %s', (element, left) => {
    expect(said('Click', element)).toBe(`1. Click getByLabel('Password')\n   matched ${left}`)
  })

  it('is not that a field is empty, which can be the failure', () => {
    for (const element of ['<input value="" id="t"/>', '<textarea id="n"></textarea>']) {
      expect(said('Click', element)).toContain(element)
    }
  })

  it('is the query of an address, where a reset link has its token', () => {
    const test = lines(
      step('1', 'Navigate', { subtitle: '/reset?token=hunter2&step=2#at=hunter2' }),
      step('2', 'POST', { subtitle: '/login?token=hunter2' }),
      step('3', 'Click', { subtitle: 'locator(\'a[href="?page=2"]\')' }),
    )
    expect(stepsFrom({ test, contexts: [] })).toBe(
      [
        '1. Navigate /reset?token=…&step=…#at=…',
        '2. POST /login?token=…',
        '3. Click locator(\'a[href="?page=2"]\')',
      ].join('\n'),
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

  it('is the one a wait found, which is logged with how it was found', () => {
    expect(steps(resolved('1', 'visible <p>a</p>'))).toBe('1. Click it\n   matched <p>a</p>')
  })

  it('has no half of an emoji where its text was cut', () => {
    const element = `<p>${'a'.repeat(295)}🙂🙂</p>`
    expect(steps(resolved('1', element))?.endsWith('a…')).toBe(true)
    expect(steps(resolved('1', '<p>\ud83d'))).toBe('1. Click it\n   matched <p>')
  })
})

describe('what holds the element of a step', () => {
  const test = lines(step('1', 'Click', { subtitle: 'it' }))
  const within = (...events: unknown[]) =>
    stepsFrom({ test, contexts: [lines(...events)] })?.replace(/^1\. Click it(?:\n {3}in )?/, '')
  const clean = ['HTML', {}]
  /** One call from start to end, with what the page was at the moment of the action. */
  const acted = (html: unknown) => [
    call('1'),
    page('1', 'before', clean),
    page('1', 'action', html),
    done('1'),
  ]
  const row = (title: string, button: object = {}) => [
    'LI',
    {},
    ['P', {}, title],
    ['FORM', {}, ['BUTTON', button, 'Edit']],
  ]
  const list = (...rows: unknown[]) => ['HTML', {}, ['UL', {}, ...rows]]

  it('is its row and not the form inside it, without the names of the buttons', () => {
    expect(within(...acted(list(row('Write'), row('Review', target))))).toBe('listitem "Review"')
  })

  it('is what the page itself calls a group, by its label', () => {
    const group = { role: 'group', 'aria-label': 'Filter' }
    expect(within(...acted(['DIV', group, ['BUTTON', target, 'All']]))).toBe('group "Filter"')
  })

  it('is nothing when nothing does', () => {
    expect(within(...acted(['DIV', {}, ['BUTTON', target, 'All']]))).toBe('')
  })

  it('does not say what was typed into it', () => {
    const typed = [
      ['TEXTAREA', {}, 'hunter2'],
      ['DIV', { contenteditable: 'true' }, 'hunter2'],
    ]
    expect(within(...acted(['LI', {}, ['P', target, 'Review'], ...typed]))).toBe(
      'listitem "Review"',
    )
  })

  it('is the one the action had in the end, where it had to try again', () => {
    const tries = [list(row('Write', target)), list(row('Review', target))]
    const events = [call('1'), page('1', 'before', clean)]
    expect(within(...events, ...tries.map((html) => page('1', 'action', html)))).toBe(
      'listitem "Review"',
    )
    // And not the first one again, when nothing holds the last.
    const bare = ['P', target, 'Review']
    expect(within(...events, ...[tries[0], bare].map((html) => page('1', 'action', html)))).toBe('')
  })

  it('is what it was at the action, and not what the action made of it', () => {
    const after = page('1', 'after', list(row('Deleted', target)))
    expect(within(...acted(list(row('Review', target))), after)).toBe('listitem "Review"')
  })

  it('is said of an assertion, which has only the page after it', () => {
    const events = [call('1', 'expect'), page('1', 'before', clean), done('1')]
    expect(within(...events, page('1', 'after', list(row('Review', target))))).toBe(
      'listitem "Review"',
    )
  })

  it('is said of several elements only where one thing holds them all', () => {
    expect(within(...acted(list(row('Write', target), row('Review', target))))).toBe('')
    expect(within(...acted(list(['LI', {}, ['P', target, 'a'], ['P', target, 'b']])))).toBe(
      'listitem "a b"',
    )
    expect(within(...acted(['DIV', {}, ['P', target, 'a'], row('Review', target)]))).toBe('')
  })

  describe('is not taken from the mark of another step', () => {
    const marked = list(row('Write', target))

    it('that came before, where this one did not clear it', () => {
      expect(within(call('1'), page('1', 'after', marked))).toBe('')
    })

    it.each([
      ['a click of the mouse, which looks for nothing', 'mouseClick', { x: 1, y: 1 }],
      ['a wait, which marks nothing', 'waitForSelector', { selector: 'it' }],
      ['a script', 'evaluateExpression', {}],
    ])('when this one is %s', (_name, method, params) => {
      expect(
        within(call('1', method, params), page('1', 'before', clean), page('1', 'after', marked)),
      ).toBe('')
    })

    it.each([
      ['started first', [call('2'), call('1')]],
      ['started second', [call('1'), call('2')]],
      ['started third', [call('1'), call('3'), call('2')]],
      ['ended before another one started', [call('2'), call('1'), done('2'), call('3')]],
    ])('that ran beside it and %s', (_name, started) => {
      expect(within(...started, page('1', 'before', clean), page('1', 'action', marked))).toBe('')
    })

    it('and is said where the other one had ended', () => {
      expect(within(call('2'), done('2'), ...acted(marked))).toBe('listitem "Write"')
    })
  })

  describe('in a page that refers to an earlier one', () => {
    it('is found there, each frame for itself', () => {
      // Counted from the innermost: the text is 0, the paragraph 1, the row 2.
      const first = ['LI', {}, ['P', {}, 'Review']]
      const second = ['LI', {}, [[1, 1]], ['BUTTON', target, 'Edit']]
      expect(
        within(
          call('1'),
          page('1', 'before', first),
          page('1', 'before', ['P', {}, 'other'], 'other'),
          page('1', 'action', second),
        ),
      ).toBe('listitem "Review"')
    })

    it('does not go round, and does not read without end', () => {
      expect(within(...acted(['LI', {}, [[0, 1]], ['B', target]]))).toBe('listitem')
      const doubled = ['P', {}, [[1, 0]], [[1, 0]]]
      const before = Array.from({ length: 60 }, () => page('1', 'before', doubled))
      const last = page('1', 'action', ['LI', {}, [[1, 0]], ['B', target]])
      expect(within(call('1'), page('1', 'before', ['P', {}]), ...before, last)).toBe('listitem')
    })

    it('is read up to one limit for all the contexts of a trace', () => {
      const doubled = ['P', {}, [[1, 0]], [[1, 0]]]
      const endless = (callId: string) =>
        lines(
          call(callId),
          ...Array.from({ length: 60 }, () => page(callId, 'before', doubled)),
          page(callId, 'action', ['LI', {}, [[1, 0]], ['B', target]]),
        )
      const contexts = Array.from({ length: 300 }, (_, i) => endless(String(i + 2)))
      const last = lines(...acted(['LI', {}, ['P', target, 'Review']]))
      expect(stepsFrom({ test, contexts: [...contexts, last] })).toBe('1. Click it\n   in listitem')
    })

    it('has no more of one text than can be shown', () => {
      const words = Array.from({ length: 100_000 }, () => '')
      const long = ['LI', {}, 'x', 'a'.repeat(1_000_000), ...words, ['B', target]]
      expect(within(...acted(long))).toBe(`listitem "x ${'a'.repeat(117)}…"`)
    })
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
    expect(stepsFrom({ test, contexts: [lines(page('1', 'after', ['LI', 'x']))] })).toBeUndefined()
  })
})
