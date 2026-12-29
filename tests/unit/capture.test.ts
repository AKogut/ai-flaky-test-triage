import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  latestFailures,
  ordered,
  parseArgs,
  reportRoot,
  signalFrom,
  suggestName,
  withoutComments,
  main,
  usage,
  UsageError,
} from '../../scripts/capture.js'
import { ClassificationInputSchema } from '@sentra/contracts'
import type { FixturePayload, TestResult, TestRun } from '@sentra/contracts'
import { zip } from './zip-file.js'

/**
 * The capture command, which turns real reports into dataset payloads.
 *
 * The thing it must never do is guess a label, and the thing it must always do
 * is leave the evidence alone apart from the two normalisations the dataset
 * requires. Both are checked here; the tool's real proving ground was pointing
 * it at nine downloaded CI reports, which is what found the two defects the
 * comments in it now describe.
 */

const result = (over: Partial<TestResult> = {}): TestResult => ({
  testId: 'tests/e2e/board.spec.ts›shows a row',
  title: 'shows a row',
  file: 'tests/e2e/board.spec.ts',
  status: 'failed',
  attempts: 1,
  flakyWithinRun: false,
  durationMs: 12,
  annotations: [],
  ...over,
})

const run = (results: TestResult[], startedAt = '2026-08-01T00:00:00.000Z'): TestRun => ({
  runId: 'r',
  commitSha: 'abc1234',
  branch: 'main',
  startedAt,
  durationMs: 1,
  source: 'playwright',
  results,
})

describe('the arguments', () => {
  it('reads every flag it documents', () => {
    expect(parseArgs(['--report', 'r.json', '--test', 'a title', '--dir', 'out', '--all'])).toEqual(
      { report: 'r.json', test: 'a title', dir: 'out', all: true },
    )
  })

  it('refuses a flag with nothing after it rather than swallowing the next one', () => {
    expect(() => parseArgs(['--report'])).toThrow(new UsageError('--report needs a path'))
  })

  /** A mistyped `--dir` used to write into the real dataset and say nothing (#316). */
  it.each([
    ['--dri out', 'unknown flag "--dri"'],
    ['results.json', 'unexpected argument "results.json"'],
    ['--report --all', '--report needs a path'],
    ['--all=yes', '--all takes no value'],
    ['--dir=', '--dir needs a path'],
    ['--report r.json --test', '--test needs a title'],
  ])('refuses "%s"', (line, message) => {
    const refused = () => parseArgs(line.split(' '))
    expect(refused).toThrow(UsageError)
    expect(refused).toThrow(message)
  })

  it('reads --flag=value as it reads --flag value', () => {
    const inline = parseArgs(['--report=r.json', '--dir=out', '--test=a title', '--all'])
    const spaced = parseArgs(['--report', 'r.json', '--dir', 'out', '--test', 'a title', '--all'])
    expect(inline).toEqual(spaced)
    expect(inline).toEqual({ report: 'r.json', dir: 'out', test: 'a title', all: true })
  })

  it('reads where the test sources are, in both forms', () => {
    expect(parseArgs(['--repository-root', '../suite'])).toEqual({ repositoryRoot: '../suite' })
    expect(parseArgs(['--repository-root=../suite'])).toEqual({ repositoryRoot: '../suite' })
  })

  it('takes a title that starts with two dashes inline, and the last value of a flag', () => {
    expect(parseArgs(['--test=--all'])).toEqual({ test: '--all' })
    expect(parseArgs(['--dir', 'one', '--dir=two'])).toEqual({ dir: 'two' })
  })

  it('names every flag it accepts in the usage text', () => {
    for (const flag of ['--report', '--history', '--test', '--dir', '--repository-root']) {
      expect(usage()).toContain(`${flag} `)
      expect(() => parseArgs([flag])).toThrow(`${flag} needs a`)
    }
    expect(usage()).toContain('--all')
  })
})

describe('choosing what to capture', () => {
  /**
   * The first version took the newest report's failures, which is too narrow: a
   * suite with five specs that can fail produces a different two or three per
   * run, so the rest needed hand-truncated directories to reach.
   */
  it('takes each test’s most recent failure, not only the newest run’s', () => {
    const runs = [
      run([result({ testId: 'a', status: 'failed' }), result({ testId: 'b', status: 'passed' })]),
      run([result({ testId: 'a', status: 'passed' }), result({ testId: 'b', status: 'failed' })]),
    ]
    expect(
      latestFailures(runs)
        .map((c) => c.result.testId)
        .sort(),
    ).toEqual(['a', 'b'])
  })

  /** A history that ran past the failure would describe a future the classifier could not see. */
  it('stops the history at the run being captured', () => {
    const runs = [
      run([result({ testId: 'a', status: 'passed' })]),
      run([result({ testId: 'a', status: 'failed' })]),
      run([result({ testId: 'a', status: 'passed' })]),
    ]
    expect(latestFailures(runs)[0]?.history).toBe('PF')
  })

  it('skips runs the test does not appear in, because a spec has a first day', () => {
    const runs = [run([]), run([result({ status: 'failed' })])]
    expect(latestFailures(runs)[0]?.history).toBe('F')
  })

  it('takes the timestamps from the runs rather than from the clock', () => {
    const runs = [
      run([result({ testId: 'a', status: 'passed' })], '2026-08-01T00:00:00.000Z'),
      run([result({ testId: 'a', status: 'failed' })], '2026-08-02T00:00:00.000Z'),
    ]
    expect(latestFailures(runs)[0]).toMatchObject({
      firstSeenAt: '2026-08-01T00:00:00.000Z',
      lastPassedAt: '2026-08-01T00:00:00.000Z',
    })
  })

  it('reports no last pass when there has never been one', () => {
    expect(latestFailures([run([result({ status: 'failed' })])])[0]?.lastPassedAt).toBeNull()
  })

  it('takes the copy that failed of a test that ran several times', () => {
    const runs = [run([result({ status: 'passed' }), result({ status: 'failed' })])]
    expect(latestFailures(runs)[0]).toMatchObject({ history: 'F', result: { status: 'failed' } })
  })

  it('finds nothing when nothing failed', () => {
    expect(latestFailures([run([result({ status: 'passed' })])])).toEqual([])
  })
})

describe('the signal', () => {
  it('scores a fully alternating history at 1 and an unbroken one at 0', () => {
    expect(signalFrom('FPFPF').flakinessScore).toBe(1)
    expect(signalFrom('FFFFF').flakinessScore).toBe(0)
  })

  /** "How much it alternates", not "how often it fails" — a test that always fails is broken. */
  it('does not confuse a broken test with an unstable one', () => {
    expect(signalFrom('FFFFFFFF').flakinessScore).toBeLessThan(
      signalFrom('PFPFPPFF').flakinessScore,
    )
  })

  it('counts the failures at the end, which is what the streak rule reads', () => {
    expect(signalFrom('PPFF').consecutiveFailures).toBe(2)
    expect(signalFrom('FFPP').consecutiveFailures).toBe(0)
  })

  it('scores a single run at zero rather than dividing by nothing', () => {
    expect(signalFrom('F')).toMatchObject({ flakinessScore: 0, totalRuns: 1 })
  })
})

describe('the checkout the report came from', () => {
  /**
   * Not the checkout this command runs in. The two are the same locally and are
   * not the same for a report downloaded from CI, which is the case that matters
   * and the one that broke this the first time it was used for real.
   */
  it('is read from the report', () => {
    expect(reportRoot({ config: { rootDir: '/home/runner/work/x/x' } })).toBe(
      '/home/runner/work/x/x',
    )
  })

  it('is empty rather than guessed when the report does not say', () => {
    expect(reportRoot({})).toBe('')
    expect(reportRoot({ config: { rootDir: 7 } })).toBe('')
  })
})

describe('the payload it writes', () => {
  it('strips comments from the captured source', () => {
    const source = ['/** why this fails */', 'const a = 1 // and here', '// a whole line', 'b()']
    expect(withoutComments(source.join('\n'))).toBe('const a = 1 // and here\nb()')
  })

  it('takes no code out between two globs', () => {
    const source = [
      "await page.route('**/api/*', stub)",
      "await page.goto('/') // it's the board",
      '/* why this fails */',
      "await page.route('**/img/*', stub)",
      'await page.route(`**/*`, stub)',
    ]
    const kept = source.filter((line) => !line.startsWith('/*'))
    expect(withoutComments(source.join('\n')).split('\n').filter(Boolean)).toEqual(kept)
  })

  it('suggests a name from the file and the title, in kebab case', () => {
    expect(suggestName(result({ file: 'tests/e2e/board.spec.ts', title: 'Shows a Row!' }))).toBe(
      'board-shows-a-row',
    )
  })

  it('orders reports by the number in the filename, not by string order', () => {
    expect(ordered(['run-10.json', 'run-2.json', 'notes.txt'])).toEqual([
      'run-2.json',
      'run-10.json',
    ])
  })
})

describe('the command', () => {
  const report = {
    config: { rootDir: '/ci/checkout' },
    stats: { startTime: '2026-08-01T00:00:00.000Z', duration: 5 },
    suites: [
      {
        title: 'board.spec.ts',
        file: 'tests/e2e/board.spec.ts',
        specs: [
          {
            title: 'shows a row',
            file: 'tests/e2e/board.spec.ts',
            tests: [
              {
                status: 'unexpected',
                annotations: [],
                results: [
                  {
                    status: 'failed',
                    duration: 9,
                    retry: 0,
                    error: { message: 'at /ci/checkout/tests/e2e/board.spec.ts:3:1' },
                    attachments: [
                      {
                        name: 'error-context',
                        path: '/ci/checkout/test-results/board/error-context.md',
                      },
                      { name: 'trace', path: '/ci/checkout/test-results/board/trace.zip' },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  }

  const capture = (
    argv: string[],
    over: { exists?: (path: string) => boolean } = {},
  ): { code: number; written: Record<string, string>; output: string } => {
    const written: Record<string, string> = {}
    const lines: string[] = []
    const code = main(argv, {
      read: () => JSON.stringify(report),
      list: () => ['run-1.json'],
      write: (path, contents) => {
        written[path] = contents
      },
      exists: over.exists ?? (() => false),
      log: (message) => lines.push(message),
      now: () => '2026-08-01T00:00:00.000Z',
    })
    return { code, written, output: lines.join('\n') }
  }

  const refused = (argv: string[]): { code: number; calls: string[]; errors: string } => {
    const calls: string[] = []
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    try {
      const code = main(argv, {
        read: () => {
          calls.push('read')
          return JSON.stringify(report)
        },
        list: () => {
          calls.push('list')
          return ['run-1.json']
        },
        write: () => {
          calls.push('write')
        },
        exists: () => false,
        log: () => undefined,
      })
      return { code, calls, errors: errors.join('\n') }
    } finally {
      spy.mockRestore()
    }
  }

  it('writes one payload per failure', () => {
    const { code, written } = capture(['--report', 'r.json', '--all', '--dir', 'out'])
    expect(code).toBe(0)
    expect(Object.keys(written)).toEqual(['out/board-shows-a-row.run.json'])
  })

  /** A name is 60 characters at most, and the first two here differ after them. */
  it('gives every failure a file of its own, and its source where the suite has a `testDir`', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-capture-'))
    mkdirSync(join(dir, 'tests'))
    writeFileSync(join(dir, 'tests/pay.spec.ts'), 'the source')
    const long = 'checkout with a saved card for a returning customer who'
    const specs = ['pays', 'leaves'].map((does) => ({
      title: `${long} ${does}`,
      file: 'pay.spec.ts',
      tests: [
        { status: 'unexpected', results: [{ status: 'failed', duration: 1, retry: 0, error: {} }] },
      ],
    }))
    const written: Record<string, string> = {}
    const code = main(['--report', 'r.json', '--all', '--dir', 'out', '--repository-root', dir], {
      read: (path) =>
        path === 'r.json'
          ? JSON.stringify({
              config: { rootDir: '/ci/shop/tests' },
              stats: report.stats,
              suites: [{ title: 'pay.spec.ts', file: 'pay.spec.ts', specs }],
            })
          : 'the source',
      write: (path, contents) => {
        written[path] = contents
      },
      exists: (path) => path.startsWith(dir),
      log: () => undefined,
      now: () => '2026-08-01T00:00:00.000Z',
    })
    expect(code).toBe(0)
    const payloads = Object.values(written).map((text) => JSON.parse(text) as FixturePayload)
    expect(payloads).toHaveLength(2)
    expect(payloads[1]?.name).toBe(`${payloads[0]?.name ?? ''}-2`)
    expect(payloads.map(({ subject }) => subject.result.file)).toEqual(
      Array(2).fill('tests/pay.spec.ts'),
    )
    expect(payloads.map(({ testSource }) => testSource)).toEqual(Array(2).fill('the source'))
  })

  /** The runner's absolute path reaches a prompt and then a public comment. */
  it('strips the path of the machine that ran the suite', () => {
    const { written } = capture(['--report', 'r.json', '--all', '--dir', 'out'])
    expect(Object.values(written)[0]).not.toContain('/ci/checkout')
    expect(Object.values(written)[0]).toContain('tests/e2e/board.spec.ts:3:1')
  })

  /** A label the tool guessed would make the dataset a record of what the pipeline believes. */
  it('writes no label and says what is left to do by hand', () => {
    const { written, output } = capture(['--report', 'r.json', '--all', '--dir', 'out'])
    expect(Object.values(written)[0]).not.toContain('owner')
    expect(Object.keys(written).some((path) => path.includes('labels'))).toBe(false)
    expect(output).toContain('docs/taxonomy.md')
  })

  /** A payload edited after a good result is invisible in a diff of numbers. */
  it('refuses to overwrite an existing fixture', () => {
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    try {
      expect(capture(['--report', 'r.json', '--all'], { exists: () => true }).code).toBe(1)
    } finally {
      spy.mockRestore()
    }
    expect(errors.join('')).toContain('already exists')
  })

  it('takes the steps of the test from the trace beside the report', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-capture-'))
    mkdirSync(join(dir, 'test-results/board'), { recursive: true })
    const step = { type: 'before', callId: '1', method: 'pw:api', title: 'Navigate' }
    writeFileSync(
      join(dir, 'test-results/board/trace.zip'),
      zip({ name: 'test.trace', text: JSON.stringify(step) }),
    )
    const { written } = capture(['--report', join(dir, 'r.json'), '--all', '--dir', 'out'])
    const payload = JSON.parse(Object.values(written)[0] ?? '{}') as FixturePayload
    expect(payload.subject.result.error?.steps).toBe('1. Navigate')
  })

  /** Repeated runs share a directory of reports, so each run's files are in one of their own. */
  it.each([
    ['one report', '--report', 'r.json', 'test-results/board'],
    ['a history', '--history', 'runs', 'runs/run-2/test-results/board'],
  ])('takes the page from the files of the run it captures: %s', (_name, flag, source, results) => {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-capture-'))
    mkdirSync(join(dir, results), { recursive: true })
    writeFileSync(join(dir, results, 'error-context.md'), '\n```yaml\n- main\n```')
    const written: string[] = []
    const code = main([flag, join(dir, source), '--all', '--dir', 'out'], {
      read: () => JSON.stringify(report),
      list: () => ['run-1.json', 'run-2.json'],
      write: (_path, contents) => written.push(contents),
      exists: () => false,
      log: () => undefined,
      now: () => '2026-08-01T00:00:00.000Z',
    })
    expect(code).toBe(0)
    const payload = JSON.parse(written[0] ?? '{}') as FixturePayload
    expect(payload.subject.result.error?.page).toBe('- main')
  })

  it('reads a directory of reports and builds the history from all of them', () => {
    const written: Record<string, string> = {}
    const code = main(['--history', 'runs', '--all', '--dir', 'out'], {
      read: () => JSON.stringify(report),
      list: () => ['run-2.json', 'run-1.json', 'notes.txt'],
      write: (path, contents) => {
        written[path] = contents
      },
      exists: () => false,
      log: () => undefined,
      now: () => '2026-08-01T00:00:00.000Z',
    })

    expect(code).toBe(0)
    const payload = JSON.parse(Object.values(written)[0] ?? '{}') as {
      historyAvailable: boolean
      subject: { signal: { statusHistory: string; isNew: boolean } }
    }
    // Two reports, both failing, ordered by the number in the filename.
    expect(payload.subject.signal.statusHistory).toBe('FF')
    expect(payload.historyAvailable).toBe(true)
    expect(payload.subject.signal.isNew).toBe(false)
  })

  /**
   * One report is honest and much less useful: with nothing to compare against,
   * the determinism axis has no evidence at all, and the payload says so rather
   * than implying a history it does not have.
   */
  it('marks a single report as having no history to draw on', () => {
    const written: Record<string, string> = {}
    main(['--report', 'r.json', '--all', '--dir', 'out'], {
      read: () => JSON.stringify(report),
      list: () => [],
      write: (path, contents) => {
        written[path] = contents
      },
      exists: () => false,
      log: () => undefined,
      now: () => '2026-08-01T00:00:00.000Z',
    })

    const payload = JSON.parse(Object.values(written)[0] ?? '{}') as {
      historyAvailable: boolean
      subject: { signal: { isNew: boolean } }
      testSource?: string
    }
    expect(payload.historyAvailable).toBe(false)
    expect(payload.subject.signal.isNew).toBe(true)
    // No source either: nothing on disk answers to that path in this test.
    expect(payload.testSource).toBeUndefined()
  })

  /**
   * The pipeline tells the agent what ran earlier in the same worker, and a
   * fixture without it is an easier or a harder question than the real one (#396).
   */
  describe('the tests that ran before it in the same worker', () => {
    interface Ran {
      title: string
      status?: 'passed' | 'failed'
      worker?: number | undefined
      second?: number | undefined
    }

    const reportOf = (tests: Ran[]): unknown => ({
      config: { rootDir: '/ci/checkout' },
      stats: { startTime: '2026-08-01T00:00:00.000Z', duration: 5 },
      suites: [
        {
          title: 'board.spec.ts',
          file: 'tests/e2e/board.spec.ts',
          specs: tests.map(({ title, status = 'passed', worker, second }) => ({
            title,
            file: 'tests/e2e/board.spec.ts',
            tests: [
              {
                status: status === 'passed' ? 'expected' : 'unexpected',
                annotations: [],
                results: [
                  {
                    status,
                    duration: 9,
                    retry: 0,
                    ...(worker === undefined ? {} : { workerIndex: worker }),
                    ...(second === undefined
                      ? {}
                      : { startTime: `2026-08-01T00:00:0${String(second)}.000Z` }),
                    ...(status === 'passed' ? {} : { error: { message: 'one row too many' } }),
                  },
                ],
              },
            ],
          })),
        },
      ],
    })

    const captured = (...reports: unknown[]): { payload: FixturePayload; output: string } => {
      let payload: FixturePayload | undefined
      const lines: string[] = []
      const code = main(['--history', 'runs', '--test', 'counts the rows', '--dir', 'out'], {
        read: (path) => JSON.stringify(reports[Number(/\d+/.exec(path)?.[0])]),
        list: () => reports.map((_report, at) => `run-${String(at)}.json`),
        write: (_path, contents) => {
          payload = JSON.parse(contents) as FixturePayload
        },
        exists: () => false,
        log: (message) => lines.push(message),
      })
      expect(code).toBe(0)
      if (payload === undefined) throw new Error('nothing was written')
      return { payload, output: lines.join('\n') }
    }

    const fails: Ran = { title: 'counts the rows', status: 'failed', worker: 1, second: 5 }

    it('are written oldest first, and no other test is', () => {
      const { payload, output } = captured(
        reportOf([
          { title: 'adds a row', worker: 1, second: 3 },
          { title: 'opens the board', worker: 1, second: 1 },
          { title: 'runs beside it', worker: 0, second: 2 },
          { title: 'runs after it', worker: 1, second: 7 },
          fails,
        ]),
      )
      expect(payload.runContext?.workerIndex).toBe(1)
      expect(payload.runContext?.omitted).toBe(0)
      expect(payload.runContext?.before.map(({ title, status }) => [title, status])).toEqual([
        ['opens the board', 'passed'],
        ['adds a row', 'passed'],
      ])
      expect(output).toContain('2 test(s) before it in the same worker')
    })

    it('come from the run it failed in, not from the newest one', () => {
      const { payload } = captured(
        reportOf([{ title: 'adds a row', worker: 1, second: 3 }, fails]),
        reportOf([
          { title: 'opens the board', worker: 1, second: 1 },
          { ...fails, status: 'passed' },
        ]),
      )
      expect(payload.runContext?.before.map(({ title }) => title)).toEqual(['adds a row'])
    })

    it.each([
      ['worker', { ...fails, worker: undefined }],
      ['start time', { ...fails, second: undefined }],
    ])('are left out when the report has no %s for it', (_what, subject) => {
      const { payload, output } = captured(
        reportOf([{ title: 'adds a row', worker: 1, second: 3 }, subject]),
      )
      expect(payload).not.toHaveProperty('runContext')
      expect(output).toContain('no run context')
    })

    it('are in a shape the classifier takes, and so is their absence', () => {
      for (const subject of [fails, { ...fails, worker: undefined }]) {
        const { name: _name, scenario: _scenario, ...input } = captured(reportOf([subject])).payload
        expect(ClassificationInputSchema.safeParse(input).error).toBeUndefined()
      }
    })
  })

  it('selects one test by a fragment of its title', () => {
    const written: Record<string, string> = {}
    const code = main(['--report', 'r.json', '--test', 'shows a row', '--dir', 'out'], {
      read: () => JSON.stringify(report),
      list: () => [],
      write: (path, contents) => {
        written[path] = contents
      },
      exists: () => false,
      log: () => undefined,
      now: () => '2026-08-01T00:00:00.000Z',
    })
    expect(code).toBe(0)
    expect(Object.keys(written)).toHaveLength(1)
  })

  it('says how much it looked at when nothing matched', () => {
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })

    try {
      expect(capture(['--report', 'r.json', '--test', 'no such test']).code).toBe(1)
    } finally {
      spy.mockRestore()
    }
    expect(errors.join('')).toContain('failed and matched')
    expect(errors.join('')).toContain('1 report(s)')
  })

  /** Exit 2, and before a report is read, a directory listed or a file written. */
  it('stops on a flag it does not understand, before it reads or writes anything', () => {
    const { code, calls, errors } = refused(['--report', 'r.json', '--all', '--dri', 'out'])
    expect(code).toBe(2)
    expect(calls).toEqual([])
    expect(errors).toContain('unknown flag "--dri"')
    expect(errors).toContain(usage())
  })

  /** A mistyped `--test` beside `--all` used to capture every failure. */
  it('stops on a mistyped --test instead of capturing every failure', () => {
    const { code, calls } = refused(['--report', 'r.json', '--tset', 'x', '--all'])
    expect(code).toBe(2)
    expect(calls).toEqual([])
  })

  it('refuses to run without being told what to read', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(capture(['--all']).code).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('refuses to run without being told what to capture', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(capture(['--report', 'r.json']).code).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })
})
