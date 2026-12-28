import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BASELINE_MODEL,
  DEGRADATIONS,
  NO_SPEND,
  classifyWithBaseline,
  metricsFileFor,
  renderReport,
  type Transport,
  type TriagedTest,
} from '@sentra/agents'
import { parseAnalysis, selectForTriage, type Analysis } from '@sentra/contracts'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { DEMO_DIR, demoMode, main, OUTPUT, PAGE, pick, reportInput } from '../../scripts/demo.js'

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
      expect(either).toContain('its accuracy is measured is in eval/report.md.')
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
    expect(written.get(PAGE)).toContain('<h1>4 failing or newly unstable tests</h1>')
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
      models: [BASELINE_MODEL],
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
    expect(input.models).toEqual(['the agents, replayed from recorded responses'])
    expect(input.accuracy).toMatchObject({ classifier: 'agent', promptVersion: version })
    expect(input.notices).toHaveLength(1)
    expect(input.notices?.[0]).toContain('with the **agent** classifier')
    expect(pick('live', 0).model).toBe('the agents, live')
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

/**
 * The two agents after triage, replayed at whatever threshold the metrics hold.
 * The threshold is derived again each time the dataset is scored, so these hand
 * one in and never name the committed one.
 */
describe('root cause and fix suggestion in the demo', () => {
  const scoredAt = (rootCauseThreshold: number | null) => (path: string) => {
    const text = readFileSync(path, 'utf8')
    return path === metricsFileFor('agent')
      ? JSON.stringify({ ...(JSON.parse(text) as object), rootCauseThreshold })
      : text
  }
  const explained = (): number => (written.get(OUTPUT) ?? '').split('**Suggested fix:**').length - 1

  /** The application verdicts of the bundle, counted from the report's own table. */
  const application = (): number =>
    (written.get(OUTPUT) ?? '').split('\n').filter((line) => line.includes('| app_code+')).length

  it('follow the threshold the evaluation recorded', async () => {
    const lines: string[] = []
    await run({ read: scoredAt(0), log: (m) => lines.push(m) })
    expect(explained()).toBe(application())
    expect(explained()).toBeGreaterThan(0)
    expect(lines.join('\n')).toContain(`suggested a fix for ${String(explained())}.`)

    await run({ read: scoredAt(null) })
    expect(explained()).toBe(0)
  })

  /** In replay every answer is on disk, so a missing one is a broken checkout and not a busy API. */
  it('fail the demo, rather than leave a gap, when a recording is missing', async () => {
    const broken = (path: string): string =>
      path.includes('useTasks') ? 'not the file that was recorded' : scoredAt(0)(path)
    await expect(run({ read: broken })).rejects.toThrow(/no cassette for root-cause/)
  })
})

/**
 * `npm run cassettes:record -- --demo`. Nothing here can write a recording: every
 * answer is either on disk already or refused before it is sent.
 */
describe('recording the demo', () => {
  const env = { SENTRA_RECORD: '1', ANTHROPIC_API_KEY: 'sk-ant-test' }
  const refusing = (): Transport & { counted: number } => {
    const transport = {
      counted: 0,
      countInputTokens: () => {
        transport.counted += 1
        return Promise.resolve(5_000)
      },
      send: () => Promise.reject(new Error('a request was sent')),
    }
    return transport
  }

  it('pays for nothing when every answer is recorded', async () => {
    const lines: string[] = []
    const transport = refusing()
    expect(await run({ env, transport, keepRecorded: true, log: (m) => lines.push(m) })).toBe(0)
    expect(transport.counted).toBe(0)
    expect(lines.join('\n')).toContain('$0.0000')
  })

  /** Recorded at the threshold in force, the demo would lose its answers when that moved. */
  it('covers every application verdict, even with no threshold to go by', async () => {
    const unscored = (path: string): string => {
      if (path === metricsFileFor('agent')) throw new Error('ENOENT')
      return readFileSync(path, 'utf8')
    }
    await run({ env, transport: refusing(), keepRecorded: true, read: unscored })
    const report = written.get(OUTPUT) ?? ''
    const application = report.split('\n').filter((line) => line.includes('| app_code+'))
    expect(report.split('**Suggested fix:**')).toHaveLength(application.length + 1)
  })

  it('sends nothing that could cost more than the cap', async () => {
    const recording = run({
      env,
      transport: refusing(),
      keepRecorded: true,
      maxUsd: 0.0001,
      read: withoutSources,
    })
    await expect(recording).rejects.toThrow('cap is already spent or committed. Nothing was sent.')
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

  it('says plainly when a run will cost money, and what asked for it', () => {
    expect(pick('live', 0).why).toMatch(/SENTRA_LIVE=1 is set.*costs money/)
    expect(pick('record', 0).why).toMatch(/SENTRA_RECORD=1 is set.*costs money/)
  })

  /** The README says no key and no network. A key exported for other work must not change that. */
  it.each(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'])(
    'replays for a reader who has %s exported',
    async (name) => {
      expect(demoMode({ [name]: 'sk-ant-test' })).toBe('replay')
      const log = vi.fn()
      expect(await run({ env: { [name]: 'sk-ant-test' }, log })).toBe(0)
      expect(log.mock.calls.flat().join('\n')).toContain('no network, no key, no cost')
    },
  )

  it('is paid for only when the run asks for it by name', () => {
    expect(demoMode({ SENTRA_LIVE: '1' })).toBe('live')
    expect(demoMode({ SENTRA_RECORD: '1' })).toBe('record')
    expect(() => demoMode({ SENTRA_LIVE: '1', SENTRA_REPLAY: '1' })).toThrow(/exactly one/)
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
