import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ClassificationInputSchema } from '@sentra/contracts'
import { describe, expect, it, vi } from 'vitest'
import { DIFF_CUT, DIFF_LIMIT, diffRange, fitDiff, readDiff, recordingsLeftOut } from './diff.js'
import { GIT_TRUNCATED, openRepository, type GitReader } from './git.js'
import { RECORDINGS } from './recordings.js'
import { redactSecrets } from './redact.js'

/**
 * Which diff a run reads, and what it does when git cannot answer.
 *
 * Most of this needs no repository: the range is a function of the environment
 * and the failure handling is a function of a rejected promise. The part a fake
 * cannot prove is what the range *means* — that three dots against the base
 * leave out what the base gained since — so that part runs against a real
 * repository built by real git, the same way `git.test.ts` does.
 */

vi.setConfig({ testTimeout: 30_000 })

const reader = (diff: GitReader['diff']): GitReader => ({
  diff,
})

/** A repository that says `patch` changed, in the files `paths`. */
const answering = (patch: string, paths: readonly string[]): GitReader =>
  reader((options) =>
    Promise.resolve(options?.namesOnly === true ? paths.map((p) => `${p}\0`).join('') : patch),
  )

describe('the range', () => {
  it('is everything since the merge base on a pull request', () => {
    expect(diffRange({ GITHUB_BASE_REF: 'main' })).toBe('origin/main...HEAD')
    expect(diffRange({ GITHUB_BASE_REF: 'release/1.x' })).toBe('origin/release/1.x...HEAD')
  })

  /** GitHub sets the variable on every event and leaves it empty outside pull requests. */
  it('is the commit against its parent on a push, where the base is empty', () => {
    expect(diffRange({ GITHUB_BASE_REF: '' })).toBe('HEAD~1..HEAD')
  })

  it('is the commit against its parent locally, where the base is unset', () => {
    expect(diffRange({})).toBe('HEAD~1..HEAD')
  })
})

describe('reading it', () => {
  it('asks the facade for that range and returns what it says', async () => {
    const ranges: string[] = []
    const read = await readDiff(
      () =>
        reader((options) => {
          ranges.push(options?.range ?? '')
          return Promise.resolve('diff --git a/x.ts b/x.ts\n')
        }),
      { GITHUB_BASE_REF: 'main' },
    )
    expect(new Set(ranges)).toEqual(new Set(['origin/main...HEAD']))
    expect(read).toEqual({ range: 'origin/main...HEAD', diff: 'diff --git a/x.ts b/x.ts\n' })
  })

  it('returns no diff and no failure for an empty change', async () => {
    expect(await readDiff(() => reader(() => Promise.resolve('')), {})).toEqual({
      range: 'HEAD~1..HEAD',
    })
  })

  it('returns the reason, not a rejection, when git fails', async () => {
    const read = await readDiff(
      () => reader(() => Promise.reject(new Error('fatal: bad revision'))),
      {},
    )
    expect(read).toEqual({ range: 'HEAD~1..HEAD', failure: 'fatal: bad revision' })
  })

  /** Opening is inside the guard: a client that cannot be built is one more way to have no diff. */
  it('returns the reason when the facade cannot be opened at all', async () => {
    const read = await readDiff(() => {
      throw new Error('no such directory')
    }, {})
    expect(read.failure).toBe('no such directory')
    expect(read.diff).toBeUndefined()
  })

  it('describes a thrown non-error rather than losing it', async () => {
    const read = await readDiff(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- the case under test
      throw 'a string'
    }, {})
    expect(read.failure).toBe('a string')
  })

  it('caps what it returns to the contract', async () => {
    const huge = `diff --git a/x.ts b/x.ts\n${'+line\n'.repeat(10_000)}`
    const read = await readDiff(() => reader(() => Promise.resolve(huge)), {})
    expect(read.diff?.length).toBeLessThanOrEqual(DIFF_LIMIT)
    expect(read.cutFrom).toBe(huge.length)
  })

  it('asks git for every changed path when it had to cut, over the same range', async () => {
    const asked: unknown[] = []
    const read = await readDiff(
      () =>
        reader((options) => {
          asked.push(options)
          return Promise.resolve(
            options?.namesOnly === true ? 'x.ts\0app/board.ts\0' : '+line\n'.repeat(10_000),
          )
        }),
      { GITHUB_BASE_REF: 'main' },
    )
    expect(asked).toEqual([
      { range: 'origin/main...HEAD', namesOnly: true },
      { range: 'origin/main...HEAD', leaveOut: RECORDINGS },
    ])
    expect(read.changedPaths).toEqual(['x.ts', 'app/board.ts'])
  })

  /** A partial list would bring back the false "no" the list exists to prevent. */
  it('has no diff at all when even the list of paths was cut', async () => {
    const read = await readDiff(
      () =>
        reader((options) =>
          Promise.resolve(
            options?.namesOnly === true ? `x.ts\0app/bo${GIT_TRUNCATED}` : 'x'.repeat(30_000),
          ),
        ),
      {},
    )
    expect(read).toEqual({
      range: 'HEAD~1..HEAD',
      failure: 'the change touches too many files to list',
    })
  })

  it('claims no cut, and gives no list, when the diff fitted', async () => {
    const read = await readDiff(() => answering('diff --git a/x b/x\n', ['x']), {})
    expect(read).toEqual({ range: 'HEAD~1..HEAD', diff: 'diff --git a/x b/x\n' })
  })
})

/** #441. A recording quotes a change of its own, and that was read as the change under test. */
describe('recorded answers in the change', () => {
  const CASSETTE = 'agents/replay/cassettes/triage.v2.0a.json'
  const ANSWER = 'eval/cause-study/answers/root-cause.v3.0b.json'
  const PATCH = 'diff --git a/x.ts b/x.ts\n+one\n'

  it('are left out, with their number in their place and every path kept', async () => {
    const paths = [CASSETTE, ANSWER, 'x.ts']
    expect(await readDiff(() => answering(PATCH, paths), {})).toEqual({
      range: 'HEAD~1..HEAD',
      diff: `${PATCH}${recordingsLeftOut(2)}`,
      leftOut: 2,
      changedPaths: paths,
    })
  })

  /** An empty diff would say that nothing changed. */
  it('are still named when nothing else changed', async () => {
    const read = await readDiff(() => answering('', [CASSETTE]), {})
    expect(read.diff).toBe(recordingsLeftOut(1))
    expect(read.changedPaths).toEqual([CASSETTE])
  })

  it('are named after a cut too, inside the contract', async () => {
    const read = await readDiff(() => answering('+line\n'.repeat(10_000), [CASSETTE, 'x.ts']), {})
    expect(read.diff?.endsWith(`${DIFF_CUT}${recordingsLeftOut(1)}`)).toBe(true)
    expect(read.diff?.length).toBeLessThanOrEqual(DIFF_LIMIT)
    expect(read.cutFrom).toBe(60_000)
  })
})

describe('fitting the contract', () => {
  it('leaves a diff under the limit exactly as it is', () => {
    expect(fitDiff('diff --git a/x b/x\n+one\n')).toBe('diff --git a/x b/x\n+one\n')
  })

  it('cuts at a line boundary, under the limit, and says it cut', () => {
    const cut = fitDiff(`head\n${'+a line of patch\n'.repeat(50)}`, 200)
    expect(cut.length).toBeLessThanOrEqual(200)
    expect(cut.endsWith(DIFF_CUT)).toBe(true)
    expect(cut.slice(0, -DIFF_CUT.length).endsWith('+a line of patch')).toBe(true)
  })

  it('still fits when there is no line boundary to cut at', () => {
    const cut = fitDiff('x'.repeat(1_000), 200)
    expect(cut.length).toBeLessThanOrEqual(200)
    expect(cut.endsWith(DIFF_CUT)).toBe(true)
  })

  /** The scrub runs later, on what is left, and half a key does not look like one. */
  it.each([0, 40, 120, 500, 900])('takes a key out whole when the cut lands %i into it', (into) => {
    const key = [
      '+-----BEGIN RSA PRIVATE KEY-----',
      ...Array.from({ length: 20 }, () => `+${'MIIEpAIBAAKCAQEA'.repeat(4)}`),
      '+-----END RSA PRIVATE KEY-----',
    ].join('\n')
    const before = `diff --git a/x b/x\n+API_TOKEN=abcdefgh12345678\n${'+line\n'.repeat(200)}`
    const limit = before.length + into + DIFF_CUT.length
    const cut = fitDiff(`${before}${key}\n${'+more\n'.repeat(500)}`, limit)
    expect(cut).not.toContain('MIIE')
    expect(cut).not.toContain('PRIVATE KEY')
    // What comes before the key is untouched, so the scrub still counts it.
    expect(cut).toBe(`${before.trimEnd()}${DIFF_CUT}`)
  })

  it('keeps a key that ends before the cut, for the scrub to find and count', () => {
    const key = '-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----'
    const cut = fitDiff(`head\n${key}\n${'+more\n'.repeat(100)}`, 300)
    expect(redactSecrets(cut).count).toBe(1)
  })

  it('cuts above both when one secret sits inside another', () => {
    const nested = `password: "${'a'.repeat(60)}-----BEGIN PRIVATE KEY-----"\nMIIE\n-----END PRIVATE KEY-----`
    const cut = fitDiff(`head\n${nested}\n${'+more\n'.repeat(100)}`, 110 + DIFF_CUT.length)
    expect(cut).toBe(`head${DIFF_CUT}`)
  })

  /** The point of the cap: what the pipeline builds is an input the contract accepts. */
  it('produces a diff the classification input contract accepts', () => {
    const subject = {
      result: {
        testId: 't',
        title: 't',
        file: 'tests/e2e/t.spec.ts',
        status: 'failed',
        attempts: 1,
        flakyWithinRun: false,
        durationMs: 1,
        annotations: [],
      },
      signal: {
        testId: 't',
        flakinessScore: 0,
        consecutiveFailures: 1,
        totalRuns: 1,
        firstSeenAt: '2026-08-01T00:00:00.000Z',
        lastPassedAt: null,
        statusHistory: 'F',
        isNew: true,
      },
    }
    const diff = fitDiff(`diff --git a/x b/x\n${'+y\n'.repeat(20_000)}`)
    expect(
      ClassificationInputSchema.safeParse({ subject, diff, historyAvailable: true }).success,
    ).toBe(true)
  })
})

describe('against a real repository', () => {
  const git = (cwd: string, args: string[]): string =>
    execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 't@example.com',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
      },
    })

  const commit = (cwd: string, path: string, contents: string, message: string): void => {
    mkdirSync(join(cwd, path, '..'), { recursive: true })
    writeFileSync(join(cwd, path), contents)
    git(cwd, ['add', '.'])
    git(cwd, ['commit', '--quiet', '-m', message])
  }

  /**
   * A pull request branched from main, and a main that moved on after it did.
   * `refs/remotes/origin/main` is what `actions/checkout` leaves behind with
   * `fetch-depth: 0`, written directly here because there is no remote.
   */
  function pullRequest(): string {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-diff-'))
    git(dir, ['init', '--quiet', '--initial-branch=main'])
    commit(dir, 'app/board.ts', 'export const rows = 1\n', 'base')

    git(dir, ['checkout', '--quiet', '-b', 'feature'])
    commit(dir, 'app/board.ts', 'export const rows = 2\n', 'the pull request')

    git(dir, ['checkout', '--quiet', 'main'])
    commit(dir, 'docs/later.md', '# landed on main afterwards\n', 'main moves on')
    git(dir, ['update-ref', 'refs/remotes/origin/main', 'main'])

    git(dir, ['checkout', '--quiet', 'feature'])
    return dir
  }

  /**
   * Three dots, not two. Two would show the pull request *and* the reverse of
   * everything main gained since it branched, and the baseline would read a
   * file the pull request never touched as one it changed.
   */
  it('shows the pull request and nothing main gained after it branched', async () => {
    const dir = pullRequest()
    const read = await readDiff(() => openRepository({ cwd: dir }), { GITHUB_BASE_REF: 'main' })
    expect(read.failure).toBeUndefined()
    expect(read.diff).toContain('diff --git a/app/board.ts b/app/board.ts')
    expect(read.diff).not.toContain('docs/later.md')
  })

  it('names a file the cut diff no longer shows', async () => {
    const dir = pullRequest()
    commit(dir, 'app/a-long-one.ts', 'export const x = 1\n'.repeat(2_000), 'a long file')
    const read = await readDiff(() => openRepository({ cwd: dir }), { GITHUB_BASE_REF: 'main' })
    expect(read.diff).not.toContain('app/board.ts')
    expect(read.changedPaths).toEqual(['app/a-long-one.ts', 'app/board.ts'])
  })

  it('fails, rather than reading as empty, when the base was never fetched', async () => {
    const dir = pullRequest()
    const read = await readDiff(() => openRepository({ cwd: dir }), { GITHUB_BASE_REF: 'gone' })
    expect(read.diff).toBeUndefined()
    expect(read.failure).toMatch(/origin\/gone/)
  })

  it('fails when the directory is not a repository', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'sentra-diff-none-'))
    const read = await readDiff(() => openRepository({ cwd: bare }), {})
    expect(read.diff).toBeUndefined()
    expect(read.failure).toMatch(/not a git repository/i)
  })

  /** The checkout `actions/checkout` gives by default, and the one this job opts out of. */
  it('fails, and names the depth, on a shallow clone', async () => {
    const source = pullRequest()
    const shallow = mkdtempSync(join(tmpdir(), 'sentra-diff-shallow-'))
    git(shallow, ['clone', '--quiet', '--depth', '1', `file://${source}`, 'checkout'])
    const read = await readDiff(() => openRepository({ cwd: join(shallow, 'checkout') }), {})
    expect(read.diff).toBeUndefined()
    expect(read.failure).toContain('fetch-depth: 0')
  })
})
