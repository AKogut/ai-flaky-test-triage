import { existsSync, readFileSync } from 'node:fs'
import { checkoutAt, confined } from '@sentra/agents'
import type { ReadAttachment } from '@sentra/contracts'

/** Where Playwright puts what it saves about a failure, beside its report. */
const RESULTS = 'test-results/'
const ERROR_CONTEXT = '/error-context.md'

/**
 * The pages Playwright saved beside a report, for `normalisePlaywrightReport`.
 *
 * The report names each file by its absolute path on the machine that ran the
 * suite, which is often not this one, so the path is read from `test-results/` on
 * and looked up in `dir`.
 *
 * That path is text a pull request's own code can write, and what it leads to ends
 * up in a prompt and in an artifact anybody can download. So one kind of file is
 * opened, under that one directory, and never through a symbolic link.
 */
export function pagesIn(
  dir: string,
  files = {
    exists: (path: string) => existsSync(path),
    read: (path: string) => readFileSync(path, 'utf8'),
  },
): ReadAttachment {
  const beside = confined(checkoutAt(dir, files))
  return (reported) => {
    const path = reported.replaceAll('\\', '/')
    const from = `/${path}`.lastIndexOf(`/${RESULTS}`)
    if (from === -1 || !path.endsWith(ERROR_CONTEXT)) return null
    const file = path.slice(from)
    return beside.exists(file) ? beside.read(file) : null
  }
}
