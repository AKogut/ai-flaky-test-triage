import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { diffHeaders } from './diff-headers.js'

describe('the headers of a diff', () => {
  it.each([
    ['a plain path', 'a/app/board.ts b/app/board.ts', 'app/board.ts', 'app/board.ts'],
    ['a rename', 'a/old/board.ts b/new/board.ts', 'old/board.ts', 'new/board.ts'],
    ['a space', 'a/app/task list.ts b/app/task list.ts', 'app/task list.ts', 'app/task list.ts'],
    ['a rename with spaces', 'a/one two.ts b/three four.ts', 'one two.ts', 'three four.ts'],
    ['a directory called b', 'a/x b/c.ts b/x b/c.ts', 'x b/c.ts', 'x b/c.ts'],
    ['a rename into quotes', 'a/cafe.ts "b/caf\\303\\251.ts"', 'cafe.ts', 'café.ts'],
    ['a rename out of quotes', '"a/caf\\303\\251.ts" b/cafe.ts', 'café.ts', 'cafe.ts'],
    ['escapes', '"a/t\\t\\"q\\\\.ts" "b/t\\t\\"q\\\\.ts"', 't\t"q\\.ts', 't\t"q\\.ts'],
  ])('reads %s', (_name, pair, from, to) => {
    expect(diffHeaders(`diff --git ${pair}\n@@ -1 +1 @@`)).toEqual([{ from, to }])
  })

  it.each([
    '',
    'a/',
    'a/ b/',
    'app/board.ts app/board.ts',
    '"a/never closed',
    'a/only-one-side.ts',
  ])('skips %j, which is not a header', (pair) => {
    expect(diffHeaders(`diff --git ${pair}`)).toEqual([])
  })

  it('reads a hostile header in linear time', () => {
    const start = performance.now()
    diffHeaders(`diff --git "${'\\'.repeat(200_000)}`)
    diffHeaders(`diff --git a/${' b/'.repeat(70_000)}`)
    diffHeaders('diff --git '.repeat(20_000))
    expect(performance.now() - start).toBeLessThan(1_000)
  })
})

/** Asked of git itself, because the cases above are one reading of its format. */
describe('what git writes', () => {
  const repo = mkdtempSync(join(tmpdir(), 'sentra-headers-'))
  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
      cwd: repo,
      encoding: 'utf8',
    })
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), text)
  }
  afterAll(() => {
    rmSync(repo, { recursive: true, force: true })
  })

  it('is read back as the paths git lists', () => {
    const paths = ['plain.ts', 'a dir/task list.ts', 'café/доска.ts', '[id]/page.tsx', 'x b/c.ts']
    git('init', '-q')
    for (const path of paths) write(path, `${path}\n`.repeat(20))
    git('add', '-A')
    git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'one')
    for (const path of paths) write(path, `${path}\n`.repeat(21))
    renameSync(join(repo, 'plain.ts'), join(repo, 'now with a space.ts'))
    git('add', '-A')

    const headers = diffHeaders(git('diff', '--cached', '-M'))
    const listed = git('diff', '--cached', '-M', '--name-only', '-z').split('\0').filter(Boolean)
    expect(headers.map(({ to }) => to)).toEqual(listed)
    expect(headers).toContainEqual({ from: 'plain.ts', to: 'now with a space.ts' })
    expect(headers).toHaveLength(5)
  })
})
