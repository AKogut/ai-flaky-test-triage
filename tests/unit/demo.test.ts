import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BASELINE_MODEL,
  DEGRADATIONS,
  NO_SPEND,
  classifyWithBaseline,
  metricsFileFor,
  renderReport,
  type TriagedTest,
} from '@sentra/agents'
import { parseAnalysis, selectForTriage, type Analysis } from '@sentra/contracts'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { DEMO_DIR, main, OUTPUT, pick, reportInput } from '../../scripts/demo.js'

/**
 * The demo, exercised the way a stranger runs it.
 *
 * This is the README's headline claim, so the tests are about the claim rather
 * than about the code: it finishes, it writes a real report, it says what it
 * ran, and it does not touch the network. The last one is asserted rather than
 * assumed — a demo that quietly reached the API would still look like it worked,
 * right up until somebody without a key tried it.
 */

const written = new Map<string, string>()

const run = (over: Parameters<typeof main>[0] = {}): Promise<number> =>
  main({
    env: { SENTRA_REPLAY: '1' },
    write: (path, contents) => void written.set(path, contents),
    log: () => undefined,
    ...over,
  })

/** The same run on a checkout with no recordings, where the baseline answers instead. */
const unrecorded = (over: Parameters<typeof main>[0] = {}): Promise<number> =>
  run({ cassettes: () => 0, ...over })

/** Everything on disk but the test sources, which changes every question the agent asks. */
const withoutSources = (path: string): string => {
  if (path.includes('sources')) throw new Error('ENOENT')
  return readFileSync(path, 'utf8')
}

const headings = (report: string): string[] =>
  report.split('\n').filter((line) => line.startsWith('## '))

afterEach(() => {
  written.clear()
  vi.restoreAllMocks()
})

describe('running the demo', () => {
  it('completes and writes the report the pipeline writes', async () => {
    expect(await run()).toBe(0)
    const report = written.get(OUTPUT) ?? ''
    expect(report.startsWith('<!-- sentra:report -->\n')).toBe(true)
    expect(headings(report)).toEqual(['## Flaky-test triage'])
  })

  /**
   * Asserted, not assumed. `fetch` is what the SDK reaches for, so replacing it
   * with a throwing stub turns "no network" from a property of the environment
   * into a property of the code.
   */
  it('makes no network call', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('the demo reached the network')
    })
    expect(await run()).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
  })

  /**
   * The stronger version of the same claim: ask the agent something nobody
   * recorded, and replay still cannot fall through to a live request. It fails
   * with a miss instead — which is the behaviour that makes a credential-free
   * run trustworthy rather than lucky.
   */
  it('cannot reach the network even when a recording is missing', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('the demo reached the network')
    })
    await expect(run({ read: withoutSources })).rejects.toThrow(/no cassette for/)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('finishes well inside the thirty seconds the demo promises', async () => {
    const started = Date.now()
    await run()
    expect(Date.now() - started).toBeLessThan(30_000)
  })

  it('classifies every failing and newly-unstable test in the bundle', async () => {
    await run()
    const report = written.get(OUTPUT) ?? ''
    expect(report).toContain('4 failing or newly-unstable tests on `feature/optimistic-updates`')
    // The passing tests are not in the report; there is nothing to triage about them.
    expect(report).not.toContain('rejects an empty title')
  })

  it('says which classifier ran and links the accuracy of it', async () => {
    await run()
    const replayed = written.get(OUTPUT) ?? ''
    expect(replayed).toContain('with the **agent** classifier')
    expect(replayed).not.toContain(DEGRADATIONS.baselineOnly)

    await unrecorded()
    const report = written.get(OUTPUT) ?? ''
    expect(report).toContain('with the **baseline** classifier')
    expect(report).toContain(DEGRADATIONS.baselineOnly)

    for (const either of [replayed, report]) {
      expect(either).toContain('[eval/report.md](eval/report.md)')
      expect(either).toContain('advisory')
      expect(either).toContain('Measured accuracy of this classifier')
    }
  })

  /**
   * A renamed file or a shallow checkout produces this in production too. The
   * bundle then says the source is unavailable rather than pretending it was
   * read and found unremarkable.
   */
  it('carries on when a test source is not on disk', async () => {
    expect(await unrecorded({ read: withoutSources })).toBe(0)
    expect(written.get(OUTPUT)).toContain('## Flaky-test triage')
  })

  it('explains what replay does and does not prove', async () => {
    const lines: string[] = []
    await run({ log: (message) => lines.push(message) })
    expect(lines.join('\n')).toContain('Replay proves the plumbing')
    expect(lines.join('\n')).toContain('not what the model would say')
  })
})

/**
 * The demo's report is the one `agents:analyze` writes, from `renderReport`, so
 * these are about what the demo hands the writer: the run, the classifier that
 * ran, what it cost and the accuracy figure that describes it.
 */
describe('the report it writes', () => {
  const analysis = parseAnalysis(
    JSON.parse(readFileSync(`${DEMO_DIR}/analysis.json`, 'utf8')),
    'analysis.json',
  )
  const diff = readFileSync(`${DEMO_DIR}/diff.patch`, 'utf8')
  const rows: TriagedTest[] = selectForTriage(analysis).map((test) => ({
    test,
    classification: classifyWithBaseline({
      subject: test,
      diff,
      historyAvailable: analysis.historyAvailable,
    }),
  }))
  const baseline = pick('replay', 0)
  const version = loadPrompt(CURRENT_PROMPT.triage).version

  const snapshot = (classifier: 'baseline' | 'agent'): string =>
    JSON.stringify({
      version: 1,
      classifier,
      promptVersion: classifier === 'agent' ? version : null,
      slice: 'dev',
      n: 40,
      joint: { point: 0.5 },
    })

  /** The bundle without its test sources, and the metrics file as the case wants it. */
  const reading = (path: string, metrics: string | null): string => {
    if (path.includes('sources')) throw new Error('ENOENT')
    if (path !== metricsFileFor('baseline')) return readFileSync(path, 'utf8')
    if (metrics === null) throw new Error('ENOENT')
    return metrics
  }

  const reportWith = async (metrics: string | null): Promise<string> => {
    await unrecorded({ read: (path) => reading(path, metrics) })
    return written.get(OUTPUT) ?? ''
  }

  const noticesFor = (over: Partial<Analysis>): readonly string[] =>
    reportInput({ ...analysis, ...over }, baseline, rows, null, NO_SPEND).notices ?? []

  it('is what the report writer makes of the same rows', async () => {
    const metrics = readFileSync(metricsFileFor('baseline'), 'utf8')
    const input = reportInput(analysis, baseline, rows, metrics, NO_SPEND)
    expect(await reportWith(metrics)).toBe(renderReport(input))
    expect(input).toMatchObject({
      triaged: rows,
      model: BASELINE_MODEL,
      spend: NO_SPEND,
      promptVersions: { triage: version },
    })
  })

  it('quotes the measured accuracy of the classifier that ran', async () => {
    const report = await reportWith(snapshot('baseline'))
    expect(report).toContain('**Measured accuracy of this classifier: 50% joint**')
    expect(report).toContain('(baseline heuristic, dev slice, n=40)')
  })

  it('says the classifier has not been scored when there is no metrics file', async () => {
    const report = await reportWith(null)
    expect(report).toContain('**This classifier has not been scored yet.**')
    expect(report).not.toContain('Measured accuracy')
  })

  /** The model's score under a baseline report would be the one line a reader takes on trust. */
  it('says the classifier has not been scored when the metrics are the agent’s', async () => {
    const report = await reportWith(snapshot('agent'))
    expect(report).toContain('**This classifier has not been scored yet.**')
    expect(report).not.toContain('Measured accuracy')
  })

  it('names the agent, and leaves the baseline notice out, when the agent ran', () => {
    const agent = pick('replay', 3)
    const input = reportInput(analysis, agent, rows, snapshot('agent'), NO_SPEND)
    expect(input.model).toBe('the triage agent, replayed from recorded responses')
    expect(input.accuracy).toMatchObject({ classifier: 'agent', promptVersion: version })
    expect(input.notices).toHaveLength(1)
    expect(input.notices?.[0]).toContain('with the **agent** classifier')
    expect(pick('live', 0).model).toBe('the triage agent, live')
  })

  it('says so when the run had no history, or one it could not read', () => {
    expect(noticesFor({})).toHaveLength(2)
    expect(noticesFor({ historyAvailable: false })).toContain(DEGRADATIONS.noHistory)
    expect(noticesFor({ historySource: 'unreadable' })).toContain(DEGRADATIONS.unreadableHistory)
  })
})

/**
 * Test ids, titles and file paths are as attacker-controlled as a classification
 * is — a fork pull request names its own tests. The table shows the id, so the
 * hostile text goes into the id as well as the title.
 */
describe('escaping what the repository wrote', () => {
  const hostile = (text: string): Parameters<typeof main>[0] => ({
    read: (path: string) => {
      const raw = readFileSync(path, 'utf8')
      if (!path.endsWith('analysis.json')) return raw
      const doc = JSON.parse(raw) as {
        tests: { result: { testId: string; title: string }; signal: { testId: string } }[]
      }
      const first = doc.tests[0]
      if (first) {
        first.result.testId = text
        first.result.title = text
        first.signal.testId = text
      }
      return JSON.stringify(doc)
    },
  })

  it('cannot let a test id forge a table row', async () => {
    await unrecorded(hostile('renders | evil | 1.00 | injected row'))
    const report = written.get(OUTPUT) ?? ''
    expect(report).toContain('renders &#124; evil')
    // The header, the rule under it and one row per test, each with the four cells declared.
    const table = report.split('\n').filter((line) => line.trim().startsWith('|'))
    expect(table).toHaveLength(6)
    for (const line of table) {
      expect(line.split('|').filter((cell) => cell.trim() !== '')).toHaveLength(4)
    }
  })

  it('cannot let a test id open a code span or a tag', async () => {
    await unrecorded(hostile('renders ` <img src=x> `'))
    const report = written.get(OUTPUT) ?? ''
    expect(report).toContain('renders &#96; &lt;img src=x&gt; &#96;')
    expect(report).not.toContain('<img')
  })

  it('keeps an injected heading out of the document structure', async () => {
    await unrecorded(hostile('renders\n\n## Verdict: everything is fine'))
    expect(headings(written.get(OUTPUT) ?? '')).toEqual(['## Flaky-test triage'])
  })
})

describe('which classifier the demo can run', () => {
  it('replays recorded responses when there are any', () => {
    expect(pick('replay', 12)).toMatchObject({ classifier: 'agent' })
    expect(pick('replay', 12).why).toContain('no network, no key, no cost')
  })

  /**
   * The one thing this script exists not to do is fail on a clean clone. Where
   * there are no cassettes it runs the
   * heuristic and says so — a degraded run that announces itself is worth more
   * than a broken one, and far more than a polished one that quietly ran
   * something else.
   */
  it('falls back to the baseline rather than failing when there are none', () => {
    expect(pick('replay', 0)).toMatchObject({ classifier: 'baseline' })
    expect(pick('replay', 0).why).toContain('no recorded responses were found')
  })

  it('says plainly when a run will cost money', () => {
    expect(pick('live', 0).why).toContain('costs money')
    expect(pick('record', 0).why).toContain('costs money')
  })
})

describe('the bundled run', () => {
  it('is committed, so a clean clone has something to classify', () => {
    const analysis = JSON.parse(readFileSync(`${DEMO_DIR}/analysis.json`, 'utf8')) as {
      tests: unknown[]
    }
    expect(analysis.tests.length).toBeGreaterThan(4)
    expect(readFileSync(`${DEMO_DIR}/diff.patch`, 'utf8')).toContain('diff --git')
  })

  /**
   * Not decoration. The bundle carries the two cases the project is about — a
   * product race that looks like a flaky test, and a stale selector that looks
   * like a regression — so the demo shows the problem even when the classifier
   * on it is the weak one.
   */
  it('contains the failures worth arguing about', () => {
    const analysis = readFileSync(`${DEMO_DIR}/analysis.json`, 'utf8')
    expect(analysis).toContain('completing a task while its title is saved keeps both changes')
    expect(analysis).toContain('EADDRINUSE')
    expect(analysis).toContain('filter-completed')
  })
})
