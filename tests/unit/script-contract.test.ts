import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * package.json runs the commands and script-manifest.json is what `npm run help`
 * prints. Nothing fails by itself when the two differ, so these tests do.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

interface ManifestEntry {
  name: string
  description: string
  milestone: string
  issue: number
}

const manifest = JSON.parse(
  readFileSync(join(root, 'scripts', 'script-manifest.json'), 'utf8'),
) as { scripts: ManifestEntry[] }

const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}

describe('script contract', () => {
  const manifestNames = manifest.scripts.map((s) => s.name)

  it('documents at least the pipeline scripts', () => {
    expect(manifestNames.length).toBeGreaterThanOrEqual(10)
  })

  it('has no duplicate entries', () => {
    expect(new Set(manifestNames).size).toBe(manifestNames.length)
  })

  it.each(manifestNames)('package.json defines "%s"', (name) => {
    expect(packageJson.scripts).toHaveProperty(name)
  })

  it('every entry names a milestone and a tracking issue', () => {
    for (const entry of manifest.scripts) {
      expect(entry.milestone).toMatch(/^M(10|[0-9])$/)
      expect(entry.issue).toBeGreaterThan(0)
      expect(entry.description.length).toBeGreaterThan(10)
    }
  })
})
