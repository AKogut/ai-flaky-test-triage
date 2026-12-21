import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CASSETTE_DIR } from './cassettes.js'
import { isRecording } from './recordings.js'

/**
 * That the list names every place where answers are recorded.
 *
 * Whether git reads the same list the same way is in `git.test.ts`.
 */

const directories = [
  CASSETTE_DIR,
  ...readdirSync('eval', { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name === 'answers')
    .map((entry) => join(entry.parentPath, entry.name)),
]

describe('recorded answers', () => {
  it('are every one of them in this repository', () => {
    expect(directories.length).toBeGreaterThan(5)
    for (const directory of directories) {
      const files = readdirSync(directory).filter((file) => file !== 'README.md')
      expect(files.length).toBeGreaterThan(0)
      expect(files.filter((file) => !isRecording(`${directory}/${file}`))).toEqual([])
    }
  })

  /** The hypotheses about real failures of this suite, each under its true cause. */
  it('are in the sheet of every study as well', () => {
    const sheets = readdirSync('eval', { recursive: true, encoding: 'utf8' }).filter((path) =>
      path.endsWith('sheet.md'),
    )
    expect(sheets.length).toBeGreaterThan(3)
    expect(sheets.filter((path) => !isRecording(`eval/${path}`))).toEqual([])
  })

  it.each([
    'agents/replay/cassettes/README.md',
    'agents/cassettes.ts',
    'eval/cause-study/marks.json',
    'eval/cause-study/failures/finish.run.json',
    'eval/golden-dataset/a.labels.json',
    'app/agents/replay/cassettes/a.json',
  ])('are not %s', (path) => {
    expect(isRecording(path)).toBe(false)
  })
})
