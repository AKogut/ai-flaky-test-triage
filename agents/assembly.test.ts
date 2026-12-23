import type { AnalysedTest, Analysis } from '@sentra/contracts'
import { CURRENT_PROMPT, loadPrompt, TRIAGE_WITHOUT_PRODUCT } from '@sentra/prompts'
import { describe, expect, it } from 'vitest'
import {
  agentsOn,
  confined,
  implicatedSource,
  IMPLICATED_FILES,
  inputsFrom,
  locate,
  promptsBehind,
  promptsFor,
  type Checkout,
} from './assembly.js'
import type { TriagedTest } from './pipeline.js'
import type { Transport } from './transport.js'

/**
 * Which evidence each test gets, and which files are opened to get it.
 *
 * The paths come out of a stack trace, which is text a pull request's own code
 * printed. So the cases worth pinning are the ones about which file is opened,
 * and about the ones that never are.
 */

const checkout = (files: Record<string, string>): Checkout & { opened: string[] } => {
  const opened: string[] = []
  return {
    opened,
    exists: (path) => path in files,
    read: (path) => {
      opened.push(path)
      return files[path] ?? ''
    },
  }
}

const failing = (stack: string, file = 'tests/e2e/board.spec.ts'): AnalysedTest => ({
  result: {
    testId: `${file}›reorders`,
    title: 'reorders',
    file,
    status: 'failed',
    attempts: 1,
    flakyWithinRun: false,
    durationMs: 12,
    annotations: [],
    error: { message: 'expected 3 to equal 4', stack },
  },
  signal: {
    testId: `${file}›reorders`,
    flakinessScore: 0.5,
    consecutiveFailures: 1,
    totalRuns: 20,
    firstSeenAt: '2026-08-01T00:00:00.000Z',
    lastPassedAt: null,
    statusHistory: 'PF',
    isNew: false,
  },
})

const frames = (...paths: string[]): string =>
  paths.map((path) => `    at handler (${path}:12:4)`).join('\n')

describe('finding the file a stack frame means', () => {
  it('finds a path that is already relative to the repository', () => {
    expect(locate('app/board.ts', checkout({ 'app/board.ts': '' }))).toBe('app/board.ts')
  })

  /** The machine that ran the tests is rarely the one reading the trace. */
  it('finds a file whose frame was printed on another machine', () => {
    const files = checkout({ 'app/board.ts': '' })
    expect(locate('/home/runner/work/repo/repo/app/board.ts', files)).toBe('app/board.ts')
  })

  it('takes the longest tail, so the nearer match wins', () => {
    const files = checkout({ 'client/app/board.ts': '', 'app/board.ts': '' })
    expect(locate('/ci/client/app/board.ts', files)).toBe('client/app/board.ts')
  })

  /** Otherwise one `index.ts` at the root answers for every `index.ts` in a trace. */
  it('does not settle for a bare file name', () => {
    expect(locate('/ci/server/index.ts', checkout({ 'index.ts': '' }))).toBeNull()
  })

  it('finds a file at the root when that is the whole path', () => {
    expect(locate('index.ts', checkout({ 'index.ts': '' }))).toBe('index.ts')
  })

  it('is null for a file that is not here', () => {
    expect(locate('app/gone.ts', checkout({}))).toBeNull()
  })
})

describe('staying inside the checkout', () => {
  const everything: Checkout = { exists: () => true, read: () => 'not yours' }

  it.each([
    '/srv/other/notes.txt',
    '../other/notes.txt',
    'app/../../notes.txt',
    'app\\..\\..\\n',
    '',
  ])('neither sees nor reads %j', (path) => {
    expect(confined(everything).exists(path)).toBe(false)
    expect(() => confined(everything).read(path)).toThrow('outside the checkout')
  })

  it('reads a file inside it, and one whose name only looks like a way out', () => {
    const files = checkout({ 'app/board.ts': 'a', 'app/..board.ts': 'b' })
    expect(confined(files).read('app/board.ts')).toBe('a')
    expect(confined(files).read('app/..board.ts')).toBe('b')
  })
})

describe('the source behind a failure', () => {
  it('is the product files the stack names, nearest frame first', () => {
    const files = checkout({ 'app/z-store.ts': 'store', 'app/a-board.ts': 'board' })
    const source = implicatedSource(failing(frames('app/z-store.ts', 'app/a-board.ts')), files)
    expect(source.map(({ path, text }) => ({ path, text }))).toEqual([
      { path: 'app/z-store.ts', text: 'store' },
      { path: 'app/a-board.ts', text: 'board' },
    ])
  })

  it('leaves out the spec, which the model is given as the test source', () => {
    const files = checkout({ 'tests/e2e/board.spec.ts': 'spec', 'app/board.ts': 'board' })
    const source = implicatedSource(
      failing(frames('tests/e2e/board.spec.ts', 'app/board.ts')),
      files,
    )
    expect(source.map(({ path }) => path)).toEqual(['app/board.ts'])
  })

  it('leaves out dependencies, even one that is on disk', () => {
    const files = checkout({ 'node_modules/react/index.js': 'react' })
    const subject = failing(frames('/ci/node_modules/react/index.js'))
    expect(implicatedSource(subject, files)).toEqual([])
  })

  /** A unit test that fails on its own assertion has no product frame, and a name that says enough. */
  it('adds the file the test is named after', () => {
    const files = checkout({ 'app/board.ts': 'board' })
    const source = implicatedSource(failing('', 'app/board.test.ts'), files)
    expect(source.map(({ path }) => path)).toEqual(['app/board.ts'])
  })

  it('names a file once, however the trace spells it', () => {
    const files = checkout({ 'app/board.ts': 'board' })
    const source = implicatedSource(failing(frames('/ci/app/board.ts', 'app/board.ts')), files)
    expect(source).toHaveLength(1)
    expect(files.opened).toEqual(['app/board.ts'])
  })

  it('stops at the nearest few, and does not open the rest', () => {
    const paths = Array.from({ length: IMPLICATED_FILES + 2 }, (_, i) => `app/f${String(i)}.ts`)
    const files = checkout(Object.fromEntries(paths.map((path) => [path, 'x'])))
    const source = implicatedSource(failing(frames(...paths)), files)
    expect(source.map(({ path }) => path)).toEqual(paths.slice(0, IMPLICATED_FILES))
    expect(files.opened).toEqual(paths.slice(0, IMPLICATED_FILES))
  })

  it('is empty when the run names no file that is here', () => {
    expect(implicatedSource(failing(frames('app/gone.ts')), checkout({}))).toEqual([])
  })
})

/**
 * An end-to-end failure: the stack stops at the spec. Under the prompts that call
 * every file they are shown code the failure ran through, it still gets nothing.
 */
describe('the source behind a failure whose stack names no product file', () => {
  const V1 = {
    ...CURRENT_PROMPT,
    'root-cause': 'root-cause.v1',
    'fix-suggestion': 'fix-suggestion.v1',
  }
  const V2 = { ...V1, 'root-cause': 'root-cause.v2', 'fix-suggestion': 'fix-suggestion.v2' }

  const SPEC = "await page.getByLabel('New task').fill('Milk')"
  const files = {
    'app/Page.tsx': "import { useList } from './useList.js'\n<label>New task</label>",
    'app/useList.ts': 'export const useList = () => []',
    'tests/e2e/board.ts': "getByLabel('New task')",
    'tests/e2e/README.md': "getByLabel('New task') fails because of useList",
  }
  const searchable = (held: Record<string, string> = files): Checkout => ({
    ...checkout(held),
    files: () => Object.keys(held),
  })
  const endToEnd = failing(frames('tests/e2e/board.spec.ts'))

  it('is chosen, and says so, under prompts that tell the two apart', () => {
    expect(implicatedSource(endToEnd, searchable(), SPEC, V2)).toEqual([
      {
        path: 'app/Page.tsx',
        text: files['app/Page.tsx'],
        found: { traced: false, why: 'holds "New task" from the test' },
      },
      {
        path: 'app/useList.ts',
        text: files['app/useList.ts'],
        found: { traced: false, why: 'imported by app/Page.tsx' },
      },
    ])
  })

  it.each([
    ['both are old', V1],
    ['only root cause is new', { ...V1, 'root-cause': 'root-cause.v2' }],
    ['only fix suggestion is new', { ...V1, 'fix-suggestion': 'fix-suggestion.v2' }],
    ['root cause has the words of the first', { ...V2, 'root-cause': 'root-cause.v3' }],
  ])('is not sent when %s', (_name, prompts) => {
    expect(implicatedSource(endToEnd, searchable(), SPEC, prompts)).toEqual([])
  })

  it('is not looked for when the stack does name one', () => {
    const traced = failing(frames('app/useList.ts'))
    expect(implicatedSource(traced, searchable(), SPEC, V2)).toEqual([
      {
        path: 'app/useList.ts',
        text: files['app/useList.ts'],
        found: { traced: true, why: 'named in the stack' },
      },
    ])
    expect(implicatedSource(traced, searchable(), SPEC, V1)).toEqual([
      { path: 'app/useList.ts', text: files['app/useList.ts'] },
    ])
  })

  it('says when a file is there for the name of the test', () => {
    const unit = failing('', 'app/useList.test.ts')
    expect(implicatedSource(unit, searchable(), '', V2).map(({ found }) => found)).toEqual([
      { traced: true, why: 'the test is named after it' },
    ])
  })

  /** `board.spec.ts` is beside `board.ts`, which holds locators and is no product code. */
  it.each([
    ['old', V1],
    ['new', V2],
  ])('is never the helper beside the spec, under %s prompts', (_name, prompts) => {
    const found = implicatedSource(endToEnd, searchable(), SPEC, prompts)
    expect(found.map(({ path }) => path)).not.toContain('tests/e2e/board.ts')
  })

  it('is what the checkout lists inside itself, and nothing else', () => {
    const { exists, read } = searchable()
    const listing: Checkout = {
      exists,
      read,
      files: () => ['app/Page.tsx', '../notes.ts', '/etc/hosts.ts', 'app/../tests/e2e/board.ts'],
    }
    expect(confined(listing).files?.()).toEqual(['app/Page.tsx'])
  })
})

describe('what each agent is told', () => {
  const analysis = (tests: AnalysedTest[]): Analysis => ({
    schemaVersion: 1,
    runId: 'r',
    commitSha: 'abc1234',
    branch: 'main',
    analysedAt: '2026-08-18T00:00:00.000Z',
    historyAvailable: false,
    historyDepth: 0,
    tests,
  })

  it('carries the change, the history flag and the source of the test', () => {
    const subject = failing('')
    const { inputFor } = inputsFrom(
      analysis([subject]),
      { diff: 'a diff', changedPaths: ['app/board.ts'] },
      checkout({ 'tests/e2e/board.spec.ts': 'the spec' }),
    )
    expect(inputFor(subject)).toMatchObject({
      subject,
      historyAvailable: false,
      diff: 'a diff',
      changedPaths: ['app/board.ts'],
      testSource: 'the spec',
    })
  })

  /** A page object is where the test is written, whatever directory it is in (#459). */
  it('carries what the repository says is test code, and does not give it as the source', () => {
    const subject = failing(frames('src/pages/cart.ts', 'src/cart.ts'))
    const files = checkout({ 'src/pages/cart.ts': 'the page object', 'src/cart.ts': 'the cart' })
    const sources = (testPaths?: string[]) =>
      inputsFrom(analysis([subject]), {}, files, testPaths)
        .sourceFor(subject)
        .map(({ path }) => path)
    expect(sources()).toEqual(['src/pages/cart.ts', 'src/cart.ts'])
    expect(sources(['src/pages'])).toEqual(['src/cart.ts'])
    expect(
      inputsFrom(analysis([subject]), {}, files, ['src/pages']).inputFor(subject),
    ).toMatchObject({ testPaths: ['src/pages'] })
  })

  it('leaves out what it does not have, rather than sending it empty', () => {
    const subject = failing('')
    const input = inputsFrom(analysis([subject]), {}, checkout({})).inputFor(subject)
    expect(Object.keys(input).sort()).toEqual(['historyAvailable', 'subject'])
  })

  /** Both readers go through the same fence: a spec's path is the pull request's to choose too. */
  it('opens nothing outside the repository for either reader', () => {
    const subject = failing(frames('/srv/app/board.ts'), '../../notes.spec.ts')
    const opened: string[] = []
    const outside: Checkout = {
      exists: (path) => path.startsWith('/') || path.includes('..'),
      read: (path) => {
        opened.push(path)
        return 'not yours'
      },
    }
    const { inputFor, sourceFor } = inputsFrom(analysis([subject]), {}, outside)
    expect(inputFor(subject).testSource).toBeUndefined()
    expect(sourceFor(subject)).toEqual([])
    expect(opened).toEqual([])
  })
})

describe('the agents of a run', () => {
  const transport: Transport = {
    countInputTokens: () => Promise.reject(new Error('not called')),
    send: () => Promise.reject(new Error('not called')),
  }

  it('each run under the current version of their own prompt', () => {
    const { triage, rootCause, fixSuggestion } = agentsOn(transport, checkout({}))
    expect([triage.promptVersion, rootCause?.promptVersion, fixSuggestion?.promptVersion]).toEqual([
      CURRENT_PROMPT.triage,
      CURRENT_PROMPT['root-cause'],
      CURRENT_PROMPT['fix-suggestion'],
    ])
    expect(rootCause?.system).toBe(loadPrompt(CURRENT_PROMPT['root-cause']).system)
  })

  /** #466. Only triage has rules for a product that changes without a commit. */
  it('run triage under a prompt of its own where the repository holds no product', () => {
    expect(promptsFor()).toBe(CURRENT_PROMPT)
    expect(promptsFor(['src/pages'])).toBe(CURRENT_PROMPT)
    const prompts = promptsFor(['.'])
    expect(prompts).toEqual({ ...CURRENT_PROMPT, triage: TRIAGE_WITHOUT_PRODUCT })
    expect(agentsOn(transport, checkout({}), prompts).triage).toMatchObject({
      promptVersion: TRIAGE_WITHOUT_PRODUCT,
      system: loadPrompt(TRIAGE_WITHOUT_PRODUCT).system,
    })
    expect(promptsBehind([], prompts)).toEqual({ triage: TRIAGE_WITHOUT_PRODUCT })
  })

  /** The files a hypothesis names are checked against the same fenced checkout. */
  it('check a hypothesis against files inside the checkout only', () => {
    const { rootCause } = agentsOn(transport, { exists: () => true, read: () => '' })
    expect(rootCause?.exists('app/board.ts')).toBe(true)
    expect(rootCause?.exists('../app/board.ts')).toBe(false)
  })

  it('are named in the footer only for what they wrote', () => {
    const verdict: TriagedTest = { test: failing('') }
    const explained: TriagedTest = {
      ...verdict,
      rootCause: {
        hypothesis: 'Whichever response arrives last wins.',
        implicatedFiles: [],
        implicatedSymbols: [],
        mechanism: 'race',
        confidence: 0.8,
      },
    }
    const fixed: TriagedTest = {
      ...explained,
      fixSuggestion: {
        summary: 'Order the moves.',
        approach: 'Number them.',
        risks: ['None lost'],
      },
    }
    const named = (row: TriagedTest): string[] => Object.keys(promptsBehind([verdict, row]))

    expect(named(verdict)).toEqual(['triage'])
    expect(named(explained)).toEqual(['triage', 'root-cause'])
    expect(named(fixed)).toEqual(['triage', 'root-cause', 'fix-suggestion'])
  })
})
