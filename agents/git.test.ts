import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  GIT_OUTPUT_CAP,
  GIT_TRUNCATED,
  ShallowCheckoutError,
  openRepository,
  type GitReader,
} from './git.js'
import { diffHeaders } from './diff-headers.js'
import { isRecording, RECORDINGS } from './recordings.js'

/**
 * Against a real repository built by real git, not a mocked client.
 *
 * The claim is that this object cannot write. A mock proves what the mock was
 * told to do; only a real client against a real checkout shows what the surface
 * actually exposes — and the shallow-checkout behaviour, which is the one that
 * bites in CI, exists nowhere except in git itself.
 */

// Both limits: the repository is built in `beforeAll` — seven git processes —
// and a hook answers to `hookTimeout`, 10s by default. With the machine busy
// that hook took 9.3s, so the slowest part of the file was on the shortest clock.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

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

/** Four commits, so `HEAD~1..HEAD` and a shallow clone both have something to say. */
function buildRepository(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sentra-git-'))
  git(dir, ['init', '--quiet', '--initial-branch=main'])

  writeFileSync(join(dir, 'README.md'), '# probe\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '--quiet', '-m', 'first: the readme'])

  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'board.ts'), 'export const rows = 1\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '--quiet', '-m', 'second: a module'])

  writeFileSync(join(dir, 'src', 'board.ts'), 'export const rows = 2\nexport const cols = 3\n')
  writeFileSync(join(dir, 'src', 'later.ts'), 'export const added = true\n')
  git(dir, ['add', '.'])
  git(dir, ['commit', '--quiet', '-m', 'third: change one, add one'])

  return dir
}

let repo = ''
let reader: GitReader

beforeAll(() => {
  repo = buildRepository()
  reader = openRepository({ cwd: repo })
})

describe('what the object exposes', () => {
  /**
   * The guardrail, asserted rather than described. `docs/limitations-and-guardrails.md`
   * promises agents never push, tag or commit; this is what makes that a
   * property of the object instead of a habit.
   */
  it('is one read and nothing else', () => {
    expect(Object.keys(reader)).toEqual(['diff'])
  })

  it.each(['push', 'commit', 'add', 'checkout', 'tag', 'raw', 'fetch', 'reset', 'clean'])(
    'has no %s on it, by any route',
    (method) => {
      expect(method in reader).toBe(false)
      expect((reader as unknown as Record<string, unknown>)[method]).toBeUndefined()
    },
  )

  /** A client held on a field is a client somebody reaches through. This one is in a closure. */
  it('holds no reference anybody can reach', () => {
    for (const value of Object.values(reader)) {
      expect(typeof value).toBe('function')
    }
    expect(Object.getOwnPropertyNames(reader)).toEqual(['diff'])
  })
})

describe('reading a diff', () => {
  it('returns the patch for the default range', async () => {
    const diff = await reader.diff()
    expect(diff).toContain('src/board.ts')
    expect(diff).toContain('+export const cols = 3')
    expect(diff).toContain('src/later.ts')
  })

  /** That git refuses without it needs a second user: the job in a container in action.yml shows it. */
  it('reads the same when the checkout may be of another user', async () => {
    expect(await openRepository({ cwd: repo, ofAnotherUser: true }).diff()).toBe(
      await reader.diff(),
    )
  })

  it('has the same form whatever the settings of git are', async () => {
    const plain = await reader.diff()
    const dir = mkdtempSync(join(tmpdir(), 'sentra-git-config-'))
    git(dir, ['init', '--quiet', '--initial-branch=main'])
    writeFileSync(join(dir, 'board.ts'), 'export const cols = 2\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '--quiet', '-m', 'first'])
    writeFileSync(join(dir, 'board.ts'), 'export const cols = 3\n')
    git(dir, ['commit', '--quiet', '-am', 'second'])
    git(dir, ['config', 'color.ui', 'always'])
    git(dir, ['config', 'diff.noprefix', 'true'])
    git(dir, ['config', 'diff.external', 'true'])

    expect(plain).toMatch(/^diff --git a\//)
    expect(await openRepository({ cwd: dir }).diff()).toMatch(
      /^diff --git a\/board\.ts b\/board\.ts\n/,
    )
  })

  it('takes an explicit range', async () => {
    const diff = await reader.diff({ range: 'HEAD~2..HEAD~1' })
    expect(diff).toContain('src/board.ts')
    expect(diff).not.toContain('src/later.ts')
  })

  /** NUL-separated, because git quotes an unusual path in any other form, and both names of a rename. */
  it('can list the paths instead of the text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-git-names-'))
    git(dir, ['init', '--quiet', '--initial-branch=main'])
    writeFileSync(join(dir, 'before.ts'), 'export const a = 1\nexport const b = 2\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '--quiet', '-m', 'first'])
    git(dir, ['mv', 'before.ts', 'after.ts'])
    writeFileSync(join(dir, 'with a space.ts'), 'export const c = 3\n')
    git(dir, ['add', '.'])
    git(dir, ['commit', '--quiet', '-m', 'second'])

    const names = await openRepository({ cwd: dir }).diff({ namesOnly: true })
    expect(names).toBe('after.ts\0before.ts\0with a space.ts\0')
  })

  /** One list, read by git and by `isRecording`. If they differ, a file is hidden that nobody counted. */
  it('leaves out the files `isRecording` knows, from any directory of the repository', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-git-recordings-'))
    const files = [
      'agents/replay/cassettes/.hidden.json',
      'agents/replay/cassettes/README.md',
      'agents/replay/cassettes/older/triage.v1.0a.json',
      'agents/replay/cassettes/triage.v2.0a.json',
      'agents/replay/cassettesXjson',
      'app/answers/a.json',
      'eval/answers/a.json',
      'eval/cause-study/answers/root-cause.v3.0b.json',
      'eval/cause-study/marks.json',
      'eval/cause-study/sheet.md',
      'eval/one/two/answers/a.json',
      'x.ts',
    ]
    git(dir, ['init', '--quiet', '--initial-branch=main'])
    git(dir, ['commit', '--quiet', '--allow-empty', '-m', 'first'])
    for (const file of files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      writeFileSync(join(dir, file), 'x\n')
    }
    git(dir, ['add', '.'])
    git(dir, ['commit', '--quiet', '-m', 'second'])

    const kept = files.filter((file) => !isRecording(file))
    expect(files.filter(isRecording)).toHaveLength(4)
    for (const cwd of [dir, join(dir, 'app')]) {
      const repository = openRepository({ cwd })
      const names = await repository.diff({ namesOnly: true, leaveOut: RECORDINGS })
      expect(names.split('\0').filter(Boolean)).toEqual(kept)
      const patch = await repository.diff({ leaveOut: RECORDINGS })
      expect(diffHeaders(patch).map(({ to }) => to)).toEqual(kept)
    }
  })
})

describe('the read ceiling', () => {
  /**
   * Not the cap that shapes a prompt — `sanitise.ts` does that at 12,000
   * characters. This is a ceiling on what enters the process at all, so a merge
   * touching ten thousand files cannot be read into a string before being thrown
   * away downstream.
   */
  it('is far above the prompt cap, so only one of them decides what the model sees', () => {
    expect(GIT_OUTPUT_CAP).toBeGreaterThan(100_000)
  })

  it('marks a truncated read rather than letting it read as complete', async () => {
    const big = mkdtempSync(join(tmpdir(), 'sentra-git-big-'))
    git(big, ['init', '--quiet', '--initial-branch=main'])
    writeFileSync(join(big, 'a.txt'), 'x\n')
    git(big, ['add', '.'])
    git(big, ['commit', '--quiet', '-m', 'first'])
    // Comfortably past the ceiling, in one file so the diff is one hunk.
    writeFileSync(join(big, 'a.txt'), `${'y'.repeat(80)}\n`.repeat(GIT_OUTPUT_CAP / 40))
    git(big, ['add', '.'])
    git(big, ['commit', '--quiet', '-m', 'second: a great deal of y'])

    const diff = await openRepository({ cwd: big }).diff()
    expect(diff.endsWith(GIT_TRUNCATED)).toBe(true)
    expect(diff).toHaveLength(GIT_OUTPUT_CAP + GIT_TRUNCATED.length)
  })
})

describe('a checkout without the history it needs', () => {
  /**
   * `actions/checkout` clones shallow by default, and on a shallow clone
   * `git diff HEAD~1` does not return an empty diff — it fails, with a message
   * about a bad object rather than about depth. Reported as an ordinary git
   * error it sends whoever is on the pipeline looking for a corrupt repository.
   */
  it('names the depth, not the object', async () => {
    const shallow = mkdtempSync(join(tmpdir(), 'sentra-git-shallow-'))
    git(shallow, ['clone', '--quiet', '--depth', '1', `file://${repo}`, 'checkout'])
    const shallowReader = openRepository({ cwd: join(shallow, 'checkout') })

    await expect(shallowReader.diff({ range: 'HEAD~1..HEAD' })).rejects.toThrow(
      ShallowCheckoutError,
    )
    await expect(shallowReader.diff({ range: 'HEAD~1..HEAD' })).rejects.toThrow(/fetch-depth: 0/)
  })

  /**
   * The same message on a full checkout would be a lie, and a lie that sends
   * somebody to edit CI when they mistyped a ref.
   */
  it('does not blame depth for a bad ref in a checkout that has everything', async () => {
    await expect(reader.diff({ range: 'no-such-ref..HEAD' })).rejects.not.toThrow(
      ShallowCheckoutError,
    )
    await expect(reader.diff({ range: 'no-such-ref..HEAD' })).rejects.toThrow()
  })
})
