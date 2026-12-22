import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { TestRunSchema, type TestRun } from '../test-run.js'
import { normalisePlaywrightReport } from './playwright.js'
import { checkoutOf, homeOf, relativiser, type InCheckout } from './suite-home.js'
import { normaliseVitestReport } from './vitest.js'

/**
 * Reports of a project that is not this one.
 *
 * This repository sets `testDir: '.'` and has one browser project, so nothing here
 * showed what the usual settings do: a spec without its directory, and two results
 * under one id. The fixtures are real output of such a project (#453).
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(join(root, 'tests/fixtures/reporters', name), 'utf8'))

const has =
  (...files: string[]): InCheckout =>
  (path) =>
    files.includes(path)

describe('where a suite ran', () => {
  const inTests = has('tests/cart.spec.ts')

  it('is plain on the machine that ran it', () => {
    expect(homeOf('/work/shop/tests', [], '/work/shop')).toEqual({
      root: '/work/shop',
      directory: 'tests',
    })
    expect(homeOf('/work/shop/', [], '/work/shop')).toEqual({ root: '/work/shop', directory: '' })
  })

  it('is found on another machine by a file that is here', () => {
    expect(homeOf('/__w/shop/shop/tests', ['cart.spec.ts'], '/work/shop', inTests)).toEqual({
      root: '/__w/shop/shop',
      directory: 'tests',
    })
    expect(homeOf('D:\\a\\shop\\tests', ['cart.spec.ts'], '/work/shop', inTests)).toEqual({
      root: 'D:/a/shop',
      directory: 'tests',
    })
  })

  it('is the root when the files are named from there', () => {
    expect(homeOf('/__w/shop/shop', ['tests/cart.spec.ts'], '/work/shop', inTests)).toEqual({
      root: '/__w/shop/shop',
      directory: '',
    })
  })

  /** `shop/shop-extra` starts with `shop/shop`, and is another directory. */
  it('is not a directory that only starts the same', () => {
    expect(homeOf('/work/shop-extra/tests', ['cart.spec.ts'], '/work/shop')).toBeNull()
  })

  it('takes the longest directory that fits, not a file of the same name above it', () => {
    const both = has('a.spec.ts', 'web/tests/a.spec.ts')
    expect(homeOf('/ci/web/tests', ['a.spec.ts'], '/work', both)?.directory).toBe('web/tests')
  })

  it('is unknown when no file is here, and when the path is longer than any path', () => {
    expect(homeOf('/ci/tests', ['a.spec.ts'], '/work', has())).toBeNull()
    expect(homeOf('/a'.repeat(50_000), ['a.spec.ts'], '/work', () => true)).toBeNull()
  })

  /** A job that checked out with `path: shop`, read by one that did not. */
  it('is looked for further down, when no file is where the path says', () => {
    const found = homeOf('/work/shop/shop/tests', ['cart.spec.ts'], '/work/shop', inTests)
    expect(found).toEqual({ root: '/work/shop/shop', directory: 'tests' })
    const gone = homeOf('/work/shop/dist/tests', ['gone.spec.ts'], '/work/shop', inTests)
    expect(gone).toEqual({ root: '/work/shop', directory: 'dist/tests' })
  })

  it('is asked about a few files, however many a report names', () => {
    const asked = new Set<string>()
    const files = Array.from({ length: 5_000 }, (_, i) => `${String(i)}.spec.ts`)
    homeOf('/tests', files, '/work', (path) => asked.add(path).size < 0)
    expect(asked.size).toBeLessThan(50)
  })
})

describe('the checkout of files that are named in full', () => {
  /** The copy is not in the checkout that reads the report, and it came first. */
  it('is not moved by a copy of a test that was built beside it', () => {
    const names = ['/work/shop/dist/src/a.test.js', '/work/shop/src/a.test.js']
    expect(checkoutOf(names, '/work/shop', has('src/a.test.js'))).toBe('/work/shop')
  })

  it('is found by the first file that is here, and is this one when none is', () => {
    const names = ['/__w/shop/shop/gone.test.ts', '/__w/shop/shop/src/a.test.js']
    expect(checkoutOf(names, '/work/shop', has('src/a.test.js'))).toBe('/__w/shop/shop')
    expect(checkoutOf(names, '/work/shop', has())).toBe('/work/shop')
  })
})

describe('the checkout in free text', () => {
  it('goes for both machines, the longer path first', () => {
    const relative = relativiser(['/work', '/work/shop', ''])
    expect(relative('at /work/shop/a.ts:1 and file:///work/b.ts:2')).toBe('at a.ts:1 and b.ts:2')
  })

  /** A container has its checkout in `/app`, and a Next.js application its pages in `src/app`. */
  it.each([
    ['at total (/app/src/app/cart/total.ts:1:85)', 'at total (src/app/cart/total.ts:1:85)'],
    ['at src/app/cart/total.ts:1', 'at src/app/cart/total.ts:1'],
    ['goto http://localhost:3000/app/cart', 'goto http://localhost:3000/app/cart'],
    ['at file:///app/a.ts:1, https://app/b', 'at a.ts:1, https://app/b'],
    ['\u001B[90m/app/a.ts:1', '\u001B[90ma.ts:1'],
    ['\u001B[38;2;255;255;255m/app/a.ts:1', '\u001B[38;2;255;255;255ma.ts:1'],
    ['/app/a.ts and "/app/b.ts" in /my-app/c.ts', 'a.ts and "b.ts" in /my-app/c.ts'],
    ["from '@/app/cart'", "from '@/app/cart'"],
    ["waitForURL('**/app/cart')", "waitForURL('**/app/cart')"],
    ['`${baseURL}/app/cart`', '`${baseURL}/app/cart`'],
    ['total@file:///app/a.ts:1', 'total@a.ts:1'],
  ])('goes only where a path starts: %j', (text, expected) => {
    expect(relativiser(['/app'])(text)).toBe(expected)
  })

  it.each(['D:\\a\\shop', 'D:/a/shop'])('goes with either slash of Windows, from %s', (root) => {
    const text = String.raw`at (D:\a\shop\src\cart.ts:1:8) D:/a/shop/b.ts file:///D:/a/shop/c.ts d:\a\shop\e.ts D:\a\shops\d.ts`
    expect(relativiser([root])(text)).toBe(
      String.raw`at (src/cart.ts:1:8) b.ts c.ts e.ts D:\a\shops\d.ts`,
    )
  })

  it('takes a root for what it says and not for an expression, and a long text in its stride', () => {
    expect(relativiser(['/a.b(c)'])('/a.b(c)/x /aXb(c)/x')).toBe('x /aXb(c)/x')
    const text = `${'/app'.repeat(50_000)} ${'\u001B[0'.repeat(50_000)}`
    const start = performance.now()
    relativiser(['/app', 'D:/app'])(text)
    expect(performance.now() - start).toBeLessThan(1_000)
  })
})

const meta = { runId: 'run-1', commitSha: 'abc1234', branch: 'main', repositoryRoot: '/work/shop' }
const ids = ({ results }: TestRun): string[] => results.map(({ testId }) => testId)

describe('Playwright with specs in a directory and two browser projects', () => {
  const report = fixture('playwright-1.65.2.two-projects.json')
  const inCheckout = has('tests/cart.spec.ts')

  it.each([
    ['on this machine', { ...meta, repositoryRoot: '/repo' }],
    ['on another one', { ...meta, inCheckout }],
  ])('gives each project its own id, under the path of the repository, %s', (_name, given) => {
    const run = normalisePlaywrightReport(report, given)
    expect(() => TestRunSchema.parse(run)).not.toThrow()
    expect(run.results.map(({ status }) => status)).toEqual(['passed', 'failed'])
    expect(ids(run)).toEqual([
      'tests/cart.spec.ts›[desktop] › cart › shows how many items there are',
      'tests/cart.spec.ts›[mobile] › cart › shows how many items there are',
    ])
    expect(JSON.stringify(run)).not.toContain('/repo/')
  })

  /** The history of this repository, its dataset and its recorded answers rest on these. */
  it('leaves the ids of a single project as they were', () => {
    const run = normalisePlaywrightReport(fixture('playwright-1.65.2.json'), meta)
    expect(ids(run)[0]).toMatch(/^sample\.spec\.ts›[^[]/)
  })

  it('reads a report that says nothing of its configuration', () => {
    const { config: _, ...bare } = report as { config: unknown }
    const run = normalisePlaywrightReport(bare, { ...meta, inCheckout })
    expect(run.results.map(({ file }) => file)).toEqual(['cart.spec.ts', 'cart.spec.ts'])
  })
})

describe('Playwright with a project that has no name and a directory of its own', () => {
  const run = normalisePlaywrightReport(fixture('playwright-1.65.2.endings.json'), {
    ...meta,
    inCheckout: has('e2e/shop.spec.ts'),
  })
  const at = (index: number) => run.results[index]

  it('names the file from the repository, and marks only the project with a name', () => {
    expect(() => TestRunSchema.parse(run)).not.toThrow()
    expect(ids(run)).toEqual([
      'tests/hook.spec.ts›[api] › with a hook that throws › is given the error of the hook',
      'tests/hook.spec.ts›[api] › with a hook that throws › never ran',
      'tests/known.spec.ts›[api] › a known bug that is still there',
      'tests/known.spec.ts›[api] › a known bug that is gone',
      'tests/known.spec.ts›[api] › (no title)',
      'e2e/shop.spec.ts›opens',
    ])
    expect(JSON.stringify(run)).not.toContain('/repo/')
  })

  /** Playwright gives such a test the worker -1, which used to make the whole report invalid. */
  it('has the failure of a hook once, and the test after it as one that did not run', () => {
    expect(at(0)).toMatchObject({
      status: 'failed',
      error: { message: 'Error: the database is not there' },
    })
    expect(at(1)).toMatchObject({ status: 'skipped' })
    expect(at(1)).not.toHaveProperty('workerIndex')
  })

  it('has nothing to say of a test that failed as it was expected to', () => {
    expect(at(2)).toMatchObject({ status: 'passed', flakyWithinRun: false })
    expect(at(2)).not.toHaveProperty('error')
  })

  it('has a failure where one was expected and the test passed', () => {
    expect(at(3)).toMatchObject({
      status: 'failed',
      error: { message: 'Expected to fail, but passed.' },
    })
  })
})

/** What Playwright makes of the attempts, for the pairs that a reader of the last one gets wrong. */
describe('the status of a Playwright test', () => {
  it.each([
    ['unexpected', ['failed', 'interrupted'], 'failed'],
    ['unexpected', ['failed', 'skipped'], 'failed'],
    ['unexpected', ['timedOut', 'interrupted'], 'timedOut'],
    ['unexpected', ['failed', 'timedOut'], 'timedOut'],
    ['unexpected', ['passed'], 'failed'],
    ['expected', ['failed'], 'passed'],
    ['flaky', ['failed', 'passed'], 'passed'],
    ['flaky', ['failed', 'skipped'], 'passed'],
    ['skipped', ['interrupted'], 'skipped'],
    ['skipped', [], 'skipped'],
  ])('is, for %s after %j, %s', (status, attempts, expected) => {
    const results = attempts.map((one, retry) => ({ status: one, duration: 1, retry }))
    const run = normalisePlaywrightReport(
      {
        suites: [
          {
            title: 'a.spec.ts',
            specs: [{ title: 'a', file: 'a.spec.ts', tests: [{ status, results }] }],
          },
        ],
        stats: { startTime: '2026-12-22T00:00:00.000Z', duration: 1 },
      },
      meta,
    )
    expect(run.results[0]?.status).toBe(expected)
    expect(run.results[0]?.flakyWithinRun).toBe(status === 'flaky')
  })
})

describe('Playwright stopped by `maxFailures`', () => {
  it('has the failure, and neither the stop nor the test it cut short', () => {
    const run = normalisePlaywrightReport(fixture('playwright-1.65.2.stopped.json'), meta)
    expect(run.results.map(({ file, status }) => [file, status])).toEqual([
      ['fails.spec.ts', 'failed'],
      ['runs.spec.ts', 'skipped'],
    ])
  })
})

describe('what went wrong outside any test', () => {
  it('is a result, when the server of a Playwright suite did not start', () => {
    const run = normalisePlaywrightReport(fixture('playwright-1.65.2.no-server.json'), meta)
    expect(() => TestRunSchema.parse(run)).not.toThrow()
    expect(run.results).toEqual([
      expect.objectContaining({
        testId: '(no file)›Playwright failed outside any test',
        status: 'failed',
        outsideTests: true,
        error: expect.objectContaining({
          message: 'Error: Process from config.webServer was not able to start. Exit code: 1',
        }) as unknown,
      }),
    ])
  })

  const withErrors = (...errors: object[]): TestRun =>
    normalisePlaywrightReport(
      { suites: [], errors, stats: { startTime: '2026-12-22T00:00:00.000Z', duration: 1 } },
      { ...meta, inCheckout: has('tests/a.spec.ts') },
    )

  it('names the file when Playwright does, and only one of this checkout', () => {
    const at = (file: string) => ({
      message: 'SyntaxError',
      location: { file, line: 1, column: 1 },
    })
    expect(
      withErrors(
        at('/work/shop/tests/a.spec.ts'),
        at('/etc/passwd'),
        at('<anonymous>'),
      ).results.map(({ file }) => file),
    ).toEqual(['tests/a.spec.ts', '(no file)', '(no file)'])
  })

  /** Playwright then writes no suite, so only the error says where the checkout was. */
  it('names the file on another machine too, and takes that checkout out of the text', () => {
    const run = normalisePlaywrightReport(
      {
        config: { rootDir: '/__w/shop/shop/tests' },
        suites: [],
        errors: [
          {
            message: 'SyntaxError: /__w/shop/shop/tests/a.spec.ts: Unexpected token',
            location: { file: '/__w/shop/shop/tests/a.spec.ts', line: 1, column: 1 },
          },
        ],
        stats: { startTime: '2026-12-22T00:00:00.000Z', duration: 1 },
      },
      { ...meta, inCheckout: has('tests/a.spec.ts') },
    )
    expect(run.results).toEqual([
      expect.objectContaining({
        file: 'tests/a.spec.ts',
        error: expect.objectContaining({
          message: 'SyntaxError: tests/a.spec.ts: Unexpected token',
        }) as unknown,
      }),
    ])
  })

  it('leaves out "No tests found" beside the reason for it, and keeps it alone', () => {
    const none = { message: 'Error: No tests found' }
    expect(withErrors({ message: 'SyntaxError' }, none).results).toHaveLength(1)
    expect(withErrors(none).results[0]?.error?.message).toBe('Error: No tests found')
  })

  it('is a result for each Vitest file that failed with no failed test in it', () => {
    const run = normaliseVitestReport(fixture('vitest-5.1.2.outside-tests.json'), {
      ...meta,
      inCheckout: has('unit/hook.test.ts'),
    })
    expect(() => TestRunSchema.parse(run)).not.toThrow()
    const outside = run.results.filter(({ outsideTests }) => outsideTests === true)
    expect(outside.map(({ file, error }) => [file, error?.message]).sort()).toEqual([
      [
        'unit/does-not-load.test.ts',
        "Cannot find module '../src/gone.js' imported from unit/does-not-load.test.ts",
      ],
      [
        'unit/hook.test.ts',
        'Vitest marked the file as failed and gave no reason. No test in it failed, so a hook did.',
      ],
      ['unit/last-hook.test.ts', 'could not close the connection'],
    ])
  })

  it('is nothing for a Vitest file whose test failed', () => {
    const run = normaliseVitestReport(fixture('vitest-5.1.2.json'), {
      ...meta,
      repositoryRoot: '/repo',
    })
    expect(run.results.some(({ outsideTests }) => outsideTests === true)).toBe(false)
  })
})
