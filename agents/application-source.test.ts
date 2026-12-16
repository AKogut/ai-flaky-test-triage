import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  APPLICATION,
  chooseApplicationSource,
  isApplicationSource,
  locatorStrings,
  routes,
  SEARCHED_FILES,
  type Reached,
} from './application-source.js'
import { confined, IMPLICATED_FILES, type Checkout } from './assembly.js'
import { checkoutAt } from './checkout.js'
import { FIELD_CAPS } from './sanitise.js'

/**
 * Which files a failure is given when its stack names none, and which it can
 * never be given.
 *
 * The second half matters more. This repository holds the answers to its own
 * failures, in `tests/e2e/README.md` and in `eval/`. A rule that could reach one
 * of them would make every later measurement of root cause worthless.
 */

const checkout = (files: Record<string, string>, listed = Object.keys(files)): Checkout => ({
  exists: (path) => path in files,
  read: (path) => files[path] ?? '',
  files: () => listed,
})

const chosen = (reached: Reached, files: Checkout, limit = IMPLICATED_FILES): string[] =>
  chooseApplicationSource(reached, files, limit).map(({ path }) => path)

/** A small application: a page, the hook behind it, the client it calls, and a server. */
const PAGE = '<label>New task</label>'
const HOOK = "import { patch } from './api.js'\nexport const useList = () => patch('1')"
const WITHOUT_PAGE = {
  'app/client/useList.ts': HOOK,
  'app/client/api.ts': 'export const patch = (id: string) => fetch(`/api/tasks/${id}`)',
  'app/server/app.ts':
    "import { rows } from './db.js'\nimport { HOST } from './host.js'\n" +
    "app.patch('/api/tasks/:id', rows)\napp.get('/api/health', HOST)",
  'app/server/db.ts': 'export const rows = []',
  'app/server/host.ts': "export const HOST = '127.0.0.1'",
}
const APP = {
  ...WITHOUT_PAGE,
  'app/client/Page.tsx':
    "import { useList } from './useList.js'\n" +
    "import type { Task } from './api.js'\n" +
    `export const Page = () => <>${PAGE}<button aria-label="Move up" /></>`,
}

const ON_THE_PAGE: Reached = {
  testSource: "await page.getByLabel('New task').fill('Milk')",
  errorMessage: "expect(locator).toHaveText() failed\nLocator: getByLabel('New task')",
}
const ON_A_VALUE: Reached = {
  testSource: "expect((await request.patch('/api/tasks/7')).status()).toBe(200)",
  errorMessage: 'expect(received).toBe(expected)\nExpected: 200\nReceived: 500',
}

describe('the strings a test reaches the application by', () => {
  it('are what its locators look for, in the order it names them', () => {
    const source = `
      await page.getByLabel("New task").fill('Milk')
      await page.getByRole('button', { name: 'Add' }).click()
      await expect(page.getByTestId(\`task-row\`)).toHaveCount(1)`
    expect(locatorStrings(source)).toEqual(['New task', 'Add', 'task-row'])
  })

  it('are the names in a CSS selector, and not the selector', () => {
    expect(locatorStrings("page.locator('li.task [data-testid=title] #first')")).toEqual([
      'task',
      'title',
      'first',
    ])
  })

  /** `button` is on every page. What the test typed is in no source file. */
  it('are neither a role nor a value the test typed', () => {
    expect(locatorStrings("page.getByRole('button').fill('Milk')")).toEqual([])
  })

  it('are the routes it calls, with each variable part left open', () => {
    const source = [
      "request.patch('/api/tasks/7')",
      'page.route("**/api/tasks/*/complete", hold)',
      'fetch(`http://127.0.0.1:4000/api/tasks/${id}?x=1`)',
      "response.url().endsWith('/api/tasks/reorder')",
    ].join('\n')
    expect(routes(source)).toEqual(['/api/tasks/*', '/api/tasks/*/complete', '/api/tasks/reorder'])
  })

  it('read a declared route and a called one as the same route', () => {
    expect(routes("app.patch('/api/tasks/:id', h)")).toEqual(routes('fetch(`/api/tasks/${id}`)'))
  })
})

describe('the files chosen for a failure', () => {
  it('start on the page when the error names a locator, and follow the imports', () => {
    expect(chosen(ON_THE_PAGE, checkout(APP))).toEqual([
      'app/client/Page.tsx',
      'app/client/useList.ts',
      'app/client/api.ts',
    ])
  })

  /** The client calls the route too. The server is the one with code behind it. */
  it('start at the route when the error is about a value', () => {
    expect(chosen(ON_A_VALUE, checkout(APP))).toEqual([
      'app/server/app.ts',
      'app/server/db.ts',
      'app/server/host.ts',
    ])
  })

  it('start on the page for a locator that has no string of its own', () => {
    const both = { testSource: `${ON_THE_PAGE.testSource ?? ''}\n${ON_A_VALUE.testSource ?? ''}` }
    const list = { ...both, errorMessage: "toHaveCount() failed\nLocator: getByRole('list')" }
    expect(chosen(list, checkout(APP))[0]).toBe('app/client/Page.tsx')
    expect(chosen({ ...list, errorMessage: 'expected 500' }, checkout(APP))[0]).toBe(
      'app/server/app.ts',
    )
  })

  it('fall back to the other kind when nothing holds the first', () => {
    const reached = { ...ON_THE_PAGE, testSource: "page.route('/api/health', hold)" }
    expect(chosen(reached, checkout(WITHOUT_PAGE))[0]).toBe('app/server/app.ts')
  })

  it('say what each was chosen by, and that it was not traced', () => {
    const files = chooseApplicationSource(ON_THE_PAGE, checkout(APP), IMPLICATED_FILES)
    expect(files.map(({ found }) => found)).toEqual([
      { traced: false, why: 'holds "New task" from the test' },
      { traced: false, why: 'imported by app/client/Page.tsx' },
      { traced: false, why: 'imported by app/client/useList.ts' },
    ])
  })

  it('are none when the application holds nothing the test uses', () => {
    const elsewhere = { testSource: "page.getByLabel('Password')", errorMessage: 'timed out' }
    expect(chosen(elsewhere, checkout(APP))).toEqual([])
    expect(chosen({ errorMessage: 'port 4000 is in use' }, checkout(APP))).toEqual([])
    expect(chosen({}, checkout(APP))).toEqual([])
  })

  it('are none when the checkout cannot be searched', () => {
    const { exists, read } = checkout(APP)
    expect(chosen(ON_THE_PAGE, { exists, read })).toEqual([])
  })

  it('never pass the limit', () => {
    expect(chosen(ON_THE_PAGE, checkout(APP), 1)).toEqual(['app/client/Page.tsx'])
    expect(chosen(ON_THE_PAGE, checkout(APP))).toHaveLength(IMPLICATED_FILES)
  })

  it('do not depend on the order the disk lists them in', () => {
    const forwards = chosen(ON_A_VALUE, checkout(APP))
    expect(chosen(ON_A_VALUE, checkout(APP, Object.keys(APP).reverse()))).toEqual(forwards)
  })

  it('leave out a type-only import, which nothing runs through', () => {
    const files = {
      'app/Page.tsx': `import type { Task } from './api.js'\n${PAGE}`,
      'app/api.ts': '',
    }
    expect(chosen(ON_THE_PAGE, checkout(files))).toEqual(['app/Page.tsx'])
  })

  it('end when two files import each other', () => {
    const files = {
      'app/Page.tsx': `import { a } from './a.js'\n${PAGE}`,
      'app/a.ts': "import { Page } from './Page.js'",
    }
    expect(chosen(ON_THE_PAGE, checkout(files))).toEqual(['app/Page.tsx', 'app/a.ts'])
  })

  /** A cut falls in the middle of what is sent, and could take the lines that matter. */
  it('pass over a later file that would not fit whole', () => {
    const files = { ...APP, 'app/client/useList.ts': `${HOOK}\n${'// x\n'.repeat(5_000)}` }
    const found = chooseApplicationSource(ON_THE_PAGE, checkout(files), IMPLICATED_FILES)
    expect(found.map(({ path }) => path)).toEqual(['app/client/Page.tsx', 'app/client/api.ts'])
    expect(found[1]?.found?.why).toBe('imported by a file that app/client/Page.tsx imports')
    expect(found.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThan(
      FIELD_CAPS.sourceUnderTest,
    )
  })
})

/** Each of these holds every string the failure has, so only the path can keep it out. */
describe('what the rule can never choose', () => {
  const ANSWER = `${PAGE} getByLabel('New task') fails because of move(). '/api/tasks/7'`

  const NEVER = [
    'tests/e2e/README.md',
    'tests/e2e/board.spec.ts',
    'tests/e2e/board.ts',
    'eval/golden-dataset/some-case/label.json',
    'eval/dataset.ts',
    'docs/taxonomy.md',
    'agents/assembly.ts',
    'README.md',
    'app/README.md',
    'app/notes.json',
    'app/../tests/e2e/README.md',
    'app/../tests/e2e/board.ts',
    'app/client/../../eval/dataset.ts',
    './app/client/Page.tsx',
    '/srv/app/client/Page.tsx',
    'application/Page.tsx',
    'app/client/App.test.tsx',
    'app/client/api.spec.ts',
    'app/client/vite.config.ts',
    'app/client/types.d.ts',
    'app/node_modules/x/index.js',
    'app/client/dist/App.js',
    'app/client/dist-bundle/assets/index-CuZHWBQe.js',
  ]

  it.each(NEVER)('%s, whoever lists it', (path) => {
    expect(isApplicationSource(path)).toBe(false)
    const files = checkout({ [path]: ANSWER })
    expect(chosen(ON_THE_PAGE, files)).toEqual([])
    expect(chosen(ON_A_VALUE, files)).toEqual([])
  })

  it.each(NEVER)('%s, when a chosen file imports it', (path) => {
    const page = `import x from '../${path}'\nexport { y } from './${path}'\n${PAGE}`
    const files = checkout({ 'app/Page.tsx': page, [path]: ANSWER })
    expect(chosen(ON_THE_PAGE, files)).toEqual(['app/Page.tsx'])
  })

  it('a file that was listed and is not there', () => {
    expect(chosen(ON_THE_PAGE, checkout({}, ['app/Page.tsx']))).toEqual([])
  })

  it('a file past the number it searches', () => {
    const files: Record<string, string> = { 'app/z.tsx': PAGE }
    expect(chosen(ON_THE_PAGE, checkout(files))).toEqual(['app/z.tsx'])
    for (let i = 0; i < SEARCHED_FILES; i++) files[`app/a${String(i)}.ts`] = ''
    expect(chosen(ON_THE_PAGE, checkout(files))).toEqual([])
  })
})

/**
 * Both sides of every comparison are written by whoever opens a pull request.
 * The bound is loose on purpose: a quadratic expression takes minutes here.
 */
describe('text written to be slow', () => {
  it.each([
    ['open quotes', "'".repeat(200_000)],
    ['calls that never close', 'getByLabel('.repeat(20_000)],
    ['spaces', ' '.repeat(200_000)],
    ['imports with no source', 'import a\n'.repeat(20_000)],
    ['slashes', `'${'/'.repeat(200_000)}'`],
    ['origins', `'${'://a'.repeat(50_000)}'`],
    ['open braces', `\`${'${'.repeat(50_000)}\``],
  ])('is read in linear time: %s', (_name, hostile) => {
    const started = performance.now()
    locatorStrings(hostile)
    routes(hostile)
    chosen(
      { ...ON_THE_PAGE, errorSnippet: hostile },
      checkout({ 'app/Page.tsx': `${PAGE}\n${hostile}` }),
    )
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})

/** The repository itself, read the way a run reads it. */
describe('on this application', () => {
  const root = join(import.meta.dirname, '..')
  const here = confined(
    checkoutAt(root, { exists: existsSync, read: (path) => readFileSync(path, 'utf8') }),
  )

  it('lists no file outside it', () => {
    const listed = here.files?.() ?? []
    expect(listed).toContain('app/client/App.tsx')
    expect(listed.filter((path) => !path.startsWith(APPLICATION))).toEqual([])
  })

  it('sends whole files: the page, and the hooks behind it', () => {
    const found = chooseApplicationSource(
      {
        testSource: readFileSync(join(root, 'tests/e2e/board.ts'), 'utf8'),
        errorMessage: "expect(locator).toHaveText() failed\nLocator: getByRole('list')",
      },
      here,
      IMPLICATED_FILES,
    )
    expect(found[0]?.path).toBe('app/client/App.tsx')
    for (const { path, text } of found) expect(text).toBe(readFileSync(join(root, path), 'utf8'))
    expect(found.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThan(
      FIELD_CAPS.sourceUnderTest,
    )
  })
})
