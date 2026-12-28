import { stripVTControlCharacters } from 'node:util'
import { deriveTestId, type AnalysedTest } from '@sentra/contracts'

/**
 * Which failures are one finding.
 *
 * A suite in three browsers reports a broken test three times, with one error. Three rows
 * say nothing that one does not, and three verdicts are paid for (#461). So the failures of
 * one test in several Playwright projects are one finding, asked about once (ADR-0017).
 *
 * That assumes that the same failure has the same cause, so what counts as the same is
 * narrow. Everything a verdict rests on has to agree: how the test ended, what it failed
 * with, at which line, and what its earlier runs were. When in doubt they stay apart,
 * which costs a row and is never wrong.
 */

/** One row of the report. */
export interface Finding {
  /** The test the verdict is reached on. */
  test: AnalysedTest
  /** The same test in other projects, where it failed the same way. Absent when there is none. */
  alsoIn?: readonly AnalysedTest[]
}

/** The names Playwright has for its browsers, which are often not those of the projects. */
const BROWSERS = /\b(?:chromium|chrome|firefox|webkit|safari)\b/gi

/**
 * An error without what differs between two runs of the same failure.
 *
 * Playwright's call log says how often it looked, `16 × locator resolved to …`, and which
 * steps of an action it repeated. That is how fast the browser was, and not what went wrong.
 * What Chromium printed meanwhile is not either: it has a process id on every line.
 */
function withoutTiming(message: string): string {
  const lines: string[] = []
  let log: Set<string> | undefined
  let printing = false
  for (const line of stripVTControlCharacters(message).split('\n')) {
    if (line === 'Browser logs:') printing = true
    if (line === 'Call log:') printing = false
    if (printing) continue
    if (line.trim() === '') log = undefined
    const entry = line.trim().replace(/^(?:- )?(?:\d+ × )?/, '')
    if (log?.has(entry) === true) continue
    log?.add(entry)
    lines.push(log === undefined ? line : entry)
    if (line === 'Call log:') log = new Set()
  }
  return lines.join('\n')
}

/** The same text whichever project it is of. */
function withoutProject(text: string, project: string): string {
  const name = project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`(?<!\\w)${name}(?!\\w)`, 'g'), '*').replace(BROWSERS, '*')
}

/** The title as every project has it. */
const bareTitle = ({ result: { title, project } }: AnalysedTest): string =>
  title.replace(`[${project ?? ''}] › `, '')

/** What has to be equal to the letter. */
const keyOf = (test: AnalysedTest): string => {
  const { file, status, attempts, flakyWithinRun } = test.result
  return JSON.stringify([file, bareTitle(test), status, attempts, flakyWithinRun])
}

function sameError(a: AnalysedTest, b: AnalysedTest): boolean {
  const [one, other] = [a, b].map(({ result: { error, project = '' } }) => {
    if (error === undefined) return undefined
    const text = `${withoutTiming(error.message)}\n${stripVTControlCharacters(error.snippet ?? '')}`
    return { text, bare: withoutProject(text, project) }
  })
  if (one === undefined || other === undefined) return false
  // As it is first: a name like `mobile` can be a word of the error itself, in both.
  return one.text === other.text || one.bare === other.bare
}

/**
 * Whether the earlier runs say the same.
 *
 * A project added last month has seen less than the others, and nothing else, so one
 * history may be the end of the other. `unstableSince` has what the letters do not:
 * an earlier run that failed and passed when it was retried.
 */
const sameHistory = (
  { signal: longer }: AnalysedTest,
  { signal: shorter }: AnalysedTest,
): boolean =>
  longer.statusHistory.endsWith(shorter.statusHistory) &&
  (longer.unstableSince === undefined) === (shorter.unstableSince === undefined)

/**
 * The failures as findings, each where the first of its tests was.
 *
 * The verdict is reached on the test with the longest history, because it has the most
 * evidence. A failure of no project, and one without an error, is always one of its own.
 */
export function findingsOf(tests: readonly AnalysedTest[]): Finding[] {
  const candidates = new Map<string, AnalysedTest[]>()
  for (const test of tests) {
    if (test.result.project === undefined) continue
    const key = keyOf(test)
    candidates.set(key, [...(candidates.get(key) ?? []), test])
  }

  const groupOf = new Map<AnalysedTest, AnalysedTest[]>()
  for (const alike of candidates.values()) {
    const groups: [AnalysedTest, ...AnalysedTest[]][] = []
    for (const test of alike.toSorted(
      (a, b) => b.signal.statusHistory.length - a.signal.statusHistory.length,
    )) {
      const group = groups.find(
        (members) =>
          sameError(members[0], test) &&
          sameHistory(members[0], test) &&
          members.every(({ result }) => result.project !== test.result.project),
      )
      if (group === undefined) groups.push([test])
      else group.push(test)
    }
    for (const group of groups) for (const test of group) groupOf.set(test, group)
  }

  const seen = new Set<AnalysedTest>()
  return tests.flatMap((test): Finding[] => {
    if (seen.has(test)) return []
    const [first = test, ...alsoIn] = groupOf.get(test) ?? []
    for (const member of [first, ...alsoIn]) seen.add(member)
    return [{ test: first, ...(alsoIn.length === 0 ? {} : { alsoIn }) }]
  })
}

/** Every test the findings are about. */
export const testsOf = (findings: readonly Finding[]): AnalysedTest[] =>
  findings.flatMap(({ test, alsoIn = [] }) => [test, ...alsoIn])

/** The projects of a finding, by name. */
export const projectsOf = (finding: Finding): string[] =>
  testsOf([finding])
    .flatMap(({ result }) => result.project ?? [])
    .sort()

/** How many projects a name lists. More would push the title of the test out of its cell. */
const LISTED = 3

/** The title of a finding, with the projects where the title of one test has its own. */
export function titleOf(finding: Finding): string {
  if (finding.alsoIn === undefined) return finding.test.result.title
  const projects = projectsOf(finding)
  const more = projects.length - LISTED
  const names = projects.slice(0, LISTED).join(', ') + (more > 0 ? ` +${String(more)}` : '')
  return `[${names}] › ${bareTitle(finding.test)}`
}

/** The same for the id. */
export const idOf = (finding: Finding): string =>
  finding.alsoIn === undefined
    ? finding.test.result.testId
    : deriveTestId(finding.test.result.file, titleOf(finding))
