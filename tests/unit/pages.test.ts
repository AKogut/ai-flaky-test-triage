import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { filesUnder, pagesIn, tracesIn } from '../../scripts/pages.js'
import { filesInZip } from '../../scripts/zip.js'
import { zip } from './zip-file.js'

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

  it('are not a directory, a file that may not be read, or one too large for a page', () => {
    const put = (name: string): string => {
      mkdirSync(join(dir, 'test-results', name))
      return join(dir, 'test-results', name, 'error-context.md')
    }
    mkdirSync(put('directory'))
    writeFileSync(put('closed'), 'the page', { mode: 0o000 })
    writeFileSync(put('large'), 'a'.repeat(9 * 1024 * 1024))
    for (const name of ['directory', 'closed', 'large']) {
      expect(read(`/ci/test-results/${name}/error-context.md`)).toBeNull()
    }
  })

  it('are not a pipe, which would be waited on for ever', () => {
    const pipe = join(dir, 'test-results/linked/error-context.md')
    execFileSync('mkfifo', [pipe])
    expect(read('/ci/test-results/linked/error-context.md')).toBeNull()
  })

  it('are not behind a symbolic link', () => {
    symlinkSync(
      join(dir, '.git/error-context.md'),
      join(dir, 'test-results/linked/error-context.md'),
    )
    expect(read('/ci/test-results/linked/error-context.md')).toBeNull()
  })
})

/**
 * Where a page is depends on how it got here, and the report names it by the path it had
 * on the machine of the suite. Each of these is how some project does it (#459).
 */
describe('the page of a failed test is found', () => {
  const ran = '/__w/shop/shop'
  const at = (report: string, file: string): ((reported: string) => string | null) => {
    const root = mkdtempSync(join(tmpdir(), 'sentra-layout-'))
    for (const path of [report, file]) {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), 'the page')
    }
    return pagesIn(join(root, report, '..'), root)
  }
  const page = 'cart-chromium/error-context.md'

  it.each([
    [
      'around a report that lies in the same directory',
      'test-results/json/results.json',
      `test-results/artifacts/${page}`,
      `test-results/artifacts/${page}`,
    ],
    [
      'in an artifact that was made of that directory, and lost its name',
      'downloaded/test-results-smoke/json/results.json',
      `downloaded/test-results-smoke/artifacts/${page}`,
      `test-results/artifacts/${page}`,
    ],
    [
      'beside the directory of the report',
      'reports/results.json',
      `test-results/${page}`,
      `test-results/${page}`,
    ],
    [
      'in a directory of the project’s own choice',
      'results.json',
      `e2e/output/${page}`,
      `e2e/output/${page}`,
    ],
  ])('%s', (_name, report, here, there) => {
    expect(at(report, here)(`${ran}/${there}`)).toBe('the page')
  })

  it('nearest to its report, when two jobs saved one under the same name', () => {
    const root = mkdtempSync(join(tmpdir(), 'sentra-layout-'))
    for (const job of ['firefox', 'webkit']) {
      mkdirSync(join(root, job, 'json'), { recursive: true })
      mkdirSync(join(root, job, 'artifacts/cart'), { recursive: true })
      writeFileSync(join(root, job, 'artifacts/cart/error-context.md'), `the page in ${job}`)
    }
    const reported = `${ran}/test-results/artifacts/cart/error-context.md`
    for (const job of ['firefox', 'webkit']) {
      expect(pagesIn(join(root, job, 'json'), root)(reported)).toBe(`the page in ${job}`)
    }
  })

  it('and not above the root, in a hidden directory, or by its own name alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'sentra-layout-'))
    for (const path of ['repo/json', 'repo/.git', 'cart']) {
      mkdirSync(join(root, path), { recursive: true })
    }
    for (const path of ['cart', 'repo/.git', 'repo']) {
      writeFileSync(join(root, path, 'error-context.md'), 'not for the report')
    }
    const read = pagesIn(join(root, 'repo/json'), join(root, 'repo'))
    for (const path of ['cart', '.git', 'gone']) {
      expect(read(`${ran}/${path}/error-context.md`)).toBeNull()
    }
    expect(pagesIn(join(root, 'cart'), join(root, 'repo'))(`${ran}/cart/error-context.md`)).toBe(
      null,
    )
  })

  it('without looking for ever, whatever the report says', () => {
    const root = mkdtempSync(join(tmpdir(), 'sentra-layout-'))
    const started = performance.now()
    expect(pagesIn(root)(`${'a/'.repeat(500_000)}error-context.md`)).toBeNull()
    expect(performance.now() - started).toBeLessThan(1_000)
  })
})

/** Asked of names that a report made up, to find where the suite had its checkout. */
describe('the files of the checkout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sentra-checkout-'))
  const has = filesUnder(dir)
  mkdirSync(join(dir, 'tests'))
  writeFileSync(join(dir, 'tests/a.spec.ts'), '')
  writeFileSync(join(dir, '../sentra-outside.txt'), '')
  symlinkSync(join(dir, '../sentra-outside.txt'), join(dir, 'link.ts'))

  it('are files, by their path from the root', () => {
    expect(has('tests/a.spec.ts')).toBe(true)
    expect(has('a.spec.ts')).toBe(false)
  })

  it.each([
    ['a directory', 'tests'],
    ['a path that climbs out', '../sentra-outside.txt'],
    ['an absolute path', '/etc/hosts'],
    ['a symbolic link', 'link.ts'],
    ['a name no system takes', 'a'.repeat(5_000)],
    ['a name with a NUL in it', 'tests/a.spec.ts\0'],
  ])('are not %s', (_name, path) => {
    expect(has(path)).toBe(false)
  })
})

describe('the files of a zip', () => {
  const all = (): boolean => true
  const unzip = (archive: Buffer, bytes: number, wanted: (name: string) => boolean = all) =>
    filesInZip(archive, wanted, { bytes })
  const two = zip({ name: 'a.txt', text: 'перший' }, { name: 'b.txt', text: 'second', method: 0 })

  it('are read by name, packed or not', () => {
    expect(unzip(two, 100)).toEqual(
      new Map([
        ['a.txt', 'перший'],
        ['b.txt', 'second'],
      ]),
    )
    expect([...unzip(two, 100, (name) => name === 'b.txt').keys()]).toEqual(['b.txt'])
  })

  it('may not be larger than the limit, one by one or together', () => {
    const large = zip({ name: 'a', text: 'a'.repeat(1_000_000) })
    expect(large.length).toBeLessThan(2_000)
    expect(() => unzip(large, 999_999)).toThrow()
    expect(unzip(large, 1_002_000).get('a')).toHaveLength(1_000_000)
    const half = { text: 'a'.repeat(600) }
    const packed = zip({ name: 'a', ...half }, { name: 'b', ...half })
    expect(() => unzip(packed, 1_000)).toThrow()
    const stored = zip({ name: 'a', ...half, method: 0 }, { name: 'b', ...half, method: 0 })
    expect(() => unzip(stored, 1_000)).toThrow('limit')
  })

  it('are taken from a budget: as they are packed, as they unpack, and to the end where they fail', () => {
    const budget = { bytes: 1_000 }
    filesInZip(zip({ name: 'a', text: 'a'.repeat(300), method: 0 }), all, budget)
    expect(budget.bytes).toBe(700)
    const packed = zip({ name: 'a', text: 'a'.repeat(300) })
    filesInZip(packed, all, budget)
    expect(budget.bytes).toBeLessThan(400)
    expect(budget.bytes).toBeGreaterThan(380)
    expect(() => filesInZip(packed, all, { bytes: 1 })).toThrow('limit')
    expect(() => filesInZip(zip({ name: 'a', text: 'a'.repeat(500) }), all, budget)).toThrow()
    expect(budget.bytes).toBe(0)
  })

  it.each([
    ['nothing at all', Buffer.alloc(0)],
    ['something else', Buffer.from('not a zip')],
    ['a part of one', two.subarray(40)],
    ['a method nobody here reads', zip({ name: 'a', text: 'a', method: 12 })],
  ])('are not read from %s', (_name, archive) => {
    expect(() => unzip(archive, 100)).toThrow()
  })
})

describe('the traces beside a report', () => {
  let dir: string
  const put = (name: string, contents: Buffer): string => {
    mkdirSync(join(dir, 'test-results', name), { recursive: true })
    writeFileSync(join(dir, 'test-results', name, 'trace.zip'), contents)
    return `/home/runner/work/repo/repo/test-results/${name}/trace.zip`
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sentra-traces-'))
  })

  it('are unpacked, and only the files that say what happened', () => {
    const path = put(
      'board',
      zip(
        { name: 'test.trace', text: 'steps «так»' },
        { name: '0-trace.trace', text: 'first' },
        { name: '1-trace.trace', text: 'second' },
        { name: '1-trace.network', text: 'cookies' },
        { name: 'resources/1-trace.trace', text: 'a page' },
      ),
    )
    expect(tracesIn(dir)(path)).toEqual({ test: 'steps «так»', contexts: ['first', 'second'] })
  })

  it('are missing, and not an error, where there is nothing to unpack', () => {
    expect(tracesIn(dir)('/ci/test-results/gone/trace.zip')).toBeNull()
    expect(tracesIn(dir)(put('broken', Buffer.from('PK')))).toBeNull()
    expect(tracesIn(dir)(put('empty', zip({ name: 'other', text: '' })))).toBeNull()
  })

  it('are read up to a limit for the whole report, however many failures name one trace', () => {
    // 40 MB in 40 KB, and half a gigabyte for a report.
    const path = put('large', zip({ name: 'test.trace', text: '\n'.repeat(40 * 1024 * 1024) }))
    const read = tracesIn(dir)
    const found = Array.from({ length: 20 }, () => read(path) !== null)
    expect(found).toEqual(Array.from({ length: 20 }, (_, i) => i < 12))
    expect(tracesIn(dir)(path)).not.toBeNull()
  })

  it('are not any other archive, or one outside test-results', () => {
    const trace = zip({ name: 'test.trace', text: 'steps' })
    writeFileSync(join(dir, 'trace.zip'), trace)
    put('board', trace)
    writeFileSync(join(dir, 'test-results/board/other.zip'), trace)
    expect(tracesIn(dir)('/ci/trace.zip')).toBeNull()
    expect(tracesIn(dir)('/ci/test-results/../trace.zip')).toBeNull()
    expect(tracesIn(dir)('/ci/test-results/board/other.zip')).toBeNull()
  })
})
