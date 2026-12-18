import { readFileSync, statSync } from 'node:fs'
import { checkoutAt, confined } from '@sentra/agents'
import type { ReadAttachment, ReadTrace } from '@sentra/contracts'
import { type Budget, filesInZip, spend } from './zip.js'

/** Where Playwright puts what it saves about a failure, beside its report. */
const RESULTS = 'test-results/'
const ERROR_CONTEXT = 'error-context.md'
const TRACE = 'trace.zip'

const MB = 1024 * 1024
/** Bytes of one file that is opened. Whatever is larger is not what it says it is. */
const LARGEST = { [ERROR_CONTEXT]: 8 * MB, [TRACE]: 128 * MB } as const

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
 *
 * One that cannot be read is one that is not there: the analysis must not stop on a
 * file that only adds to it.
 */
function besideReport(
  dir: string,
  name: keyof typeof LARGEST,
  encoding: 'utf8' | 'latin1',
): ReadAttachment {
  const isFile = (path: string): boolean => {
    // Not a directory, and not a pipe, which would be waited on for ever.
    const found = statSync(path, { throwIfNoEntry: false })
    return found?.isFile() === true && found.size <= LARGEST[name]
  }
  const read = (path: string): string => readFileSync(path, encoding)
  const beside = confined(checkoutAt(dir, { exists: isFile, read }))
  return (reported) => {
    const path = reported.replaceAll('\\', '/')
    const from = `/${path}`.lastIndexOf(`/${RESULTS}`)
    if (from === -1 || !path.endsWith(`/${name}`)) return null
    const file = path.slice(from)
    try {
      return beside.exists(file) ? beside.read(file) : null
    } catch {
      return null
    }
  }
}

/** The pages Playwright saved beside a report, for `normalisePlaywrightReport`. */
export const pagesIn = (dir: string): ReadAttachment => besideReport(dir, ERROR_CONTEXT, 'utf8')

/**
 * Bytes that are read of one trace, and of all the traces of a report: a thousand
 * failures can name the same one. The most in this repository's suite is 2 MB, and a
 * suite with more than this loses the steps of its last failures and nothing else.
 */
const READ = { trace: 48 * MB, report: 512 * MB } as const
const CONTEXT = /^\d+-trace\.trace$/

/** The traces, the same way, for one report. */
export function tracesIn(dir: string): ReadTrace {
  // One character for each byte, so the reader above serves an archive too.
  const open = besideReport(dir, TRACE, 'latin1')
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
