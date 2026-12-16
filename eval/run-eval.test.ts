import { metricsFileFor } from '@sentra/agents'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { format } from 'prettier'
import { describe, expect, it } from 'vitest'
import {
  buildReport,
  datasetRevision,
  DEFAULTS,
  evaluate,
  parseArgs,
  renderReport,
  unsupported,
  UsageError,
  USAGE,
  DEFAULT_SAMPLES,
  METRICS_PATHS,
  REPORT_PATHS,
  type EvaluatedFixture,
  type Evaluation,
  type Options,
} from './run-eval.js'

/**
 * One evaluation, at module scope.
 *
 * `evaluate` is async now that a classifier can be a model call, and a `describe`
 * callback cannot await. Top-level await in the module can, and running it once
 * rather than per-describe also keeps the suite honest about what it is
 * measuring: the same evaluation every assertion below reads.
 */
const evaluation = await evaluate(DEFAULTS)

describe('parseArgs', () => {
  it('defaults to the classifier that needs no network', () => {
    // The evaluation gate runs on fork pull requests, which have no API key.
    // A default that reached for a model would fail there by design.
    expect(parseArgs([])).toEqual(DEFAULTS)
    expect(DEFAULTS.classifier).toBe('baseline')
  })

  it.each([
    [['--classifier=agent'], { classifier: 'agent' }],
    [['--slice=holdout'], { slice: 'holdout' }],
    [['--n=5'], { samples: 5 }],
    [['--samples=5'], { samples: 5 }],
    [['--gate'], { gate: true }],
    [['--out=/tmp/x.md'], { out: '/tmp/x.md' }],
  ])('parses %j', (argv, expected) => {
    expect(parseArgs(argv)).toMatchObject(expected)
  })

  it('accepts several flags at once', () => {
    expect(parseArgs(['--classifier=agent', '--slice=dev', '--n=3'])).toMatchObject({
      classifier: 'agent',
      slice: 'dev',
      samples: 3,
    })
  })

  it('rejects an unknown flag instead of ignoring it', () => {
    // A silently dropped --slice=holdout would report the whole dataset under a
    // heading claiming otherwise. That is the single failure this file exists to
    // prevent, so an unrecognised flag has to be loud.
    expect(() => parseArgs(['--sclice=dev'])).toThrow(UsageError)
    expect(() => parseArgs(['--sclice=dev'])).toThrow(/unknown flag/)
  })

  it('rejects a bare argument', () => {
    expect(() => parseArgs(['dev'])).toThrow(/unexpected argument/)
  })

  it.each([
    ['--classifier=heuristic', /must be one of baseline \| agent/],
    ['--slice=everything', /must be one of dev \| holdout \| all/],
    ['--classifier', /must be one of/],
  ])('rejects %s', (arg, message) => {
    expect(() => parseArgs([arg])).toThrow(message)
  })

  it.each(['--n=0', '--n=-1', '--n=2.5', '--n=lots', '--n='])('rejects %s', (arg) => {
    expect(() => parseArgs([arg])).toThrow(/whole number/)
  })

  it('rejects an empty --out rather than writing to nowhere', () => {
    expect(() => parseArgs(['--out='])).toThrow(/needs a path/)
  })

  it('names the offending value in the message', () => {
    // An error that does not quote what it received sends the reader back to the
    // shell to work out what their quoting did.
    expect(() => parseArgs(['--slice=Dev'])).toThrow(/got "Dev"/)
  })
})

describe('capabilities that do not exist yet', () => {
  const options = (over: Partial<Options>): Options => ({ ...DEFAULTS, ...over })

  it('accepts the baseline over the whole dataset', () => {
    expect(unsupported(DEFAULTS)).toBeNull()
  })

  it('accepts the agent classifier, which #35 implemented', () => {
    expect(unsupported(options({ classifier: 'agent' }))).toBeNull()
  })

  it.each(['dev', 'holdout', 'all'] as const)(
    'accepts --slice=%s, which #28 implemented',
    (slice) => {
      expect(unsupported(options({ slice }))).toBeNull()
    },
  )
})

describe('slice wiring', () => {
  it('defaults to the development slice', () => {
    // The single most load-bearing default in the CLI. Anything that runs
    // habitually — the CI gate, a check before pushing — must not touch the
    // held-out fixtures, or they stop being held out.
    expect(DEFAULTS.slice).toBe('dev')
    expect(parseArgs([]).slice).toBe('dev')
  })

  it('sends each slice to its own file', () => {
    expect(parseArgs([]).out).toBe(REPORT_PATHS.baseline.dev)
    expect(parseArgs(['--slice=holdout']).out).toBe(REPORT_PATHS.baseline.holdout)
    expect(parseArgs(['--slice=all']).out).toBe(REPORT_PATHS.baseline.all)
  })

  it('never lets a free baseline run overwrite the agent’s paid-for report', () => {
    expect(parseArgs(['--classifier=agent']).out).toBe('eval/report.md')
    expect(parseArgs(['--classifier=agent', '--slice=holdout']).out).toBe('eval/holdout-report.md')
    expect(parseArgs([]).out).not.toBe(parseArgs(['--classifier=agent']).out)
  })

  it('never writes a held-out number into the file the gate checks', () => {
    // One file per slice is what lets `--gate` distinguish an out-of-date report
    // from a differently-sliced one.
    const paths = Object.values(REPORT_PATHS).flatMap((slices) => Object.values(slices))
    expect(new Set(paths).size).toBe(6)
  })

  it('lets --out override, in either order', () => {
    expect(parseArgs(['--out=/tmp/x.md', '--slice=holdout']).out).toBe('/tmp/x.md')
    expect(parseArgs(['--slice=holdout', '--out=/tmp/x.md']).out).toBe('/tmp/x.md')
  })

  it('scores only the requested slice', async () => {
    const dev = (await evaluate({ ...DEFAULTS, slice: 'dev' })).fixtures.length
    const holdout = (await evaluate({ ...DEFAULTS, slice: 'holdout' })).fixtures.length
    expect(dev + holdout).toBe((await evaluate({ ...DEFAULTS, slice: 'all' })).fixtures.length)
    expect(holdout).toBeGreaterThan(0)
  })

  it('reports the whole dataset composition whichever slice ran', async () => {
    // A reader of the dev report has to be able to answer "what did this number
    // not see" without opening the other file.
    const total = (e: Evaluation): number => e.composition.reduce((n, row) => n + row.total, 0)
    expect(total(await evaluate({ ...DEFAULTS, slice: 'dev' }))).toBe(55)
    expect(total(await evaluate({ ...DEFAULTS, slice: 'holdout' }))).toBe(55)
  })
})

describe('datasetRevision', () => {
  const fixture = (over: Partial<EvaluatedFixture> = {}): EvaluatedFixture => ({
    judgement: {
      name: 'a',
      predicted: { owner: 'app_code', determinism: 'intermittent' },
      actual: { owner: 'app_code', determinism: 'intermittent' },
    },
    labels: {
      name: 'a',
      owner: 'app_code',
      determinism: 'intermittent',
      justification: 'x'.repeat(200),
      ruleApplied: 'rule-4-default-app-code',
      provenance: 'synthetic',
      bucket: 'hard-quadrant',
      lowConfidenceGroundTruth: false,
    },
    payloadHash: 'aaaa',
    confidence: 0.5,
    reasoning: 'because',
    samples: [{ owner: 'app_code', determinism: 'intermittent', confidence: 0.5 }],
    stability: 1,
    ...over,
  })

  it('is stable across runs', () => {
    expect(datasetRevision([fixture()])).toBe(datasetRevision([fixture()]))
  })

  it('moves when a payload changes', () => {
    expect(datasetRevision([fixture({ payloadHash: 'bbbb' })])).not.toBe(
      datasetRevision([fixture()]),
    )
  })

  it('moves when ground truth changes', () => {
    // A payload hash alone would miss this, and a relabelled fixture moves every
    // number in the report while looking like the same dataset.
    const relabelled = fixture()
    expect(
      datasetRevision([{ ...relabelled, labels: { ...relabelled.labels, owner: 'test_code' } }]),
    ).not.toBe(datasetRevision([relabelled]))
  })

  it('ignores a justification edit, which changes no number', () => {
    const original = fixture()
    expect(
      datasetRevision([
        { ...original, labels: { ...original.labels, justification: 'y'.repeat(200) } },
      ]),
    ).toBe(datasetRevision([original]))
  })

  it('moves when a fixture is added', () => {
    expect(datasetRevision([fixture(), fixture()])).not.toBe(datasetRevision([fixture()]))
  })
})

// ---------------------------------------------------------------------------

describe('evaluating the committed dataset', () => {
  it('runs end to end with no model and no network', () => {
    // 40 in the dev slice, 39 in the headline: one is marked
    // lowConfidenceGroundTruth and is reported separately.
    expect(evaluation.fixtures).toHaveLength(40)
    expect(evaluation.metrics.n).toBe(39)
  })

  it('orders fixtures by name, so a regenerated report diffs cleanly', () => {
    const names = evaluation.fixtures.map((f) => f.judgement.name)
    expect(names).toEqual([...names].sort())
  })

  it('produces the same revision hash on a second run', async () => {
    expect((await evaluate(DEFAULTS)).datasetRevision).toBe(evaluation.datasetRevision)
  })

  it('scores the headline over fixtures with confident ground truth only', () => {
    const arguable = evaluation.fixtures.filter((f) => f.labels.lowConfidenceGroundTruth)
    expect(evaluation.metrics.n).toBe(evaluation.fixtures.length - arguable.length)
  })
})

describe('the rendered report', () => {
  const report = renderReport(evaluation)

  it('leads with joint accuracy', () => {
    expect(report.indexOf('**joint accuracy**')).toBeLessThan(report.indexOf('`owner` accuracy'))
  })

  it('records what the numbers were computed from', () => {
    for (const field of [
      'classifier',
      'model',
      'prompt version',
      'dataset revision',
      'slice',
      'samples per fixture',
    ]) {
      expect(report).toContain(field)
    }
    expect(report).toContain(evaluation.datasetRevision)
  })

  it('says the baseline uses no model rather than leaving the field blank', () => {
    // "unknown" and "none" mean different things, and a reader auditing a number
    // needs to know which one applies.
    expect(report).toContain('none — a heuristic, no model call')
  })

  /**
   * Present on the baseline too, saying $0 and why. A Cost section that only
   * appeared once a model ran would leave its absence ambiguous: free, or not
   * measured.
   */
  it('says what the baseline cost, which is nothing, and what a CI run would', () => {
    expect(report).toContain('## Cost')
    expect(report).toContain('No model call, so $0')
    expect(report).toMatch(/\| per fixture +\| +\$0\.0000 \|/)
    expect(report).toMatch(/\| projected, 50-failure CI run +\| +\$0\.0000 \|/)
    expect(evaluation.cost.dispatches).toBe(0)
  })

  it('points a reader of the control at the result it exists for', () => {
    // The project reports a delta over the baseline. On its own the absolute
    // number would read as the result.
    expect(report).toContain('| metric')
    expect(report).toContain('[`eval/report.md`](report.md)')
  })

  it('carries every section the methodology promises', () => {
    for (const heading of [
      '## Provenance',
      '## Headline',
      '## Cost',
      '## Per quadrant',
      '## Confusion matrices',
      '## Per class',
      '## Breakdowns',
      '## Every fixture',
      '## How to read this',
    ]) {
      expect(report).toContain(heading)
    }
  })

  it('names the axis on every per-class row', () => {
    // The five class values are distinct today by coincidence, not by design.
    expect(report).toMatch(/\| `owner` +\| `app_code`/)
    expect(report).toMatch(/\| `determinism` +\| `deterministic`/)
  })

  it('puts every fixture in a collapsed section', () => {
    expect(report).toContain('<details>')
    for (const fixture of evaluation.fixtures) {
      expect(report).toContain(`\`${fixture.judgement.name}\``)
    }
  })

  it('distinguishes half-right from wrong in the per-fixture table', () => {
    // One axis right is not a usable answer, but it is not the same failure as
    // getting both wrong, and the debugging section is where that matters.
    expect(report).toContain('½')
    expect(report).toContain('one axis right and one wrong')
  })

  it('carries no timestamp, so an unchanged run produces no diff', () => {
    // A clock reading in the body would make every regeneration a diff even when
    // nothing measured moved — the noise that trains people to skim the diff.
    expect(report).not.toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(report).toContain('no generation timestamp')
  })

  it('is byte-identical across runs', async () => {
    expect(renderReport(await evaluate(DEFAULTS))).toBe(report)
  })

  it('tells a reader the interval is not a generalisation claim', () => {
    expect(report).toContain('stratified by design')
  })
})

// Each of these spawns git, runs the whole evaluation, or formats an 18KB report
// with Prettier: 2.5s on an ordinary run, up to 7.5s on a busy machine.
describe('the committed report', { timeout: 30_000 }, () => {
  it('is actually tracked by git', () => {
    // It was not. `.gitignore` carried an unanchored `report.md`, meant for the
    // pipeline output at the repository root, which also matched this file at
    // any depth. Nothing failed — the deliverable simply was not there, every
    // document describing it as committed was wrong, and `--gate` would have
    // failed on a fresh checkout looking for a file git had been told to hide.
    const tracked = execSync('git ls-files eval/report.md', { encoding: 'utf8' }).trim()
    expect(tracked).toBe('eval/report.md')
  })

  it.each(['baseline', 'agent'] as const)(
    'matches what a run of the %s produces right now',
    async (classifier) => {
      // This is what `--gate` checks in CI. Having it as a unit test too means the
      // failure arrives locally, before the push, with the same message.
      const options = parseArgs([`--classifier=${classifier}`])
      const committed = readFileSync(options.out, 'utf8')
      const replayed = await evaluate(options, { env: { SENTRA_REPLAY: '1' } })
      expect(await buildReport(replayed)).toBe(committed)
    },
  )

  it('keeps each classifier’s metrics where the triage report looks for them', () => {
    expect(METRICS_PATHS.agent.dev).toBe(metricsFileFor('agent'))
    expect(METRICS_PATHS.baseline.dev).toBe(metricsFileFor('baseline'))
  })

  it('is formatted the way Prettier formats it', async () => {
    // The file is committed into a tree `npm run format:check` reads, so a
    // report Prettier would rewrite breaks CI on every regeneration.
    const committed = readFileSync('eval/report.md', 'utf8')
    expect(await format(committed, { parser: 'markdown' })).toBe(committed)
  })
})

describe('the usage text', () => {
  /**
   * It once said `--slice` defaulted to `all` while the parser used `dev`, and
   * `--n` to 1 while the agent got 5. Read back through the parser, so the two
   * cannot disagree again.
   */
  it('states the defaults the parser actually applies', () => {
    const baseline = parseArgs([])
    const agent = parseArgs(['--classifier=agent'])
    expect(USAGE).toContain(`(default: ${baseline.classifier})`)
    expect(USAGE).toContain(`(default: ${baseline.slice})`)
    expect(USAGE).toContain(
      `(default: ${String(baseline.samples)} baseline, ${String(agent.samples)} agent)`,
    )
    expect(baseline.slice).toBe(DEFAULTS.slice)
    expect(agent.samples).toBe(DEFAULT_SAMPLES.agent)
    expect(USAGE).toContain(
      `saved and stopping          (default: ${String(parseArgs(['--classifier=agent', '--batch']).waitMinutes)})`,
    )
  })

  it('names every flag the parser accepts', () => {
    for (const flag of [
      '--classifier',
      '--slice',
      '--n',
      '--gate',
      '--reference',
      '--out',
      '--estimate',
      '--batch',
      '--max-usd',
      '--wait',
    ]) {
      expect(USAGE).toContain(flag)
    }
  })
})
