import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { TestRunSchema, type TestRun } from '../test-run.js'
import { normalisePlaywrightReport } from './playwright.js'
import { homeOf, relativiser, type InCheckout } from './suite-home.js'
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

  it('is asked about a few files, however many a report names', () => {
    const asked = new Set<string>()
    const files = Array.from({ length: 5_000 }, (_, i) => `${String(i)}.spec.ts`)
    homeOf('/tests', files, '/work', (path) => asked.add(path).size < 0)
    expect(asked.size).toBeLessThan(50)
  })
})

describe('the checkout in free text', () => {
  it('goes for both machines, the longer path first', () => {
    const relative = relativiser(['/work', '/work/shop', ''])
    expect(relative('at /work/shop/a.ts:1 and file:///work/b.ts:2')).toBe('at a.ts:1 and b.ts:2')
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
