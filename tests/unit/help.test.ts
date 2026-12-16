import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * `npm run help`, run rather than read.
 *
 * It once left out commands that ran (#305), so every command of the committed
 * manifest has to be in what it prints.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const HELP = join(root, 'scripts', 'help.mjs')

const manifest = JSON.parse(
  readFileSync(join(root, 'scripts', 'script-manifest.json'), 'utf8'),
) as { scripts: { name: string }[] }

const run = (script: string) => spawnSync(process.execPath, [script], { encoding: 'utf8' })

/** The lines under a heading, up to the blank line that ends its list. */
function listed(stdout: string, heading: string): string[] {
  const lines = stdout.split('\n')
  const start = lines.indexOf(`  ${heading}`)
  if (start === -1) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => !line.startsWith('    '))
  return end === -1 ? rest : rest.slice(0, end)
}

const lineFor = (lines: string[], name: string): string | undefined =>
  lines.find((line) => line.startsWith(`    npm run ${name} `))

describe('npm run help, against the committed manifest', () => {
  const result = run(HELP)
  const available = listed(result.stdout, 'Available:')

  it('exits 0 and writes nothing to stderr', () => {
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stderr).toBe('')
  })

  it.each(manifest.scripts.map((s) => s.name))('lists "%s" as available', (name) => {
    expect(lineFor(available, name)).toBeDefined()
  })
})
