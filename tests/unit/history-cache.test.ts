import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

/**
 * The history cache, checked against ADR-0004 rather than against a reviewer.
 *
 * Three of the ADR's guarantees live entirely in the workflow file, where no
 * type checks them and no test runs them: the restore keys, the single writer,
 * and the flag that makes a job a writer. Every one of them fails silently.
 *
 * A wrong restore key does not error — it produces a cache miss, and a cache
 * miss is indistinguishable from a first run on a branch. A pull-request job
 * that passed `--write-history` would not error either; it would quietly feed
 * its own branch's failures into the history that judges the next one, and the
 * only symptom would be a determinism signal that slowly stopped meaning
 * anything.
 *
 * So the keys are asserted here against the ADR's own text, and the writer is
 * asserted to be exactly one job on exactly one branch.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
const adr = readFileSync(join(root, 'docs/adr/0004-history-persistence-via-ci-cache.md'), 'utf8')

interface Step {
  name?: string
  uses?: string
  if?: string
  run?: string
  id?: string
  with?: Record<string, string>
}
interface Job {
  name?: string
  needs?: string | string[]
  if?: string
  steps?: Step[]
}

const jobs = (parse(workflow) as { jobs: Record<string, Job> }).jobs
const steps = (job: string): Step[] => jobs[job]?.steps ?? []
const stepsUsing = (prefix: string): { job: string; step: Step }[] =>
  Object.entries(jobs).flatMap(([job, definition]) =>
    (definition.steps ?? [])
      .filter((step) => step.uses?.startsWith(prefix) === true)
      .map((step) => ({ job, step })),
  )

const HISTORY_PATH = '.flakemetry/history.json'

describe('the restore keys', () => {
  const restore = stepsUsing('actions/cache/restore@')

  it('is exactly one step, so there is one place the lookup is defined', () => {
    expect(restore).toHaveLength(1)
    expect(restore[0]?.job).toBe('flakemetry')
  })

  it('restores the path the library reads', () => {
    expect(restore[0]?.step.with?.path).toBe(HISTORY_PATH)
  })

  /**
   * The exact key carries this run's id and can never hit — no earlier run wrote
   * it. That is deliberate: it turns every lookup into a prefix search over the
   * restore keys, newest first, which is the semantics the ADR chose `actions/cache`
   * for in the first place.
   */
  it('uses a key no earlier run can have written', () => {
    expect(restore[0]?.step.with?.key).toBe(
      'history-${{ github.head_ref || github.ref_name }}-${{ github.run_id }}',
    )
  })

  it('falls back to this branch, then to main, in that order', () => {
    const keys = (restore[0]?.step.with?.['restore-keys'] ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')

    expect(keys).toEqual(['history-${{ github.head_ref || github.ref_name }}-', 'history-main-'])
  })

  /** The ADR is the specification; drift between the two is the thing to catch. */
  it('matches the keys the ADR specifies', () => {
    expect(adr).toContain('history-${{ github.head_ref || github.ref_name }}-${{ github.run_id }}')
    expect(adr).toContain('history-${{ github.head_ref || github.ref_name }}-')
    expect(adr).toContain('history-main-')
  })

  /**
   * `github.ref_name` is the branch on a push and the *merge ref* on a pull
   * request — `183/merge`. Keying on it made the branch-scoped key a different
   * string on every pull request, matching nothing. Harmless while only main
   * writes; a trap the moment that is revisited.
   */
  it('keys on the branch, not on the merge ref a pull request runs from', () => {
    const key = restore[0]?.step.with?.key ?? ''
    expect(key).toContain('github.head_ref')
    expect(adr).toContain('merge ref')
  })
})

describe('the single writer', () => {
  const save = stepsUsing('actions/cache/save@')

  /**
   * ADR-0004 eliminates the lost-update race by having exactly one writer rather
   * than by mitigating contention. A second save step anywhere would put the
   * race back without changing a line of the reasoning that says there is none.
   */
  it('is one step, in one job', () => {
    expect(save).toHaveLength(1)
    expect(save[0]?.job).toBe('flakemetry')
  })

  it('runs only on main', () => {
    expect(save[0]?.step.if).toBe("github.ref == 'refs/heads/main'")
  })

  it('saves under the key the restore keys fall back to', () => {
    expect(save[0]?.step.with?.key).toBe('history-main-${{ github.run_id }}')
    expect(save[0]?.step.with?.path).toBe(HISTORY_PATH)
  })
})

describe('--write-history', () => {
  const commands = Object.values(jobs)
    .flatMap((job) => job.steps ?? [])
    .map((step) => step.run ?? '')

  /**
   * The flag is what makes a job a writer, and a pull-request job that passed it
   * would not error — it would feed its own branch's failures into the history
   * that judges the next one, and the only symptom would be a determinism signal
   * that slowly stopped meaning anything.
   */
  it('is passed only inside a branch guarded on main', () => {
    const passing = commands.filter((run) => run.includes('--write-history'))
    expect(passing).toHaveLength(1)

    const command = passing[0] ?? ''
    const guard = command.indexOf('refs/heads/main')
    const flag = command.indexOf('--write-history')
    expect(guard, 'the main guard must come before the flag it guards').toBeGreaterThan(-1)
    expect(flag).toBeGreaterThan(guard)
  })

  it('has a branch that analyses without it, so pull requests still get a report', () => {
    const command = commands.find((run) => run.includes('--write-history')) ?? ''
    const withoutFlag = command
      .split('\n')
      .filter((line) => line.includes('flakemetry:analyze') && !line.includes('--write-history'))
    expect(withoutFlag).toHaveLength(1)
  })
})

describe('the job that runs it', () => {
  it('does not wait for a milestone that has not shipped', () => {
    // Gated on the command existing, not on the agents. Sharing a job with the
    // triage agents is how the history cache sat unexercised through all of M6:
    // `has-agents` looks for `agents/run.ts`, which lands in M7.
    expect(jobs.flakemetry?.if).toContain('has-flakemetry')
    expect(jobs.flakemetry?.if).not.toContain('has-agents')
  })

  /** The runs worth recording are the red ones. */
  it('runs even when the suites failed', () => {
    expect(jobs.flakemetry?.if).toContain('always()')
    expect(jobs.flakemetry?.needs).toEqual(['hygiene', 'unit', 'e2e'])
  })

  it('reads both reports, and requires neither', () => {
    const downloads = steps('flakemetry').filter((s) =>
      s.uses?.startsWith('actions/download-artifact@'),
    )
    expect(downloads.map((s) => s.with?.name)).toEqual(['test-results', 'unit-results'])
    for (const step of downloads) {
      expect(step['continue-on-error' as keyof Step] ?? true).toBeTruthy()
    }
  })

  /** Both halves of the pipeline's input have to survive the job that produced them. */
  it('is given a unit report to read, because some job uploads one', () => {
    const uploads = stepsUsing('actions/upload-artifact@').map(({ step }) => step.with?.name)
    expect(uploads).toContain('unit-results')
    expect(uploads).toContain('test-results')
  })

  it('publishes the document the agents read', () => {
    const uploads = steps('flakemetry')
      .filter((s) => s.uses?.startsWith('actions/upload-artifact@'))
      .map((s) => s.with?.name)
    expect(uploads).toEqual(['analysis'])
    expect(steps('analyze').some((s) => s.with?.name === 'analysis')).toBe(true)
  })
})

describe('the analysis stages cannot fail the build', () => {
  /**
   * The property #71 exists to protect. A red X caused by the triage tool rather
   * than by the tests would train everyone to ignore the check, which is the one
   * outcome that makes the whole project useless.
   *
   * `continue-on-error` covers the job's own status. This covers the other half:
   * nothing else may *depend* on them, because a required job that needs a
   * failing one is blocked whatever that one's continue-on-error says.
   */
  it('no job waits on the analysis stages', () => {
    const dependents = Object.entries(jobs).filter(([name, job]) => {
      const needs = [job.needs ?? []].flat()
      return name !== 'analyze' && (needs.includes('flakemetry') || needs.includes('analyze'))
    })
    expect(dependents.map(([name]) => name)).toEqual([])
  })

  it('both carry continue-on-error', () => {
    for (const name of ['flakemetry', 'analyze']) {
      expect(
        (jobs[name] as { 'continue-on-error'?: boolean } | undefined)?.['continue-on-error'],
        name,
      ).toBe(true)
    }
  })

  /**
   * The agent job may wait on the flakemetry one — it consumes its artifact —
   * but only under `always()`, or a flakemetry crash would silently skip triage
   * rather than degrade it.
   */
  it('the agent job still runs when the stage before it failed', () => {
    expect(jobs.analyze?.if).toContain('always()')
    expect([jobs.analyze?.needs ?? []].flat()).toContain('flakemetry')
  })
})

describe('what the job says out loud', () => {
  const reporting = steps('flakemetry').find((s) => s.name?.includes('cache returned'))?.run ?? ''

  /**
   * ADR-0004 says cache scoping across branches is subtle enough to need
   * verifying by observation. This is what makes the observation possible: a run
   * that does not say which key answered cannot be checked afterwards.
   */
  it('names which restore key answered, or that none did', () => {
    expect(reporting).toContain('cache-matched-key')
    expect(reporting).toContain('MISS')
    expect(reporting).toContain('HIT')
  })

  it('reports the size, so approaching the cap is visible before it bites', () => {
    expect(reporting).toContain('bytes')
    expect(reporting).toMatch(/::warning::/)
  })
})

/**
 * The one way the cache is lost that no restore key prevents: nobody reads it
 * for 7 days, and GitHub drops it. A quiet repository does exactly that, so
 * `keep-history.yml` reads it on a schedule.
 */
describe('a quiet week', () => {
  const EVICTED_AFTER_DAYS = 7
  const keeper = parse(readFileSync(join(root, '.github/workflows/keep-history.yml'), 'utf8')) as {
    on: { schedule: { cron: string }[] }
    jobs: Record<string, Job>
  }
  const restores = (from: Record<string, Job>): (Record<string, string> | undefined)[] =>
    Object.values(from)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => step.uses?.startsWith('actions/cache/restore@') === true)
      .map((step) => step.with)

  it('is never as long as the cache lives unread', () => {
    const days = keeper.on.schedule
      .flatMap(({ cron }) => {
        const [, , dayOfMonth, month, dayOfWeek = ''] = cron.split(' ')
        // Any other form would need a calendar to say how far apart its runs are.
        expect([dayOfMonth, month], cron).toEqual(['*', '*'])
        expect(dayOfWeek, cron).toMatch(/^[0-6](,[0-6])*$/)
        return dayOfWeek.split(',').map(Number)
      })
      .sort((a, b) => a - b)

    const gaps = days.map((day, i) => (days[i + 1] ?? (days[0] ?? 0) + 7) - day)
    expect(Math.max(...gaps)).toBeLessThan(EVICTED_AFTER_DAYS)
  })

  /** A wrong path or prefix is a miss, and a miss is green: it would keep nothing and say so in a log. */
  it('reads the entry that CI on main writes', () => {
    const [read] = restores(keeper.jobs)
    const [saved] = stepsUsing('actions/cache/save@')
    expect(read?.path).toBe(saved?.step.with?.path)
    expect(saved?.step.with?.key).toBe('history-main-${{ github.run_id }}')
    expect(read?.['restore-keys']).toBe('history-main-')
  })

  /** GitHub switches a scheduled workflow off after 60 idle days, and all of its triggers with it. */
  it.each(['ci.yml', 'codeql.yml'])(
    'never switches off what %s checks on a pull request',
    (file) => {
      const { on } = parse(readFileSync(join(root, '.github/workflows', file), 'utf8')) as {
        on: object
      }
      expect(Object.keys(on)).toContain('pull_request')
      expect(Object.keys(on)).not.toContain('schedule')
    },
  )

  /** `main` is the only writer, so a run cancelled there takes its results with it. */
  it('is never lost to the next push to main', () => {
    const { concurrency } = parse(workflow) as { concurrency: { 'cancel-in-progress': string } }
    expect(concurrency['cancel-in-progress']).toBe("${{ github.ref != 'refs/heads/main' }}")
  })
})
