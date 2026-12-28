import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
// Imported here rather than awaited inside the one test that uses it. Loading
// `agents/report.ts` and its imports took 5s on a busy machine, all of it charged
// to that test's five-second limit; here it is paid while the file is collected,
// like every other import.
import { NO_SPEND } from '../../agents/ledger.js'
import { COMMENT_LIMIT, renderReport } from '../../agents/report.js'

/**
 * The comment upsert: `scripts/comment.mjs`, and the two places that run it.
 *
 * It only ever runs where a mistake is visible to everyone watching the pull request,
 * so its behaviour is checked here, and it was watched on real pull requests: #192
 * created a comment, #196 edited that same one in place.
 *
 * The failure this guards against is not a crash, and never was — it is a fresh comment
 * per push, which turns an active pull request into a wall of stale analysis and
 * guarantees the feature is muted within a week.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const yaml = (path: string): unknown => parse(readFileSync(join(root, path), 'utf8'))

interface Step {
  id?: string
  name?: string
  if?: string
  uses?: string
  env?: Record<string, string>
  with?: Record<string, string>
}
const ciSteps =
  (yaml('.github/workflows/ci.yml') as { jobs: Record<string, { steps: Step[] } | undefined> }).jobs
    .analyze?.steps ?? []
const actionSteps = (yaml('action.yml') as { runs: { steps: Step[] } }).runs.steps
const inCi = ciSteps.find((step) => step.name === 'Upsert PR comment')
const inAction = actionSteps.find((step) => step.name === 'Keep the comment')

describe('the step that comments', () => {
  /**
   * And nothing else in the condition but the switch of the action. With no status
   * function in it, GitHub runs the step only when the ones before it succeeded, so a
   * missing report means a green run and not a crash.
   */
  it('does not run outside a pull request, or after a triage that failed', () => {
    expect(inCi?.if).toBe("github.event_name == 'pull_request'")
    expect(inAction?.if).toBe("inputs.comment == 'true' && github.event_name == 'pull_request'")
  })

  it('runs the shared script, under the same version of the same action', () => {
    expect(inCi?.uses).toMatch(/^actions\/github-script@[0-9a-f]{40}$/)
    expect(inAction?.uses).toBe(inCi?.uses)
    for (const step of [inCi, inAction]) {
      expect(step?.with?.script).toMatch(
        /await import\(`\$\{process\.env\.\w+\}\/scripts\/comment\.mjs`\)/,
      )
    }
  })

  /** A path is text, and text put into a script is code. */
  it('gets every value from its environment, and none written into the script', () => {
    expect(inAction?.with?.script).not.toContain('${{')
    expect(inAction?.env?.SENTRA_REPORT).toBe('${{ steps.triage.outputs.report }}')
    expect(inCi?.with?.script).not.toContain('${{')
  })

  /** #500. The address exists only after the upload, so the step that has it comes first. */
  it('is given the address of the interactive report, by a step that ran before it', () => {
    const address = '${{ steps.html.outputs.artifact-url }}'
    expect(inAction?.env?.SENTRA_PAGE).toBe(address)
    expect(inAction?.with?.script).toContain('SENTRA_PAGE: page }')
    expect(inCi?.env?.PAGE).toBe(address)
    expect(inCi?.with?.script).toContain('page: process.env.PAGE')
    for (const [steps, comments] of [
      [ciSteps, inCi],
      [actionSteps, inAction],
    ] as const) {
      const upload = steps.findIndex((step) => step.id === 'html')
      expect(steps[upload]?.with).toMatchObject({ archive: false })
      expect(upload).toBeLessThan(steps.findIndex((step) => step === comments))
    }
  })
})

describe('the script', () => {
  interface Comment {
    id: number
    body?: string
    user?: { login: string }
  }
  let comment: (given: object) => Promise<void>
  beforeAll(async () => {
    const script = join(root, 'scripts/comment.mjs')
    comment = ((await import(script)) as { default: typeof comment }).default
  })

  const REPORT = '<!-- sentra:report -->\n## Flaky-test triage'
  const report = join(mkdtempSync(join(tmpdir(), 'sentra-comment-')), 'report.md')
  writeFileSync(report, REPORT)

  const upsert = async (
    comments: Comment[],
    path = report,
    refusal?: { status: number },
    {
      viewer = 'github-actions[bot]',
      head = 'abcdef1234567890',
      ...given
    }: { viewer?: string; head?: string; workflow?: string; page?: string } = {},
  ): Promise<string[]> => {
    const calls: string[] = []
    const issues = {
      listComments: 'list',
      updateComment: ({ comment_id, body }: { comment_id: number; body: string }) =>
        void calls.push(`update ${String(comment_id)}: ${body}`),
      createComment: ({ body }: { body: string }) => {
        if (refusal !== undefined) throw Object.assign(new Error('refused'), refusal)
        calls.push(`create: ${body}`)
      },
    }
    const pulls = {
      get: () =>
        head === ''
          ? Promise.reject(new Error('no'))
          : Promise.resolve({ data: { head: { sha: head } } }),
    }
    await comment({
      // Only through `paginate`: an old pull request has more comments than one page
      // holds, and a second comment would go beside the one that was not found.
      github: {
        rest: { issues, pulls },
        paginate: () => Promise.resolve(comments),
        graphql: () =>
          viewer === ''
            ? Promise.reject(new Error('no'))
            : Promise.resolve({ viewer: { login: viewer } }),
      },
      context: {
        repo: { owner: 'o', repo: 'r' },
        issue: { number: 1 },
        payload: { pull_request: { head: { sha: 'abcdef1234567890' } } },
      },
      core: { notice: (message: string) => void calls.push(`notice: ${message}`) },
      report: path,
      ...given,
    })
    return calls
  }
  const bot = { login: 'github-actions[bot]' }

  it('creates the first comment', async () => {
    expect(await upsert([{ id: 1, body: 'nice work', user: bot }])).toEqual([`create: ${REPORT}`])
  })

  it('updates its own comment on the next push', async () => {
    const comments = [
      { id: 1, body: 'hi' },
      { id: 7, body: REPORT, user: bot },
    ]
    expect(await upsert(comments)).toEqual([`update 7: ${REPORT}`])
  })

  it.each([
    ['there is no file', '/nowhere/report.md'],
    ['the action names none', ''],
  ])('says nothing on a pull request that never had a failure, when %s', async (_name, path) => {
    expect(await upsert([{ id: 1, body: 'nice work', user: bot }], path)).toEqual([])
  })

  it('clears the comment of an earlier push once nothing fails, and fills it again', async () => {
    const before = [{ id: 7, body: `${REPORT}\n| a test | app_code |`, user: bot }]
    const [cleared = ''] = await upsert(before, '')
    expect(cleared).toMatch(/^update 7: <!-- sentra:report -->\n## Flaky-test triage\n/)
    expect(cleared).toContain('No failing or flaky test in the results of `abcdef1`.')
    expect(cleared).not.toContain('app_code')

    const body = cleared.replace('update 7: ', '')
    expect(await upsert([{ id: 7, body, user: bot }])).toEqual([`update 7: ${REPORT}`])
  })

  it('does not write into a comment somebody else started with the marker', async () => {
    const planted = { id: 3, body: REPORT, user: { login: 'stranger' } }
    expect(await upsert([planted])).toEqual([`create: ${REPORT}`])
    expect(await upsert([planted, { id: 9, body: REPORT, user: bot }])).toEqual([
      `update 9: ${REPORT}`,
    ])
  })

  /** Two workflows on one pull request. The green one must not clear the list of the red one. */
  it('finds the comment of its own workflow, and leaves that of another alone', async () => {
    const e2e = { id: 7, body: '<!-- sentra:report e2e.yml -->\n| a test |', user: bot }
    const unit = { workflow: 'unit.yml' }
    expect(await upsert([e2e], '', undefined, unit)).toEqual([])
    expect(await upsert([e2e], report, undefined, unit)).toEqual([
      'create: <!-- sentra:report unit.yml -->\n## Flaky-test triage',
    ])
    expect(await upsert([e2e], report, undefined, { workflow: 'e2e.yml' })).toEqual([
      'update 7: <!-- sentra:report e2e.yml -->\n## Flaky-test triage',
    ])
  })

  it('finds what another token wrote, and the job’s own when it cannot ask', async () => {
    const by = (login: string) => [{ id: 7, body: REPORT, user: { login } }]
    const as = (viewer: string, comments: Comment[]) =>
      upsert(comments, report, undefined, { viewer })
    expect(await as('sentra-bot', by('sentra-bot'))).toEqual([`update 7: ${REPORT}`])
    expect(await as('our-app', by('our-app[bot]'))).toEqual([`update 7: ${REPORT}`])
    expect(await as('sentra-bot', by('github-actions[bot]'))).toEqual([`create: ${REPORT}`])
    expect(await as('', by('github-actions[bot]'))).toEqual([`update 7: ${REPORT}`])
  })

  /** #474. The older of two runs can end last, and its failures are not of this commit. */
  it.each([
    ['a report', report],
    ['nothing to report', ''],
  ])('leaves the comment to the run of the newer commit, with %s', async (_name, path) => {
    const mine = [{ id: 7, body: REPORT, user: bot }]
    const newer = { head: '9999999aaaaaaa' }
    for (const comments of [mine, []]) {
      expect(await upsert(comments, path, undefined, newer)).toEqual([
        'notice: The pull request has moved on from abcdef1 to 9999999, so its comment is left to that run.',
      ])
    }
  })

  it('comments all the same when the token cannot read which commit is the newest', async () => {
    expect(await upsert([], report, undefined, { head: '' })).toEqual([`create: ${REPORT}`])
  })

  describe('with the address of the interactive report', () => {
    const page = 'https://github.com/o/r/actions/runs/1/artifacts/2'
    const LINK = `[Open the interactive report](${page}) to filter, search and go through them one at a time.`
    const saved = (name: string, text: string): string => {
      const path = join(mkdtempSync(join(tmpdir(), 'sentra-comment-')), name)
      writeFileSync(path, text)
      return path
    }
    const rendered = renderReport({
      triaged: [],
      commitSha: 'abc1234def5678',
      branch: 'feat/$&-and-$1',
      runId: '1',
      models: ['claude-opus-5'],
      promptVersions: { triage: 'triage.v1' },
      spend: NO_SPEND,
    })

    it('links to it under the count of the failures, and changes nothing else', async () => {
      const path = saved('report.md', rendered)
      const [plain = ''] = await upsert([], path)
      const [linked = ''] = await upsert([], path, undefined, { page, workflow: 'e2e.yml' })
      const lines = linked.split('\n')
      expect(lines[0]).toBe('create: <!-- sentra:report e2e.yml -->')
      expect(lines.indexOf(LINK)).toBe(lines.findIndex((line) => line.includes('abc1234')) + 2)
      expect(linked.replace(`\n\n${LINK}`, '').replace(' e2e.yml', '')).toBe(plain)
    })

    it('has no link when nothing was uploaded, and none in a comment that is cleared', async () => {
      const path = saved('report.md', rendered)
      expect((await upsert([], path, undefined, { page: '' }))[0]).not.toContain('interactive')
      const before = [{ id: 7, body: `${REPORT}\n\n${LINK}`, user: bot }]
      const [cleared = ''] = await upsert(before, '', undefined, { page })
      expect(cleared).toContain('No failing or flaky test')
      expect(cleared).not.toContain('interactive')
    })

    /** The longest names GitHub allows, on a host of its own. A refused comment is no comment. */
    it('stays within what GitHub accepts when the report is as long as it may be', async () => {
      const long = `https://${'h'.repeat(253)}/${'o'.repeat(39)}/${'r'.repeat(100)}/actions/runs/${'1'.repeat(20)}/artifacts/${'2'.repeat(20)}`
      const path = saved('report.md', rendered + 'x'.repeat(COMMENT_LIMIT - rendered.length))
      const workflow = `${'w'.repeat(251)}.yml`
      const [body = ''] = await upsert([], path, undefined, { page: long, workflow })
      expect(body).toContain(long)
      expect(body.replace('create: ', '').length).toBeLessThanOrEqual(65_536)
    })
  })

  /** What every pull request from a fork gets, and the report is not lost with it. */
  it('says where the report is when the token may only read, and fails on anything else', async () => {
    const [notice = ''] = await upsert([], report, { status: 403 })
    expect(notice).toMatch(/^notice: .* summary of the run and in its triage-report artifact/)
    await expect(upsert([], report, { status: 500 })).rejects.toThrow('refused')
  })
})

describe('what the comment carries', () => {
  /**
   * The commit is the first line of the report, because a comment edited in
   * place otherwise gives no way to tell which push it describes.
   */
  it('names the commit it analysed', () => {
    const report = renderReport({
      triaged: [],
      commitSha: 'abc1234def5678',
      branch: 'main',
      runId: '1',
      models: ['claude-opus-5'],
      promptVersions: { triage: 'triage.v1' },
      spend: NO_SPEND,
    })
    expect(report).toContain('`abc1234`')
  })
})
