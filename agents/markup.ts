import { redactSecrets } from './redact.js'
import { visible } from './sanitise.js'

/**
 * HTML in which whatever is not markup is text.
 *
 * `renderHtmlReport` puts titles, errors, branch names, diffs and answers of a model into a
 * page, and whoever opens a pull request can write any of them. An escape somebody has to
 * remember is forgotten once. So there is nothing to remember: `markup` escapes every value
 * put into it, and only what `markup` returned goes in as it is.
 */
export class Markup {
  constructor(readonly html: string) {}
}

export type Value = string | number | Markup | readonly Value[] | undefined | false

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '`': '&#96;',
}

/**
 * Without what nobody can see, or a title could read as another one, and without what looks
 * like a credential. `markup` does this to every value. Whoever cuts a text into pieces does it
 * before, because half a key looks like nothing.
 */
export const shown = (text: string): string => redactSecrets(visible(text)).text

/**
 * Safe between two tags and inside a quoted attribute, which are the only two places a value
 * goes. Not in an address, a style or a script: the page has no place for one there.
 */
const escape = (text: string): string => shown(text).replace(/[&<>"'`]/g, (c) => ENTITIES[c] ?? c)

function render(value: Value): string {
  if (value === undefined || value === false) return ''
  if (value instanceof Markup) return value.html
  if (typeof value === 'object') return value.map(render).join('')
  return escape(String(value))
}

export const markup = (parts: TemplateStringsArray, ...values: readonly Value[]): Markup =>
  new Markup(parts.map((part, i) => part + render(values[i])).join(''))
