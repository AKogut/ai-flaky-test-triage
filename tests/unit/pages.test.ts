import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { pagesIn } from '../../scripts/pages.js'

/**
 * What the analysis may open on the word of a report.
 *
 * The report is written by the code of the pull request, and the text of the file
 * it names goes into a prompt and into an artifact anybody can download.
 */
describe('the pages beside a report', () => {
  let dir: string
  let read: (path: string) => string | null

  beforeEach(() => {
    const home = mkdtempSync(join(tmpdir(), 'sentra-pages-'))
    dir = join(home, 'artifact')
    mkdirSync(join(dir, 'test-results/board-chromium'), { recursive: true })
    mkdirSync(join(dir, 'test-results/linked'))
    mkdirSync(join(dir, '.git'))
    writeFileSync(join(dir, 'test-results/board-chromium/error-context.md'), 'the page')
    writeFileSync(join(dir, 'test-results/board-chromium/trace.json'), 'a trace')
    writeFileSync(join(dir, '.git/error-context.md'), 'not a page')
    writeFileSync(join(home, 'error-context.md'), 'outside')
    read = pagesIn(dir)
  })

  it('are found from the path of the machine that ran the suite', () => {
    const file = 'test-results/board-chromium/error-context.md'
    expect(read(`/home/runner/work/repo/repo/${file}`)).toBe('the page')
    expect(read(file)).toBe('the page')
    expect(read(`D:\\a\\repo\\${file.replaceAll('/', '\\')}`)).toBe('the page')
  })

  it.each([
    ['a file that is not there', '/ci/test-results/gone/error-context.md'],
    ['another file of the same directory', '/ci/test-results/board-chromium/trace.json'],
    ['a file outside test-results', '/ci/.git/error-context.md'],
    ['a directory whose name only ends the same', '/ci/my-test-results/x/error-context.md'],
    ['a path that climbs out', '/ci/test-results/../../error-context.md'],
    ['a path that climbs into another directory', '/ci/test-results/../.git/error-context.md'],
  ])('are not %s', (_name, path) => {
    expect(read(path)).toBeNull()
  })

  it('are not behind a symbolic link', () => {
    symlinkSync(
      join(dir, '.git/error-context.md'),
      join(dir, 'test-results/linked/error-context.md'),
    )
    expect(read('/ci/test-results/linked/error-context.md')).toBeNull()
  })
})
