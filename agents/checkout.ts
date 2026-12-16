import { readdirSync, realpathSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { APPLICATION, isBuildOutput } from './application-source.js'
import type { Checkout } from './assembly.js'

/** How the run opens a file. Injected with the rest of `RunDeps`, so a test can hand in an object. */
interface Files {
  exists: (path: string) => boolean
  read: (path: string) => string
}

/**
 * The checkout on disk, with symbolic links refused.
 *
 * `confined` judges a path by its text, and that is not enough on a disk: a
 * pull request can commit `app/board.ts` as a link to `/proc/self/environ`,
 * which holds the API key of the job reading it, or to `.git/config`, which
 * holds the job's token. The path stays inside, the file does not, and what it
 * says would go into a prompt and from there into a public comment.
 *
 * So a file is opened only when it is where its path says it is. A link that
 * leads to another file of the repository is refused with the rest. Nothing
 * here needs one, and telling the two apart is a rule with an edge to get wrong.
 *
 * A path with nothing behind it on this disk is left to `exists`, which is what
 * answers for it.
 */
export function checkoutAt(root: string, { exists, read }: Files): Checkout {
  const home = resolved(root) ?? root
  const linked = (path: string): boolean => {
    const target = resolved(join(root, path))
    return target !== null && target !== join(home, path)
  }
  return {
    exists: (path) => !linked(path) && exists(join(root, path)),
    read: (path) => {
      if (linked(path)) throw new Error(`${path} is a symbolic link, which is never followed`)
      return read(join(root, path))
    },
    files: () => applicationFiles(root),
  }
}

/** A listing this long is not an application anybody wrote by hand, and the search stops there. */
const LISTED_FILES = 5_000

/**
 * The files under the application's directory, and under no other.
 *
 * What a search may look through, so it starts where the application is instead
 * of at the root. A link is neither a file nor a directory here, so none is
 * followed. Sorted, because a directory is listed in whatever order the disk has.
 */
function applicationFiles(root: string): string[] {
  const found: string[] = []
  const pending = [APPLICATION.replace(/\/$/, '')]
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for (const entry of listed(join(root, dir))) {
      if (entry.name.startsWith('.') || isBuildOutput(entry.name)) continue
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile()) found.push(path)
      if (found.length === LISTED_FILES) return found.sort()
    }
  }
  return found.sort()
}

/** Nothing, for a directory that is not there. Another repository may have no `app/`. */
function listed(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
  } catch {
    return []
  }
}

/** Where a path really leads, or null when it leads nowhere. */
function resolved(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}
