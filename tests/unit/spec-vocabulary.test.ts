import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DeterminismSchema, OwnerSchema } from '@sentra/contracts'
import { LEAK_TERMS } from '@sentra/eval'

/**
 * A test's source is part of the evidence, so it must not name the answer.
 *
 * `agents:analyze` gives the model the source of the test that failed, with its
 * comments. The specs that fail on purpose used to open with a comment naming
 * their own quadrant, so an agent run on this repository's CI would have read
 * the label instead of working it out (#340). The explanations are in
 * `tests/e2e/README.md` now, and this keeps them there.
 *
 * The golden dataset has the same rule and `eval/hygiene.ts` holds it, against
 * the same word list. That check reads the fixtures, which are captured without
 * their comments, so it could never have seen this.
 *
 * The pipeline's own tests, in `agents/`, `eval/` and beside them, are left out.
 * Labels are what they test, and they cannot be written without them.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (path: string): string => readFileSync(join(root, path), 'utf8')
const tracked = (...patterns: string[]): string[] =>
  execFileSync('git', ['ls-files', ...patterns], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter((path) => path !== '')

const specs = tracked('tests/e2e/*.spec.ts')
const productTests = tracked('app/**/*.test.ts', 'app/**/*.test.tsx')

/** The specs `tests/e2e/README.md` explains. `e2e-summary.test.ts` holds that list complete. */
const explained = [...read('tests/e2e/README.md').matchAll(/^## `(.+\.spec\.ts)`$/gm)].map(
  (heading) => `tests/e2e/${heading[1] ?? ''}`,
)

const found = (text: string, terms: readonly RegExp[]): string[] =>
  terms.flatMap((term) => term.exec(text)?.[0] ?? [])

/**
 * The classes themselves, for the application's unit tests.
 *
 * Narrower than `LEAK_TERMS`, because those tests are about a server and a
 * client: "stale" and "race" are the plain names of what some of them check.
 * `environment` is left out for the same reason, and because Vitest reads
 * `@vitest-environment` from a comment.
 */
const CLASS_NAMES = [...OwnerSchema.options, ...DeterminismSchema.options]
  .filter((name) => name !== 'environment')
  .map((name) => new RegExp(`\\b${name}\\b`, 'i'))

/**
 * Words a comment needs before it can argue about a failure.
 *
 * The label is the careless half of the leak. "The test is not at fault" holds
 * no label word and gives away as much. No list catches every such sentence, but
 * nearly all of them say that something fails, or what the fix is.
 */
const ARGUMENT_TERMS: readonly RegExp[] = [
  /\bfail(?:s|ed|ing|ures?)?\b/i,
  /\bfix(?:e[sd])?\b/i,
  /\b(?:bug|defect|fault)\b/i,
  /\bdeliberate(?:ly)?\b/i,
  /\bon purpose\b/i,
]

const comments = (source: string): string =>
  [...source.matchAll(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm)].map((match) => match[0]).join('\n')

describe('the source of a test', () => {
  it('is found, so the checks below are checking something', () => {
    expect(specs.length).toBeGreaterThan(explained.length)
    expect(explained.length).toBeGreaterThan(0)
    expect(productTests.length).toBeGreaterThan(0)
    for (const spec of explained) expect(specs).toContain(spec)
  })

  it.each(specs)('%s carries no word from the label vocabulary', (path) => {
    expect(found(read(path), LEAK_TERMS)).toEqual([])
  })

  it.each(productTests)('%s names no class from the taxonomy', (path) => {
    expect(found(read(path), CLASS_NAMES)).toEqual([])
  })

  it.each(explained)('%s leaves its explanation to the README', (path) => {
    const prose = comments(read(path))
    expect(found(prose, ARGUMENT_TERMS)).toEqual([])
    expect(prose).toContain('`tests/e2e/README.md`')
  })

  /** Two sentences the specs really opened with. The second holds no label word. */
  it('would have been caught when it named the answer', () => {
    const named = '/** # The flaky one. `app_code` + `intermittent` — the hard quadrant. */'
    expect(found(named, LEAK_TERMS)).not.toEqual([])
    expect(found(named, CLASS_NAMES)).toEqual(['app_code', 'intermittent'])

    const argued = '/** This spec fails about a third of the time, and the test is not at fault. */'
    expect(found(argued, LEAK_TERMS)).toEqual([])
    expect(found(comments(argued), ARGUMENT_TERMS)).not.toEqual([])
  })
})
