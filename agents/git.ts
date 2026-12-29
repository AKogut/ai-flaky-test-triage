import { resolve } from 'node:path'
import { simpleGit, type SimpleGit } from 'simple-git'

/**
 * The only module in the repository allowed to import `simple-git`.
 *
 * `docs/limitations-and-guardrails.md` promises that agents never push, tag, or
 * commit. A promise kept by discipline is not a guardrail — it is a habit, and
 * habits fail in six months, in a hurry, to somebody who was not there when the
 * promise was made.
 *
 * So the guarantee is made structural: agents are handed an object that has no
 * write methods on it. Not a client with the dangerous parts documented as
 * off-limits, and not a wrapper holding a public field somebody could reach
 * through — one closure over a private client, and nothing else in scope. The
 * capability is absent rather than forbidden, and #69 asserts that the lint rule
 * enforcing this file's monopoly is itself working.
 *
 * And it is one read, `diff`, because that is the one the pipeline makes. There is
 * no branch, no checkout, no fetch. A caller that wants another has to change
 * this file, in a diff a reviewer will see.
 */

/**
 * Ceiling on any single read, in characters.
 *
 * Not the cap that shapes a prompt — `agents/sanitise.ts` does that, at 12,000
 * characters for diff hunks, and it is the one a reader of the report feels.
 * This is a ceiling on what enters the process at all. A merge that touches ten
 * thousand files produces a diff measured in hundreds of megabytes, and reading
 * it into a string to throw 99.99% of it away downstream is how a triage job
 * that takes eleven seconds starts getting OOM-killed on the one run where
 * something interesting happened.
 *
 * Generous on purpose: it must never be the cap that decides what the model
 * sees, or there would be two answers to "why was this diff cut short".
 */
export const GIT_OUTPUT_CAP = 1_000_000

/** Marked rather than silent: a diff that stops mid-hunk must not read as a diff that ended. */
export const GIT_TRUNCATED = '\n[... truncated: git output exceeded the read ceiling]'

interface DiffOptions {
  /** Defaults to the commit under test against its first parent. */
  range?: string
  /**
   * The changed paths instead of the patch text, each ended by a NUL, so a path
   * with a space or a newline in it stays one path. A rename gives both names.
   */
  namesOnly?: boolean
  /** Files to leave out, as git globs from the root of the repository. */
  leaveOut?: readonly string[]
}

/**
 * One read. No writes, and no way to reach one.
 *
 * Deliberately not extending `SimpleGit`, and deliberately not holding it on a
 * field. The client exists only in the closure `openRepository` creates, so
 * there is no property to reach through, no cast that recovers it, and no
 * autocomplete that suggests `.push`.
 */
export interface GitReader {
  /** Patch text for a range, capped and marked. */
  diff(options?: DiffOptions): Promise<string>
}

/**
 * A read that failed because the checkout does not have the history it needs.
 *
 * The distinction matters more than it looks. On a shallow clone — which is what
 * `actions/checkout` gives you by default — `git diff HEAD~1` does not return an
 * empty diff, it fails, and the failure text is about a bad object rather than
 * about depth. Reported as an ordinary git error it sends whoever is on the
 * pipeline looking for a corrupt repository; reported as this, it names the one
 * line of YAML that fixes it.
 */
export class ShallowCheckoutError extends Error {
  constructor(
    readonly command: string,
    readonly failure: Error,
  ) {
    super(
      [
        `${command} failed on a shallow checkout: ${failure.message.trim()}`,
        '',
        'The history this needs was not fetched. In GitHub Actions:',
        '',
        '    - uses: actions/checkout@v7',
        '      with:',
        '        fetch-depth: 0',
        '',
        'Reporting this as a git error instead would send whoever is on the pipeline',
        'looking for a corrupt repository.',
      ].join('\n'),
    )
    this.name = 'ShallowCheckoutError'
  }
}

/** Applied to every read, so no path returns unbounded text. */
function capped(text: string): string {
  return text.length <= GIT_OUTPUT_CAP ? text : text.slice(0, GIT_OUTPUT_CAP) + GIT_TRUNCATED
}

/**
 * Recognises the shapes git uses for "that object is not here".
 *
 * Matched on the message because git does not distinguish these by exit code —
 * every one of them is 128. The shallow check that follows is what makes the
 * match safe: a bad ref in a full checkout is a caller error and stays one.
 */
const MISSING_OBJECT = /bad object|unknown revision|not a valid object|does not have any commits/i

export interface OpenOptions {
  /** Exposed for tests; production reads the checkout it is running in. */
  cwd?: string
  /**
   * Read `cwd` although it belongs to another user, which git otherwise refuses. For the
   * workspace of a job in a container: the runner made it, and the steps run as root.
   * `actions/checkout` tells git the same, and takes it back when its own step ends.
   */
  ofAnotherUser?: boolean
}

/**
 * Open a repository for reading.
 *
 * The returned object is the whole capability. Nothing else in `agents/` may
 * import `simple-git`, which `eslint.config.js` enforces and `tests/unit/lint-guardrails.test.ts`
 * checks by feeding the config a violation.
 */
export function openRepository(options: OpenOptions = {}): GitReader {
  const cwd = resolve(options.cwd ?? process.cwd())
  const git: SimpleGit = simpleGit({
    baseDir: cwd,
    ...(options.ofAnotherUser === true && {
      config: [`safe.directory=${cwd}`],
      allowConfig: ['safe.directory'],
    }),
  })

  /** Every read goes through here, so the shallow diagnosis cannot be forgotten on one of them. */
  const read = async <T>(command: string, body: () => Promise<T>): Promise<T> => {
    try {
      return await body()
    } catch (error) {
      const failure = error as Error
      if (MISSING_OBJECT.test(failure.message) && (await isShallow(git))) {
        throw new ShallowCheckoutError(command, failure)
      }
      throw failure
    }
  }

  return {
    async diff(diffOptions: DiffOptions = {}): Promise<string> {
      const args = [
        // Whoever runs this may have settings that write a patch nothing here can read.
        ...['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/'],
        ...(diffOptions.namesOnly === true ? ['--name-only', '--no-renames', '-z'] : []),
        diffOptions.range ?? 'HEAD~1..HEAD',
        // Git leaves them out, and not the caller: they would spend the ceiling below first.
        ...(diffOptions.leaveOut === undefined
          ? []
          : ['--', ':/', ...diffOptions.leaveOut.map((glob) => `:(top,exclude,glob)${glob}`)]),
      ]
      return capped(await read(`git diff ${args.join(' ')}`, () => git.diff(args)))
    },
  }
}

/** `true` when the checkout was cloned with `--depth`, so history is missing by design. */
async function isShallow(git: SimpleGit): Promise<boolean> {
  try {
    return (await git.raw(['rev-parse', '--is-shallow-repository'])).trim() === 'true'
  } catch {
    // Older gits do not know the flag. Not knowing is not evidence of shallowness,
    // and guessing "yes" here would mislabel every ordinary bad-ref mistake.
    return false
  }
}
