#!/usr/bin/env node
/**
 * Annotated listing of the CLI surface.
 *
 * `npm run` with no arguments prints script names against their raw command
 * strings. This prints what each one is for.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const manifest = JSON.parse(readFileSync(join(here, 'script-manifest.json'), 'utf8'))

const pad = (s, n) => s + ' '.repeat(Math.max(0, n - s.length))
const nameWidth = Math.max(...manifest.scripts.map((s) => s.name.length)) + 2

console.log('\nSentra — pipeline commands\n')

console.log('  Available:')
for (const s of manifest.scripts) {
  console.log(`    npm run ${pad(s.name, nameWidth)}${s.description}`)
}
console.log('')

console.log('  Development: lint, lint:fix, format, format:check, typecheck, knip\n')
console.log('  Roadmap: https://github.com/AKogut/ai-flaky-test-triage/blob/main/ROADMAP.md\n')
