import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { normalisePlaywrightReport } from './playwright.js'
import { TestRunSchema } from '../test-run.js'

/**
 * Driven by real reporter output, not a hand-written approximation. A fixture
 * written to match what the documentation says encodes the author's belief about
 * the format, and that belief is exactly what an upgrade invalidates.
 *
 * The committed run contains, on purpose: nested suites, a pass, an assertion
 * failure retried to exhaustion, a test that failed and then passed on retry, a
 * skip with an annotation, and a timeout.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const report: unknown = JSON.parse(
  readFileSync(join(root, 'tests/fixtures/reporters/playwright-1.66.0.json'), 'utf8'),
)

const meta = { runId: 'run-1', commitSha: 'abc1234', branch: 'main' }
const run = normalisePlaywrightReport(report, meta)
const byTitle = (needle: string) => run.results.find((r) => r.title.includes(needle))

describe('normalisePlaywrightReport', () => {
  it('produces a valid TestRun', () => {
    expect(() => TestRunSchema.parse(run)).not.toThrow()
  })

  it('flattens nested suites without losing any test', () => {
    expect(run.results).toHaveLength(5)
  })

  it('builds the full title from the suite path, excluding the file suite', () => {
    // 'sample.spec.ts › task board › reorder › …' would duplicate `file`;
    // dropping 'reorder' would merge this with any other 'moves a task…'.
    expect(byTitle('moves a task')?.title).toBe(
      'task board › reorder › moves a task above its neighbour',
    )
  })

  it('gives every test a unique, file-qualified id', () => {
    const ids = run.results.map((r) => r.testId)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id.startsWith('sample.spec.ts')).toBe(true)
  })

  describe('a test that failed and then passed on retry', () => {
    const flaky = byTitle('completion toggle')

    it('is recorded as passed', () => {
      expect(flaky?.status).toBe('passed')
    })

    it('keeps the attempt count', () => {
      expect(flaky?.attempts).toBe(2)
    })

    it('is marked flaky within the run', () => {
      // The single strongest piece of within-run intermittency evidence, and it
      // exists nowhere else once the run is over.
      expect(flaky?.flakyWithinRun).toBe(true)
    })

    it('reports the error from the attempt that failed, not the one that passed', () => {
      expect(flaky?.error?.message).toBeTruthy()
    })
  })

  describe('a test that failed on every attempt', () => {
    const failed = byTitle('moves a task')

    it('is recorded as failed and not flaky', () => {
      expect(failed?.status).toBe('failed')
      expect(failed?.flakyWithinRun).toBe(false)
    })

    it('counts all three attempts', () => {
      expect(failed?.attempts).toBe(3)
    })

    it('carries message, stack and snippet', () => {
      expect(failed?.error?.message).toContain('toEqual')
      expect(failed?.error?.stack).toBeTruthy()
      expect(failed?.error?.snippet).toBeTruthy()
    })
  })

  it('keeps timedOut distinct from failed', () => {
    // A timeout means the assertion was never reached, which is evidence for a
    // different quadrant than an assertion that ran and disagreed.
    expect(byTitle('slow operation')?.status).toBe('timedOut')
  })

  it('preserves skip annotations', () => {
    const skipped = byTitle('drag handle')
    expect(skipped?.status).toBe('skipped')
    expect(skipped?.annotations).toContain('skip: covered by keyboard reorder')
  })

  it('sums duration across attempts', () => {
    const failed = byTitle('moves a task')
    expect(failed?.durationMs).toBeGreaterThan(0)
  })

  it('takes run identity from the caller, since the reporter records none', () => {
    expect(run).toMatchObject({ runId: 'run-1', commitSha: 'abc1234', branch: 'main' })
    expect(run.source).toBe('playwright')
  })

  it('normalises the start time to ISO 8601', () => {
    expect(run.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/)
  })

  it('leaves no required field undefined', () => {
    for (const result of run.results) {
      for (const [key, value] of Object.entries(result)) {
        expect(value, `${result.title}.${key}`).toBeDefined()
      }
    }
  })
})

describe('when the reporter format changes', () => {
  it('fails loudly and says where to look', () => {
    // The alternative is reading undefined and reporting that every test passed
    // once — worse than a crash, and much harder to notice.
    expect(() => normalisePlaywrightReport({ suites: [], stats: {} }, meta)).toThrow(
      /reporter format may have changed[\s\S]*contracts\/reporters\/playwright\.ts/,
    )
  })

  it('rejects a renamed status field rather than guessing', () => {
    const broken = {
      suites: [
        {
          title: 'a.spec.ts',
          specs: [
            {
              title: 't',
              file: 'a.spec.ts',
              tests: [
                { status: 'unexpected', results: [{ outcome: 'failed', duration: 1, retry: 0 }] },
              ],
            },
          ],
        },
      ],
      stats: { startTime: '2026-01-01T00:00:00.000Z', duration: 1 },
    }
    expect(() => normalisePlaywrightReport(broken, meta)).toThrow()
  })

  it('tolerates fields Playwright adds that this module does not read', () => {
    const withExtras = {
      suites: [
        {
          title: 'a.spec.ts',
          somethingNew: true,
          specs: [
            {
              title: 't',
              file: 'a.spec.ts',
              futureField: 1,
              tests: [
                {
                  status: 'expected',
                  annotations: [],
                  results: [{ status: 'passed', duration: 1, retry: 0, newThing: 'x' }],
                },
              ],
            },
          ],
        },
      ],
      stats: { startTime: '2026-01-01T00:00:00.000Z', duration: 1, newStat: 2 },
    }
    expect(normalisePlaywrightReport(withExtras, meta).results).toHaveLength(1)
  })
})

/** A real report of a test that ran out of time in a page object, and of one with two soft errors. */
describe('an attempt with more than one error', () => {
  const report = readFileSync(
    join(root, 'tests/fixtures/reporters/playwright-1.66.0.several-errors.json'),
    'utf8',
  )
  const run = normalisePlaywrightReport(JSON.parse(report) as unknown, {
    ...meta,
    repositoryRoot: '/repo',
  })

  it('says what a test that ran out of time was waiting for, and where', () => {
    const error = run.results[0]?.error
    expect(run.results[0]?.status).toBe('timedOut')
    expect(error?.message).toContain('Test timeout of 2000ms exceeded.')
    expect(error?.message).toContain('waiting for navigation until "load"')
    expect(error?.message).not.toMatch(/at \.\.\/|waitForURL\(\/overview/)
    expect(error?.stack).toContain('at Checkout.waitForOverview (pages/checkout.ts:7:21)')
    expect(error?.snippet).toContain('>  7 |     await this.page.waitForURL(/overview/)')
  })

  it('has every one of the soft errors, and the place of the first', () => {
    const error = run.results[1]?.error
    for (const value of ['Desk', 'Lamp', 'Expected: 2', 'Received: 1']) {
      expect(error?.message).toContain(value)
    }
    expect(error?.stack).toContain('tests/checkout.spec.ts:10:23')
    expect(error?.stack).not.toContain('checkout.spec.ts:11:18')
  })

  /** The code under test prints these too. Each is a run that a careless pattern rereads. */
  it.each([' ', '\n', '    at ', ':1', '1'])('takes no longer over a long run of %j', (part) => {
    const long = JSON.stringify(part.repeat(50_000)).slice(1, -1)
    const padded = report.replaceAll('"message": "', `"message": "${long}`)
    expect(padded).not.toBe(report)
    const started = performance.now()
    normalisePlaywrightReport(JSON.parse(padded) as unknown, meta)
    expect(performance.now() - started).toBeLessThan(2_000)
  })
})

/** Two attempts at one click in each of three browsers, and two of the six say why (#471). */
describe('a timeout whose last attempt does not say why', () => {
  const report = readFileSync(
    join(root, 'tests/fixtures/reporters/playwright-1.66.0.three-browsers.json'),
    'utf8',
  )
  const run = normalisePlaywrightReport(JSON.parse(report) as unknown, {
    ...meta,
    repositoryRoot: '/repo',
    readAttachment: (path) => `\n\`\`\`yaml\n- text: ${path}\n\`\`\`\n`,
  })
  const paying = (browser: string) =>
    run.results.find(({ title }) => title === `[${browser}] › pays for the basket`)?.error

  it.each(['chromium', 'firefox'])('has the reason of the attempt before, in %s', (browser) => {
    const error = paying(browser)
    expect(error?.message).toContain("waiting for getByRole('button', { name: 'Pay' })")
    expect(error?.message).toContain('element is not enabled')
    expect(error?.snippet).toContain('> 18 |')
    expect(error?.stack).toContain('tests/shop.spec.ts:18:51')
  })

  it('keeps the page of the last attempt', () => {
    expect(paying('firefox')?.page).toContain('-retry1/')
  })

  it('makes up nothing where no attempt said it', () => {
    expect(paying('webkit')?.message).toMatch(/^\S*Test timeout of 5000ms exceeded\.\S*$/)
  })

  it('has what the browser printed, and not the command that started it', () => {
    expect(report).toContain('<launching>')
    expect(JSON.stringify(run)).not.toContain('<launching>')
    expect(paying('chromium')?.message).toContain('<launched> pid=')
  })
})

/** Each of these shapes is what Playwright 1.66.0 wrote for the case in its name. */
describe('a report that says less than usual, or says it elsewhere', () => {
  const attempt = (over: object) => ({ status: 'failed', duration: 3, retry: 0, ...over })
  const spec = (title: string, file: string, over: object) => ({
    title,
    file,
    tests: [{ status: 'unexpected', annotations: [], results: [attempt(over)] }],
  })
  const read = (suites: object[], errors: object[] = []) =>
    TestRunSchema.parse(
      normalisePlaywrightReport(
        { suites, errors, stats: { startTime: '2026-01-01T00:00:00.000Z', duration: 1 } },
        meta,
      ),
    ).results
  const errorOf = (error: object) =>
    read([{ title: 'a.spec.ts', file: 'a.spec.ts', specs: [spec('t', 'a.spec.ts', { error })] }])[0]
      ?.error

  it('keeps the failures of a merged report in which a test never ended', () => {
    const hung = {
      title: 'hangs',
      file: 'b.spec.ts',
      tests: [{ status: 'skipped', annotations: [], results: [attempt({ duration: -1 })] }],
    }
    const failed = spec('fails', 'a.spec.ts', { error: { message: 'Error: boom' } })
    const results = read([
      { title: 'a.spec.ts', file: 'a.spec.ts', specs: [failed] },
      { title: 'b.spec.ts', file: 'b.spec.ts', specs: [hung] },
    ])
    expect(results.map(({ status, durationMs }) => [status, durationMs])).toEqual([
      ['failed', 3],
      ['skipped', 0],
    ])
  })

  it('says what was thrown when it was not an Error', () => {
    expect(errorOf({ value: "{ status: 503, body: 'upstream down' }" })?.message).toBe(
      "{ status: 503, body: 'upstream down' }",
    )
  })

  it('says why, where the error itself does not', () => {
    const error = errorOf({
      message: 'TypeError: fetch failed',
      stack: 'TypeError: fetch failed',
      cause: {
        message: 'Error: connect ECONNREFUSED 127.0.0.1:59999',
        stack: 'Error: connect ECONNREFUSED 127.0.0.1:59999\n    at tests/a.spec.ts:4:35',
        cause: { value: "'no route'" },
      },
    })
    expect(error?.message).toBe(
      "TypeError: fetch failed\n[cause]: Error: connect ECONNREFUSED 127.0.0.1:59999\n[cause]: 'no route'",
    )
    expect(error?.stack).toContain('at tests/a.spec.ts:4:35')
  })

  it('does not refuse a report for a cause it cannot read', () => {
    expect(errorOf({ message: 'Error: boom', cause: 'a word' })?.message).toBe('Error: boom')
  })

  it('tells the tests of two specs apart that one helper declares', () => {
    const suite = (file: string) => ({
      title: file,
      file,
      specs: [spec('saves', 'helpers/shared.ts', { error: { message: file } })],
      suites: [{ title: 'board', specs: [spec('moves', 'helpers/shared.ts', {})] }],
    })
    const results = read([suite('a.spec.ts'), suite('b.spec.ts')])
    expect(results.map(({ title }) => title)).toEqual([
      'a.spec.ts › saves',
      'a.spec.ts › board › moves',
      'b.spec.ts › saves',
      'b.spec.ts › board › moves',
    ])
    expect(new Set(results.map(({ file }) => file))).toEqual(new Set(['helpers/shared.ts']))
    expect(new Set(results.map(({ testId }) => testId)).size).toBe(4)
  })

  it('makes no failure of the end that `maxFailures` made, in colour either', () => {
    const message = '\u001b[31mTesting stopped early after 1 maximum allowed failures.\u001b[39m'
    expect(read([], [{ message }])).toEqual([])
  })
})
