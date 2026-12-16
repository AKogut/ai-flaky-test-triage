import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * `npm run help`, run rather than read.
 *
 * It listed `flakemetry:analyze` and `agents:analyze` under "Not implemented
 * yet:" while both ran (#305): their status in the manifest was a third value,
 * and the listing took anything that was not `implemented` for pending. The
 * contract test now refuses such a value. These run the listing itself, against
 * the committed manifest and against one that holds a status it does not know.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const HELP = join(root, 'scripts', 'help.mjs')

const manifest = JSON.parse(
  readFileSync(join(root, 'scripts', 'script-manifest.json'), 'utf8'),
) as { scripts: { name: string; status: string }[] }

const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}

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

  const runnable = manifest.scripts
    .filter((s) => packageJson.scripts[s.name]?.includes('scripts/pending.mjs') !== true)
    .map((s) => s.name)

  it('exits 0 and writes nothing to stderr', () => {
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stderr).toBe('')
  })

  it.each(runnable)('lists "%s" as available', (name) => {
    expect(lineFor(available, name)).toBeDefined()
  })

  it('lists flakemetry:analyze and agents:analyze as available', () => {
    expect(lineFor(available, 'flakemetry:analyze')).toBeDefined()
    expect(lineFor(available, 'agents:analyze')).toBeDefined()
  })

  it('prints "Not implemented yet:" only while the manifest has a pending entry', () => {
    expect(result.stdout.includes('Not implemented yet:')).toBe(
      manifest.scripts.some((s) => s.status === 'pending'),
    )
  })
})

describe('npm run help, against a manifest with a status it does not know', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sentra-help-'))
  copyFileSync(HELP, join(dir, 'help.mjs'))
  const scripts = ['implemented', 'pending', 'shipped'].map((status, index) => ({
    name: `made-up-${status}`,
    description: `A command whose status is ${status}`,
    milestone: 'M9',
    issue: 70 + index,
    status,
  }))
  writeFileSync(join(dir, 'script-manifest.json'), JSON.stringify({ scripts }))

  const result = run(join(dir, 'help.mjs'))
  const available = listed(result.stdout, 'Available:')
  const pending = listed(result.stdout, 'Not implemented yet:')

  it('lists the implemented entry under "Available:"', () => {
    expect(lineFor(available, 'made-up-implemented')).toBeDefined()
    expect(lineFor(pending, 'made-up-implemented')).toBeUndefined()
  })

  it('lists the pending entry under "Not implemented yet:", with its milestone and issue', () => {
    expect(lineFor(pending, 'made-up-pending')).toContain('[M9 · #71]')
    expect(lineFor(available, 'made-up-pending')).toBeUndefined()
  })

  it('lists the entry with an unknown status nowhere, names it on stderr and exits 0', () => {
    expect(result.stdout).not.toContain('made-up-shipped')
    expect(result.stderr).toBe(
      'sentra: "made-up-shipped" has unknown status "shipped" in scripts/script-manifest.json\n',
    )
    expect(result.status).toBe(0)
  })
})
