import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { confined } from './assembly.js'
import { checkoutAt } from './checkout.js'

const disk = {
  exists: (path: string) => existsSync(path),
  read: (path: string) => readFileSync(path, 'utf8'),
}

describe('the checkout on disk', () => {
  let root: string
  let secret: string

  beforeEach(() => {
    const dir = mkdtempSync(join(tmpdir(), 'sentra-checkout-'))
    root = join(dir, 'repo')
    secret = join(dir, 'environ')
    mkdirSync(join(root, 'app'), { recursive: true })
    mkdirSync(join(root, '.git'))
    writeFileSync(secret, 'ANTHROPIC_API_KEY=sk-ant-test')
    writeFileSync(join(root, '.git/config'), 'extraheader = AUTHORIZATION: basic abc')
    writeFileSync(join(root, 'app/board.ts'), 'export const board = 1')
  })

  const checkout = () => confined(checkoutAt(root, disk))

  it('opens a file that is where its path says', () => {
    expect(checkout().exists('app/board.ts')).toBe(true)
    expect(checkout().read('app/board.ts')).toBe('export const board = 1')
  })

  it.each([
    ['a file outside the repository', () => secret],
    ['a file of the repository that is not source', () => '../.git/config'],
    ['another source file', () => 'board.ts'],
  ])('refuses a link to %s', (_name, target) => {
    symlinkSync(target(), join(root, 'app/link.ts'))
    expect(checkout().exists('app/link.ts')).toBe(false)
    expect(() => checkout().read('app/link.ts')).toThrow('symbolic link')
  })

  it('refuses a file behind a linked directory', () => {
    mkdirSync(join(root, '..', 'elsewhere'))
    writeFileSync(join(root, '..', 'elsewhere', 'x.ts'), 'outside')
    symlinkSync(join(root, '..', 'elsewhere'), join(root, 'lib'))
    expect(checkout().exists('lib/x.ts')).toBe(false)
    expect(() => checkout().read('lib/x.ts')).toThrow('symbolic link')
  })

  it('works when the repository itself is reached through a link', () => {
    const alias = join(root, '..', 'alias')
    symlinkSync(root, alias)
    expect(checkoutAt(alias, disk).read('app/board.ts')).toBe('export const board = 1')
  })

  it('says a missing file and a dangling link are not there', () => {
    symlinkSync(join(root, 'gone.ts'), join(root, 'app/dangling.ts'))
    expect(checkout().exists('app/missing.ts')).toBe(false)
    expect(checkout().exists('app/dangling.ts')).toBe(false)
  })

  describe('its list of application files', () => {
    const put = (path: string, text = ''): void => {
      mkdirSync(join(root, path, '..'), { recursive: true })
      writeFileSync(join(root, path), text)
    }

    it('is what is under the application, in path order, and nothing beside it', () => {
      for (const path of [
        'app/server/db.ts',
        'app/a.ts',
        'tests/e2e/README.md',
        'eval/x.ts',
        'y.ts',
      ])
        put(path)
      expect(checkout().files?.()).toEqual(['app/a.ts', 'app/board.ts', 'app/server/db.ts'])
    })

    it('leaves out what was built, installed or hidden', () => {
      for (const dir of ['node_modules/x', 'dist', 'dist-bundle', 'build', 'coverage', '.cache'])
        put(`app/client/${dir}/index.js`)
      expect(checkout().files?.()).toEqual(['app/board.ts'])
    })

    it('follows no link, to a file or to a directory', () => {
      put('tests/e2e/board.ts', 'the answers')
      symlinkSync(join(root, 'tests/e2e/board.ts'), join(root, 'app/answers.ts'))
      symlinkSync(join(root, 'tests'), join(root, 'app/tests'))
      expect(checkout().files?.()).toEqual(['app/board.ts'])
    })

    it('is empty in a repository that keeps its application somewhere else', () => {
      expect(checkoutAt(join(root, '.git'), disk).files?.()).toEqual([])
    })
  })
})
