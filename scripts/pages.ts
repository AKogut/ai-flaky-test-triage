import { existsSync, readFileSync } from 'node:fs'
import { checkoutAt, confined } from '@sentra/agents'
import type { ReadAttachment, ReadTrace } from '@sentra/contracts'
import { filesInZip } from './zip.js'

/** Where Playwright puts what it saves about a failure, beside its report. */
const RESULTS = 'test-results/'
const ERROR_CONTEXT = 'error-context.md'
const TRACE = 'trace.zip'

interface Files {
  exists: (path: string) => boolean
  read: (path: string) => string
}

/**
 * Opens one kind of file that Playwright saved beside a report.
 *
 * The report names each file by its absolute path on the machine that ran the
 * suite, which is often not this one, so the path is read from `test-results/` on
 * and looked up in `dir`.
 *
 * That path is text a pull request's own code can write, and what it leads to ends
 * up in a prompt and in an artifact anybody can download. So only files called
 * `name` are opened, under that one directory, and never through a symbolic link.
 */
function besideReport(dir: string, name: string, files: Files): ReadAttachment {
  const beside = confined(checkoutAt(dir, files))
  return (reported) => {
    const path = reported.replaceAll('\\', '/')
    const from = `/${path}`.lastIndexOf(`/${RESULTS}`)
    if (from === -1 || !path.endsWith(`/${name}`)) return null
    const file = path.slice(from)
    return beside.exists(file) ? beside.read(file) : null
  }
}

/** The pages Playwright saved beside a report, for `normalisePlaywrightReport`. */
export const pagesIn = (
  dir: string,
  files: Files = { exists: existsSync, read: (path) => readFileSync(path, 'utf8') },
): ReadAttachment => besideReport(dir, ERROR_CONTEXT, files)

/** What is read of a trace, unpacked. The most in this repository's suite is under 2 MB. */
const UNPACKED = 64 * 1024 * 1024
const CONTEXT = /^\d+-trace\.trace$/

/**
 * The traces, the same way. One that cannot be unpacked is one that is not there:
 * the analysis must not stop on a file that only adds to it.
 */
export function tracesIn(dir: string): ReadTrace {
  // One character for each byte, so the reader above serves an archive too.
  const bytes = (path: string): string => readFileSync(path, 'latin1')
  const open = besideReport(dir, TRACE, { exists: existsSync, read: bytes })
  return (reported) => {
    try {
      const archive = open(reported)
      if (archive === null) return null
      const files = filesInZip(
        Buffer.from(archive, 'latin1'),
        (name) => name === 'test.trace' || CONTEXT.test(name),
        UNPACKED,
      )
      const test = files.get('test.trace')
      if (test === undefined) return null
      files.delete('test.trace')
      return { test, contexts: [...files.values()] }
    } catch {
      return null
    }
  }
}
