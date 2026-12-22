import { readFileSync, statSync, type Stats } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { checkoutAt, confined } from '@sentra/agents'
import type { InCheckout, ReadAttachment, ReadTrace } from '@sentra/contracts'
import { type Budget, filesInZip, spend } from './zip.js'

const ERROR_CONTEXT = 'error-context.md'
const TRACE = 'trace.zip'

/** Not a directory, and not a pipe, which would be waited on for ever. */
const fileAt = (path: string): Stats | undefined => {
  const found = statSync(path, { throwIfNoEntry: false })
  return found?.isFile() === true ? found : undefined
}

/**
 * Whether the checkout has a file, for the paths a report names.
 *
 * Those are text the run under test wrote, so nothing outside the checkout is answered
 * for, and no symbolic link is followed out of it.
 */
export function filesUnder(root: string): InCheckout {
  const read = (path: string): string => readFileSync(path, 'utf8')
  const checkout = confined(
    checkoutAt(root, { exists: (path) => fileAt(path) !== undefined, read }),
  )
  return (path) => {
    try {
      return checkout.exists(path)
    } catch {
      // A name no system takes, such as one that is too long.
      return false
    }
  }
}

const MB = 1024 * 1024
/** Bytes of one file that is opened. Whatever is larger is not what it says it is. */
const LARGEST = { [ERROR_CONTEXT]: 8 * MB, [TRACE]: 128 * MB } as const

/** More directories than a path of a test's output has, so that a made-up one costs nothing. */
const DEEPEST = 24

/** The directory of a report, and those above it up to the root. Only the first, outside the root. */
function upTo(root: string, dir: string): string[] {
  const inside = relative(resolve(root), resolve(dir))
  if (inside === '') return [dir]
  if (inside.startsWith('..') || isAbsolute(inside)) return [dir]
  return [dir, ...inside.split(sep).map((_, up) => resolve(dir, '../'.repeat(up + 1)))]
}

/**
 * Opens one kind of file that Playwright saved for a report.
 *
 * The report names each file by its absolute path on the machine that ran the suite, which is
 * often not this one. How much of that path is still there depends on how the files got here:
 * beside the report, around it when the report was written into the same directory, or without
 * the first directories when an artifact was made of one. So the end of the path is looked for,
 * the longest first, next to the report and then in each directory above it, up to `root` (#459).
 *
 * That path is text a pull request's own code can write, and what it leads to ends up in a prompt
 * and in an artifact anybody can download. So only files called `name` are opened, in a directory
 * that is not hidden, never above `root` and never through a symbolic link.
 *
 * One that cannot be read is one that is not there: the analysis must not stop on a file that
 * only adds to it.
 */
function savedFor(
  dir: string,
  root: string,
  name: keyof typeof LARGEST,
  encoding: 'utf8' | 'latin1',
): ReadAttachment {
  const isFile = (path: string): boolean => (fileAt(path)?.size ?? Infinity) <= LARGEST[name]
  const read = (path: string): string => readFileSync(path, encoding)
  const places = upTo(root, dir).map((place) => ({
    has: (file: string): boolean => isFile(join(place, file)),
    files: confined(checkoutAt(place, { exists: isFile, read })),
  }))
  return (reported) => {
    const path = reported.replaceAll('\\', '/').split('/')
    if (path.at(-1) !== name || path.includes('..')) return null
    const end = path.filter((part) => part !== '').slice(-DEEPEST)
    // At least the directory of the test: its files are called the same for every test.
    const ends = end
      .map((_, from) => end.slice(from))
      .filter((parts) => parts.length > 1 && !parts.some((part) => part.startsWith('.')))
      .map((parts) => parts.join('/'))
    for (const { has, files } of places) {
      for (const file of ends) {
        try {
          if (has(file) && files.exists(file)) return files.read(file)
        } catch {
          // Not readable, or a name no system takes. Another place may have it.
        }
      }
    }
    return null
  }
}

/** The pages Playwright saved for the report in `dir`, for `normalisePlaywrightReport`. */
export const pagesIn = (dir: string, root = dir): ReadAttachment =>
  savedFor(dir, root, ERROR_CONTEXT, 'utf8')

/**
 * Bytes that are read of one trace, and of all the traces of a report: a thousand
 * failures can name the same one. The most in this repository's suite is 2 MB, and a
 * suite with more than this loses the steps of its last failures and nothing else.
 */
const READ = { trace: 48 * MB, report: 512 * MB } as const
const CONTEXT = /^\d+-trace\.trace$/

/** The traces, the same way, for one report. */
export function tracesIn(dir: string, root = dir): ReadTrace {
  // One character for each byte, so the reader above serves an archive too.
  const open = savedFor(dir, root, TRACE, 'latin1')
  const report: Budget = { bytes: READ.report }
  return (reported) => {
    const archive = report.bytes === 0 ? null : open(reported)
    if (archive === null) return null
    const trace: Budget = { bytes: Math.min(READ.trace, report.bytes) }
    const before = trace.bytes
    try {
      spend(report, archive.length)
      const files = filesInZip(
        Buffer.from(archive, 'latin1'),
        (name) => name === 'test.trace' || CONTEXT.test(name),
        trace,
      )
      const test = files.get('test.trace')
      if (test === undefined) return null
      files.delete('test.trace')
      return { test, contexts: [...files.values()] }
    } catch {
      return null
    } finally {
      report.bytes = Math.max(0, report.bytes - (before - trace.bytes))
    }
  }
}
