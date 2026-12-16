/**
 * The paths a unified diff names, read the way git writes them.
 *
 * One reader, because both classifiers rest a signal on these paths. Each had a
 * pattern of its own that stopped at the first space, so a change to
 * `app/task list.ts` counted as no change at all, and nothing said so.
 */

export interface DiffHeader {
  from: string
  to: string
}

/** A side git put in quotes: the path holds a quote, a backslash, a control character or a letter outside ASCII. */
const QUOTED = /^"((?:[^"\\]|\\.)*)"/

const ESCAPES: Record<string, string> = {
  a: '\x07',
  b: '\b',
  t: '\t',
  n: '\n',
  v: '\v',
  f: '\f',
  r: '\r',
}

/** `caf\303\251.ts` → `café.ts`. The octal is UTF-8, one byte at a time, so it is decoded as bytes. */
function unquote(body: string): string {
  const bytes: Buffer[] = []
  for (const [, octal, letter, plain] of body.matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/gs)) {
    if (octal !== undefined) bytes.push(Buffer.from([parseInt(octal, 8) & 0xff]))
    else bytes.push(Buffer.from(letter === undefined ? (plain ?? '') : (ESCAPES[letter] ?? letter)))
  }
  return Buffer.concat(bytes).toString('utf8')
}

/**
 * The two sides of `a/<path> b/<path>`.
 *
 * Git does not quote a space, so an unquoted pair has no separator of its own.
 * Without a rename both sides are the same path, which fixes the middle of the
 * line. With one, the second side starts at the first ` b/`: wrong only for a
 * file renamed out of a directory whose name ends in ` b`.
 */
function sides(pair: string): [string, string] | null {
  const quoted = QUOTED.exec(pair)
  if (quoted) {
    const rest = pair.slice(quoted[0].length + 1)
    const second = QUOTED.exec(rest)
    return [unquote(quoted[1] ?? ''), second ? unquote(second[1] ?? '') : rest]
  }
  const middle = (pair.length - 1) / 2
  if (pair[middle] === ' ' && pair.slice(1, middle) === pair.slice(middle + 2))
    return [pair.slice(0, middle), pair.slice(middle + 1)]

  const split = Math.max(pair.indexOf(' b/'), pair.indexOf(' "b/'))
  if (split === -1) return null
  const rest = pair.slice(split + 1)
  const second = QUOTED.exec(rest)
  return [pair.slice(0, split), second ? unquote(second[1] ?? '') : rest]
}

/** Every `diff --git` header, in order. A line that does not parse as one is skipped. */
export function diffHeaders(diff: string): DiffHeader[] {
  return [...diff.matchAll(/^diff --git (.+)$/gm)].flatMap((match) => {
    const pair = sides(match[1] ?? '')
    if (!pair || !pair[0].startsWith('a/') || !pair[1].startsWith('b/')) return []
    const [from, to] = [pair[0].slice(2), pair[1].slice(2)]
    return from === '' || to === '' ? [] : [{ from, to }]
  })
}
