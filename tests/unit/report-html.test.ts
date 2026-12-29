/// <reference lib="dom" />
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  accuracyStatement,
  DEGRADATIONS,
  NO_SPEND,
  renderHtmlReport,
  renderReport,
  scrub,
  type ReportInput,
  type TriagedTest,
} from '@sentra/agents'
import { describe, expect, it } from 'vitest'

/**
 * The interactive report, in a document and with its script running.
 *
 * What a pull request writes is in it, on the machine of whoever opens it, so half of this is
 * about that text staying text. The other half is that it says what the Markdown report says.
 */

type Page = Window & typeof globalThis
type Dom = new (html: string, options: object) => { window: Page }
// Without its types, which nothing else here needs.
const library = 'jsdom'
const { JSDOM } = (await import(library)) as { JSDOM: Dom }

/** The page as a browser without scripts has it. */
const still = (html: string): Document => new JSDOM(html, {}).window.document

interface Opened {
  page: Page
  document: Document
  copied: string[]
}

/** The page with its script, and what jsdom has no answer for. */
function open(html: string, hash = ''): Opened {
  const copied: string[] = []
  const { window: page } = new JSDOM(html, {
    url: `https://report.test/${hash}`,
    runScripts: 'dangerously',
    beforeParse(window: Page) {
      window.Element.prototype.scrollIntoView = () => undefined
      window.matchMedia = () => ({ matches: false }) as MediaQueryList
      const clipboard = { writeText: (text: string) => Promise.resolve(void copied.push(text)) }
      Object.defineProperty(window.navigator, 'clipboard', { value: clipboard })
    },
  })
  return { page, document: page.document, copied }
}

interface Over {
  title?: string
  project?: string
  statusHistory?: string
  unstableSince?: string
  error?: { message: string; steps?: string }
  rest?: Partial<TriagedTest>
}

function row({ title = 'board › reorders two rows', rest = {}, ...over }: Over = {}): TriagedTest {
  const testId = `tests/board.spec.ts›${title}`
  return {
    test: {
      result: {
        testId,
        title,
        file: 'tests/board.spec.ts',
        status: 'failed',
        attempts: 3,
        flakyWithinRun: false,
        durationMs: 12,
        annotations: [],
        ...(over.project === undefined ? {} : { project: over.project }),
        ...(over.error === undefined ? {} : { error: over.error }),
      },
      signal: {
        testId,
        flakinessScore: 0.5,
        consecutiveFailures: 1,
        totalRuns: 20,
        firstSeenAt: '2026-08-01T00:00:00.000Z',
        lastPassedAt: null,
        statusHistory: over.statusHistory ?? 'PPFTS',
        isNew: false,
        ...(over.unstableSince === undefined ? {} : { unstableSince: over.unstableSince }),
      },
    },
    ...rest,
  }
}

const verdict = (
  owner: 'app_code' | 'test_code' | 'environment',
  determinism: 'deterministic' | 'intermittent',
  confidence: number,
  text = 'the diff changes the reducer',
): Partial<TriagedTest> => ({
  classification: { owner, determinism, confidence, reasoning: text, evidence: [text] },
})

/** A finding with everything one can have, and `text` wherever somebody else writes. */
const full = (text: string, title = text): TriagedTest => ({
  ...row({
    title,
    project: text,
    unstableSince: '2026-09-01T00:00:00.000Z',
    error: { message: text, steps: text },
    rest: verdict('app_code', 'intermittent', 0.7, text),
  }),
  evidenceNotes: [text],
  unverifiedEvidence: [text],
  droppedFiles: ['gone.ts'],
  rootCause: {
    hypothesis: `This contradicts the verdict. ${text}`,
    alternativeHypothesis: text,
    implicatedFiles: [text],
    implicatedSymbols: [],
    mechanism: 'race',
    confidence: 0.6,
  },
  fixSuggestion: { summary: text, approach: text, patch: text, risks: [text], testGap: text },
})

const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  triaged: [row({ rest: verdict('app_code', 'intermittent', 0.82) })],
  commitSha: 'abc1234def',
  branch: 'main',
  runId: '42',
  models: ['claude-haiku-5-5'],
  promptVersions: { triage: 'triage.v2' },
  spend: NO_SPEND,
  accuracy: { joint: 0.92, n: 39, slice: 'dev', classifier: 'agent', promptVersion: 'triage.v2' },
  ...over,
})

/** Four findings that differ in everything a reader can ask for. */
const four = input({
  triaged: [
    row({
      title: 'board › reorders',
      project: 'chromium',
      unstableSince: '2026-09-02T00:00:00.000Z',
      rest: verdict('app_code', 'intermittent', 0.5),
    }),
    row({
      title: 'board › adds',
      project: 'webkit',
      rest: verdict('app_code', 'deterministic', 0.9),
    }),
    row({
      title: 'filters › hides',
      error: { message: 'Timed out waiting for the toggle' },
      unstableSince: '2026-09-01T00:00:00.000Z',
      rest: verdict('test_code', 'intermittent', 0.7),
    }),
    row({ title: 'smoke', rest: { unclassified: { reason: 'error', detail: 'no answer' } } }),
  ],
})

const text = (node: ParentNode | null | undefined, selector: string): string =>
  node?.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() ?? ''

describe('what it says', () => {
  const rich = input({
    triaged: [
      full('some words', 'board › reorders'),
      {
        ...row({ title: '[chromium] › a', project: 'chromium' }),
        alsoIn: [row({ title: '[webkit] › a', project: 'webkit' }).test],
        ...verdict('environment', 'deterministic', 0.9),
        unexplained: { reason: 'budget', detail: '' },
      },
      row({ title: 'c', rest: { unclassified: { reason: 'budget', detail: 'never asked' } } }),
    ],
    notices: [DEGRADATIONS.noHistory, 'made with the **agent** classifier'],
  })
  const document = still(renderHtmlReport(rich))
  const said = document.body.textContent.replace(/\s+/g, ' ')

  it('has the counts of the run, by test and by quadrant', () => {
    expect(text(document, 'h1')).toBe('4 failing or newly unstable tests')
    expect(said).toContain('3 findings, because the same failure of a test in several projects')
    const count = (cell: string): string => text(document, `.matrix td${cell} b`)
    expect(count('[data-owner=app_code][data-determinism=intermittent]')).toBe('1')
    expect(count('[data-owner=environment][data-determinism=deterministic]')).toBe('1')
    expect(count('[data-owner=test_code][data-determinism=intermittent]')).toBe('0')
    expect(count('[data-owner=none]')).toBe('1')
  })

  it('has every notice, those of the run and those the report sees for itself', () => {
    expect(document.querySelector('.notices strong')?.textContent).toBe('1 unclassified.')
    for (const notice of [
      DEGRADATIONS.noHistory,
      DEGRADATIONS.budget,
      DEGRADATIONS.unclassified(1),
      DEGRADATIONS.unexplained(1),
      'made with the agent classifier',
    ]) {
      expect(said).toContain(notice)
    }
  })

  it('has no block of notices when the run was clean', () => {
    expect(still(renderHtmlReport(input())).querySelector('.notices')).toBeNull()
  })

  it.each([
    ['scored', input()],
    ['scored elsewhere', input({ elsewhere: true })],
    ['explained too', rich],
    ['not scored', { ...input(), accuracy: undefined } as unknown as ReportInput],
  ])('states the accuracy in the words of the Markdown report: %s', (_name, each) => {
    const { claim, rest } = accuracyStatement(each)
    const trust = text(still(renderHtmlReport(each)), '.trust')
    // It stands over the verdicts here, and under them there.
    expect(trust).toContain(`${claim} ${rest.replace(' above', '')}`)
    expect(trust).not.toContain('above')
    expect(renderReport(each)).toContain(`**${claim}** ${rest}`)
  })

  it('has everything about a finding', () => {
    const [article] = document.querySelectorAll('.finding')
    const about = article?.textContent.replace(/\s+/g, ' ') ?? ''
    for (const words of [
      'app_code+intermittent',
      'Confidence 0.70',
      'Root cause disagrees.',
      'Evidence changed before the model read it.',
      'Quoted, but not in what the model was shown.',
      'Failed in 2 of the last 5 recorded runs, unstable since 2026-09-01. Flakiness 0.50.',
      'Failed in each of 3 attempts',
      'What the test did',
      'The agents that wrote the hypothesis and the suggested fix were.',
      'race',
      'Confidence 0.60',
      'Alternative',
      '1 named path(s) are not in the checkout and were dropped.',
      'Illustrative only. Nothing applies this.',
      'Risks',
      'Test gap',
    ]) {
      expect(about).toContain(words)
    }
  })

  it('names the projects of a finding, and says why a part of it is missing', () => {
    const about = document.querySelectorAll('.finding')[1]?.textContent ?? ''
    expect(about).toContain('The same failure in 2 projects: chromium, webkit.')
    expect(about).toContain('The verdict was reached once, on chromium.')
    expect(about).toContain('No root cause. Reason: the run reached its token budget first.')
  })

  it('lists the debt, each test with a link to its finding', () => {
    const link = document.querySelector('.debt td a')
    expect(link?.textContent).toBe('tests/board.spec.ts›board › reorders')
    expect(document.querySelector(link?.getAttribute('href') ?? '')?.className).toBe('finding')
  })

  it('names the model, the prompts and the cost', () => {
    expect(text(document, 'footer')).toBe(
      'Model claude-haiku-5-5 triage triage.v2 Tokens 0 Cost $0.0000',
    )
  })

  it('shows names between backticks as code, and a patch line by line', () => {
    const entry = full('use `rename()` here')
    entry.fixSuggestion = {
      summary: 's',
      approach: 'a',
      risks: ['r'],
      patch: '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n same',
    }
    const page = still(renderHtmlReport(input({ triaged: [entry] })))
    expect(text(page, '.reason code')).toBe('rename()')
    const kinds = [...page.querySelectorAll('.patch span')].map((line) => line.className)
    expect(kinds).toEqual(['at', 'at', 'at', 'removed', 'added', 'same'])
  })

  it('says that there is nothing to triage', () => {
    const page = open(renderHtmlReport(input({ triaged: [] })))
    expect(text(page.document, '.empty')).toContain('Nothing to triage')
    expect(page.document.querySelector('.matrix')).toBeNull()
  })
})

describe('without its script', () => {
  const document = still(renderHtmlReport(four))

  it('has every finding in full, and a list of links to them', () => {
    const links = [...document.querySelectorAll('.index a')].map((a) => a.getAttribute('href'))
    const articles = [...document.querySelectorAll('.finding')]
    expect(links).toEqual(articles.map(({ id }) => `#${id}`))
    expect(articles.some((article) => article.closest('[hidden]') !== null)).toBe(false)
  })

  it('shows no control that would do nothing', () => {
    const controls = [...document.querySelectorAll('button, input, select')]
    expect(controls.length).toBeGreaterThan(0)
    expect(controls.every((one) => one.closest('[hidden], dialog') !== null)).toBe(true)
  })
})

describe('the address of a finding', () => {
  const ids = (each: ReportInput): string[] =>
    [...still(renderHtmlReport(each)).querySelectorAll('.finding')].map(({ id }) => id)

  it('is the same in the report of another run', () => {
    const [first, second] = ids(four)
    expect(ids(input({ triaged: four.triaged.slice(0, 2).toReversed() }))).toEqual([second, first])
  })

  it('is its own, also when one test failed in two ways in two pairs of projects', () => {
    const pair = (a: string, b: string): TriagedTest => ({
      ...row({ title: `[${a}] › x`, project: a }),
      alsoIn: [row({ title: `[${b}] › x`, project: b }).test],
    })
    const [first, second] = ids(input({ triaged: [pair('a', 'b'), pair('c', 'd')] }))
    expect(second).toBe(`${String(first)}-2`)
  })
})

/** Both reports, because a comment is public and a file is passed on (#496). */
describe.each([
  ['Markdown', renderReport],
  ['interactive', renderHtmlReport],
])('a secret in the %s report', (_name, render) => {
  const KEY = 'AKIAIOSFODNN7EXAMPLE'
  const START = KEY.slice(0, 8)
  const about = (title: string, rest: Partial<TriagedTest> = {}): string =>
    render(input({ triaged: [row({ title, rest })] }))

  it('is in nothing it prints, whoever wrote it', () => {
    const run = input({
      triaged: [
        full('some words', 'board › reorders'),
        {
          ...row({ title: '[a] › x', project: 'a' }),
          alsoIn: [row({ title: '[b] › x', project: 'b' }).test],
          ...verdict('test_code', 'deterministic', 0.9),
          unexplained: { reason: 'error', detail: 'no answer' },
        },
        row({ title: 'c', rest: { unclassified: { reason: 'error', detail: 'no answer' } } }),
      ],
      notices: ['some words'],
    })
    // In every string of the run, so also in one that is added later. Only these are not free text.
    const names = /^(?:app_code|test_code|\w*deterministic|intermittent|race|failed|error|agent)$/
    const planted = scrub(run, (text) => (names.test(text) ? text : `${text} ${KEY}`))
    expect(JSON.stringify(planted).split(KEY).length).toBeGreaterThan(50)
    const report = render(planted)
    expect(report).not.toContain(START)
    // Without its first bracket, which Markdown has as an entity.
    expect(report.split('redacted]').length).toBeGreaterThan(25)
  })

  it('is found before the text is cut to fit', () => {
    const rest = verdict('app_code', 'intermittent', 0.5, `${'r'.repeat(149)} ${KEY}`)
    const report = about(`${'t'.repeat(85)} ${KEY} and more`, rest)
    expect(report).not.toContain(START)
  })

  it('is found before the text is split where it has a separator', () => {
    const report = about('sends password: "correct › horse-battery"')
    expect(report).not.toContain('horse-battery')
  })

  it('is found when a character nobody can see is in it', () => {
    expect(about(`uses ${START}\u200B${KEY.slice(8)}`)).not.toContain(START)
  })

  it('takes nothing with it but its own text', () => {
    const report = about('reads -----BEGIN PRIVATE KEY-----', { evidenceNotes: ['diff cut'] })
    expect(report).toMatch(/reads (?:\[|&#91;)redacted\]/)
    expect(report).toContain('Measured accuracy')
  })
})

describe('text that somebody else wrote', () => {
  const HOSTILE = [
    '<img src=x onerror=alert(1)>',
    '</script><script>window.owned = 1</script>',
    '</style></title></pre></textarea>--><svg onload=alert(1)>',
    '" autofocus onfocus="window.owned = 1" x="',
    "' onmouseover='window.owned = 1",
    '`${window.owned = 1}` {{x}} &lt;script&gt; &#60;',
    'javascript:window.owned=1 [a](https://evil.test) https://evil.test',
    '**<b>** `<i>` › <u>',
  ]
  const hostile = (payload: string): ReportInput =>
    input({
      triaged: [
        full(payload),
        row({ title: payload, rest: { unclassified: { reason: 'error', detail: payload } } }),
      ],
      branch: payload,
      runId: payload,
      models: [payload],
      promptVersions: { [payload]: payload },
      notices: [payload],
      accuracy: { joint: 1, n: 1, slice: payload, classifier: 'agent', promptVersion: payload },
    })
  const plain = renderHtmlReport(hostile('words'))
  /** Every element with the names of its attributes. */
  const shape = (html: string): string[] =>
    [...still(html).querySelectorAll('*')].map((element) =>
      [element.tagName, ...element.getAttributeNames()].join(' '),
    )

  it.each(HOSTILE)('adds no element and no attribute: %s', (payload) => {
    const html = renderHtmlReport(hostile(payload))
    // Suites and backticks and stars add a known few, so those are taken out of the text.
    const inert = payload.replace(/›|`|\*\*/g, '')
    expect(shape(renderHtmlReport(hostile(inert)))).toEqual(shape(plain))
    const known = new Set(shape(plain))
    for (const extra of shape(html).filter((each) => !known.has(each))) {
      expect(extra).toMatch(/^(?:CODE|STRONG|SMALL|P class)$/)
    }
  })

  it.each(HOSTILE)('runs nothing, and leads nowhere: %s', (payload) => {
    const { page, document } = open(renderHtmlReport(hostile(payload)))
    expect((page as unknown as { owned?: number }).owned).toBeUndefined()
    for (const link of document.querySelectorAll('[href], [src]')) {
      expect(link.getAttribute('href')).toMatch(
        /^(?:#(?:findings|f-[0-9a-f]{10}(?:-\d+)?)|https:\/\/github\.com\/AKogut\/[\w./-]+)$/,
      )
    }
  })

  it('is still there to read', () => {
    const [payload = ''] = HOSTILE
    const document = still(renderHtmlReport(hostile(payload)))
    expect(text(document, '.finding h2')).toBe(payload)
    expect(text(document, '.finding pre')).toBe(payload)
    expect(document.title).toContain(payload)
  })

  it('hides no credential in pieces, whatever cuts the text', () => {
    const key = [
      '-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEA`x`**y**',
      '-----END RSA PRIVATE KEY-----',
    ].join('\n')
    const entry = full(key, 'board')
    expect(renderHtmlReport(input({ triaged: [entry], notices: [key] }))).not.toContain('MIIEow')
  })
})

describe('the policy of the page', () => {
  const html = renderHtmlReport(four)
  const document = still(html)
  const policy =
    document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ??
    ''
  const hash = (block: string): string =>
    createHash('sha256').update(raw(document, block)).digest('base64')

  it('allows its own style and its own script by their hashes, and nothing else', () => {
    expect(policy.split('; ')).toEqual([
      "default-src 'none'",
      `style-src 'sha256-${hash('style')}'`,
      `script-src 'sha256-${hash('script')}'`,
      "base-uri 'none'",
      "form-action 'none'",
      "require-trusted-types-for 'script'",
      "trusted-types 'none'",
    ])
    expect(document.querySelectorAll('script, style, link, iframe, img')).toHaveLength(2)
  })

  it('stands before everything it is about', () => {
    expect(html.indexOf('Content-Security-Policy')).toBeLessThan(html.indexOf('<style'))
  })

  it('needs no style attribute, which it would refuse', () => {
    expect(document.querySelector('[style]')).toBeNull()
  })

  it('has a script that never writes markup, and a style that loads nothing', () => {
    const script = readFileSync('agents/html/report.js', 'utf8').replace(/\/\*[^]*?\*\//g, '')
    expect(script).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\b|Function\(|fetch|XMLHttp/,
    )
    expect(script).not.toMatch(/<\/script|<!--/i)
    expect(readFileSync('agents/html/report.css', 'utf8')).not.toMatch(/url\(|@import|<\/style/i)
  })
})

describe('with its script', () => {
  const html = renderHtmlReport(four)
  const titles = (document: Document): string[] =>
    [...document.querySelectorAll('.index li:not([hidden]) .name')].map((name) => name.textContent)
  const reading = (document: Document): string => text(document, '.finding.current h2')
  const press = ({ page, document }: Opened, key: string, from: Element = document.body): void => {
    from.dispatchEvent(new page.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  }
  const choose = ({ page, document }: Opened, id: string, value: string): void => {
    const field = document.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)
    if (field === null) throw new Error(`no field ${id}`)
    field.value = value
    field.dispatchEvent(new page.Event(id === 'search' ? 'input' : 'change', { bubbles: true }))
  }
  const click = (document: Document, name: string): void => {
    const named = [...document.querySelectorAll<HTMLElement>('button')].filter(
      (button) => (button.getAttribute('aria-label') ?? button.textContent) === name,
    )
    expect(named.length, name).toBeGreaterThan(0)
    named[0]?.click()
  }

  it('shows one finding, and the list of all', () => {
    const { document } = open(html)
    expect(titles(document)).toEqual(['reorders', 'adds', 'hides', 'smoke'])
    expect(document.documentElement.dataset.view).toBe('one')
    expect(document.querySelectorAll('.finding.current')).toHaveLength(1)
    expect(text(document, '.shown')).toBe('4 findings')
  })

  it.each([
    ['Product, intermittent: 1', ['reorders'], '1 of 4 findings'],
    ['Product', ['reorders', 'adds'], '2 of 4 findings'],
    ['Intermittent', ['reorders', 'hides'], '2 of 4 findings'],
    ['Unclassified: 1', ['smoke'], '1 of 4 findings'],
  ])('filters by the matrix, and back: %s', (name, left, status) => {
    const { document } = open(html)
    click(document, name)
    expect(titles(document)).toEqual(left)
    expect(text(document, '.shown')).toBe(status)
    expect(reading(document)).toBe(left[0])
    click(document, name)
    expect(titles(document)).toHaveLength(4)
  })

  it('filters by project and by words, together, and each can be removed', () => {
    const opened = open(html)
    const { document } = opened
    choose(opened, 'project', '1')
    expect(titles(document)).toEqual(['adds'])
    choose(opened, 'search', 'reorders')
    expect(text(document, '.shown')).toBe('None of the 4 findings match')
    expect(document.querySelector('.finding.current')).toBeNull()
    click(document, 'Remove the filter webkit')
    expect(titles(document)).toEqual(['reorders'])
  })

  it('finds a word of the error, in any case', () => {
    const opened = open(html)
    choose(opened, 'search', 'TOGGLE filters')
    expect(titles(opened.document)).toEqual(['hides'])
  })

  it.each([
    ['sure', ['adds', 'hides', 'reorders', 'smoke']],
    ['unsure', ['smoke', 'reorders', 'hides', 'adds']],
    ['old', ['hides', 'reorders', 'adds', 'smoke']],
    ['title', ['adds', 'hides', 'reorders', 'smoke']],
    ['report', ['reorders', 'adds', 'hides', 'smoke']],
  ])('sorts the list and the findings alike: %s', (order, expected) => {
    const opened = open(html)
    choose(opened, 'sort', 'title')
    choose(opened, 'sort', order)
    expect(titles(opened.document)).toEqual(expected)
    const articles = [...opened.document.querySelectorAll('.finding h2')]
    expect(articles.map((title) => title.textContent)).toEqual(expected)
  })

  it('opens at the finding a link names', () => {
    const id = still(html).querySelectorAll('.finding')[2]?.id ?? ''
    const { document } = open(html, `#${id}`)
    expect(reading(document)).toBe('hides')
    expect(document.activeElement?.textContent).toBe('hides')
  })

  it('takes the filters away when a link leads to what they hide', async () => {
    const { page, document } = open(html)
    click(document, 'Product')
    page.location.hash = document.querySelectorAll('.finding')[3]?.id ?? ''
    await new Promise((resolve) => page.addEventListener('hashchange', resolve, { once: true }))
    expect(reading(document)).toBe('smoke')
    expect(titles(document)).toHaveLength(4)
  })

  it('moves by keys, and keeps the address with it', () => {
    const opened = open(html)
    const { page, document } = opened
    press(opened, 'j')
    press(opened, 'j')
    press(opened, 'k')
    expect(reading(document)).toBe('adds')
    expect(page.location.hash).toBe(`#${document.querySelector('.finding.current')?.id ?? ''}`)
    press(opened, '/')
    expect(document.activeElement?.id).toBe('search')
    press(opened, 'j', document.activeElement ?? undefined)
    expect(reading(document)).toBe('adds')
  })

  it('moves in the list by its arrow keys', () => {
    const opened = open(html)
    const { document } = opened
    const [first] = document.querySelectorAll<HTMLElement>('.index a')
    first?.focus()
    press(opened, 'End', first)
    expect(reading(document)).toBe('smoke')
    press(opened, 'ArrowUp', document.activeElement ?? undefined)
    expect(document.activeElement?.textContent).toContain('hides')
  })

  it('leaves single keys alone when they are switched off, and Escape clears the filters', () => {
    const opened = open(html)
    const { document } = opened
    document.querySelector<HTMLElement>('#keys-on')?.click()
    press(opened, 'j')
    expect(reading(document)).toBe('reorders')
    click(document, 'Product')
    press(opened, 'Escape')
    expect(titles(document)).toHaveLength(4)
  })

  it('shows all on one page, and unfolds and folds', () => {
    const { document } = open(html)
    click(document, 'Show all on one page')
    expect(document.documentElement.dataset.view).toBe('all')
    click(document, 'Unfold everything')
    expect(document.querySelector('.part:not([open])')).toBeNull()
    click(document, 'Fold everything')
    expect(document.querySelector('.part[open]')).toBeNull()
  })

  it('copies a link, an id and the error', async () => {
    const { document, copied } = open(html)
    click(document, 'Copy link')
    click(document, 'Copy test ID')
    click(document, 'Copy: Error')
    await new Promise((resolve) => setTimeout(resolve))
    const id = document.querySelector('.finding')?.id ?? ''
    expect(copied).toEqual([
      `https://report.test/#${id}`,
      'tests/board.spec.ts›board › reorders',
      'Timed out waiting for the toggle',
    ])
    expect(text(document, '#said')).toBe('Copied')
  })

  it('keeps the focus on a button that has nothing left to do', async () => {
    const { document, copied } = open(html)
    const next = document.querySelector<HTMLElement>('#next')
    next?.focus()
    for (let i = 0; i < 6; i++) next?.click()
    expect(reading(document)).toBe('smoke')
    expect(next?.getAttribute('aria-disabled')).toBe('true')
    // A browser takes the focus from a button that is disabled. The test's document does not.
    expect(document.querySelector('button:disabled')).toBeNull()

    click(document, 'Copy: Error')
    click(document, 'Copy: Error')
    await new Promise((resolve) => setTimeout(resolve))
    expect(copied).toHaveLength(1)
    expect(document.querySelector('button:disabled')).toBeNull()
  })

  it('copies no address that is signed, only where in it the finding is', async () => {
    const { document, copied } = open(html, '?sig=secret')
    expect(text(document, '.actions')).not.toContain('Copy link')
    click(document, 'Copy anchor')
    await new Promise((resolve) => setTimeout(resolve))
    expect(copied).toEqual([`#${document.querySelector('.finding')?.id ?? ''}`])
  })

  it('has a theme to choose, and it is still chosen afterwards', () => {
    const { page, document } = open(html)
    click(document, 'Theme: system')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(page.localStorage.getItem('sentra-theme')).toBe('light')
  })

  it('has nothing to choose from with one finding, and still copies', () => {
    const { document } = open(renderHtmlReport(input()))
    expect(document.querySelector('.index, #keys, #search')).toBeNull()
    expect(text(document, '.actions')).toContain('Copy link')
  })
})

/** Not trimmed: a hash is of every character. */
function raw(document: Document, selector: string): string {
  return document.querySelector(selector)?.textContent ?? ''
}
