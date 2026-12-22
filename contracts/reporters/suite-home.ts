/**
 * Where a suite ran, worked out from its report and the checkout that reads it.
 *
 * Both reporters name files as the machine that ran them saw them. Playwright gives
 * a spec relative to `config.rootDir`, which is `testDir` and not the repository, so
 * `tests/cart.spec.ts` arrives as `cart.spec.ts`. Vitest gives an absolute path. And
 * the machine is often not the one that reads the report: a suite in a container has
 * its checkout in `/__w/repo/repo`, and the job after it in `/home/runner/work/repo/repo`.
 *
 * Pure. Whether the checkout has a file is asked of the caller, and the paths asked
 * about are text the run under test wrote, so what may be answered is the caller's to
 * limit.
 */

/** Whether the checkout has a file, by its repository-relative path. */
export type InCheckout = (path: string) => boolean

export interface SuiteHome {
  /** The checkout, on the machine that ran the suite. */
  root: string
  /** The directory the files were named from, relative to that checkout. Empty for the root. */
  directory: string
}

/** Longer than any path a system opens. What is past it was not written by one. */
const LONGEST_PATH = 4096
/** Files tried. One that is there is enough, and a report can name a hundred thousand. */
const FILES_TRIED = 10
/** Files looked for once each, where a mistake would give every test another id. */
const FILES_LOOKED_UP = 1_000

/**
 * By index, not `/\/+$/`. The expression tried every slash in the path as the
 * start of the trailing run and read on to the next non-slash to find out it was
 * not, so a root of 100,000 slashes and a letter took 3.9 seconds. The pipeline
 * passes the checkout, but `scripts/capture.ts` takes the root from the report's
 * `config.rootDir`, which the run under test wrote.
 */
function withoutTrailingSlashes(path: string): string {
  let end = path.length
  while (end > 0 && path[end - 1] === '/') end -= 1
  return path.slice(0, end)
}

/**
 * A file in a directory. A project with a `testDir` of its own beside the suite's names
 * its specs `../e2e/cart.spec.ts`, and a path with `..` in it is no path of a checkout.
 */
export function under(directory: string, file: string): string {
  const path = directory === '' ? file : `${directory}/${file}`
  if (!path.includes('../')) return path
  const kept: string[] = []
  for (const segment of path.split('/')) {
    if (segment === '..' && kept.length > 0 && kept.at(-1) !== '..') kept.pop()
    else kept.push(segment)
  }
  return kept.join('/')
}

/**
 * The home of files that were named from `dir`, or null when nothing says.
 *
 * On the machine that ran the suite `dir` starts with the checkout. On another one, the
 * longest end of `dir` is taken under which one of the files is in this checkout: of
 * `/__w/shop/shop/tests` that is `tests`, and the rest is where that machine had the
 * checkout. The second is tried too when `dir` starts with the checkout and none of the
 * files is there: a job may have checked out into a directory below it.
 */
export function homeOf(
  dir: string,
  files: readonly string[],
  checkout: string,
  inCheckout: InCheckout = () => false,
): SuiteHome | null {
  if (dir.length > LONGEST_PATH) return null
  const at = withoutTrailingSlashes(dir.replaceAll('\\', '/'))
  const here = withoutTrailingSlashes(checkout.replaceAll('\\', '/'))
  const tried = files.slice(0, FILES_TRIED)
  const isHere = (directory: string): boolean =>
    tried.some((file) => inCheckout(under(directory, file)))

  const plain =
    here !== '' && `${at}/`.startsWith(`${here}/`)
      ? { root: here, directory: at.slice(here.length + 1) }
      : null
  if (plain !== null && isHere(plain.directory)) return plain

  const segments = at.split('/')
  for (let from = 1; from <= segments.length; from++) {
    const directory = segments.slice(from).join('/')
    if (isHere(directory)) return { root: segments.slice(0, from).join('/'), directory }
  }
  return plain
}

/**
 * The checkout of the machine that ran the suite, by the first of these files that is in
 * this one. They are named by absolute paths.
 */
export function checkoutOf(
  files: readonly string[],
  checkout: string,
  inCheckout: InCheckout | undefined,
): string {
  // A suite can run a copy in `dist/` as well, so one file that is where it says settles it.
  const plain = `${withoutTrailingSlashes(checkout.replaceAll('\\', '/'))}/`
  const named = files.slice(0, FILES_LOOKED_UP).map((file) => file.replaceAll('\\', '/'))
  if (
    named.some((path) => path.startsWith(plain) && inCheckout?.(path.slice(plain.length)) === true)
  ) {
    return checkout
  }
  for (const path of named.slice(0, FILES_TRIED)) {
    const slash = path.lastIndexOf('/')
    const home = homeOf(path.slice(0, slash), [path.slice(slash + 1)], checkout, inCheckout)
    if (home !== null) return home.root
  }
  return checkout
}

/**
 * Strip the checkout's absolute path out of free text.
 *
 * Playwright relativises `spec.file`; it does not touch the stack, the snippet
 * or the message, which carry `/Users/someone/work/repo/tests/e2e/…` exactly as
 * the machine saw it. Three consequences, and none of them announces itself:
 *
 * - the text goes into a prompt, and later into a **public** pull-request
 *   comment, carrying somebody's home directory with it;
 * - a fixture captured from a real run is then specific to the machine that
 *   captured it, so two people's fixtures differ by their usernames;
 * - and the golden dataset's leakage lint reads every string in a payload,
 *   where an absolute path is a sentence nobody wrote.
 *
 * The last one is how this was found: the repository's own directory name
 * contains a word from the label vocabulary, and the check fired on a path
 * rather than on prose.
 *
 * Only where a path starts. A container has its checkout in `/app` as often as not, and
 * `/app/` is also in the middle of `http://localhost:3000/app/cart` and of
 * `src/app/cart/total.ts`. A stack names an ES module by its URL, so that form goes too.
 * Windows writes the same path with either slash, and what follows gets ours.
 */
export function relativise(text: string, root: string): string {
  const trimmed = withoutTrailingSlashes(root.replaceAll('\\', '/'))
  if (trimmed === '' || trimmed.length > LONGEST_PATH) return text
  const path = trimmed.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
  const checkout = /^[a-z]:/i.test(trimmed)
    ? new RegExp(`(?:file:///)?${path.replaceAll('/', String.raw`[\\/]`)}[\\\\/]([^\\s:()]*)`, 'gi')
    : new RegExp(`(?:file://)?${path}/()`, 'g')
  return text.replace(checkout, (found: string, rest: string, at: number) =>
    found.startsWith('file:') || startsPath(text, at) ? rest.replaceAll('\\', '/') : found,
  )
}

/**
 * Whether a path can start here. What may stand before one is listed, because what may not
 * has no end: `@/app/cart` is an alias, and the `/app/` of `${baseURL}/app/cart` a part of a URL.
 */
function startsPath(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - LONGEST_COLOUR), at)
  return before === '' || /[\s'"`([<=,;:]$/.test(before) || COLOUR.test(before)
}
// eslint-disable-next-line no-control-regex -- the escape that colours a terminal starts with one.
const COLOUR = /\u001B\[[\d;]*m$/
/** One of 16 million colours, `ESC[38;2;255;255;255m`. */
const LONGEST_COLOUR = 24

/**
 * The same for every checkout a report can name: the one of the machine that ran the
 * suite, and the one that reads it. The longer first, since one can be inside the other.
 */
export function relativiser(roots: readonly string[]): (text: string) => string {
  const ordered = [...new Set(roots)].sort((a, b) => b.length - a.length)
  return (text) => ordered.reduce(relativise, text)
}
