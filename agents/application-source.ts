import type { Checkout } from './assembly.js'
import { isTestPath } from './baseline.js'
import type { SourceFile } from './context.js'
import { FIELD_CAPS } from './sanitise.js'

/**
 * Choosing application files for a failure whose stack names none (#355).
 *
 * An end-to-end test fails in the browser, and its stack stops at the spec. What
 * the failure does carry is the strings the test uses to reach the application:
 * the locators it finds things by, and the routes it calls or waits for. The
 * application holds the same strings. So the rule is:
 *
 * 1. **Where to start.** If the error names a locator, the assertion looked at
 *    the page, and the search starts from the file that holds the most of the
 *    test's locator strings. Otherwise it looked at a value, and the search
 *    starts from the file that holds the most of the test's routes. Each falls
 *    back to the other when nothing holds the first.
 * 2. **Ties.** The file that leads to the most other files wins, then the path
 *    that sorts first. A route is in the server that declares it and in the
 *    client that calls it, and the one with code behind it is the one to read.
 * 3. **What is behind it.** The files it imports, then the files those import,
 *    until the limit. Type-only imports are skipped: nothing runs through them.
 * 4. **Nothing held, nothing sent.**
 *
 * This is a guess made by a rule, and not a trace. Each file says what it was
 * chosen by, and a prompt that cannot pass that on is not given any
 * (`implicatedSource` in `assembly.ts`).
 *
 * No model takes part, and the same checkout gives the same files. Everything read
 * here was written by whoever opened the pull request, the file names included,
 * so every expression below is linear and every list has a limit.
 */

/**
 * Where the application is. One directory, named here and not worked out.
 *
 * An allow-list on purpose. The labels and the causes of this repository's own
 * failures are in `tests/e2e/README.md` and `eval/`, and a rule that searched the
 * repository except for some places would need every such place named.
 */
export const APPLICATION = 'app/'

/** Files searched at most, in path order. This application has twelve. */
export const SEARCHED_FILES = 500

/** Strings of each kind taken from one failure. A spec uses a handful. */
const SEARCHED_STRINGS = 60

const SOURCE = /\.[cm]?[jt]sx?$/
const NOT_RUN_BY_A_USER = /\.d\.[cm]?ts$|\.config\.[cm]?[jt]s$/

/**
 * A directory that holds what the application was built from or into, not its source.
 *
 * `dist-bundle` is this client's. A bundle holds every string of the page in one
 * file, so a search that could see it would choose it first.
 */
export const isBuildOutput = (directory: string): boolean =>
  /^(?:node_modules|dist|dist-.{1,100}|build|coverage)$/.test(directory)

/**
 * Whether the rule may ever choose this path.
 *
 * Asked about every path, whoever listed it. `..` is refused here as well as by
 * `confined`, because `app/../tests/e2e/README.md` starts with `app/`.
 */
export const isApplicationSource = (path: string): boolean =>
  path.startsWith(APPLICATION) &&
  SOURCE.test(path) &&
  !NOT_RUN_BY_A_USER.test(path) &&
  !isTestPath(path) &&
  !path
    .split('/')
    .slice(0, -1)
    .some((segment) => segment === '..' || isBuildOutput(segment))

// ---------------------------------------------------------------------------
// The strings
// ---------------------------------------------------------------------------

/** A quoted string on one line. The limit is what keeps an unclosed quote from being read twice. */
const QUOTED = String.raw`(?:'([^'\n]{1,200})'|"([^"\n]{1,200})"|` + '`([^`\\n]{1,200})`)'

/** The argument of a locator. Not of `getByRole`: `button` says nothing, and the name follows. */
const LOCATED_BY = new RegExp(
  String.raw`\b(?:getBy(?!Role)[A-Za-z]{1,30}|(locator))\(\s{0,20}` + QUOTED,
  'g',
)
/** A locator in an error, with or without a string of its own: `getByRole('list')`. */
const NAMES_A_LOCATOR = /\b(?:getBy[A-Z]|locator\()/
const ROLE_NAME = new RegExp(String.raw`\bname:\s{0,20}` + QUOTED, 'g')
const ANY_QUOTED = new RegExp(QUOTED, 'g')

/** The names in a CSS selector: `.task-title`, `#new-task`, `[data-testid="x"]`. */
const SELECTOR_NAME = /[.#]([A-Za-z_][\w-]{0,100})|=["']?([\w-]{1,100})["']?\]/g

const unique = (values: readonly string[]): string[] => [...new Set(values)]

/** What the test finds things on the page by, in the order it names them. */
export function locatorStrings(text: string): string[] {
  const found: { at: number; value: string }[] = []
  for (const match of text.matchAll(LOCATED_BY)) {
    const value = match[2] ?? match[3] ?? match[4] ?? ''
    const names =
      match[1] === undefined
        ? [value]
        : [...value.matchAll(SELECTOR_NAME)].map((name) => name[1] ?? name[2] ?? '')
    found.push(...names.map((name) => ({ at: match.index, value: name })))
  }
  for (const match of text.matchAll(ROLE_NAME)) {
    found.push({ at: match.index, value: match[1] ?? match[2] ?? match[3] ?? '' })
  }
  return unique(found.sort((a, b) => a.at - b.at).map(({ value }) => value.trim()))
    .filter((value) => value.length > 1)
    .slice(0, SEARCHED_STRINGS)
}

/** A path at the start of a string, after a space (`PATCH /api/x`), or after an origin. */
const ROUTE = /(?:^|\s|\*|:\/\/[^/\s]{1,100})(\/[^\s?#]{1,200})/

/**
 * The routes quoted in a text, with every variable part as `*`.
 *
 * `/api/tasks/7` in a test, `/api/tasks/:id` in the server and
 * `/api/tasks/${id}` in the client are one route written three ways.
 */
export function routes(text: string): string[] {
  const found: string[] = []
  for (const match of text.matchAll(ANY_QUOTED)) {
    const quoted = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\$\{[^}]{0,100}\}/g, '*')
    const segments = (ROUTE.exec(quoted)?.[1] ?? '')
      .split('/')
      .filter((segment) => segment !== '')
      .map((segment) => (/^[:[{]|^\d+$|\*/.test(segment) ? '*' : segment))
    if (segments.some((segment) => segment !== '*')) found.push(`/${segments.join('/')}`)
  }
  return unique(found).slice(0, SEARCHED_STRINGS)
}

/** Whether a source shows this text: quoted, or as the whole content of an element. */
function shows(source: string, value: string): boolean {
  const literal = value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
  return new RegExp(`(?:['"\`>]|^[ \\t]*)${literal}(?:['"\`<]|[ \\t]*$)`, 'm').test(source)
}

/** Whether a route of the application is the one the test means, whole or by its end. */
const answers = (declared: string, used: string): boolean =>
  declared === used || declared.endsWith(used)

// ---------------------------------------------------------------------------
// The files
// ---------------------------------------------------------------------------

interface Candidate {
  path: string
  text: string
  /** What of the test's it holds, by kind. */
  locators: string[]
  routes: string[]
  imports: string[]
}

/** `import … from './x.js'` and `export … from './x.js'`, without the type-only ones. */
const RELATIVE_IMPORT =
  /^[ \t]*(?:import|export)\b(?![ \t]+type\b)[^'";]{0,1000}?\bfrom[ \t]*['"](\.[^'"\n]{1,200})['"]/gm

/** The candidate a relative import means, or null when it is not one of them. */
function resolve(from: string, specifier: string, known: ReadonlySet<string>): string | null {
  const segments = from.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (part === '..') segments.pop()
    else if (part !== '.' && part !== '') segments.push(part)
  }
  const path = segments.join('/')
  const bare = path.replace(/\.[cm]?jsx?$/, '')
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs', '.cts', '.cjs']
  return (
    [
      path,
      ...extensions.map((extension) => `${bare}${extension}`),
      ...extensions.map((extension) => `${path}/index${extension}`),
    ].find((file) => known.has(file)) ?? null
  )
}

/** Every file that can be reached from one through its imports, nearest first, itself first. */
function reach(start: Candidate, files: ReadonlyMap<string, Candidate>): Candidate[] {
  const held = ({ locators, routes: called }: Candidate): number => locators.length + called.length
  const found = [start]
  for (const file of found) {
    const next = file.imports
      .map((path) => files.get(path))
      .filter((candidate): candidate is Candidate => candidate !== undefined)
      // A file that holds strings of the test before one that does not. Then in import order.
      .sort((a, b) => held(b) - held(a))
    for (const candidate of next) if (!found.includes(candidate)) found.push(candidate)
  }
  return found
}

const quote = (values: readonly string[]): string =>
  values
    .slice(0, 3)
    .map((value) => JSON.stringify(value.slice(0, 80)))
    .join(', ')

/** What a test has to reach the application with, as far as the run recorded it. */
export interface Reached {
  testSource?: string | undefined
  errorMessage?: string | undefined
  errorSnippet?: string | undefined
}

/**
 * The application files a failure most likely concerns, at most `limit`, and
 * none when the rule finds nothing to go by.
 *
 * Whole files, like the traced ones. One that would take the field past its cap
 * is passed over for the next, because a cut falls in the middle of what is sent
 * and a file with its middle missing can hide the very lines that matter. The
 * first is kept whatever its size, and then the cut is marked like any other.
 */
export function chooseApplicationSource(
  reached: Reached,
  checkout: Checkout,
  limit: number,
): SourceFile[] {
  const said = [reached.testSource, reached.errorSnippet, reached.errorMessage]
    .filter((text) => text !== undefined)
    .join('\n')
  const used = { locators: locatorStrings(said), routes: routes(said) }
  if (used.locators.length === 0 && used.routes.length === 0) return []

  const paths = unique(checkout.files?.() ?? [])
    .filter(isApplicationSource)
    .sort()
    .slice(0, SEARCHED_FILES)
    .filter((path) => checkout.exists(path))
  const known = new Set(paths)
  const files = new Map(
    paths.map((path): [string, Candidate] => {
      const text = checkout.read(path)
      const declared = routes(text)
      return [
        path,
        {
          path,
          text,
          locators: used.locators.filter((value) => shows(text, value)),
          routes: used.routes.filter((route) => declared.some((one) => answers(one, route))),
          imports: unique(
            [...text.matchAll(RELATIVE_IMPORT)]
              .map((match) => resolve(path, match[1] ?? '', known))
              .filter((found) => found !== null),
          ),
        },
      ]
    }),
  )

  const onThePage = NAMES_A_LOCATOR.test(reached.errorMessage ?? '')
  const kinds = onThePage ? (['locators', 'routes'] as const) : (['routes', 'locators'] as const)
  const kind = kinds.find((one) => [...files.values()].some((file) => file[one].length > 0))
  if (kind === undefined) return []

  const most = Math.max(...[...files.values()].map((file) => file[kind].length))
  const [first] = [...files.values()]
    .filter((file) => file[kind].length === most)
    .map((file) => ({ file, leadsTo: reach(file, files).length }))
    .sort((a, b) => b.leadsTo - a.leadsTo)
  if (first === undefined) return []

  const chosen: SourceFile[] = []
  let room: number = FIELD_CAPS.sourceUnderTest
  for (const file of reach(first.file, files)) {
    if (chosen.length === limit) break
    const why =
      file === first.file
        ? `holds ${quote(file[kind])} from the test`
        : `imported by ${importer(file, chosen, files)}`
    // The heading and the blank line are part of the field too. See `renderSource`.
    const size = file.path.length + why.length + file.text.length + 60
    if (chosen.length > 0 && size > room) continue
    chosen.push({ path: file.path, text: file.text, found: { traced: false, why } })
    room -= size
  }
  return chosen
}

/** Which chosen file leads to this one. The first in the list, when the direct one was passed over. */
function importer(
  file: Candidate,
  chosen: readonly SourceFile[],
  files: ReadonlyMap<string, Candidate>,
): string {
  const direct = chosen.find(({ path }) => files.get(path)?.imports.includes(file.path) === true)
  return direct?.path ?? `a file that ${chosen[0]?.path ?? ''} imports`
}
