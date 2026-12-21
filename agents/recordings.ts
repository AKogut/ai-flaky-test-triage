/**
 * The files that hold recorded answers of a model, by where they are.
 *
 * A recording holds the whole request too, and a request about a failure quotes a
 * change. In the diff of a commit that records answers, that quoted change reads like
 * the change under test: a live run blamed a hook that only a deleted cassette mentioned
 * (#441). So the patch a classifier reads goes without them, and it is told how many
 * there were.
 *
 * Written as git writes them in a pathspec, where `*` stays inside one directory, so
 * that git and `recordingsIn` read one list.
 */
export const RECORDINGS: readonly string[] = [
  'agents/replay/cassettes/*.json',
  'eval/*/answers/*.json',
  // The same answers in prose, for whoever marks them.
  'eval/*/sheet.md',
]

const PATTERNS = RECORDINGS.map(
  (glob) =>
    new RegExp(
      `^${glob
        .split('*')
        .map((text) => text.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('[^/]*')}$`,
    ),
)

/** Whether a path of the repository is a recorded answer. */
export const isRecording = (path: string): boolean => PATTERNS.some((one) => one.test(path))
