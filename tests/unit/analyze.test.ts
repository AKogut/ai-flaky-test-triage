import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import {
  HistoryUnreadableError,
  emptyHistory,
  type AnalysedTest,
  type Analysis,
  type History,
} from '@sentra/contracts'
import { mergeRun } from '@sentra/flakemetry'
import {
  duplicateIds,
  localRunId,
  main,
  newlyFlaky,
  parseArgs,
  reporterOf,
  summarise,
  USAGE,
  UsageError,
} from '../../scripts/analyze.js'
import { metadata } from '../../scripts/run-metadata.js'
import { zip } from './zip-file.js'

/**
 * `npm run flakemetry:analyze`, the command that turns reports into a document.
 *
 * The behaviour worth pinning is mostly about what it refuses to do: write
 * history it was not asked to write, fail the build because tests failed, or
 * count one set of reports as two runs. All three are the kind of thing that
 * looks fine until it has been running in CI for a fortnight.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const playwrightReport = readFileSync(
  join(root, 'tests/fixtures/reporters/playwright-1.66.0.json'),
  'utf8',
)
const vitestReport = readFileSync(join(root, 'tests/fixtures/reporters/vitest-5.1.2.json'), 'utf8')

interface Run {
  code: number
  written: Record<string, string>
  histories: { history: History; path: string }[]
  output: string
}

const run = (
  argv: string[],
  over: {
    files?: Record<string, string>
    history?: History
    loadHistory?: (path: string) => History
    env?: NodeJS.ProcessEnv
  } = {},
): Run => {
  const files = over.files ?? {
    'results.json': playwrightReport,
    'results-unit.json': vitestReport,
  }
  const written: Record<string, string> = {}
  const histories: { history: History; path: string }[] = []
  const lines: string[] = []

  const code = main(argv, {
    env: over.env ?? { GITHUB_RUN_ID: 'run-1', GITHUB_SHA: 'abc1234', GITHUB_REF_NAME: 'main' },
    root,
    read: (path) => files[path] ?? '',
    exists: (path) => path in files,
    write: (path, contents) => {
      written[path] = contents
    },
    loadHistory: over.loadHistory ?? (() => over.history ?? emptyHistory()),
    saveHistory: (history, path) => histories.push({ history, path }),
    now: () => '2026-08-18T00:00:00.000Z',
    log: (message) => lines.push(message),
  })

  return { code, written, histories, output: lines.join('\n') }
}

const analysisFrom = (result: Run): Analysis =>
  JSON.parse(result.written['analysis.json'] ?? '{}') as Analysis

describe('the arguments', () => {
  it('defaults to both reports, the ADR-0004 history path, and analysis.json', () => {
    expect(parseArgs([])).toMatchObject({
      reports: ['results.json', 'results-unit.json'],
      explicitReports: false,
      history: '.flakemetry/history.json',
      out: 'analysis.json',
      writeHistory: false,
    })
  })

  it('reads every flag it documents', () => {
    expect(
      parseArgs([
        '--report',
        'a.json',
        '--report',
        'b.json',
        '--history',
        'h.json',
        '--out',
        'o.json',
        '--write-history',
        '--cap',
        '20',
        '--half-life',
        '5',
      ]),
    ).toMatchObject({
      reports: ['a.json', 'b.json'],
      explicitReports: true,
      history: 'h.json',
      out: 'o.json',
      writeHistory: true,
      cap: 20,
      halfLife: 5,
    })
  })

  it('reads --flag=value as it reads --flag value, and a half-life that is not whole', () => {
    expect(parseArgs(['--cap=20', '--half-life', '2.5', '--report=a.json'])).toMatchObject({
      reports: ['a.json'],
      cap: 20,
      halfLife: 2.5,
    })
  })

  /** `--out --write-history` would otherwise write to a file of that name and skip the update. */
  it('refuses a flag with nothing after it rather than swallowing the next one', () => {
    expect(() => parseArgs(['--out'])).toThrow(new UsageError('--out needs a path'))
    expect(() => parseArgs(['--out', '--write-history'])).toThrow(
      new UsageError('--out needs a path'),
    )
  })

  /**
   * A cap or a half-life the library refuses used to reach it and come back as
   * a stack trace, and a flag it did not know was skipped (#304).
   */
  it.each([
    ['--cap 0', '--cap must be a whole number of 1 or more, got "0"'],
    ['--cap 1.5', '--cap must be a whole number of 1 or more, got "1.5"'],
    ['--cap abc', '--cap must be a whole number of 1 or more, got "abc"'],
    ['--cap', '--cap needs a number'],
    ['--half-life 0', '--half-life must be a number above 0, got "0"'],
    ['--half-life -1', '--half-life must be a number above 0, got "-1"'],
    ['--half-life abc', '--half-life must be a number above 0, got "abc"'],
    ['--half-life=Infinity', '--half-life must be a number above 0, got "Infinity"'],
    ['--histroy h.json', 'unknown flag "--histroy"'],
    ['results.json', 'unexpected argument "results.json"'],
    ['--history=', '--history needs a path'],
    ['--write-history=yes', '--write-history takes no value'],
  ])('refuses "%s"', (line, message) => {
    const refused = () => parseArgs(line.split(' '))
    expect(refused).toThrow(UsageError)
    expect(refused).toThrow(message)
  })

  it('names every flag it accepts in the usage text', () => {
    for (const flag of ['--report', '--history', '--out', '--cap', '--half-life']) {
      expect(USAGE).toContain(`${flag} <`)
      expect(() => parseArgs([flag])).toThrow(`${flag} needs a`)
    }
    expect(USAGE).toContain('--write-history ')
  })

  it('does not treat --write-history as a flag that takes a value', () => {
    expect(parseArgs(['--write-history', '--out', 'o.json'])).toMatchObject({
      writeHistory: true,
      out: 'o.json',
    })
  })
})

describe('recognising a report', () => {
  it('knows both formats by shape rather than by filename', () => {
    expect(reporterOf(JSON.parse(playwrightReport))).toBe('playwright')
    expect(reporterOf(JSON.parse(vitestReport))).toBe('vitest')
  })

  it('recognises neither in something that is not a report', () => {
    expect(reporterOf({ hello: 'world' })).toBeNull()
    expect(reporterOf(null)).toBeNull()
    expect(reporterOf([])).toBeNull()
    expect(reporterOf('a string')).toBeNull()
  })
})

describe('the identity of a run CI did not number', () => {
  /**
   * `mergeRun` keys idempotency on `runId`. A pid in there meant a second local
   * invocation appended a second entry for every test, doubling the history —
   * exactly the double-counting the run id exists to prevent.
   */
  it('is the same for the same reports', () => {
    expect(localRunId(['a', 'b'])).toBe(localRunId(['a', 'b']))
  })

  it('differs when the reports do', () => {
    expect(localRunId(['a'])).not.toBe(localRunId(['b']))
    expect(localRunId(['a', 'b'])).not.toBe(localRunId(['b', 'a']))
  })

  it('says it is local, so a run id in a report is never mistaken for a CI one', () => {
    expect(localRunId(['a'])).toMatch(/^local-[0-9a-f]{12}$/)
  })

  it('yields to the number CI supplies', () => {
    expect(metadata({ GITHUB_RUN_ID: '12345' }, root, 'local-x').runId).toBe('12345')
    expect(metadata({}, root, 'local-x').runId).toBe('local-x')
  })

  it('falls back to git for the commit and branch, and says unknown rather than guessing', () => {
    const meta = metadata({}, root, 'local-x')
    expect(meta.commitSha).toMatch(/^[0-9a-f]{7,40}$|^unknown$/)
    expect(meta.branch).not.toBe('')
  })
})

describe('test identities used twice', () => {
  const testRun = (ids: string[]) =>
    ({
      runId: 'r',
      commitSha: 'abc1234',
      branch: 'main',
      startedAt: '2026-08-01T00:00:00.000Z',
      durationMs: 1,
      source: 'playwright' as const,
      results: ids.map((testId) => ({
        testId,
        title: testId,
        file: 'f.spec.ts',
        status: 'passed' as const,
        attempts: 1,
        flakyWithinRun: false,
        durationMs: 1,
        annotations: [],
      })),
    }) as const

  /**
   * `deriveTestId` is file plus full title, so two cases with the same name in
   * the same file are one test to everything downstream — they share a row of
   * history and the last one merged decides what it says.
   */
  it('finds them, counted and worst first', () => {
    expect(duplicateIds([testRun(['a', 'b', 'a', 'c', 'a', 'b'])])).toEqual([
      { testId: 'a', count: 3 },
      { testId: 'b', count: 2 },
    ])
  })

  it('counts across reports, because both feed one history', () => {
    expect(duplicateIds([testRun(['a']), testRun(['a'])])).toEqual([{ testId: 'a', count: 2 }])
  })

  it('finds none in a run where every test is itself', () => {
    expect(duplicateIds([testRun(['a', 'b', 'c'])])).toEqual([])
  })
})

describe('what counts as newly flaky', () => {
  const test = (
    statusHistory: string,
    over: Partial<AnalysedTest['result']> = {},
  ): AnalysedTest => ({
    result: {
      testId: 't',
      title: 't',
      file: 'f.spec.ts',
      status: 'failed',
      attempts: 1,
      flakyWithinRun: false,
      durationMs: 1,
      annotations: [],
      ...over,
    },
    signal: {
      testId: 't',
      flakinessScore: 0,
      consecutiveFailures: 0,
      totalRuns: statusHistory.length,
      firstSeenAt: '2026-08-01T00:00:00.000Z',
      lastPassedAt: null,
      statusHistory,
      isNew: false,
    },
  })

  /** Scores are recomputed from the history here, so the fixture cannot disagree with itself. */
  const scored = (
    statusHistory: string,
    over: Partial<AnalysedTest['result']> = {},
  ): AnalysedTest => {
    const entry = test(statusHistory, over)
    return {
      ...entry,
      signal: { ...entry.signal, flakinessScore: statusHistory.includes('F') ? 1 : 0 },
    }
  }

  it('names a test whose history had never alternated before this run', () => {
    expect(newlyFlaky([scored('PPPPF')])).toHaveLength(1)
  })

  /**
   * Not "everything with a non-zero score", which after a fortnight is most of a
   * real suite and tells a reader nothing they can act on.
   */
  it('does not name one that was already alternating', () => {
    expect(newlyFlaky([scored('PFPFP')])).toEqual([])
  })

  it('does not name a test that has only ever failed', () => {
    expect(newlyFlaky([test('FFFF')])).toEqual([])
  })

  /** The alternation happened inside the run, where the sequence cannot show it. */
  it('names a test that passed only on a retry', () => {
    expect(
      newlyFlaky([test('PPPP', { status: 'passed', attempts: 2, flakyWithinRun: true })]),
    ).toHaveLength(1)
  })

  /** Nor can it show that an earlier run did: only `unstableSince` remembers. */
  it('does not name one that has passed on a retry before', () => {
    const again = test('PPPP', { status: 'passed', attempts: 2, flakyWithinRun: true })
    again.signal.unstableSince = '2026-08-01T00:00:00.000Z'
    expect(newlyFlaky([again])).toEqual([])
  })
})

describe('the command', () => {
  it('writes a schema-valid analysis carrying the version', () => {
    const result = run([])
    expect(result.code).toBe(0)
    const analysis = analysisFrom(result)
    expect(analysis.schemaVersion).toBe(1)
    expect(analysis).toMatchObject({
      runId: 'run-1',
      commitSha: 'abc1234',
      branch: 'main',
      analysedAt: '2026-08-18T00:00:00.000Z',
    })
    expect(analysis.tests.length).toBeGreaterThan(0)
  })

  /** What Playwright saves beside a report is read from the disk, under guard: see `pages.ts`. */
  const onDisk = (): { path: string; results: string } => {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-analyze-'))
    const test = 'sample-completion-toggle-settles-before-assertion-chromium'
    const results = join(dir, 'test-results', test)
    mkdirSync(results, { recursive: true })
    return { path: join(dir, 'results.json'), results }
  }

  /** The agents run in another job, which has the analysis and not the reporter's files. */
  it('carries the page of a failure, from the files beside the report', () => {
    const { path, results } = onDisk()
    const pages = () =>
      analysisFrom(run(['--report', path], { files: { [path]: playwrightReport } })).tests.flatMap(
        ({ result }) => result.error?.page ?? [],
      )
    expect(pages()).toEqual([])
    const page = '# Page snapshot\n\n```yaml\n- button "Done"\n```'
    writeFileSync(join(results, 'error-context.md'), page)
    expect(pages()).toEqual(['- button "Done"'])
  })

  it('carries the steps of the test, from the trace beside the report', () => {
    const { path, results } = onDisk()
    const step = { type: 'before', callId: '1', method: 'pw:api', title: 'Navigate' }
    writeFileSync(
      join(results, 'trace.zip'),
      zip({ name: 'test.trace', text: JSON.stringify(step) }),
    )
    const traced = playwrightReport
      .replaceAll('"error-context"', '"trace"')
      .replaceAll('error-context.md', 'trace.zip')
    const { tests } = analysisFrom(run(['--report', path], { files: { [path]: traced } }))
    expect(tests.flatMap(({ result }) => result.error?.steps ?? [])).toEqual(['1. Navigate'])
  })

  it('analyses both reports into one document', () => {
    const files = analysisFrom(run([])).tests.map((t) => t.result.file)
    expect(files.some((f) => f.endsWith('.spec.ts'))).toBe(true)
    expect(new Set(files).size).toBeGreaterThan(1)
  })

  it('names which reporter wrote each report it read', () => {
    const { output } = run([])
    expect(output).toContain('results.json (playwright)')
    expect(output).toContain('results-unit.json (vitest)')
  })

  /**
   * ADR-0004 confines writes to `main`, so read-only is the direction for this
   * flag to be forgotten in. A default that persisted would have every
   * pull-request job contribute its own branch's failures to the history that
   * judges the next one.
   */
  it('does not touch the history unless asked', () => {
    const result = run([])
    expect(result.histories).toEqual([])
    expect(result.output).toContain('--write-history')
  })

  it('writes the history when asked, to the path it was given', () => {
    const result = run(['--write-history', '--history', 'h.json'])
    expect(result.histories).toHaveLength(1)
    expect(result.histories[0]?.path).toBe('h.json')
    expect(Object.keys(result.histories[0]?.history.tests ?? {}).length).toBeGreaterThan(0)
  })

  it('reports how much history it wrote, so approaching the cap is noticeable', () => {
    expect(run(['--write-history']).output).toMatch(/wrote .* — \d+ tests, \d+ runs/)
  })

  /**
   * The command describes a run; a run full of failures is the case it exists
   * for. A non-zero exit would stop the pipeline exactly where it should be
   * producing its most useful output.
   */
  it('exits 0 when the suite it is describing failed', () => {
    const result = run([])
    expect(result.code).toBe(0)
    const failed = analysisFrom(result).tests.filter((t) => t.result.status === 'failed')
    expect(failed.length).toBeGreaterThan(0)
  })

  it('prints a summary of what it found', () => {
    expect(run([]).output).toMatch(/\d+ tests, \d+ failing, \d+ newly flaky, \d+ to triage/)
  })

  it('says so when there was no history to read', () => {
    expect(run([]).output).toContain('no history')
  })

  it('reports the depth when there was', () => {
    const history = mergeRun(emptyHistory(), {
      runId: 'older',
      commitSha: 'abc1234',
      branch: 'main',
      startedAt: '2026-07-01T00:00:00.000Z',
      durationMs: 1,
      source: 'playwright',
      results: [
        {
          testId: 'x',
          title: 'x',
          file: 'f.spec.ts',
          status: 'passed',
          attempts: 1,
          flakyWithinRun: false,
          durationMs: 1,
          annotations: [],
        },
      ],
    })
    expect(run([], { history }).output).toContain('1 runs of history')
  })

  it('warns when two tests share one identity, and names them', () => {
    // The Vitest fixture read twice: every identity in it appears exactly twice.
    const { output } = run(['--report', 'a.json', '--report', 'b.json'], {
      files: { 'a.json': vitestReport, 'b.json': vitestReport },
    })
    expect(output).toContain('share one row of history')
    expect(output).toMatch(/x2 {2}\S/)
  })

  /** Ten cases of a `test.each` with one title were ten findings when one of them failed. */
  it('triages the one that failed of several tests with one name', () => {
    const report = JSON.stringify({
      startTime: 1,
      testResults: [
        {
          name: 'sum.test.ts',
          assertionResults: ['failed', 'passed', 'passed'].map((status) => ({
            title: 'adds up',
            fullName: 'adds up',
            status,
            failureMessages: status === 'failed' ? ['expected 1 to be 2'] : [],
          })),
        },
      ],
    })
    const first = run(['--write-history'], { files: { 'results-unit.json': report } })
    expect(first.output).toContain('3 tests, 1 failing')
    expect(first.output).toContain('1 to triage')
    const history = first.histories[0]?.history ?? emptyHistory()
    expect(Object.values(history.tests)[0]?.entries).toMatchObject([{ status: 'failed' }])
  })

  /**
   * The end-to-end version of the run-id property. Two invocations over the same
   * reports with no CI number are one run, so the second must leave the history
   * exactly where the first did — which is what `mergeRun`'s idempotency
   * guarantees, and only if the id does not move between them.
   */
  it('counts the same reports as one run however many times it is invoked locally', () => {
    const local = { env: {} }
    const first = run(['--write-history'], local)
    const second = run(['--write-history'], {
      ...local,
      history: first.histories[0]?.history ?? emptyHistory(),
    })

    expect(first.histories[0]?.history).toEqual(second.histories[0]?.history)
    const record = Object.values(second.histories[0]?.history.tests ?? {})[0]
    expect(record?.totalRuns).toBe(1)
    expect(record?.entries).toHaveLength(1)
  })

  it('passes the scoring options through', () => {
    const result = run(['--half-life', '1', '--cap', '3', '--write-history'])
    expect(result.code).toBe(0)
    for (const record of Object.values(result.histories[0]?.history.tests ?? {})) {
      expect(record.entries.length).toBeLessThanOrEqual(3)
    }
  })
})

/** Before #453 these runs had "nothing to triage". */
describe('a run that broke outside its tests', () => {
  const noServer = readFileSync(
    join(root, 'tests/fixtures/reporters/playwright-1.66.0.no-server.json'),
    'utf8',
  )
  const broken = () => run(['--write-history'], { files: { 'results.json': noServer } })

  it('is there to triage, with this run as all of its history', () => {
    const [test] = analysisFrom(broken()).tests
    expect(test?.result.error?.message).toContain('config.webServer was not able to start')
    expect(test?.signal).toMatchObject({ statusHistory: 'F', consecutiveFailures: 1, isNew: true })
  })

  /** It is on record only when it happens, so every record of it would be a failure. */
  it('is not written into the history', () => {
    expect(broken().histories[0]?.history.tests).toEqual({})
  })
})

describe('when it cannot do its job', () => {
  const quiet = <T>(body: () => T): { value: T; errors: string } => {
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    try {
      return { value: body(), errors: errors.join('\n') }
    } finally {
      spy.mockRestore()
    }
  }

  /** Exit 2, and before any report is read: nothing is analysed and no history is written. */
  it('stops on a flag it does not understand, before it reads or writes anything', () => {
    const { value, errors } = quiet(() => run(['--cap', '0', '--write-history']))
    expect(value.code).toBe(2)
    expect(value.written).toEqual({})
    expect(value.histories).toEqual([])
    expect(value.output).toBe('')
    expect(errors).toContain('--cap must be a whole number of 1 or more, got "0"')
    expect(errors).toContain(USAGE)
  })

  /** A default that is absent is a suite that did not run in this job. */
  it('skips a default report that is not there', () => {
    const result = run([], { files: { 'results-unit.json': vitestReport } })
    expect(result.code).toBe(0)
    expect(result.output).not.toContain('results.json (playwright)')
  })

  /** A path somebody typed is a mistake worth stopping for. */
  it('fails on a named report that is not there', () => {
    const { value, errors } = quiet(() => run(['--report', 'nope.json']))
    expect(value.code).toBe(1)
    expect(errors).toContain('nope.json does not exist')
  })

  it('fails, and says what it looked for, when no report exists at all', () => {
    const { value, errors } = quiet(() => run([], { files: {} }))
    expect(value.code).toBe(1)
    expect(errors).toContain('results.json')
    expect(errors).toContain('--report')
  })

  it('fails on a report that is not JSON', () => {
    const { value, errors } = quiet(() =>
      run(['--report', 'x.json'], { files: { 'x.json': '{oh no' } }),
    )
    expect(value.code).toBe(1)
    expect(errors).toContain('not valid JSON')
  })

  it('fails on JSON that is not a report either reporter wrote', () => {
    const { value, errors } = quiet(() =>
      run(['--report', 'x.json'], { files: { 'x.json': '{"hello":"world"}' } }),
    )
    expect(value.code).toBe(1)
    expect(errors).toContain('neither a Playwright nor a Vitest')
  })

  /**
   * A permission error or a full disk is not a cache-shaped problem, and
   * swallowing it would hide a real fault behind a warning nobody reads.
   */
  it('fails on a history error that is not about the file’s contents', () => {
    const { value, errors } = quiet(() =>
      run([], {
        loadHistory: () => {
          throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
        },
      }),
    )
    expect(value.code).toBe(1)
    expect(errors).toContain('permission denied')
  })
})

describe('a history that cannot be used', () => {
  const unreadable = (reason: 'unparsable' | 'invalid' | 'version') => () => {
    throw new HistoryUnreadableError('.flakemetry/history.json', reason, 'why')
  }

  /**
   * Cache eviction is an expected operating condition, and so is the corrupt
   * file a killed job used to leave behind. Failing here turns a cache problem
   * into a red pipeline on a run with perfectly good reports to describe.
   */
  it('does not stop the run', () => {
    const result = run([], { loadHistory: unreadable('unparsable') })
    expect(result.code).toBe(0)
    expect(analysisFrom(result).tests.length).toBeGreaterThan(0)
  })

  it('says so, in the log and in the document', () => {
    const result = run([], { loadHistory: unreadable('invalid') })
    expect(result.output).toContain('could not be read (invalid)')
    expect(analysisFrom(result).historySource).toBe('unreadable')
  })

  /**
   * The other direction is the worse one: reading a broken file as "no history
   * yet" and producing a confident, thin analysis that says nothing went wrong.
   */
  it('is never confused with there being no history', () => {
    expect(analysisFrom(run([], { loadHistory: unreadable('version') })).historySource).toBe(
      'unreadable',
    )
    expect(analysisFrom(run([])).historySource).toBe('missing')
  })

  it('names the fallback rather than only the failure', () => {
    const { output } = run([], { loadHistory: unreadable('unparsable') })
    expect(output).toContain('every test reads as new')
    expect(output).toContain('within-run retry evidence')
  })

  it('shows it in the summary line too, where it will actually be read', () => {
    expect(run([], { loadHistory: unreadable('unparsable') }).output).toContain(
      'history unreadable',
    )
  })

  /** The next run on main repairs the cache rather than tripping over it again. */
  it('is replaced when the run is allowed to write history', () => {
    const result = run(['--write-history'], { loadHistory: unreadable('unparsable') })
    expect(result.histories).toHaveLength(1)
    expect(Object.keys(result.histories[0]?.history.tests ?? {}).length).toBeGreaterThan(0)
    expect(result.output).toContain('replaced by this run')
  })

  it('says nothing about replacing it on a job that may not write', () => {
    expect(run([], { loadHistory: unreadable('unparsable') }).output).not.toContain('replaced')
  })
})

describe('running with no history at all', () => {
  const result = run([])

  it('produces a full analysis rather than a reduced one', () => {
    expect(result.code).toBe(0)
    expect(analysisFrom(result).tests.length).toBeGreaterThan(0)
  })

  /** A cache miss is Tuesday: seven idle days, or a first run on a new branch. */
  it('marks every test as new, and the document as having read nothing', () => {
    const analysis = analysisFrom(result)
    expect(analysis).toMatchObject({
      historyAvailable: false,
      historyDepth: 0,
      historySource: 'missing',
    })
    expect(analysis.tests.every((t) => t.signal.isNew)).toBe(true)
  })

  /**
   * The evidence that survives a cache miss. A test that failed and passed
   * inside one run alternated where the pass/fail sequence cannot show it, which
   * is the whole of `determinism` when there is no sequence to read.
   */
  it('keeps the within-run retry evidence, which is all determinism has left', () => {
    const analysis = analysisFrom(result)
    const retried = analysis.tests.filter((t) => t.result.flakyWithinRun)
    for (const test of retried) {
      expect(test.signal.flakinessScore, test.result.testId).toBeGreaterThan(0)
    }
    // A one-run history scores zero without it, so the assertion above is only
    // meaningful if the flag is what lifted them.
    for (const test of analysis.tests.filter((t) => !t.result.flakyWithinRun)) {
      expect(test.signal.flakinessScore, test.result.testId).toBe(0)
    }
  })

  it('does not pretend the history was read', () => {
    expect(result.output).toContain('no history')
  })
})

describe('the summary line', () => {
  const analysis = (tests: AnalysedTest[], over: Partial<Analysis> = {}): Analysis => ({
    schemaVersion: 1,
    runId: 'r',
    commitSha: 'abc1234',
    branch: 'main',
    analysedAt: '2026-08-18T00:00:00.000Z',
    historyAvailable: true,
    historyDepth: 4,
    tests,
    ...over,
  })

  it('says there is no history rather than printing a depth of zero', () => {
    const line = summarise(analysis([], { historyAvailable: false, historyDepth: 0 }))
    expect(line).toContain('no history')
    expect(line).toContain('every test reads as new')
  })

  it('states the depth when there is one', () => {
    expect(summarise(analysis([]))).toContain('4 runs of history')
  })
})
