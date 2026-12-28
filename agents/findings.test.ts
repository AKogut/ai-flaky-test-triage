import { readFileSync } from 'node:fs'
import { normalisePlaywrightReport, type AnalysedTest, type TestResult } from '@sentra/contracts'
import { describe, expect, it } from 'vitest'
import { findingsOf, idOf, projectsOf, testsOf, titleOf } from './findings.js'

/**
 * What is one finding and what is not.
 *
 * Joining two failures with different causes hides one of them, and that is worse than
 * the rows it saves. So most of this file is about what stays apart.
 */

const MESSAGE = [
  'Error: expect(locator).toHaveText(expected) failed',
  '',
  'Expected: "Total: 10.00"',
  'Received: "Total: 12.00"',
  '',
  'Call log:',
  "  - waiting for locator('.total')",
  '    16 × locator resolved to <p class="total">Total: 12.00</p>',
  '       - unexpected value "Total: 12.00"',
].join('\n')

const failure = (
  project: string | undefined,
  over: Partial<TestResult> = {},
  signal: Partial<AnalysedTest['signal']> = {},
): AnalysedTest => {
  const title = `${project === undefined ? '' : `[${project}] › `}cart › shows the total`
  const testId = `tests/cart.spec.ts›${title}`
  return {
    result: {
      testId,
      title,
      file: 'tests/cart.spec.ts',
      ...(project === undefined ? {} : { project }),
      status: 'failed',
      attempts: 2,
      flakyWithinRun: false,
      durationMs: 1,
      annotations: [],
      error: { message: MESSAGE, snippet: '> 14 | await expect(total).toHaveText(due)' },
      ...over,
    },
    signal: {
      testId,
      flakinessScore: 0.2,
      consecutiveFailures: 1,
      totalRuns: 5,
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastPassedAt: null,
      statusHistory: 'PPPPF',
      isNew: false,
      ...signal,
    },
  }
}

const saying = (message: string): Partial<TestResult> => ({ error: { message } })
const groups = (tests: AnalysedTest[]): string[][] => findingsOf(tests).map(projectsOf)

describe('one finding', () => {
  it('is the same failure of one test in several projects', () => {
    const tests = [failure('chromium'), failure('firefox'), failure('webkit')]
    const findings = findingsOf(tests)
    expect(findings).toHaveLength(1)
    expect(testsOf(findings)).toEqual(tests)
    expect(findings.map(titleOf)).toEqual(['[chromium, firefox, webkit] › cart › shows the total'])
    expect(findings.map(idOf)).toEqual([
      'tests/cart.spec.ts›[chromium, firefox, webkit] › cart › shows the total',
    ])
  })

  it('does not depend on how often a browser looked before it gave up', () => {
    const slower = MESSAGE.replace('16 ×', '9 ×')
    const colder = MESSAGE.replace('16 × ', '- ')
    const clicking = (times: number): string =>
      ['Call log:', ...Array<string>(times).fill('  - retrying click action')].join('\n')
    expect(
      groups([
        failure('a'),
        failure('b', { error: { ...failure('b').result.error, message: slower } }),
      ]),
    ).toHaveLength(1)
    expect(
      groups([
        failure('a'),
        failure('b', { error: { ...failure('b').result.error, message: colder } }),
      ]),
    ).toHaveLength(1)
    expect(
      groups([failure('a', saying(clicking(2))), failure('b', saying(clicking(5)))]),
    ).toHaveLength(1)
  })

  it('may come with what the browser printed, which has a process id', () => {
    const printed = MESSAGE.replace('Call log:', 'Browser logs:\n\n<launched> pid=121\nCall log:')
    expect(groups([failure('a', saying(MESSAGE)), failure('b', saying(printed))])).toHaveLength(1)
  })

  it('may name its browser or its project in the error', () => {
    const browser = (name: string): Partial<TestResult> => saying(`${name} closed the page`)
    expect(
      groups([failure('a', browser('chromium')), failure('b', browser('webkit'))]),
    ).toHaveLength(1)
    const project = (name: string): Partial<TestResult> => saying(`no session for ${name} (1+1)`)
    expect(
      groups([
        failure('Mobile (old)', project('Mobile (old)')),
        failure('desktop', project('desktop')),
      ]),
    ).toHaveLength(1)
  })

  it('may have a word in its error that is the name of one project', () => {
    const same = saying('the mobile menu did not open')
    expect(groups([failure('mobile', same), failure('desktop', same)])).toHaveLength(1)
  })

  it('is asked about where the history is longest, and stands where the first of its tests did', () => {
    const other = failure(undefined, { title: 'other', testId: 'other' })
    const added = failure('firefox', {}, { statusHistory: 'PF' })
    const old = failure('webkit', {}, { statusHistory: 'PPPPPPF' })
    expect(findingsOf([added, other, old])).toEqual([
      { test: old, alsoIn: [added] },
      { test: other },
    ])
  })

  it('lists three projects by name and counts the rest', () => {
    const [finding = { test: failure('none') }] = findingsOf(
      ['e', 'd', 'c', 'b', 'a'].map((name) => failure(name)),
    )
    expect(titleOf(finding)).toBe('[a, b, c +2] › cart › shows the total')
    expect(projectsOf(finding)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })
})

describe('what stays apart', () => {
  const base = failure('chromium')

  it.each<[string, AnalysedTest]>([
    ['another value', failure('webkit', saying(MESSAGE.replaceAll('12.00', '13.00')))],
    ['another line', failure('webkit', { error: { message: MESSAGE, snippet: '> 20 | other' } })],
    ['another ending', failure('webkit', { status: 'timedOut' })],
    ['another number of attempts', failure('webkit', { attempts: 1 })],
    ['a pass on the retry', failure('webkit', { flakyWithinRun: true })],
    ['another file', failure('webkit', { file: 'tests/other.spec.ts' })],
    ['another title', failure('webkit', { title: '[webkit] › cart › empties' })],
    ['a history of its own', failure('webkit', {}, { statusHistory: 'PFPPF' })],
    [
      'a retry in an earlier run',
      failure('webkit', {}, { unstableSince: '2026-12-02T00:00:00.000Z' }),
    ],
    ['the same project twice', failure('chromium')],
    ['no project', failure(undefined)],
  ])('%s', (_name, other) => {
    expect(findingsOf([base, other])).toEqual([{ test: base }, { test: other }])
  })

  it('failures without an error, which nothing shows to be the same', () => {
    const [one, two] = ['chromium', 'webkit'].map((name) => {
      const { error: _, ...result } = failure(name).result
      return { ...failure(name), result }
    }) as [AnalysedTest, AnalysedTest]
    expect(findingsOf([one, two])).toHaveLength(2)
  })

  /** A diff has equal lines that count, and only the call log says how long it took. */
  it('errors that repeat a line outside the call log another number of times', () => {
    const diff = (lines: number): Partial<TestResult> =>
      saying(['Array [', ...Array<string>(lines).fill('+   1,'), ']'].join('\n'))
    expect(groups([failure('a', diff(1)), failure('b', diff(2))])).toHaveLength(2)
  })

  it('two suites that only look like projects', () => {
    const named = (suite: string): AnalysedTest =>
      failure(undefined, { title: `[${suite}] › opens`, testId: suite })
    expect(findingsOf([named('admin'), named('guest')])).toHaveLength(2)
  })
})

/** Recorded, because the first draft of these rules was wrong about what a browser writes. */
describe('a real run in three browsers', () => {
  const run = normalisePlaywrightReport(
    JSON.parse(
      readFileSync(
        new URL(
          '../tests/fixtures/reporters/playwright-1.65.2.three-browsers.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ),
    { runId: '1', commitSha: 'abcdef1', branch: 'main', repositoryRoot: '/repo' },
  )
  const failures = run.results
    .filter(({ status }) => status !== 'passed')
    .map((result): AnalysedTest => ({ result, signal: failure('any').signal }))

  it('has a finding for each problem', () => {
    const byTitle = findingsOf(failures).map((finding) => titleOf(finding))
    expect(failures).toHaveLength(13)
    expect(byTitle.filter((title) => title.includes('total'))).toEqual([
      '[chromium, firefox, webkit] › shows the total with the discount',
    ])
    expect(byTitle.filter((title) => title.includes('says which'))).toEqual([
      '[chromium, firefox, webkit] › says which browser it is',
    ])
    expect(byTitle.filter((title) => title.includes('but one'))).toEqual([
      '[webkit] › opens in every browser but one',
    ])
  })

  /** WebKit gave no reason in either attempt, so nothing says that it waited for the same. */
  it('joins the two browsers that said what the click waited for', () => {
    const paying = findingsOf(failures).filter((finding) => titleOf(finding).includes('pays'))
    expect(paying.map(projectsOf)).toEqual([['chromium', 'firefox'], ['webkit']])
  })

  it('keeps an error apart that every browser has in its own words', () => {
    const reaching = findingsOf(failures).filter((finding) => titleOf(finding).includes('reaches'))
    expect(reaching.map(projectsOf)).toEqual([['chromium'], ['firefox'], ['webkit']])
  })
})
