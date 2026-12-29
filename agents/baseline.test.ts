import type { ClassificationInput } from '@sentra/contracts'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { classifyWithBaseline, holdsNoProduct, isTestPath } from './baseline.js'

/**
 * The path rules as they were, each one alternation, kept as the reference the
 * pairs of expressions are checked against. Do not tidy them: they are the spec.
 *
 * Each alternative is bracketed. That changes nothing, since `|` binds loosest
 * and an alternative already runs to the next `|`, and it keeps these copies
 * from being the exact pattern the precedence check flags.
 */
const TEST_PATH_BEFORE = /(?:(^|\/)(tests?|__tests__|e2e|spec)\/)|(?:\.(test|spec)\.[cm]?[jt]sx?$)/
const NOT_PRODUCT_BEFORE = /(?:^(\.github|docs|wiki)\/)|(?:\.config\.[cm]?js$)/
const SOURCE_EXTENSION = /\.(ts|tsx|js|jsx|mjs|cjs|sql|css|html)$/i

const isProductBefore = (path: string): boolean =>
  path !== '' &&
  SOURCE_EXTENSION.test(path) &&
  !TEST_PATH_BEFORE.test(path) &&
  !NOT_PRODUCT_BEFORE.test(path)

/**
 * Repository paths built from the pieces both rules look for: test and
 * non-product directories at the start and further in, test and config names,
 * and extensions in both cases. No whitespace, so a path survives a diff header.
 */
const repositoryPath = fc.string({
  unit: fc.constantFrom(
    ...['tests/', 'test/', '__tests__/', 'e2e/', 'spec/', 'specs/', 'e2e', 'tests'],
    ...['.github/', 'docs/', 'wiki/', 'docs', 'app/', 'src/', '/', 'a', '-', '_', '.'],
    ...['.test', '.spec', '.config', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.jsx', '.TS'],
    ...['.sql', '.css', '.html', '.md', 'c', 'm', 'x'],
  ),
  maxLength: 8,
})

/** A failure whose only signal is a one-file diff, so the product rule decides it. */
const withDiff = (path: string): ClassificationInput => ({
  historyAvailable: true,
  diff: `diff --git a/${path} b/${path}\n@@ -1 +1 @@\n-a\n+b`,
  subject: {
    result: {
      testId: 'app/board.spec.ts›renders',
      title: 'renders',
      file: 'app/board.spec.ts',
      status: 'failed',
      attempts: 1,
      flakyWithinRun: false,
      durationMs: 10,
      annotations: [],
      error: { message: 'expected 3 to equal 4' },
    },
    signal: {
      testId: 'app/board.spec.ts›renders',
      flakinessScore: 0.1,
      consecutiveFailures: 0,
      totalRuns: 20,
      firstSeenAt: '2026-06-01T00:00:00.000Z',
      lastPassedAt: '2026-08-01T00:00:00.000Z',
      statusHistory: 'PPPPF',
      isNew: false,
    },
  },
})

describe('the path rules, as pairs of expressions', () => {
  it('call a path a test exactly when the single expression did', () => {
    fc.assert(
      fc.property(repositoryPath, (path) => {
        expect(isTestPath(path)).toBe(TEST_PATH_BEFORE.test(path))
      }),
      { numRuns: 5_000 },
    )
  })

  it('let a one-file diff fire the product rule exactly when they did before', () => {
    fc.assert(
      fc.property(repositoryPath, (path) => {
        const { evidence } = classifyWithBaseline(withDiff(path))
        expect(evidence.includes(`diff touches ${path}`)).toBe(isProductBefore(path))
      }),
      { numRuns: 5_000 },
    )
  })

  it.each([
    ['tests/board.ts', true],
    ['app/__tests__/board.ts', true],
    ['app/board.spec.tsx', true],
    ['latest/board.ts', false],
    ['app/board.spec.ts.snap', false],
  ])('reads %s as a test: %s', (path, expected) => {
    expect(isTestPath(path)).toBe(expected)
  })

  it.each([
    ['src/selectors/cart.ts', ['src/selectors'], true],
    ['src/selectors/cart.ts', ['./src/selectors/'], true],
    ['src/selectors/cart.ts', ['src/**/*.ts'], true],
    ['src/selectors/cart.ts', ['**'], true],
    ['src/selectors/cart.ts', ['.'], true],
    ['src/selectors/cart.ts', ['pages', 'src/selectors/*.ts'], true],
    ['/__w/shop/shop/src/selectors/cart.ts', ['src/selectors'], true],
    ['/__w/shop/shop/src/selectors/cart.ts', ['src/selectors/*.ts'], true],
    ['src/selectors-of-the-product/cart.ts', ['src/selectors'], false],
    ['app/src/selectors/cart.ts', ['src/selectors'], false],
    ['src/cart.ts', ['src/selectors', '*.ts'], false],
    ['src/cart.ts', [], false],
  ])('reads %s as a test when the repository declares %j: %s', (path, declared, expected) => {
    expect(isTestPath(path, declared)).toBe(expected)
  })

  it.each([
    [['.'], true],
    [['./'], true],
    [['**'], true],
    [['src/pages', '.'], true],
    [['src/**'], false],
    [['src', 'specs'], false],
    [[], false],
    [undefined, false],
  ])('take %j to say that the repository holds no product: %s', (declared, expected) => {
    expect(holdsNoProduct(declared)).toBe(expected)
  })

  /** The path is out of a stack, which the code under test prints, and the glob is a workflow's. */
  it('take no longer over a path or a glob made of slashes', () => {
    const slashes = '/a'.repeat(100_000)
    const started = performance.now()
    expect(isTestPath(slashes, ['src/pages'])).toBe(false)
    expect(isTestPath('src/cart.ts', ['/'.repeat(100_000)])).toBe(false)
    expect(performance.now() - started).toBeLessThan(1_000)
  })

  it('reads both names of a file that was moved', () => {
    const moved = withDiff('app/helper.ts')
    moved.diff = 'diff --git a/tests/helper.ts b/app/helper.ts\nrename to app/helper.ts\n'
    expect(classifyWithBaseline(moved).evidence).toContain('diff touches app/helper.ts')
  })

  it('do not blame the product for a change to declared test code', () => {
    const input = withDiff('src/selectors/cart.ts')
    const blamed = 'the commit changes product source'
    expect(classifyWithBaseline(input).reasoning).toContain(blamed)
    expect(classifyWithBaseline({ ...input, testPaths: ['src'] }).reasoning).not.toContain(blamed)
  })

  it.each([
    ['docs/build.ts', false],
    ['app/docs/build.ts', true],
    ['vite.config.mjs', false],
    ['app/config.mjs', true],
  ])('reads %s as product source: %s', (path, expected) => {
    const { evidence } = classifyWithBaseline(withDiff(path))
    expect(evidence.includes(`diff touches ${path}`)).toBe(expected)
  })
})
