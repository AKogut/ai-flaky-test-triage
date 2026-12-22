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

export const under = (directory: string, file: string): string =>
  directory === '' ? file : `${directory}/${file}`

/**
 * The home of files that were named from `dir`, or null when nothing says.
 *
 * On the machine that ran the suite `dir` starts with the checkout, and that settles
 * it. On another one, the longest end of `dir` is taken under which one of the files
 * is in this checkout: of `/__w/shop/shop/tests` that is `tests`, and the rest is
 * where that machine had the checkout.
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
  if (here !== '' && at === here) return { root: here, directory: '' }
  if (here !== '' && at.startsWith(`${here}/`)) {
    return { root: here, directory: at.slice(here.length + 1) }
  }

  const segments = at.split('/')
  const tried = files.slice(0, FILES_TRIED)
  for (let from = 1; from <= segments.length; from++) {
    const directory = segments.slice(from).join('/')
    if (tried.some((file) => inCheckout(under(directory, file)))) {
      return { root: segments.slice(0, from).join('/'), directory }
    }
  }
  return null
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
 */
export function relativise(text: string, root: string): string {
  const trimmed = withoutTrailingSlashes(root)
  if (trimmed === '') return text
  // A stack names an ES module by its URL, so that form goes first.
  return text.replaceAll(`file://${trimmed}/`, '').replaceAll(`${trimmed}/`, '')
}

/**
 * The same for every checkout a report can name: the one of the machine that ran the
 * suite, and the one that reads it. The longer first, since one can be inside the other.
 */
export function relativiser(roots: readonly string[]): (text: string) => string {
  const ordered = [...new Set(roots)].sort((a, b) => b.length - a.length)
  return (text) => ordered.reduce(relativise, text)
}
