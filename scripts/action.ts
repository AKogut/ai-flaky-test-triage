import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, globSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parseAnalysis, selectForTriage } from '@sentra/contracts'
import { main as triage } from '../agents/run.js'
import { main as analyze } from './analyze.js'

/**
 * What `action.yml` runs: the pipeline, on somebody else's repository.
 *
 * The two commands stay what they are. This turns the inputs of an action into their
 * arguments, and what they did into outputs, and decides the three things that a
 * workflow in another repository must not have to get right by itself:
 *
 * - **Who writes the history.** One branch does (ADR-0004), and only for an event that
 *   is about that branch. A pull request that wrote it would be judged by itself.
 * - **Where files go.** Into the runner's temporary directory. The checkout belongs to
 *   somebody else, and a `report.md` there may be theirs. What is in `sentra/` is uploaded.
 *   The analysis is not: it has the errors as the tests wrote them, unlike the report, which
 *   was searched for secrets.
 * - **When not to run at all.** `pull_request_target` gives a stranger's change the
 *   secrets of the repository (ADR-0007), so the action refuses that event.
 *
 * It runs in the tool's directory, where the prompts and the measured accuracy are. The
 * repository under test is `GITHUB_WORKSPACE`, and nothing is written there.
 */

export interface ActionDeps {
  env?: NodeJS.ProcessEnv
  log?: (message: string) => void
  analyze?: typeof analyze
  triage?: typeof triage
}

/** The part of the marker line that a comment is found by. A summary has no use for it. */
const MARKER = /^<!-- sentra:report -->\n/

/**
 * Whether this run may write the history: an event about the default branch itself.
 *
 * `workflow_run` and `pull_request_target` name that branch too, and carry the results
 * of a pull request, so the events are listed and not the exceptions. A schedule always
 * runs on the default branch, and its payload does not say which that is.
 */
export function writesHistory(env: NodeJS.ProcessEnv): boolean {
  if (env.GITHUB_EVENT_NAME === 'schedule') return true
  const branch = env.SENTRA_INPUT_DEFAULT_BRANCH ?? ''
  return (
    branch !== '' &&
    env.GITHUB_REF === `refs/heads/${branch}` &&
    ['push', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME ?? '')
  )
}

/** An input that holds one thing per line. */
const linesOf = (input = ''): string[] =>
  input
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')

/** The reports that are there, and the lines of the input that lead to none. */
export function reportsIn(
  input: string,
  workspace: string,
): { found: string[]; missing: string[] } {
  const lines = linesOf(input)
  const isFile = (path: string): boolean =>
    statSync(resolve(workspace, path), { throwIfNoEntry: false })?.isFile() === true
  const found = new Set<string>()
  const missing: string[] = []
  for (const line of lines) {
    // A glob for the reports of some shards finds the `test-results/` beside them as well.
    const paths = isFile(line) ? [line] : globSync(line, { cwd: workspace }).filter(isFile).sort()
    if (paths.length === 0) missing.push(line)
    for (const path of paths) found.add(resolve(workspace, path))
  }
  return { found: [...found], missing }
}

/** One line of a workflow command. A line break in it would start another. */
const command = (kind: 'error' | 'warning' | 'notice', title: string, message: string): string =>
  `::${kind} title=${title}::${message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')}`

export async function main(deps: ActionDeps = {}): Promise<number> {
  const env = deps.env ?? process.env
  const log = deps.log ?? console.log
  const fail = (title: string, message: string): number => {
    log(command('error', title, message))
    return 1
  }

  if (env.GITHUB_EVENT_NAME === 'pull_request_target') {
    return fail(
      'Sentra does not run on pull_request_target',
      'That event gives a change from a fork the secrets of this repository. Use pull_request: a ' +
        'fork then gets the baseline heuristic and a report in the job summary.',
    )
  }

  const workspace = env.GITHUB_WORKSPACE ?? ''
  const temp = env.RUNNER_TEMP ?? ''
  if (workspace === '' || temp === '') {
    return fail('Not in a workflow', 'GITHUB_WORKSPACE and RUNNER_TEMP have to be set.')
  }

  const { found, missing } = reportsIn(env.SENTRA_INPUT_REPORTS ?? '', workspace)
  for (const line of missing) {
    log(
      command(
        'warning',
        'A test report is missing',
        `${line} leads to no file, so nothing of it is triaged.`,
      ),
    )
  }
  if (found.length === 0) {
    return fail(
      'No test report to triage',
      'None of the paths in `reports` leads to a file. The suite has to write a JSON report, and ' +
        'this job has to have it, for example from actions/download-artifact.',
    )
  }

  const dir = join(temp, 'sentra')
  const state = join(temp, 'sentra-state')
  for (const each of [dir, state]) mkdirSync(each, { recursive: true })
  const analysis = join(state, 'analysis.json')
  const report = join(dir, 'report.md')
  const html = join(dir, 'triage-report.html')
  const persists = writesHistory(env)

  // What the two commands print has names of tests in it, and a pull request writes
  // those. Until the token comes back the runner obeys no command it finds there.
  const token = randomUUID()
  log(`::stop-commands::${token}`)
  let code: number
  try {
    code = (deps.analyze ?? analyze)(
      [
        ...found.flatMap((path) => ['--report', path]),
        ...['--root', workspace],
        ...['--history', join(state, 'history.json')],
        ...['--out', analysis],
        ...(persists ? ['--write-history'] : []),
      ],
      { env, log },
    )
    if (code === 0) {
      // Before the model is asked, so that a triage that breaks does not cost the history.
      append(env.GITHUB_OUTPUT, [`history-written=${String(persists)}`])
      code = await (deps.triage ?? triage)(
        [
          ...['--root', workspace],
          ...['--analysis', analysis],
          ...linesOf(env.SENTRA_INPUT_TEST_PATHS).flatMap((glob) => ['--tests', glob]),
          ...['--out', report],
          ...['--html', html],
          ...['--spans', join(dir, 'otel-spans.json')],
          ...((env.SENTRA_INPUT_BUDGET ?? '') === ''
            ? []
            : ['--budget', env.SENTRA_INPUT_BUDGET ?? '']),
        ],
        { env, log },
      )
    }
  } finally {
    log(`::${token}::`)
  }
  if (code !== 0) {
    return fail('Sentra could not triage this run', 'The log of this step says why.')
  }

  const parsed = parseAnalysis(JSON.parse(readFileSync(analysis, 'utf8')), analysis)
  const triaged = selectForTriage(parsed).length
  const written = triaged > 0
  const page = written && existsSync(html)
  if (written && !page) {
    log(command('warning', 'There is no interactive report', 'The log of this step says why.'))
  }

  append(env.GITHUB_OUTPUT, [
    `triaged=${String(triaged)}`,
    `report=${written ? report : ''}`,
    `html-report=${page ? html : ''}`,
  ])
  append(env.GITHUB_STEP_SUMMARY, [
    written
      ? readFileSync(report, 'utf8').replace(MARKER, '')
      : `## Flaky-test triage\n\nNothing to triage: ${String(parsed.tests.length)} tests in ` +
        `${found.map((path) => `\`${relative(workspace, path)}\``).join(', ')}, and none failed or was flaky.`,
  ])
  return 0
}

/** To one of the files the runner reads after the step. Nowhere, outside a workflow. */
function append(file: string | undefined, lines: readonly string[]): void {
  if (file !== undefined && file !== '') appendFileSync(file, `${lines.join('\n')}\n`)
}

if (process.argv[1]?.endsWith('action.ts') === true) {
  process.exitCode = await main()
}
