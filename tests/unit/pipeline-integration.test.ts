import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CassetteTransport,
  DEGRADATIONS,
  TokenBudget,
  escapeAgentText,
  runPipeline,
  type TriagedTest,
} from '@sentra/agents'
import { CURRENT_PROMPT } from '@sentra/prompts'
import { unreachable } from '@sentra/eval'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { GitReader } from '../../agents/git.js'
import { main } from '../../agents/run.js'
import type { ModelRequest, ModelResponse, Transport } from '../../agents/transport.js'
import { MetricsSnapshotSchema } from '../../eval/gate.js'

/**
 * `agents/run.ts`, end to end, against committed fixtures.
 *
 * The unit tests cover each agent. This covers the wiring between them, which is
 * where the interesting bugs live — ordering, budget accounting, threshold
 * gating, partial failure — and it is the whole of M7's exit criterion.
 *
 * **No network, no key, no cost.** Not by policy but by construction: the
 * transport handed in throws on any call it was not scripted for, and a second
 * test hands in one that throws on *every* call, so a code path that reached out
 * would fail rather than quietly work on somebody's machine and not in CI.
 *
 * Two kinds of run. The last part of this file replays the bundled demo run from
 * the recorded answers of all three agents, with no transport handed in at all:
 * that is the exit criterion, and the only place real model responses meet the
 * report writer. The rest use a scripted transport, because what they are about
 * is what a recording cannot be asked for — a call that fails part-way, a budget
 * that runs out, eleven failures in one run.
 */

vi.setConfig({ testTimeout: 15_000 })

const root = fileURLToPath(new URL('../..', import.meta.url))
const fixture = (name: string): string =>
  readFileSync(join(root, `tests/fixtures/pipeline/${name}.analysis.json`), 'utf8')

const METRICS = 'eval/metrics.json'

const CLASSIFICATION = {
  owner: 'app_code',
  determinism: 'intermittent',
  confidence: 0.91,
  reasoning: 'the diff changes the reducer the failing assertion reads',
  evidence: ['expected 1 to equal 2'],
}

/** Answers triage; refuses anything else, so an unexpected call is a failure and not a default. */
const scripted = (
  reply: unknown = CLASSIFICATION,
  fail?: (n: number) => Error | undefined,
): Transport & { calls: number } => {
  const transport = {
    calls: 0,
    countInputTokens: () => Promise.resolve(1_000),
    send: (request: ModelRequest): Promise<ModelResponse> => {
      transport.calls += 1
      const failure = fail?.(transport.calls)
      if (failure !== undefined) return Promise.reject(failure)
      if (request.schemaName !== 'classification') {
        return Promise.reject(new Error(`unscripted call: ${request.schemaName}`))
      }
      return Promise.resolve({
        raw: reply,
        stopReason: 'end_turn' as const,
        model: 'claude-opus-5',
        usage: { inputTokens: 1_000, outputTokens: 200 },
      })
    },
  }
  return transport
}

/**
 * The checkout, with nothing in it. The diff is the commit under test, and a
 * fixture run is not a commit — reading this repository's own history here would
 * make the prompt depend on whichever commit the suite happens to run at.
 */
const noChange: GitReader = {
  diff: () => Promise.resolve(''),
  log: () => Promise.resolve([]),
  show: () => Promise.resolve(''),
  fileAtRef: () => Promise.resolve(null),
}

interface Run {
  code: number
  report: string | undefined
  files: string[]
  calls: number
}

const run = async (
  name: string,
  over: {
    transport?: Transport & { calls: number }
    argv?: string[]
    env?: NodeJS.ProcessEnv
    /** Let the run see the metrics committed on this branch. */
    metrics?: boolean
  } = {},
): Promise<Run> => {
  const transport = over.transport ?? scripted()
  const written: Record<string, string> = {}
  const code = await main(over.argv ?? [], {
    env: over.env ?? { ANTHROPIC_API_KEY: 'test' },
    read: (p) =>
      p === 'analysis.json'
        ? fixture(name)
        : p === METRICS
          ? readFileSync(join(root, METRICS), 'utf8')
          : '',
    exists: (p) => p === 'analysis.json' || (over.metrics === true && p === METRICS),
    write: (p, contents) => {
      written[p] = contents
    },
    log: () => undefined,
    cassetteCount: () => 0,
    git: () => noChange,
    transport,
  })
  return { code, report: written['report.md'], files: Object.keys(written), calls: transport.calls }
}

describe('a run with nothing wrong', () => {
  it('makes no calls, writes no file, and exits 0', async () => {
    const result = await run('green')
    expect(result).toMatchObject({ code: 0, calls: 0, files: [] })
    expect(result.report).toBeUndefined()
  })
})

describe('a run with one failure', () => {
  it('classifies exactly the failure, not the passing test beside it', async () => {
    const result = await run('one-failure')
    expect(result.code).toBe(0)
    expect(result.calls).toBe(1)
    expect(result.report).toContain('board › case 1')
    expect(result.report).not.toContain('board › case 2')
  })

  it('reports the quadrant it was told', async () => {
    expect((await run('one-failure')).report).toContain('**app_code+intermittent** 1')
  })

  it('writes exactly its two outputs', async () => {
    expect((await run('one-failure')).files.sort()).toEqual(['otel-spans.json', 'report.md'])
  })

  it('carries the header, the table and the footer', async () => {
    const report = (await run('one-failure')).report ?? ''
    expect(report).toContain('## Flaky-test triage')
    expect(report).toContain('| Test | Quadrant | Confidence | Reason |')
    expect(report).toContain('has not been scored yet')
  })
})

describe('a run where one failure is older than the run', () => {
  it('counts it as debt, and lists it apart from the new failure', async () => {
    const result = await run('long-lived')
    const [, debt = ''] = (result.report ?? '').split('<summary>Flaky debt')

    expect(result.code).toBe(0)
    expect(result.calls).toBe(2)
    expect(result.report).toContain('**1 of 2** failed before this run too')
    expect(result.report).toContain('<summary>Flaky debt (1)</summary>')
    expect(debt).toContain('board › case 1 | 2026-06-03 | 40 | PPPFPF |')
    expect(debt).not.toContain('board › case 2')
  })

  it('says nothing about debt for a failure with no date', async () => {
    const report = (await run('one-failure')).report ?? ''
    expect(report).not.toContain('Flaky debt')
    expect(report).not.toContain('failed before this run')
  })
})

describe('the footer, against the metrics committed on this branch', () => {
  /**
   * Read through the eval gate's own schema, so a snapshot the gate accepts and
   * the report silently refuses — and quietly reverts to "not scored" over —
   * fails here rather than on a pull request nobody looks at twice.
   */
  const committed = MetricsSnapshotSchema.parse(
    JSON.parse(readFileSync(join(root, METRICS), 'utf8')),
  )
  const figure = `Measured accuracy of this classifier: ${String(Math.round(committed.joint.point * 100))}% joint`

  it('quotes the committed figure on the run it describes, and only there', async () => {
    const baseline = (await run('one-failure', { env: {}, metrics: true })).report ?? ''
    const model = (await run('one-failure', { metrics: true })).report ?? ''

    expect(baseline.includes(figure)).toBe(committed.classifier === 'baseline')
    expect(model.includes(figure)).toBe(
      committed.classifier === 'agent' && committed.promptVersion === CURRENT_PROMPT.triage,
    )
  })
})

describe('a run with many failures', () => {
  /**
   * Eleven, not the nine that failed. `selectForTriage` also picks a test that
   * passed while it is still alternating with a live failure streak — which is
   * the point of the clause, and a fixture that avoided it would be testing a
   * narrower pipeline than the real one.
   */
  it('classifies every one of them', async () => {
    const result = await run('many-failures')
    expect(result.code).toBe(0)
    expect(result.calls).toBe(11)
    expect(result.report).toContain('**app_code+intermittent** 11')
  })

  /**
   * Deterministic ordering regardless of completion order, which is what makes a
   * report worth reading twice. Two runs of the same fixture are byte-identical.
   */
  it('produces the same document twice', async () => {
    const [a, b] = await Promise.all([run('many-failures'), run('many-failures')])
    expect(a.report).toBe(b.report)
  })
})

describe('a run that exhausts its budget', () => {
  it('still writes a report, and says which tests were never reached', async () => {
    const result = await run('many-failures', { argv: ['--budget', '3000'] })
    expect(result.code).toBe(0)
    expect(result.report).toContain('unclassified')
    expect(result.report).toContain('never reached')
  })

  it('stops calling once the budget refuses', async () => {
    const result = await run('many-failures', { argv: ['--budget', '3000'] })
    expect(result.calls).toBeLessThan(9)
  })
})

describe('a run where a call fails part-way through', () => {
  /**
   * The pipeline analyses CI failures; being unavailable exactly when CI is
   * unhealthy would be a poor joke.
   */
  it('delivers every other classification and one honest gap', async () => {
    const result = await run('many-failures', {
      transport: scripted(CLASSIFICATION, (n) =>
        n === 4 ? new Error('429 rate limited') : undefined,
      ),
    })
    expect(result.code).toBe(0)
    expect(result.report).toContain('429 rate limited')
    expect(result.report).toContain('**app_code+intermittent** 10')
  })
})

describe('no network, by construction', () => {
  /**
   * Stronger than "no network call occurred": a transport that throws on every
   * call means a code path that reached out would fail here rather than working
   * quietly on somebody's machine and not in CI.
   */
  it('a transport that refuses everything still produces a report and exit 0', async () => {
    const refusing = scripted(CLASSIFICATION, () => new Error('no network in this test'))
    const result = await run('many-failures', { transport: refusing })
    expect(result.code).toBe(0)
    expect(result.files.sort()).toEqual(['otel-spans.json', 'report.md'])
    expect(result.report).toContain('no network in this test')
  })
})

/**
 * M7's exit criterion: `agents:analyze` turns a fixture `analysis.json` into a
 * `report.md`, in replay mode.
 *
 * The fixture is the bundled demo run, because it is the one whose answers are
 * recorded for all three agents. Everything from the command down is the real
 * thing: the mode is read from the environment, the recordings are the committed
 * files, and no transport is passed in, so a request nobody recorded is a miss
 * and a visible gap.
 *
 * Nothing here says which test gets which verdict, or at what confidence. The
 * answers are recorded again whenever the prompt or the model changes, and what
 * has to survive that is the shape: every qualified verdict has its hypothesis
 * and its fix, and no other verdict has either.
 */
describe('the whole run, replayed from recorded answers', () => {
  const demo = (path: string): string => readFileSync(join(root, 'demo', path), 'utf8')

  /** The commit under test is the bundled one, not the one the suite runs at. */
  const bundledChange: GitReader = {
    ...noChange,
    diff: () => Promise.resolve(demo('diff.patch')),
  }

  /** The committed metrics, with the one field these runs vary. */
  const metricsAt = (threshold?: number | null): string => {
    const committed = JSON.parse(readFileSync(join(root, METRICS), 'utf8')) as object
    return JSON.stringify({
      ...committed,
      ...(threshold === undefined ? {} : { rootCauseThreshold: threshold }),
    })
  }

  const replay = async (metrics: string): Promise<{ code: number; report: string }> => {
    // The checkout the failures came from is the bundle's, under this directory.
    const bundled = (path: string): string | null => {
      const here = `${process.cwd()}/`
      const source = join(root, 'demo/sources', path.slice(here.length))
      return path.startsWith(here) && existsSync(source) ? source : null
    }
    let report = ''
    const code = await main([], {
      env: { SENTRA_REPLAY: '1' },
      read: (path) => {
        if (path === 'analysis.json') return demo('analysis.json')
        if (path === METRICS) return metrics
        return readFileSync(bundled(path) ?? path, 'utf8')
      },
      exists: (path) => path === 'analysis.json' || path === METRICS || bundled(path) !== null,
      write: (path, contents) => {
        if (path === 'report.md') report = contents
      },
      log: () => undefined,
      git: () => bundledChange,
    })
    return { code, report }
  }

  /** What the recordings hold, read by the pipeline itself at a threshold of zero. */
  let recorded: TriagedTest[] = []
  beforeAll(async () => {
    const { RECORD_THRESHOLD, demoPipeline, loadBundle } = await import('../../scripts/demo.js')
    const bundle = loadBundle((path) => readFileSync(join(root, path), 'utf8'))
    const transport = new CassetteTransport(unreachable(), { mode: 'replay' })
    const { triaged } = await runPipeline(
      bundle.analysis,
      demoPipeline(bundle, transport, {
        threshold: RECORD_THRESHOLD,
        budget: new TokenBudget(Number.MAX_SAFE_INTEGER),
      }),
    )
    recorded = triaged
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  const hypotheses = (report: string): number => report.split('**Hypothesis** (').length - 1
  const fixes = (report: string): number => report.split('**Suggested fix:**').length - 1
  const qualified = (threshold: number): TriagedTest[] =>
    recorded.filter(
      ({ classification }) =>
        classification?.owner === 'app_code' && classification.confidence >= threshold,
    )

  it('has an application failure to explain, or the rest of this proves nothing', () => {
    expect(qualified(0).length).toBeGreaterThan(0)
  })

  it('writes the header, the table, a finding with its hypothesis and fix, and the footer', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('the run reached the network')
    })
    const { code, report } = await replay(metricsAt(0))

    expect(code).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(report.startsWith('<!-- sentra:report -->\n## Flaky-test triage')).toBe(true)
    const rows = report.split('\n').filter((line) => line.trim().startsWith('| tests/'))
    expect(rows).toHaveLength(recorded.length)

    for (const { test, rootCause, fixSuggestion } of qualified(0)) {
      const [, after = ''] = report.split(`\n### ${test.result.title}\n`)
      const [section = ''] = after.split(/\n#{2,3} |\n---\n/)
      const parts = [
        `**Hypothesis** (${rootCause?.mechanism ?? 'missing'}, confidence`,
        escapeAgentText(rootCause?.hypothesis ?? 'missing'),
        `**Suggested fix:** ${escapeAgentText(fixSuggestion?.summary ?? 'missing')}`,
        escapeAgentText(fixSuggestion?.risks[0] ?? 'missing'),
      ]
      const found = parts.map((part) => section.indexOf(part))
      expect(found).not.toContain(-1)
      expect(found).toEqual([...found].sort((a, b) => a - b))
    }

    for (const version of Object.values(CURRENT_PROMPT)) expect(report).toContain(version)
    expect(report).toContain('Measured accuracy of this classifier')
  })

  /** The line is drawn at a verdict the recordings hold, so there is always one on it. */
  it('explains the verdicts at or above the threshold in the metrics, and no others', async () => {
    const threshold = Math.max(...qualified(0).map((row) => row.classification?.confidence ?? 0))
    const { report } = await replay(metricsAt(threshold))
    expect(hypotheses(report)).toBe(qualified(threshold).length)
    expect(fixes(report)).toBe(qualified(threshold).length)
  })

  it('explains none when the metrics support no threshold', async () => {
    const { report } = await replay(metricsAt(null))
    expect(hypotheses(report) + fixes(report)).toBe(0)
    expect(report).not.toContain(CURRENT_PROMPT['root-cause'])
  })

  /** Whatever the committed number is: every answer it can ask for is recorded. */
  it('has no gap at the threshold committed on this branch', async () => {
    const { report } = await replay(metricsAt())
    expect(report).not.toContain('unclassified')
    expect(report).not.toContain(DEGRADATIONS.unexplained(1))
    expect(report).not.toMatch(/\*\*No (root cause|suggested fix)\*\*/)
  })
})
