import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * A release changes the version in ten files by hand, and nothing said when it missed one or
 * changed too much. v1.6.0 went out with a lockfile that gave `lz-string` a version that does
 * not exist, because the package happened to have the version of the release before.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (path: string): unknown => JSON.parse(readFileSync(join(root, path), 'utf8'))

interface Locked {
  version?: string
  resolved?: string
  link?: boolean
}
const { version, workspaces } = read('package.json') as { version: string; workspaces: string[] }
const lock = read('package-lock.json') as { version: string; packages: Record<string, Locked> }

describe('the version', () => {
  it.each([...workspaces, 'tests'])('of %s is that of the project', (workspace) => {
    expect(read(join(workspace, 'package.json'))).toMatchObject({ version })
  })

  it('is in the lockfile for the project and for each workspace', () => {
    expect(lock.version).toBe(version)
    for (const path of ['', ...workspaces]) {
      expect(lock.packages[path]?.version, path).toBe(version)
    }
  })

  it('is the one that the guide tells others to pin', () => {
    for (const path of ['README.md', 'docs/use-it.md']) {
      const pinned = readFileSync(join(root, path), 'utf8').match(/ai-flaky-test-triage@v[\d.]+/g)
      expect(new Set(pinned), path).toEqual(new Set([`ai-flaky-test-triage@v${version}`]))
    }
  })

  it('of every other package in the lockfile is that of the archive it is taken from', () => {
    const wrong = Object.entries(lock.packages)
      .filter(([, { resolved, link }]) => resolved !== undefined && link !== true)
      .filter(([, { version: said = '', resolved = '' }]) => !resolved.endsWith(`-${said}.tgz`))
    expect(wrong).toEqual([])
  })
})
