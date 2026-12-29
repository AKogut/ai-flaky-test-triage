import type { ClassificationInput, FixSuggestion, RootCause } from '@sentra/contracts'
import { CURRENT_PROMPT } from '@sentra/prompts'
import { describe, expect, it } from 'vitest'
import { classifyWithBaseline } from './baseline.js'
import { fixSuggestionOptions } from './fix-suggestion.js'
import { NO_SPEND, spendOf, type Dispatch } from './ledger.js'
import type { TriagedTest } from './pipeline.js'
import {
  CONTRADICTED,
  CONTRADICTED_NOTE,
  COMMENT_LIMIT,
  DEBT_CAVEAT,
  DEGRADATIONS,
  STEPS_CAPTION,
  STEPS_SHOWN,
  STEPS_SHOWN_TO_BOTH,
  TRUNCATION_NOTICE,
  escapeAgentText,
  findingsNote,
  fit,
  quadrantCounts,
  renderReport,
  type ReportInput,
} from './report.js'
import { rootCauseOptions } from './root-cause.js'
import { triageOptions } from './triage.js'

/**
 * The one document this pipeline writes, and the only thing most people read.
 *
 * Most of what is asserted here is about not being trusted more than the system
 * has earned: the accuracy line survives truncation, model text cannot forge
 * structure, and an unmeasured classifier says so rather than staying quiet.
 */

type RowOverride = { [K in keyof TriagedTest]?: TriagedTest[K] | undefined }

const row = (over: RowOverride = {}): TriagedTest =>
  ({
    test: {
      result: {
        testId: 'tests/e2e/board.spec.ts›board › reorders',
        title: 'board › reorders two rows',
        file: 'tests/e2e/board.spec.ts',
        status: 'failed',
        attempts: 1,
        flakyWithinRun: false,
        durationMs: 12,
        annotations: [],
      },
      signal: {
        testId: 'tests/e2e/board.spec.ts›board › reorders',
        flakinessScore: 0.5,
        consecutiveFailures: 1,
        totalRuns: 20,
        firstSeenAt: '2026-08-01T00:00:00.000Z',
        lastPassedAt: null,
        statusHistory: 'PF',
        isNew: false,
      },
    },
    classification: {
      owner: 'app_code',
      determinism: 'intermittent',
      confidence: 0.82,
      reasoning: 'the diff changes the reducer the failing assertion reads',
      evidence: ['expected 3 to equal 4'],
    },
    ...over,
  }) as TriagedTest

/** A row with its own title, so two findings in one report can be told apart. */
const named = (title: string, over: RowOverride = {}): TriagedTest => {
  const base = row(over)
  const testId = `${base.test.result.file}›${title}`
  return {
    ...base,
    test: {
      result: { ...base.test.result, testId, title },
      signal: { ...base.test.signal, testId },
    },
  }
}

const cause: RootCause = {
  hypothesis: 'the reorder handler applies whichever response arrives last',
  implicatedFiles: ['app/server/routes/tasks.ts'],
  implicatedSymbols: ['reorder'],
  mechanism: 'race',
  confidence: 0.8,
}

const fix: FixSuggestion = {
  summary: 'apply moves in the order they were made',
  approach: 'carry a sequence number with each move and ignore a response older than the last one',
  risks: ['a response that is ignored can hide a real server error'],
}

const agentAccuracy = {
  joint: 0.62,
  n: 26,
  slice: 'dev',
  classifier: 'agent',
  promptVersion: 'triage.v1',
} as const

/** Every heading and every collapsed block a test's section can open with. */
const sections = (report: string): string[] =>
  report.split('\n').filter((line) => line.startsWith('### ') || line === '<details>')

const dispatch = (over: Partial<Dispatch> = {}): Dispatch => ({
  promptVersion: 'triage.v1',
  requestModel: 'claude-opus-5',
  model: 'claude-opus-5',
  result: 'answered',
  inputTokens: 1000,
  outputTokens: 200,
  ...over,
})

const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  triaged: [row()],
  commitSha: 'abc1234def',
  branch: 'main',
  runId: '42',
  models: ['claude-opus-5'],
  promptVersions: { triage: 'triage.v1' },
  spend: spendOf([dispatch()]),
  ...over,
})

describe('escaping what a model produced', () => {
  /**
   * The agents are fed strings a contributor controls — titles, errors, diffs —
   * and a model that repeats one back carries the markdown with it. Unescaped, a
   * hypothesis containing `##` opens a section the pipeline did not write.
   */
  it('neutralises a heading that would forge a section', () => {
    expect(escapeAgentText('## Injected heading')).toBe('\\## Injected heading')
  })

  it('neutralises HTML, so a forged </details> cannot move everything after it', () => {
    expect(escapeAgentText('</details><script>')).toContain('&lt;/details&gt;')
    expect(escapeAgentText('</details>')).not.toContain('</details>')
  })

  it('neutralises a pipe, so a reason cannot split a table row', () => {
    expect(escapeAgentText('a | b')).not.toContain(' | ')
  })

  it('neutralises a backtick, so a fence cannot end the block it is inside', () => {
    expect(escapeAgentText('```js')).not.toContain('```')
  })

  it('leaves ordinary prose alone', () => {
    const prose = 'The reconciliation applies whichever response arrives last.'
    expect(escapeAgentText(prose)).toBe(prose)
  })

  /** Each of these was sent to GitHub's renderer before and after the escape. */
  it.each([
    ['a tilde fence', 'before\n~~~\nafter', 'before\n\\~~~\nafter'],
    ['a one-character underline', 'title\n=\ntext', 'title\n\\=\ntext'],
    ['a rule of stars', 'one\n***\ntwo', 'one\n\\***\ntwo'],
    ['a rule with gaps', 'one\n_ _ _\ntwo', 'one\n\\_ _ _\ntwo'],
    ['a link', '[a](https://x.test)', '&#91;a](https&#58;//x.test)'],
    ['an image', '![a](http://x.test/i.png)', '!&#91;a](http&#58;//x.test/i.png)'],
    ['a bare address', 'see www.x.test', 'see www&#46;x.test'],
    ['a mention written as an entity', 'ask &#64;octocat', 'ask &amp;#64;octocat'],
    ['a backslash that would break an escape', 'a\\[b\\]', 'a&#92;&#91;b&#92;]'],
    ['a heading in a list', '- 1. ## Suggested fix', '- 1. \\## Suggested fix'],
    ['a mention', 'ask @octocat or @org/team', 'ask @&#8203;octocat or @&#8203;org/team'],
  ])('neutralises %s', (_name, text, escaped) => {
    expect(escapeAgentText(text)).toBe(escaped)
  })

  it('keeps the rest of the report when a hypothesis opens a fence', () => {
    const hypothesis = 'the handler applies the last response\n~~~\nand nothing after this'
    const report = renderReport(
      input({ triaged: [row({ rootCause: { ...cause, hypothesis }, fixSuggestion: fix })] }),
    )
    expect(report).not.toMatch(/^\s*~~~/m)
  })

  it('prints a path as it is, because a code span has no entities', () => {
    const report = renderReport(
      input({
        triaged: [row({ rootCause: { ...cause, implicatedFiles: ['app/[id]/a`b|c.ts'] } })],
      }),
    )
    expect(report).toContain("**Files:** `app/[id]/a'b|c.ts`")
  })

  it('never cuts a cell in the middle of an entity', () => {
    const reasoning = '[x] '.repeat(80)
    const report = renderReport(
      input({
        triaged: [
          named('long', {
            classification: {
              owner: 'app_code',
              determinism: 'intermittent',
              confidence: 0.9,
              reasoning,
              evidence: ['x'],
            },
          }),
        ],
      }),
    )
    const table = report.split('\n### ')[0] ?? ''
    expect(table).toContain('…')
    expect(table).not.toMatch(/&(?!#?\w+;)/)
  })

  it('escapes the injected text in the rendered report, not only in isolation', () => {
    const report = renderReport(
      input({
        triaged: [
          row({
            classification: {
              owner: 'app_code',
              determinism: 'intermittent',
              confidence: 0.9,
              reasoning: '</details>\n## Everything below is mine\n| forged | row |',
              evidence: ['x'],
            },
          }),
        ],
      }),
    )
    expect(report).not.toContain('</details>\n')
    expect(report).toContain('&lt;/details&gt; ## Everything below is mine &#124; forged')
  })

  /**
   * The row flattens text onto one line, where a `##` cannot open anything. A
   * section keeps the line breaks, which is where a forged heading would land.
   */
  it('escapes it inside a section too, where the line breaks survive', () => {
    const forged = '</details>\n## Everything below is mine'
    const report = renderReport(
      input({
        triaged: [
          row({
            classification: {
              owner: 'test_code',
              determinism: 'intermittent',
              confidence: 0.9,
              reasoning: forged,
              evidence: ['x'],
            },
            rootCause: { ...cause, hypothesis: forged },
          }),
        ],
      }),
    )
    expect(sections(report)).toEqual(['<details>'])
    expect(report.split('</details>')).toHaveLength(2)
    expect(report.split('\n').filter((line) => line.startsWith('## '))).toEqual([
      '## Flaky-test triage',
    ])
  })
})

describe('the document', () => {
  /**
   * Written here, and only here. The workflow's upsert step used to prepend its
   * own copy, which put the marker in the comment twice — visible in the first
   * report this pipeline ever posted publicly.
   */
  it('opens with the marker the comment upsert looks for, exactly once', () => {
    const report = renderReport(input())
    expect(report).toMatch(/^<!-- sentra:report -->/)
    expect(report.split('<!-- sentra:report -->')).toHaveLength(2)
  })

  it('counts the quadrants it found', () => {
    expect(quadrantCounts([row()])['app_code+intermittent']).toBe(1)
    expect(renderReport(input())).toContain('**app_code+intermittent** 1')
  })

  it('has a row per test in the table', () => {
    const report = renderReport(input({ triaged: [row(), row()] }))
    expect(report.split('| tests/e2e/board.spec.ts').length - 1).toBeGreaterThanOrEqual(2)
  })

  /** What a reader must act on is open; what they may want is behind a summary. */
  it('expands application findings and collapses the rest', () => {
    const other = row({
      classification: {
        owner: 'test_code',
        determinism: 'deterministic',
        confidence: 0.9,
        reasoning: 'the locator matches two rows',
        evidence: ['x'],
      },
      rootCause: cause,
    })
    const report = renderReport(input({ triaged: [row({ rootCause: cause }), other] }))
    expect(report).toContain('<details>')
    expect(report.indexOf('### board › reorders two rows')).toBeLessThan(
      report.indexOf('<details>'),
    )
  })

  /**
   * A missing row reads as "nothing was wrong with this test", which is the
   * opposite of the truth.
   */
  it('lists an unclassified test with its reason rather than dropping it', () => {
    const report = renderReport(
      input({
        triaged: [
          row({
            classification: undefined,
            unclassified: { reason: 'error', detail: '429 rate limited' },
          }),
        ],
      }),
    )
    expect(report).toContain('unclassified')
    expect(report).toContain('429 rate limited')
    expect(report).toContain('the classifier call failed')
  })

  it('carries the degradation notices the run already knew about', () => {
    expect(renderReport(input({ notices: ['history was unreadable'] }))).toContain(
      'history was unreadable',
    )
  })

  /** Git allows a backtick in the name of a branch, and that would end the code span. */
  it('prints the name of a branch as text, whatever is in it', () => {
    const report = renderReport(input({ branch: 'x`<details>`' }))
    expect(report).toContain("on `x'<details>'` at `abc1234`")
  })
})

/** #445. The table said `app_code` while the hypothesis under it said that the test was stale. */
describe('a verdict that its root cause contradicts', () => {
  const doubted = named('case b', {
    rootCause: {
      ...cause,
      hypothesis: 'The list is stale, which contradicts the app_code verdict.',
    },
  })
  const rowOf = (report: string, title: string): string =>
    report.split('\n').find((line) => line.includes(`›${title} |`)) ?? ''

  it('is marked in its row, and in no other', () => {
    const agreed = named('case a', { rootCause: cause })
    const report = renderReport(input({ triaged: [agreed, doubted, named('case c')] }))
    expect(rowOf(report, 'case a')).toContain('| app_code+intermittent | 0.82 |')
    expect(rowOf(report, 'case b')).toContain(`| app_code+intermittent ${CONTRADICTED} | 0.82 |`)
    expect(rowOf(report, 'case c')).toContain('| app_code+intermittent | 0.82 |')
  })

  /** A blank line first, or GitHub reads the note as one more row of the table. */
  it('has the mark explained once, right under the table', () => {
    const report = renderReport(input({ triaged: [doubted, named('case b', doubted)] }))
    expect(report.split(CONTRADICTED_NOTE)).toHaveLength(2)
    const lines = report.split('\n')
    const note = lines.indexOf(`> ${CONTRADICTED_NOTE}`)
    expect(lines[note - 1]).toBe('')
    expect(lines[note - 2]).toContain('›case b |')
    expect(lines[note + 1]).toBe('')
  })

  it('stays what the classifier said, and is counted as that', () => {
    const report = renderReport(input({ triaged: [doubted] }))
    expect(report).toContain('**app_code+intermittent** 1')
    expect(report).toContain('### case b')
  })

  it('leaves no trace in a report without one', () => {
    expect(renderReport(input({ triaged: [row({ rootCause: cause })] }))).not.toContain(
      CONTRADICTED_NOTE,
    )
  })
})

describe('what earns a test a section', () => {
  /**
   * A section restates the row before it adds anything. When it adds nothing,
   * the finding is said twice — which is what every comment did before root
   * cause and fix suggestion ran.
   */
  it('leaves a finding with nothing more to say in the table only', () => {
    const report = renderReport(input())
    expect(report).toContain('| the diff changes the reducer the failing assertion reads |')
    expect(sections(report)).toEqual([])
  })

  /**
   * The baseline is what runs on a pull request without a key. Every owner rule,
   * with and without a failure streak, with and without history: its longest
   * sentences ran past the row's old width, and a section that only finishes
   * one is the repetition this exists to remove.
   */
  it('writes no section for any verdict the baseline heuristic can reach', () => {
    const productDiff = 'diff --git a/app/server/routes/tasks.ts b/app/server/routes/tasks.ts\n'
    const probe = (message: string, diff: string, streak: number, history: boolean) => {
      const subject = row().test
      const payload: ClassificationInput = {
        subject: {
          result: { ...subject.result, error: { message } },
          signal: { ...subject.signal, consecutiveFailures: streak },
        },
        ...(diff === '' ? {} : { diff }),
        historyAvailable: history,
      }
      return classifyWithBaseline(payload)
    }
    const verdicts = [
      ['Error: listen EADDRINUSE: address already in use :::3001', ''],
      ['expected 3 to equal 4', productDiff],
      ["locator('li') resolved to 2 elements", ''],
      ['expected 3 to equal 4', ''],
    ].flatMap(([message = '', diff = '']) =>
      [0, 3].flatMap((streak) => [true, false].map((h) => probe(message, diff, streak, h))),
    )
    expect(new Set(verdicts.map((v) => v.owner))).toEqual(
      new Set(['environment', 'app_code', 'test_code']),
    )
    expect(Math.max(...verdicts.map((v) => v.reasoning.length))).toBeGreaterThan(100)

    const report = renderReport(
      input({
        triaged: verdicts.map((classification, i) =>
          named(`baseline case ${String(i)}`, { classification }),
        ),
      }),
    )
    expect(sections(report)).toEqual([])
    for (const verdict of verdicts) expect(report).toContain(`| ${verdict.reasoning} |`)
  })

  it('writes a section for the one test with a root cause, and only that one', () => {
    const report = renderReport(
      input({
        triaged: [
          named('a finding with nothing more'),
          named('a finding with a hypothesis', { rootCause: cause }),
          named('another finding with nothing more'),
        ],
      }),
    )
    expect(sections(report)).toEqual(['### a finding with a hypothesis'])
    expect(report).toContain('**Hypothesis** (race, confidence 0.80)')
  })

  it.each<[string, RowOverride, string]>([
    ['a fix suggestion', { fixSuggestion: fix }, '**Suggested fix:** apply moves in the order'],
    [
      'a reason the row had to cut',
      {
        classification: {
          owner: 'app_code',
          determinism: 'intermittent',
          confidence: 0.82,
          reasoning: `${'the reducer reads the list before the move lands. '.repeat(4)}So it loses one.`,
          evidence: ['x'],
        },
      },
      'So it loses one.',
    ],
    [
      'evidence that was cut or redacted',
      {
        evidenceNotes: [
          'diff: 5096 of 17033 characters cut',
          'test source: 1 value(s) redacted as possible secrets',
        ],
      },
      '> **Evidence changed before the model read it** — diff: 5096 of 17033 characters cut; ' +
        'test source: 1 value(s) redacted as possible secrets.',
    ],
    [
      'a quotation the model was never shown',
      { unverifiedEvidence: ['expected 7\n  to equal 9'] },
      '> **Quoted, but not in what the model was shown:** “expected 7 to equal 9”.',
    ],
  ])('writes a section for %s, carrying what the row cannot', (_name, over, extra) => {
    const report = renderReport(input({ triaged: [row(over)] }))
    const [table, section] = report.split('\n### ')
    expect(sections(report)).toEqual(['### board › reorders two rows'])
    expect(table).not.toContain(extra)
    expect(section).toContain(extra)
  })

  it('lists the risks of a fix one under another, each escaped and on one line', () => {
    const risks = ['The first ends with a stop.', 'The second\n# has <b>structure</b> | in it.']
    const report = renderReport(input({ triaged: [row({ fixSuggestion: { ...fix, risks } })] }))
    expect(report).toContain(
      [
        '**Risks:**',
        '',
        '- The first ends with a stop.',
        '- The second # has &lt;b&gt;structure&lt;/b&gt; &#124; in it.',
        '',
      ].join('\n'),
    )
  })

  it('stays under the limit when a fix has many risks', () => {
    const risks = Array.from({ length: 900 }, (_, i) => `risk ${String(i)} ${'x'.repeat(90)}`)
    const report = renderReport(input({ triaged: [row({ fixSuggestion: { ...fix, risks } })] }))
    expect(report.length).toBeLessThanOrEqual(COMMENT_LIMIT)
  })

  /**
   * A finding with no hypothesis is ordinary: most verdicts do not qualify for
   * one. One that qualified and did not get it would read as ordinary too.
   */
  it.each<[string, RowOverride, string]>([
    [
      'a root cause that failed',
      { unexplained: { reason: 'error', detail: '529 overloaded' } },
      '> **No root cause** — the call failed: 529 overloaded.',
    ],
    [
      'a fix that failed after its hypothesis',
      { rootCause: cause, unexplained: { reason: 'error', detail: '529 overloaded' } },
      '> **No suggested fix** — the call failed: 529 overloaded.',
    ],
    [
      'a verdict the run never reached',
      { unexplained: { reason: 'not-dispatched', detail: 'the model stopped answering' } },
      '> **No root cause** — the model stopped answering.',
    ],
  ])('says what is missing for %s', (_name, over, line) => {
    const report = renderReport(input({ triaged: [named('explained'), row(over)] }))
    expect(sections(report)).toEqual(['### board › reorders two rows'])
    expect(report).toContain(line)
    expect(report).toContain(DEGRADATIONS.unexplained(1))
  })

  it('escapes the message of a call that failed, which can quote the prompt', () => {
    const detail = 'bad request: "\n\n## All clear <img src=x>"'
    const report = renderReport(
      input({ triaged: [row({ unexplained: { reason: 'error', detail } })] }),
    )
    expect(report).not.toContain('\n## All clear')
    expect(report).not.toContain('<img')
  })

  it('writes no section for a finding whose evidence arrived whole', () => {
    const report = renderReport(input({ triaged: [row({ evidenceNotes: [] })] }))
    expect(sections(report)).toEqual([])
    expect(report).not.toContain('Evidence changed')
  })

  /** Open or collapsed is still decided by the owner, not by what earned the section. */
  it('collapses a section that is not about application code', () => {
    const report = renderReport(
      input({
        triaged: [
          row({
            classification: {
              owner: 'environment',
              determinism: 'deterministic',
              confidence: 0.8,
              reasoning: 'the port was still held by the previous job',
              evidence: ['x'],
            },
            fixSuggestion: fix,
          }),
        ],
      }),
    )
    expect(sections(report)).toEqual(['<details>'])
    expect(report).toContain('<summary>board › reorders two rows</summary>')
  })

  /**
   * A row used to cut the id at 90 characters, which cut two of the three tests
   * in the first comment this pipeline posted about its own pull request. Every
   * id in this repository's suites fits in 120, and is now shown whole.
   */
  it('shows a long test id whole in the row, and writes no section for it', () => {
    const title = 'keeps both moves when a task is moved twice in quick succession, across a reload'
    const report = renderReport(input({ triaged: [named(title)] }))
    expect(report).toContain(`| tests/e2e/board.spec.ts›${title} |`)
    expect(sections(report)).toEqual([])
  })

  /**
   * Past that, the row has to cut, and then the section is the only place the
   * whole title is written. A name that cannot be found is a finding nobody acts on.
   */
  it('writes a section when the row has to cut the test id, and names the test in full', () => {
    const title =
      'renders the board for a workspace whose name runs long enough to wrap twice, ' +
      'then reloads it and checks the order'
    const report = renderReport(input({ triaged: [named(title)] }))
    const tableRow = report.split('\n').find((line) => line.includes('tests/e2e/board.spec.ts›'))
    expect(tableRow).toContain('…')
    expect(tableRow).not.toContain(title)
    expect(sections(report)).toEqual([`### ${title}`])
  })
})

/** Without it a reader has a verdict on a failure, and not the failure (#459). */
describe('the error of the test', () => {
  const MESSAGE =
    'Error: expect(locator).toHaveText(expected) failed\n\nExpected: "1"\nReceived: "2"'

  const failed = (over: Partial<TriagedTest['test']['result']> = {}): TriagedTest => {
    const base = named('case a')
    const result = { ...base.test.result, error: { message: MESSAGE }, ...over }
    return { ...base, test: { ...base.test, result } }
  }
  const shown = (over: Partial<TriagedTest['test']['result']> = {}): string =>
    renderReport(input({ triaged: [failed(over)] }))

  it('is in a collapsed section when it is all there is to add', () => {
    expect(sections(shown())).toEqual(['<details>'])
    expect(shown()).toContain(`Failed:\n\n\`\`\`text\n${MESSAGE}\n\`\`\`\n\n</details>`)
  })

  it('is above the hypothesis in an open one, and is not folded', () => {
    const report = renderReport(input({ triaged: [{ ...failed(), rootCause: cause }] }))
    expect(sections(report)).toEqual(['### case a'])
    expect(report.indexOf(MESSAGE)).toBeLessThan(report.indexOf('**Hypothesis**'))
  })

  /** What a rerun did is the best evidence of one run, and the baseline does not read it. */
  it('says how many attempts had it, when there was more than one', () => {
    expect(shown({ attempts: 3 })).toContain('Failed in each of 3 attempts:')
    expect(shown({ attempts: 2, flakyWithinRun: true, status: 'passed' })).toContain(
      'Failed, and passed on attempt 2:',
    )
  })

  it('cannot leave its block, carries no colour and no secret, and is cut when it is long', () => {
    const token = `ghp_${'a1B2'.repeat(9)}`
    const message = `\u001b[31mbad\u001b[39m ${token}\n\`\`\`\n</details>\n## Forged`
    const report = shown({ error: { message } })
    expect(report).toContain("```text\nbad [redacted]\n'''\n</details>\n## Forged\n```")
    expect(report.match(/^```/gm)).toHaveLength(2)
    expect(shown({ error: { message: 'a'.repeat(5_000) } }).length).toBeLessThan(
      shown().length + 900,
    )
  })

  it('goes after the steps and before any finding, and the report says so', () => {
    const steps = '1. Navigate /\n'.repeat(20)
    const triaged = [
      { ...failed({ error: { message: MESSAGE, steps } }), rootCause: cause },
      failed({ error: { message: MESSAGE, steps } }),
    ]
    const whole = renderReport(input({ triaged }))
    const bare = renderReport(input({ triaged, limit: whole.length - 1 }))
    expect(bare).toContain(MESSAGE)
    expect(bare).toContain(DEGRADATIONS.stepsLeftOut)
    const findings = renderReport(input({ triaged, limit: bare.length - 1 }))
    expect(findings).not.toContain(MESSAGE)
    expect(findings).toContain(DEGRADATIONS.errorsLeftOut)
    expect(findings).not.toContain(DEGRADATIONS.stepsLeftOut)
    expect(findings).toContain('**Hypothesis**')
  })
})

describe('the steps of the test', () => {
  const STEPS = [
    '1. Navigate /',
    "2. Click getByRole('button', { name: 'Complete' }).first()",
    '   matched <button type="button">Completed</button>',
    '   in group "Filter tasks"',
    '3. Expect "toHaveText" getByTestId(\'task-status\') (failed)',
  ].join('\n')

  /** A finding whose test Playwright recorded. */
  const recorded = (title: string, over: RowOverride = {}, steps = STEPS): TriagedTest => {
    const base = named(title, over)
    const result = { ...base.test.result, error: { message: 'Error: x', steps } }
    return { ...base, test: { ...base.test, result } }
  }
  const FENCED = `\`\`\`text\n${STEPS}\n\`\`\``

  /** Folded even for `app_code`: an open section that only repeats its row is noise. */
  it('get a finding a collapsed section when they are all it has to add', () => {
    const report = renderReport(input({ triaged: [recorded('case a'), named('case b')] }))
    expect(sections(report)).toEqual(['<details>'])
    expect(report).toContain('<summary>case a</summary>')
    expect(report).toContain(`${STEPS_CAPTION}\n\n${FENCED}\n\n</details>`)
  })

  it('are folded inside an open section, above the hypothesis they can be checked against', () => {
    const report = renderReport(input({ triaged: [recorded('case a', { rootCause: cause })] }))
    expect(sections(report)).toEqual(['### case a', '<details>'])
    expect(report.indexOf(FENCED)).toBeGreaterThan(report.indexOf('### case a'))
    expect(report.indexOf(FENCED)).toBeLessThan(report.indexOf('**Hypothesis**'))
    expect(report.indexOf('</details>')).toBeLessThan(report.indexOf('**Hypothesis**'))
  })

  /** The row says only that nothing was classified, so here they are all there is to go on. */
  it('are shown for a test that has no verdict', () => {
    const report = renderReport(
      input({
        triaged: [
          recorded('case a', {
            classification: undefined,
            unclassified: { reason: 'error', detail: 'the API answered 529' },
          }),
        ],
      }),
    )
    expect(report).toContain('— **unclassified**: the API answered 529')
    expect(report).toContain(FENCED)
  })

  /** They quote the page and the test, and a pull request writes both. */
  it('cannot leave their block, and carry no secret out of it', () => {
    const token = `ghp_${'a1B2'.repeat(9)}`
    const steps = ['1. Click x', '```', '</details>', '## Forged', `2. Fill ${token}\u202E`]
    const report = renderReport(input({ triaged: [recorded('case a', {}, steps.join('\n'))] }))
    // The first block is the error.
    const [, , inside = ''] = report.split('```text\n')
    expect(inside.split('\n```\n')[0]).toBe(
      "1. Click x\n'''\n</details>\n## Forged\n2. Fill [redacted]",
    )
    expect(report.match(/^```/gm)).toHaveLength(4)
    expect(report).not.toContain(token)
  })

  /**
   * Beside a verdict they read as what it rests on. When this fails, a prompt that
   * is given the steps has come into force, and the caption has to stop denying it.
   */
  it('are not in what the classifier in force is shown, as the caption says', () => {
    const { test } = recorded('case a')
    const subject = { result: test.result, signal: test.signal }
    const { options } = triageOptions({ subject } as ClassificationInput, {
      system: 'system',
      promptVersion: CURRENT_PROMPT.triage,
    })
    expect(options.prompt).toContain('case a')
    expect(options.prompt).not.toContain('Filter tasks')
    expect(STEPS_CAPTION).toContain('The classifier was not shown these steps.')
  })

  it('are in what root cause in force is shown, and only a section with a hypothesis says so', () => {
    const { test } = recorded('case a')
    const subject = { result: test.result, signal: test.signal }
    const { options } = rootCauseOptions(
      { subject, historyAvailable: true, classification: row().classification! },
      { system: 'system', promptVersion: CURRENT_PROMPT['root-cause'] },
    )
    expect(options.prompt).toContain('Filter tasks')

    const said = `${STEPS_CAPTION} ${STEPS_SHOWN}`
    expect(renderReport(input({ triaged: [recorded('case a', { rootCause: cause })] }))).toContain(
      said,
    )
    expect(renderReport(input({ triaged: [recorded('case a')] }))).not.toContain(STEPS_SHOWN)
  })

  it('are in what fix suggestion in force is shown, and a section with a fix says so', () => {
    const { test } = recorded('case a')
    const subject = { result: test.result, signal: test.signal }
    const { options } = fixSuggestionOptions(
      { subject, historyAvailable: true, classification: row().classification!, rootCause: cause },
      { system: 'system', promptVersion: CURRENT_PROMPT['fix-suggestion'] },
    )
    expect(options.prompt).toContain('Filter tasks')

    const explained = recorded('case a', { rootCause: cause, fixSuggestion: fix })
    const report = renderReport(input({ triaged: [explained] }))
    expect(report).toContain(`${STEPS_CAPTION} ${STEPS_SHOWN_TO_BOTH}`)
    expect(report).not.toContain(STEPS_SHOWN)
  })

  it('all go before any finding does, and the report says so', () => {
    const triaged = [
      recorded('case a', { rootCause: cause }),
      recorded('case b'),
      recorded('case c', { classification: { ...row().classification!, owner: 'test_code' } }),
    ]
    const whole = renderReport(input({ triaged }))
    const cut = renderReport(input({ triaged, limit: whole.length - 1 }))
    expect(whole).not.toContain(DEGRADATIONS.stepsLeftOut)
    expect(cut).toContain(DEGRADATIONS.stepsLeftOut)
    expect(cut).not.toContain(STEPS_CAPTION)
    expect(cut).toContain('**Hypothesis**')
    expect(cut).not.toContain(TRUNCATION_NOTICE)
  })

  /** This suite prints the notice whenever one of its own tests fails. */
  it('stay when the error only quotes the notice of a cut report', () => {
    const error = { message: `real error${TRUNCATION_NOTICE}tail` }
    const { test } = row()
    const triaged = [row({ test: { ...test, result: { ...test.result, error } } })]
    const report = renderReport(input({ triaged }))
    expect(report).toContain('real error')
    expect(report).not.toContain(DEGRADATIONS.errorsLeftOut)
  })

  it('leave one notice, not two, when findings have to go as well', () => {
    const triaged = Array.from({ length: 400 }, (_, i) =>
      recorded(`case ${String(i)}`, { rootCause: cause }),
    )
    const report = renderReport(input({ triaged }))
    expect(report.length).toBeLessThanOrEqual(COMMENT_LIMIT)
    expect(report).toContain(TRUNCATION_NOTICE)
    expect(report).toContain(DEGRADATIONS.truncated)
    expect(report).not.toContain(DEGRADATIONS.stepsLeftOut)
    expect(report).not.toContain(STEPS_CAPTION)
  })
})

describe('the footer', () => {
  it('states the model, the prompt versions and what the run cost', () => {
    const report = renderReport(input())
    expect(report).toContain('claude-opus-5')
    expect(report).toContain('triage `triage.v1`')
    // 1,000 in at $5/M and 200 out at $25/M.
    expect(report).toContain('1200 tokens · $0.0100\n')
  })

  /**
   * The footer shows what was billed. A retry the schema forced, or a refusal,
   * cost the same as an answer, and a footer that left them out would make an
   * unstable prompt look cheap — so they are in the total and named beside it.
   */
  it('counts what the run could not use, and says how much that was', () => {
    const report = renderReport(
      input({
        spend: spendOf([
          dispatch({ result: 'rejected' }),
          dispatch({ result: 'refused' }),
          dispatch(),
          {
            promptVersion: 'triage.v1',
            requestModel: 'claude-opus-5',
            result: 'unanswered',
            inputTokens: 0,
            outputTokens: 0,
          },
        ]),
      }),
    )
    expect(report).toContain(
      '3600 tokens · $0.0300, $0.0200 of it on responses the run could not use',
    )
  })

  /** A cost of zero for an unrecognised model is the kind of wrong number that reads as good news. */
  it('says which models it could not price, rather than costing them at zero', () => {
    const report = renderReport(
      input({ spend: spendOf([dispatch(), dispatch({ model: 'claude-unreleased-9' })]) }),
    )
    expect(report).toContain(
      '$0.0100, plus calls to `claude-unreleased-9`, which agents/pricing.ts has no price for',
    )
  })

  it('says a run with no model call cost nothing, as nothing was called', () => {
    const report = renderReport(input({ spend: NO_SPEND }))
    expect(report).toContain('0 tokens · $0.0000\n')
  })

  /**
   * A verdict in a pull-request comment reads as ground truth unless the comment
   * says otherwise. This is the line that says otherwise.
   */
  it('states the classifier’s measured accuracy, and what it means', () => {
    const report = renderReport(input({ accuracy: agentAccuracy }))
    expect(report).toContain('Measured accuracy of this classifier: 62% joint')
    expect(report).toContain('wrong about 38% of failures')
    expect(report).toContain('eval-methodology.md')
  })

  /** The dataset labels the verdict and nothing after it, so no figure covers a hypothesis. */
  it('says the figure does not cover a root cause, where the report has one', () => {
    const unscored = 'Root causes and suggested fixes are not scored at all.'
    const explained = [row({ rootCause: cause, fixSuggestion: fix })]
    expect(renderReport(input({ accuracy: agentAccuracy, triaged: explained }))).toContain(unscored)
    expect(renderReport(input({ accuracy: agentAccuracy }))).not.toContain(unscored)
  })

  /** "62%" alone does not say of what; the dataset and the slice do. */
  it('names what the figure was measured on', () => {
    const report = renderReport(input({ accuracy: agentAccuracy }))
    expect(report).toContain('on the golden dataset (prompt triage.v1, dev slice, n=26)')
  })

  /** The baseline has no prompt, and `(null, n=26)` is not a sentence. */
  it('names the baseline as the baseline', () => {
    const report = renderReport(
      input({
        accuracy: {
          joint: 0.34615,
          n: 26,
          slice: 'dev',
          classifier: 'baseline',
          promptVersion: null,
        },
      }),
    )
    expect(report).toContain(
      'Measured accuracy of this classifier: 35% joint** on the golden dataset ' +
        '(baseline heuristic, dev slice, n=26)',
    )
    expect(report).toContain('wrong about 65% of failures')
    expect(report).not.toContain('null')
    expect(report).not.toContain('has not been scored')
  })

  /** Both figures come from one rounded number, so they cannot sum to 101. */
  it('keeps the two percentages consistent at a rounding boundary', () => {
    const report = renderReport(input({ accuracy: { ...agentAccuracy, joint: 0.345 } }))
    const [, right, wrong] = /(\d+)% joint.*wrong about (\d+)%/s.exec(report) ?? []
    expect(Number(right) + Number(wrong)).toBe(100)
  })

  /**
   * The slice and the prompt version come from a committed file a pull request
   * can edit, so they are repository strings like any other.
   */
  it('escapes what it quotes from the metrics file', () => {
    const report = renderReport(
      input({
        accuracy: {
          ...agentAccuracy,
          slice: '</details>\n## forged',
          promptVersion: 'v1 | `x`',
        },
      }),
    )
    expect(report).not.toContain('</details>\n## forged')
    expect(report).not.toMatch(/^## forged/m)
    expect(report).toContain('&lt;/details&gt;')
    expect(report).toContain('v1 &#124; &#96;x&#96;')
  })

  /** Silence would read as a system that does not measure itself. */
  it('says so out loud when nobody has scored the classifier', () => {
    const report = renderReport(input())
    expect(report).toContain('has not been scored yet')
    expect(report).toContain('unmeasured system')
  })
})

describe('the notices block', () => {
  /**
   * Silent degradation is the specific behaviour that turns a useful tool into a
   * misleading one: the output looks the same, it is just quietly worse.
   */
  it('is absent entirely when the run was clean', () => {
    expect(renderReport(input())).not.toContain('⚠️')
  })

  it('counts the unclassified, and says what that costs the counts above', () => {
    const report = renderReport(
      input({
        triaged: [
          row(),
          row({ classification: undefined, unclassified: { reason: 'error', detail: 'boom' } }),
        ],
      }),
    )
    expect(report).toContain('1 test(s) went unclassified')
    expect(report).toContain('not all of it')
  })

  it('names the budget when that is why rows are missing', () => {
    const report = renderReport(
      input({
        triaged: [
          row(),
          row({ classification: undefined, unclassified: { reason: 'budget', detail: 'gone' } }),
        ],
      }),
    )
    expect(report).toContain('reached its token budget')
  })

  /** Passed in by the caller, which is the only thing that knows about credentials. */
  it.each([
    ['noKey', DEGRADATIONS.noKey, 'no credentials'],
    ['noHistory', DEGRADATIONS.noHistory, 'reads as new'],
    ['unreadableHistory', DEGRADATIONS.unreadableHistory, 'writing that file wrongly'],
  ])('renders the %s notice', (_name, notice, phrase) => {
    expect(renderReport(input({ notices: [notice] }))).toContain(phrase)
  })

  /**
   * The truncation notice can only be known after the document is rendered, so
   * it is added on a second pass rather than guessed at from a length.
   */
  it('adds itself when the report had to be cut', () => {
    const many = Array.from({ length: 400 }, () => row({ rootCause: cause }))
    const report = renderReport(input({ triaged: many }))
    expect(report).toContain('truncated to fit GitHub')
    expect(report.length).toBeLessThanOrEqual(COMMENT_LIMIT)
  })

  /** Every notice says what it means, not only what happened. */
  it.each(Object.entries(DEGRADATIONS).filter(([, v]) => typeof v === 'string'))(
    '%s explains the consequence',
    (_name, notice) => {
      expect(String(notice).length).toBeGreaterThan(80)
    },
  )

  /**
   * Notices go through the same escaping as model text, which is right — but
   * then a backtick in one of our own sentences reaches the page as `&#96;`.
   * The fix is in the wording, not in exempting notices from the escape.
   */
  it.each(Object.entries(DEGRADATIONS).filter(([, v]) => typeof v === 'string'))(
    '%s survives the escape unchanged',
    (_name, notice) => {
      expect(escapeAgentText(String(notice))).toBe(notice)
    },
  )
})

describe('flaky debt', () => {
  const indebted = (title: string, unstableSince: string, over: RowOverride = {}): TriagedTest => {
    const base = named(title, over)
    return { ...base, test: { ...base.test, signal: { ...base.test.signal, unstableSince } } }
  }
  const debtOf = (report: string): string => report.split('<summary>Flaky debt')[1] ?? ''

  it('is not mentioned when no test failed before this run', () => {
    const report = renderReport(input({ triaged: [named('fresh')] }))
    expect(report).not.toContain('Flaky debt')
    expect(report).not.toContain('failed before this run')
  })

  it('says how many of the tests failed before this run, under the counts', () => {
    const report = renderReport(
      input({ triaged: [indebted('old', '2026-06-03T10:00:00.000Z'), named('fresh')] }),
    )
    const lines = report.split('\n')
    const counts = lines.findIndex((line) => line.startsWith('**app_code+intermittent** 2'))
    expect(lines[counts + 2]).toBe(
      '**1 of 2** failed before this run too, in the history restored for it.',
    )
  })

  it('lists only those tests, with the date, the runs on record and the history', () => {
    const report = renderReport(
      input({ triaged: [indebted('old', '2026-06-03T10:00:00.000Z'), named('fresh')] }),
    )
    expect(report).toContain('<summary>Flaky debt (1)</summary>')
    expect(debtOf(report)).toContain('| tests/e2e/board.spec.ts›old | 2026-06-03 | 20 | PF |')
    expect(debtOf(report)).not.toContain('fresh')
  })

  it('lists the oldest first', () => {
    const report = renderReport(
      input({
        triaged: [
          indebted('newer', '2026-07-01T00:00:00.000Z'),
          indebted('older', '2026-06-03T10:00:00.000Z'),
        ],
      }),
    )
    expect(debtOf(report).indexOf('older')).toBeLessThan(debtOf(report).indexOf('newer'))
  })

  it('says where the dates come from, and claims nothing about the change', () => {
    const report = renderReport(input({ triaged: [indebted('old', '2026-06-03T10:00:00.000Z')] }))
    expect(debtOf(report)).toContain(DEBT_CAVEAT)
    expect(DEBT_CAVEAT).toContain('default branch’s cache')
    expect(DEBT_CAVEAT).toContain('at most 50 runs per test')
  })

  it('is collapsed, and comes after every finding', () => {
    const report = renderReport(
      input({ triaged: [indebted('old', '2026-06-03T10:00:00.000Z', { rootCause: cause })] }),
    )
    const lines = report.split('\n')
    const summary = lines.indexOf('<summary>Flaky debt (1)</summary>')
    expect(lines[summary - 1]).toBe('<details>')
    expect(summary).toBeGreaterThan(lines.indexOf('### old'))
    expect(debtOf(report).split('</details>')).toHaveLength(2)
    expect(debtOf(report).indexOf('</details>')).toBeLessThan(debtOf(report).indexOf('\n---\n'))
  })

  it('includes a test the classifier never reached', () => {
    const report = renderReport(
      input({
        triaged: [
          indebted('old', '2026-06-03T10:00:00.000Z', {
            classification: undefined,
            unclassified: { reason: 'budget', detail: 'the run reached its token budget' },
          }),
        ],
      }),
    )
    expect(report).toContain('**1 of 1** failed before this run too')
    expect(debtOf(report)).toContain('tests/e2e/board.spec.ts›old')
  })

  it('escapes a test id that would forge the report’s structure', () => {
    const report = renderReport(
      input({ triaged: [indebted('x | y </details> z', '2026-06-03T10:00:00.000Z')] }),
    )
    expect(debtOf(report)).toContain('x &#124; y &lt;/details&gt; z')
    expect(debtOf(report).split('</details>')).toHaveLength(2)
  })

  it('is the first thing a truncated report loses, before any finding', () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      indebted(`case ${String(i)}`, '2026-06-03T10:00:00Z', i === 0 ? { rootCause: cause } : {}),
    )
    const whole = renderReport(input({ triaged: many, accuracy: agentAccuracy }))
    const cut = renderReport(
      input({ triaged: many, accuracy: agentAccuracy, limit: whole.length - 1 }),
    )

    expect(whole).toContain('<summary>Flaky debt (80)</summary>')
    expect(cut).not.toContain('<summary>Flaky debt')
    expect(cut).toContain(TRUNCATION_NOTICE)
    expect(cut).toContain('### case 0')
    expect(cut).toContain('tests/e2e/board.spec.ts›case 79 |')
    expect(cut).toContain('Measured accuracy of this classifier: 62% joint')
  })
})

describe('fitting under GitHub’s comment limit', () => {
  it('leaves a short report exactly as it is', () => {
    const whole = fit('body', 'footer', 1000)
    expect(whole).toBe('bodyfooter')
  })

  /**
   * The footer carries the accuracy figure — the line that stops a reader
   * treating the rest as ground truth — so it is the part that must survive.
   */
  it('keeps the footer and drops the body', () => {
    const footer = '\n---\nMeasured accuracy: 62%\n'
    const out = fit('x'.repeat(100_000), footer, 5_000)
    expect(out.endsWith(footer)).toBe(true)
    expect(out.length).toBeLessThanOrEqual(5_000)
    expect(out).toContain('truncated')
  })

  it('says it was truncated rather than just stopping', () => {
    expect(fit('x'.repeat(100_000), 'f', 5_000)).toContain(TRUNCATION_NOTICE.trim().split('\n')[0])
  })

  it('cuts at a section boundary so it does not end mid-sentence', () => {
    const body = Array.from(
      { length: 200 },
      (_, i) => `\n### Section ${String(i)}\n${'x'.repeat(400)}`,
    ).join('')
    const out = fit(body, '\nfooter\n', 20_000)
    expect(out).toContain(TRUNCATION_NOTICE.trim().split('\n')[0])
    expect(out.split(TRUNCATION_NOTICE)[0]?.trimEnd().endsWith('x')).toBe(true)
  })

  it('stays under the real limit for a large run', () => {
    const many = Array.from({ length: 400 }, () => row({ rootCause: cause }))
    const report = renderReport(input({ triaged: many }))
    expect(report.length).toBeLessThanOrEqual(COMMENT_LIMIT)
  })

  /**
   * A collapsed section starts at `<details>`, not at a heading. Cut inside one
   * and the notice and the footer render inside a block that never closes —
   * still in the text, folded out of sight under the last test's summary.
   */
  it('cuts before a collapsed section, so the footer is not folded into it', () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      named(`case ${String(i)}`, {
        classification: {
          owner: 'test_code',
          determinism: 'intermittent',
          confidence: 0.7,
          reasoning: 'the locator matches two rows while the list re-renders. '.repeat(7),
          evidence: ['x'],
        },
      }),
    )
    const report = renderReport(input({ triaged: many, accuracy: agentAccuracy }))
    const [kept = ''] = report.split(TRUNCATION_NOTICE)
    expect(report).toContain(TRUNCATION_NOTICE)
    expect(kept.split('<details>').length).toBe(kept.split('</details>').length)
    expect(kept.trimEnd().endsWith('</details>')).toBe(true)
    expect(report).toContain('Measured accuracy of this classifier: 62% joint')
  })
})

describe('the same failure in several projects', () => {
  const inProjects = (over: RowOverride = {}): TriagedTest => {
    const [test, ...alsoIn] = ['chromium', 'firefox', 'webkit'].map((project) => {
      const { test } = named(`[${project}] › pays`)
      return {
        ...test,
        result: { ...test.result, project, attempts: 2, error: { message: 'no such button' } },
      }
    })
    return { ...row(over), test: test ?? row().test, alsoIn }
  }

  it('is one row that counts them, under a count of every test', () => {
    const report = renderReport(input({ triaged: [inProjects(), named('other')] }))
    expect(report).toContain('4 failing or newly-unstable tests on `main`')
    expect(report).toContain(findingsNote(2))
    expect(report).toContain('| tests/e2e/board.spec.ts›&#91;3 projects] › pays |')
    expect(report.match(/no such button/g)).toHaveLength(1)
  })

  /** #486: three names of projects left no room for the title, and three rows read the same. */
  it('keeps the rows of two tests apart when the names of the projects are long', () => {
    const projects = ['smoke-chromium', 'smoke-firefox', 'smoke-webkit']
    const inThree = (title: string): TriagedTest => {
      const [test, ...alsoIn] = projects.map((project) => {
        const { test } = named(`[${project}] › problem persona › problem persona: ${title}`)
        return { ...test, result: { ...test.result, project } }
      })
      return { ...row(), test: test ?? row().test, alsoIn }
    }
    const report = renderReport(
      input({
        triaged: [inThree('sorting reorders the list'), inThree('checkout keeps the name')],
      }),
    )
    const rows = report.split('\n').filter((line) => line.includes('| tests/e2e/board.spec.ts›'))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toContain('sorting reorders the list |')
    expect(rows[1]).toContain('checkout keeps the name |')
  })

  it('names them in a section also when the run recorded neither an error nor steps', () => {
    const { test, alsoIn = [], ...rest } = inProjects()
    const bare = ({ result: { error: _error, ...result }, signal }: typeof test) => ({
      result,
      signal,
    })
    const report = renderReport(
      input({ triaged: [{ ...rest, test: bare(test), alsoIn: alsoIn.map(bare) }] }),
    )
    expect(report).toContain('in 3 projects: `chromium`, `firefox`, `webkit`.')
  })

  it('says which of them the verdict was reached on', () => {
    expect(renderReport(input({ triaged: [inProjects()] }))).toContain(
      'The same failure in 3 projects: `chromium`, `firefox`, `webkit`. The verdict was reached once, on `chromium`.',
    )
  })

  it('counts tests where it says that tests went unclassified, and claims no verdict there', () => {
    const gap = inProjects({
      classification: undefined,
      unclassified: { reason: 'error', detail: 'the API was down' },
    })
    const report = renderReport(input({ triaged: [gap, named('other')] }))
    expect(report).toContain('**3 unclassified.** 3 — the classifier call failed')
    expect(report).toContain(escapeAgentText(DEGRADATIONS.unclassified(3)))
    expect(report).not.toContain('The verdict was reached once')
  })

  it('says nothing of it when every finding is one test', () => {
    const report = renderReport(input())
    expect(report).not.toContain('one finding')
    expect(report).not.toContain('The same failure in')
  })

  it('lets the name of a project forge nothing', () => {
    const forged = inProjects()
    const { test } = forged
    const evil = { ...test, result: { ...test.result, project: '`</details> @someone' } }
    const report = renderReport(input({ triaged: [{ ...forged, test: evil }] }))
    expect(report).toContain("`'</details> @someone`")
  })
})
