import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
// Imported here rather than awaited inside the one test that uses it. Loading
// `agents/report.ts` and its imports took 5s on a busy machine, all of it charged
// to that test's five-second limit; here it is paid while the file is collected,
// like every other import.
import { NO_SPEND } from '../../agents/ledger.js'
import { renderReport } from '../../agents/report.js'

/**
 * The comment upsert, asserted against the workflow that contains it.
 *
 * It is a dozen lines of JavaScript embedded in YAML, which is the least
 * testable place in the repository — no types, no imports, and it only ever runs
 * where a mistake is visible to everyone watching the pull request. So the
 * properties are checked here, and the behaviour was watched on real pull
 * requests: #192 created one, #196 edited that same comment in place.
 *
 * The failure this guards against is not a crash, and never was — it is a wall of stale analysis. It is a fresh comment per
 * push, which turns an active pull request into a wall of stale analysis and
 * guarantees the feature is muted within a week.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const workflow = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8')
const parsed = parse(workflow) as {
  jobs: Record<string, { steps?: { name?: string; if?: string; with?: { script?: string } }[] }>
}

const step = parsed.jobs.analyze?.steps?.find((s) => s.name === 'Upsert PR comment')
const script = step?.with?.script ?? ''

describe('the upsert step', () => {
  it('exists, in the one job with permission to comment', () => {
    expect(script).not.toBe('')
  })

  /** Written by `agents/report.ts`, which owns the document, and matched here. */
  it('finds its own comment by a hidden marker', () => {
    expect(script).toContain('<!-- sentra:report -->')
    expect(script).toContain('startsWith(MARKER)')
  })

  /**
   * An old pull request has more comments than one page holds, and `listComments`
   * without pagination would silently stop looking — then post a second comment
   * beside the one it failed to find.
   */
  it('paginates, so an old pull request still finds its comment', () => {
    expect(script).toContain('github.paginate')
    expect(script).not.toMatch(/await github\.rest\.issues\.listComments\(/)
  })

  it('updates when it finds one and creates when it does not', () => {
    expect(script).toContain('updateComment')
    expect(script).toContain('createComment')
    // A deleted comment simply is not found, so the create branch handles it —
    // no special case, and nothing to throw.
    expect(script).toMatch(/if \(existing\)[\s\S]*else[\s\S]*createComment/)
  })

  /** Replaced wholesale. Appending would grow a comment nobody finishes reading. */
  it('replaces the body rather than appending to it', () => {
    expect(script).toContain("fs.readFileSync('report.md', 'utf8')")
    expect(script).not.toContain('existing.body +')
  })

  /**
   * And nothing else in the condition. With no status function in it, GitHub runs
   * the step only when the ones before it succeeded, so a missing report means a
   * green run and not a crash.
   */
  it('does not run outside a pull request, or after a triage that failed', () => {
    expect(step?.if).toBe("github.event_name == 'pull_request'")
  })
})

/** The script itself, run against a client that records what it was asked to do. */
describe('the script, run', () => {
  interface Comment {
    id: number
    body?: string
    user?: { login: string }
  }
  const REPORT = '<!-- sentra:report -->\n## Flaky-test triage'
  // An arrow that is not async has the plain Function constructor, which refuses `await`.
  // eslint-disable-next-line @typescript-eslint/require-await
  const AsyncFunction = (async () => undefined).constructor as new (
    ...args: string[]
  ) => (github: unknown, context: unknown, require: unknown) => Promise<void>

  const upsert = async (comments: Comment[], report: string | null = REPORT): Promise<string[]> => {
    const calls: string[] = []
    const issues = {
      listComments: 'list',
      updateComment: ({ comment_id, body }: { comment_id: number; body: string }) =>
        void calls.push(`update ${String(comment_id)}: ${body}`),
      createComment: ({ body }: { body: string }) => void calls.push(`create: ${body}`),
    }
    await new AsyncFunction('github', 'context', 'require', script)(
      { rest: { issues }, paginate: () => Promise.resolve(comments) },
      {
        repo: { owner: 'o', repo: 'r' },
        issue: { number: 1 },
        payload: { pull_request: { head: { sha: 'abcdef1234567890' } } },
      },
      () => ({ existsSync: () => report !== null, readFileSync: () => report }),
    )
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

  it('says nothing on a pull request that never had a failure', async () => {
    expect(await upsert([{ id: 1, body: 'nice work', user: bot }], null)).toEqual([])
  })

  it('clears the comment of an earlier push once nothing fails, and fills it again', async () => {
    const before = [{ id: 7, body: `${REPORT}\n| a test | app_code |`, user: bot }]
    const [cleared = ''] = await upsert(before, null)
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
