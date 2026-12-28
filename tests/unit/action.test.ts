import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { main as triage } from '../../agents/run.js'
import { main, reportsIn, writesHistory, type ActionDeps } from '../../scripts/action.js'

/**
 * Sentra in a repository that is not this one: `action.yml` and `scripts/action.ts`.
 *
 * `.github/workflows/action.yml` runs the action itself. What it cannot show without a
 * pull request from a stranger, or without breaking on purpose, is held here.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const fixtures = join(root, 'tests/fixtures/reporters')

interface Step {
  name?: string
  uses?: string
  if?: string
  run?: string
  env?: Record<string, string>
  with?: Record<string, string>
  'continue-on-error'?: boolean
}
const action = parse(readFileSync(join(root, 'action.yml'), 'utf8')) as {
  inputs: Record<string, { default?: string }>
  runs: { steps: Step[] }
}
const { steps } = action.runs
const step = (name: string): Step | undefined => steps.find((one) => one.name === name)

let shop: string
let temp: string

beforeEach(() => {
  shop = mkdtempSync(join(tmpdir(), 'sentra-shop-'))
  temp = mkdtempSync(join(tmpdir(), 'sentra-temp-'))
  cpSync(join(fixtures, 'source/usual'), shop, { recursive: true })
  mkdirSync(join(shop, 'reports'))
  report('playwright-1.66.0.two-projects.json', 'e2e.json')
  report('vitest-5.1.2.outside-tests.json', 'unit.json')
})

const report = (fixture: string, name: string): void => {
  cpSync(join(fixtures, fixture), join(shop, 'reports', name))
}

const act = async (
  over: NodeJS.ProcessEnv = {},
  deps: ActionDeps = {},
): Promise<{ code: number; log: string; outputs: Record<string, string>; summary: string }> => {
  const lines: string[] = []
  const output = join(temp, 'output')
  const summary = join(temp, 'summary')
  const code = await main({
    ...deps,
    env: {
      GITHUB_WORKSPACE: shop,
      RUNNER_TEMP: temp,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_REF: 'refs/pull/7/merge',
      GITHUB_RUN_ID: '1',
      GITHUB_HEAD_REF: 'a-branch',
      HEAD_SHA: 'abcdef1234567',
      SENTRA_INPUT_DEFAULT_BRANCH: 'trunk',
      SENTRA_INPUT_REPORTS: 'reports/*.json',
      ...over,
    },
    log: (message) => lines.push(message),
  })
  const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')
  return {
    code,
    log: lines.join('\n'),
    outputs: Object.fromEntries(
      read(output)
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    ),
    summary: read(summary),
  }
}

describe('a run of the action', () => {
  it('triages the failures of a project with the usual settings', async () => {
    const { code, outputs, summary } = await act()
    expect(code).toBe(0)
    expect(outputs).toEqual({
      triaged: '4',
      report: join(temp, 'sentra/report.md'),
      'html-report': join(temp, 'sentra/triage-report.html'),
      'history-written': 'false',
    })

    const written = readFileSync(outputs.report ?? '', 'utf8')
    expect(written).toMatch(/^<!-- sentra:report -->\n/)
    expect(written).toContain(
      'tests/cart.spec.ts›&#91;mobile] › cart › shows how many items there are',
    )
    expect(written).toContain('unit/does-not-load.test.ts›the file failed outside its tests')
    expect(written).toContain('on `a-branch` at `abcdef1`')
    expect(summary).toContain('## Flaky-test triage')
    expect(summary).not.toContain('<!--')
  })

  /** The analysis has every error as the test wrote it, and anybody can download an artifact. */
  it('leaves only what was searched for secrets where the upload takes it from', async () => {
    await act()
    expect(readdirSync(join(temp, 'sentra')).sort()).toEqual([
      'otel-spans.json',
      'report.md',
      'triage-report.html',
    ])
    expect(step('Upload the report')?.with?.path).toBe('${{ runner.temp }}/sentra')
  })

  /** The comment is what a pull request waits for. */
  it('still has its report when there is no interactive one', async () => {
    const { code, outputs, log } = await act(
      {},
      {
        triage: (argv, deps) =>
          triage(
            argv.map((arg) => arg.replace('triage-report.html', 'report.md/no')),
            deps,
          ),
      },
    )
    expect(code).toBe(0)
    expect(outputs).toMatchObject({ report: join(temp, 'sentra/report.md'), 'html-report': '' })
    expect(log).toContain('the interactive report could not be written')
    expect(log).toContain('::warning title=There is no interactive report::')
  })

  /** It is somebody else's checkout, and a `report.md` in it may be theirs. */
  it('writes nothing there', async () => {
    const git = (...args: string[]): string =>
      spawnSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', ...args], {
        cwd: shop,
        encoding: 'utf8',
      }).stdout
    git('init', '-q')
    git('add', '-A')
    git('commit', '-qm', 'one')
    await act({ GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/trunk' })
    expect(git('log', '--oneline')).not.toBe('')
    expect(git('status', '--porcelain')).toBe('')
  })

  /** A suite with a repository of its own has its page objects where a product has its code. */
  it('counts what the workflow declares as test code as that', async () => {
    const git = (...args: string[]) =>
      spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], {
        cwd: shop,
        encoding: 'utf8',
      }).stdout
    git('init', '-q')
    git('add', '-A')
    git('commit', '-qm', 'one')
    mkdirSync(join(shop, 'src/pages'), { recursive: true })
    writeFileSync(join(shop, 'src/pages/cart.ts'), 'export const total = 1\n')
    git('add', '-A')
    git('commit', '-qm', 'two')

    const blamed = 'the commit changes product source'
    const push = { GITHUB_EVENT_NAME: 'push', HEAD_SHA: git('rev-parse', 'HEAD').trim() }
    expect((await act(push)).summary).toContain(blamed)
    temp = mkdtempSync(join(tmpdir(), 'sentra-temp-'))
    const declared = await act({ ...push, SENTRA_INPUT_TEST_PATHS: 'fixtures\nsrc/pages\n' })
    expect(declared.code).toBe(0)
    expect(declared.summary).toContain('## Flaky-test triage')
    expect(declared.summary).not.toContain(blamed)
  })

  it('writes the history on the default branch, and reads it on the next run', async () => {
    const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/trunk' }
    expect((await act(push)).outputs['history-written']).toBe('true')
    const history = join(temp, 'sentra-state/history.json')
    const before = readFileSync(history, 'utf8')
    expect(before).toContain('[mobile] › cart')

    const next = await act({ GITHUB_RUN_ID: '2' })
    expect(next.log).toContain('1 runs of history')
    expect(readFileSync(history, 'utf8')).toBe(before)
  })

  /** #461. The output counts tests, as it did: a workflow of somebody else may read it. */
  it('has one row for a failure in three browsers, and counts three', async () => {
    report('playwright-1.66.0.three-browsers.json', 'e2e.json')
    const { outputs, summary } = await act({ SENTRA_INPUT_REPORTS: 'reports/e2e.json' })
    expect(outputs.triaged).toBe('13')
    expect(summary.match(/^ \| .*shows the total/gm)).toHaveLength(1)
    expect(summary).toContain('&#91;3 projects] › shows the total with the discount')
  })

  it('has the history to save, and says so, when the triage after it breaks', async () => {
    const push = { GITHUB_EVENT_NAME: 'push', GITHUB_REF: 'refs/heads/trunk' }
    const { code, outputs } = await act(push, { triage: () => Promise.resolve(1) })
    expect(code).toBe(1)
    expect(outputs).toEqual({ 'history-written': 'true' })
    expect(existsSync(join(temp, 'sentra-state/history.json'))).toBe(true)
  })

  it('says so, and names no report, when nothing failed', async () => {
    const passed = JSON.parse(
      readFileSync(join(fixtures, 'playwright-1.66.0.two-projects.json'), 'utf8'),
    ) as { suites: { suites: { specs: { tests: unknown[] }[] }[] }[] }
    const spec = passed.suites[0]?.suites[0]?.specs
    spec?.forEach((one) => (one.tests = one.tests.slice(0, 1)))
    writeFileSync(join(shop, 'reports/e2e.json'), JSON.stringify(passed))

    const { code, outputs, summary } = await act({ SENTRA_INPUT_REPORTS: 'reports/e2e.json' })
    expect(code).toBe(0)
    expect(outputs.report).toBe('')
    expect(outputs.triaged).toBe('0')
    expect(summary).toContain('Nothing to triage')
    expect(summary).toContain('`reports/e2e.json`')
  })

  /** Names of tests are printed, and a pull request writes them. */
  it('lets the runner obey nothing that the pipeline prints', async () => {
    const { log } = await act()
    const [, token = ''] = /^::stop-commands::(\S+)$/m.exec(log) ?? []
    expect(token.length).toBeGreaterThan(20)
    const [before = '', after = ''] = log.split(`::${token}::`)
    expect(before).toContain('to triage')
    expect(after).not.toContain('to triage')
  })
})

describe('when it cannot run', () => {
  it('refuses pull_request_target, before it reads anything', async () => {
    const { code, log, outputs } = await act({ GITHUB_EVENT_NAME: 'pull_request_target' })
    expect(code).toBe(1)
    expect(log).toMatch(/^::error title=Sentra does not run on pull_request_target::/)
    expect(outputs).toEqual({})
  })

  it('warns about a report that is missing, and stops when none is there', async () => {
    const some = await act({ SENTRA_INPUT_REPORTS: 'reports/e2e.json\nreports/gone.json' })
    expect(some.code).toBe(0)
    expect(some.log).toContain('::warning title=A test report is missing::reports/gone.json')

    const none = await act({ SENTRA_INPUT_REPORTS: 'reports/gone.json' })
    expect(none.code).toBe(1)
    expect(none.log).toContain('::error title=No test report to triage::')
  })

  it.each([
    ['a report that is not one', { SENTRA_INPUT_REPORTS: 'playwright.config.ts' }],
    ['a budget that is not a number', { SENTRA_INPUT_BUDGET: '200k' }],
  ])('fails on %s, and lets the runner obey commands again first', async (_name, env) => {
    const { code, log } = await act(env)
    expect(code).toBe(1)
    expect(log).toMatch(/\n::[\w-]+::\n::error title=Sentra could not triage this run::/)
  })
})

describe('the reports', () => {
  it('are found by path and by glob, each once and in order', () => {
    const path = (name: string): string => join(shop, 'reports', name)
    expect(reportsIn('\n reports/unit.json \nreports/*.json\n\n', shop)).toEqual({
      found: [path('unit.json'), path('e2e.json')],
      missing: [],
    })
  })

  it('are files, where a glob finds the directory beside them or a line is one', () => {
    mkdirSync(join(shop, 'reports/test-results'))
    const { found, missing } = reportsIn('reports/*\nreports', shop)
    expect(found).toHaveLength(2)
    expect(missing).toEqual(['reports'])
  })
})

describe('who writes the history', () => {
  const on = (event: string, ref = 'refs/heads/trunk', branch = 'trunk'): boolean =>
    writesHistory({
      GITHUB_EVENT_NAME: event,
      GITHUB_REF: ref,
      SENTRA_INPUT_DEFAULT_BRANCH: branch,
    })

  it('is an event about the default branch', () => {
    expect(on('push')).toBe(true)
    expect(on('workflow_dispatch')).toBe(true)
    // Its payload does not name the default branch, and it runs on no other.
    expect(on('schedule', 'refs/heads/trunk', '')).toBe(true)
  })

  it.each([
    ['another branch', on('push', 'refs/heads/feature')],
    ['a tag with the name of the branch', on('push', 'refs/tags/trunk')],
    ['a pull request', on('pull_request', 'refs/pull/7/merge')],
    ['the results of a pull request, read on the default branch', on('workflow_run')],
    ['a branch that is not known', on('push', 'refs/heads/', '')],
  ])('is not %s', (_name, writes) => {
    expect(writes).toBe(false)
  })
})

describe('action.yml', () => {
  /** A stranger's workflow trusts these as it trusts us, and a tag can be moved. */
  it('pins every action it uses to the commit that CI uses', () => {
    const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
    const used = steps.flatMap(({ uses }) => uses ?? [])
    expect(used.length).toBeGreaterThan(3)
    for (const uses of used) {
      expect(uses).toMatch(/@[0-9a-f]{40}$/)
      expect(ci).toContain(uses)
    }
  })

  it('writes no value of a workflow into a script', () => {
    for (const { run = '', with: given } of steps) {
      expect(run).not.toContain('${{')
      expect(given?.script ?? '').not.toContain('${{')
    }
  })

  /** ADR-0010, for a repository that is not ours: no key, no request, no bill. */
  it('has one way to a paid run, and it is off', () => {
    expect(action.inputs['anthropic-api-key']?.default).toBe('')
    expect(step('Triage the failures')?.env).toMatchObject({
      ANTHROPIC_API_KEY: '${{ inputs.anthropic-api-key }}',
      ANTHROPIC_AUTH_TOKEN: '',
      SENTRA_LIVE: '',
      SENTRA_RECORD: '',
      SENTRA_REPLAY: '',
    })
  })

  /** ADR-0004: one writer. The path is part of what identifies an entry. */
  it('saves the history only when the run wrote it, and where the next one looks', () => {
    const restore = step('Restore the run history')
    const save = step('Save the run history')
    // Also after a triage that broke or ran out of time: the run is on record all the same.
    expect(save?.if).toBe("always() && steps.triage.outputs.history-written == 'true'")
    expect(save?.with?.path).toBe(restore?.with?.path)
    expect(save?.with?.key).toBe(restore?.with?.key)
    for (const prefix of restore?.with?.['restore-keys']?.trim().split('\n') ?? ['-']) {
      expect(save?.with?.key?.startsWith(prefix)).toBe(true)
    }
  })

  /** Or the workflow that finishes last leaves the other one without a history. */
  it.each([
    ['o/r/.github/workflows/e2e.yml@refs/heads/a@b', 'e2e.yml'],
    ['o/r/.github/workflows/my tests, all.yml@refs/pull/7/merge', 'my-tests--all.yml'],
  ])('keeps the history of each workflow apart, by the file of %s', (ref, name) => {
    const output = join(temp, 'name')
    spawnSync('bash', ['-c', step('Name the workflow')?.run ?? ''], {
      env: { ...process.env, GITHUB_WORKFLOW_REF: ref, GITHUB_OUTPUT: output },
    })
    expect(readFileSync(output, 'utf8')).toBe(`name=${name}\n`)
    // Its own first. A workflow for pull requests alone has none, and reads the newest there is.
    expect(step('Restore the run history')?.with?.['restore-keys']).toBe(
      'sentra-history-${{ steps.workflow.outputs.name }}-\nsentra-history-\n',
    )
  })

  /** A secret is empty on a fork, and an empty input does not fall back to its default. */
  it('has a token to comment with, whatever the workflow gives it', () => {
    expect(step('Keep the comment')?.with?.['github-token']).toBe(
      '${{ inputs.github-token || github.token }}',
    )
  })

  /** The notice in a cut report sends its reader to this name. */
  it('uploads the report under the name that the report gives', () => {
    expect(step('Upload the report')?.with?.name).toBe('triage-report')
    expect(step('Upload the report')?.if).toBe('always()')
  })

  /** Not in a zip it has the name of its file, which may be taken, and that must cost nothing. */
  it('uploads the interactive report on its own only when it is asked to', () => {
    const upload = step('Upload the interactive report')
    expect(upload?.if).toContain("inputs.html-report == 'true'")
    expect(upload?.with).toMatchObject({ archive: false })
    expect(upload?.['continue-on-error']).toBe(true)
    expect(action.inputs['html-report']?.default).toBe('false')
  })

  it('installs what the lockfile says, and runs no script of a package', () => {
    const install = step('Install Sentra')?.run ?? ''
    expect(install).toContain('npm ci --omit=dev --ignore-scripts')
    const { dependencies } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    expect(dependencies, 'the action runs on it, without the development packages').toHaveProperty(
      'tsx',
    )
  })
})
