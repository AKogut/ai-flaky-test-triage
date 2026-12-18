import { z } from 'zod'

/**
 * What a test did, step by step, and the element each step acted on, out of the
 * trace Playwright keeps for a failed test.
 *
 * A locator says which element the author meant. The trace says which one it
 * matched, and the difference can be the whole cause: `{ name: 'Complete' }` also
 * matches a "Completed" filter above the list. Nothing else a run leaves behind
 * says so.
 *
 * Playwright documents neither file. A real trace, named by the pinned version, is
 * a fixture, so an upgrade has to look at it. A trace this module does not
 * understand gives no steps, and never an error: the report is complete without.
 */

/** The text files of a trace. */
export interface Trace {
  /** `test.trace`: every step of the test, in order. */
  test: string
  /** `0-trace.trace` and on, one for each browser context: what the browser did for a step. */
  contexts: readonly string[]
}

const BeforeSchema = z.looseObject({
  type: z.literal('before'),
  callId: z.string(),
  parentId: z.string().optional(),
  method: z.string(),
  title: z.string().optional(),
  subtitle: z.string().optional(),
})
const AfterSchema = z.looseObject({
  type: z.literal('after'),
  callId: z.string(),
  error: z.unknown().optional(),
})
const LogSchema = z.looseObject({
  type: z.literal('log'),
  callId: z.string(),
  message: z.string(),
})
const SnapshotSchema = z.looseObject({
  type: z.literal('frame-snapshot'),
  snapshot: z.looseObject({ callId: z.string(), frameId: z.string(), html: z.unknown() }),
})

type Step = z.infer<typeof BeforeSchema>

/** What the browser's side of the trace says about one step. */
interface Found {
  /** As Playwright prints it: the tag, its attributes and the start of its text. */
  elements: string[]
  /** The part of the page that holds it, such as the row of a list. */
  within?: string
}

/**
 * Characters of all the steps. A longer test loses whole steps from its middle: the
 * first say how the page was opened, and the last lead to the failure.
 */
const STEPS = { first: 1_000, last: 3_500 } as const
/** Characters of a locator, and of the text of what holds an element. */
const LINE = 300
const WITHIN = 120

export function stepsFrom(trace: Trace): string | undefined {
  try {
    const { steps, failed } = testSteps(trace.test)
    if (steps.length === 0) return undefined
    const found = new Map(trace.contexts.flatMap((context) => [...foundIn(context)]))
    const lines = steps.map((step, i) => {
      const what = [withoutTyped(step.title ?? step.method), step.subtitle].filter(Boolean)
      const line = `${String(i + 1)}. ${cut(flat(what.join(' ')), LINE)}`
      const { elements = [], within } = found.get(step.callId) ?? {}
      return [
        failed.has(step.callId) ? `${line} (failed)` : line,
        ...elements.map((element) => `   matched ${cut(flat(withoutPassword(element)), LINE)}`),
        ...(within === undefined ? [] : [`   in ${within}`]),
      ].join('\n')
    })
    return middleLeftOut(lines).join('\n')
  } catch {
    return undefined
  }
}

const middleLeftOut = (lines: readonly string[]): readonly string[] => {
  if (lines.join('\n').length <= STEPS.first + STEPS.last) return lines
  const first = lines.slice(0, fitting(lines, STEPS.first))
  const last = lines.slice(lines.length - fitting(lines.toReversed(), STEPS.last))
  const out = lines.length - first.length - last.length
  return [...first, `[${String(out)} steps left out]`, ...last]
}

/** How many of the lines, from the first on, are within the limit. */
function fitting(lines: readonly string[], limit: number): number {
  let length = 0
  const over = lines.findIndex((line) => (length += line.length + 1) > limit)
  return over === -1 ? lines.length : over
}

const events = (file: string): unknown[] =>
  file
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as unknown)

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
const cut = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`

/** Typed text can be private, and the source of the test says it where it is not. */
const withoutTyped = (title: string): string => title.replace(/^(Fill|Type) ".*"$/s, '$1')

/** The attributes of a password field hold what is in it. */
const withoutPassword = (element: string): string =>
  /^<input\b.* type="password"/is.test(element) ? '<input type="password"/>' : element

// ---------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------

/** The hooks that run once the test is over. */
const AFTERWARDS: ReadonlySet<string> = new Set(['After Hooks', 'Worker Cleanup'])

/**
 * The actions and the assertions of the test and of its `beforeEach`.
 *
 * Not what a fixture does, which starts a browser for every test alike, and not
 * what happens after the test has failed.
 */
function testSteps(file: string): { steps: Step[]; failed: ReadonlySet<string> } {
  const byId = new Map<string, Step>()
  const failed = new Set<string>()
  for (const event of events(file)) {
    const before = BeforeSchema.safeParse(event)
    if (before.success) byId.set(before.data.callId, before.data)
    const after = AfterSchema.safeParse(event)
    if (after.success && after.data.error !== undefined) failed.add(after.data.callId)
  }

  const isOurs = (step: Step): boolean => {
    const seen = new Set<string>()
    for (let id = step.parentId; id !== undefined && !seen.has(id); id = byId.get(id)?.parentId) {
      seen.add(id)
      const parent = byId.get(id)
      if (parent?.method === 'fixture' || AFTERWARDS.has(parent?.title ?? '')) return false
    }
    return true
  }
  return {
    steps: [...byId.values()].filter(
      (step) => (step.method === 'pw:api' || step.method === 'expect') && isOurs(step),
    ),
    failed,
  }
}

// ---------------------------------------------------------------------------
// The elements
// ---------------------------------------------------------------------------

/** One line of the log of a step. The count an assertion prints, `1 element`, is not an element. */
const RESOLVED = /^\s*locator resolved to (<.*)$/s
/** Where a step acts on two elements, as a drag does, or on one that was replaced while it waited. */
const ELEMENTS = 2

function foundIn(file: string): Map<string, Found> {
  const found = new Map<string, Found>()
  const of = (callId: string): Found => {
    const one = found.get(callId) ?? { elements: [] }
    found.set(callId, one)
    return one
  }
  const pages = new Pages()
  for (const event of events(file)) {
    const log = LogSchema.safeParse(event)
    if (log.success) {
      const element = RESOLVED.exec(log.data.message)?.[1]
      if (element === undefined) continue
      const step = of(log.data.callId)
      step.elements = [...step.elements.filter((one) => one !== element), element].slice(-ELEMENTS)
    }
    const taken = SnapshotSchema.safeParse(event)
    if (taken.success) {
      const { callId, frameId, html } = taken.data.snapshot
      const within = pages.add(frameId, html)
      if (within !== undefined) of(callId).within ??= within
    }
  }
  return found
}

/**
 * A page as the trace keeps it: text, `[tag, attributes, ...children]`, or
 * `[[back, index]]`, which is a node of an earlier snapshot of the same frame.
 */
type PageNode = string | [string, Record<string, string>, ...unknown[]]

const isElement = (node: unknown): node is [string, Record<string, string>, ...unknown[]] =>
  Array.isArray(node) && typeof node[0] === 'string'

const childrenOf = (node: PageNode): unknown[] => (typeof node === 'string' ? [] : node.slice(2))

/** Marks the element a step acts on. */
const TARGET = '__playwright_target__'

/** The tags that hold one thing of several, or one group of controls, and the role each has. */
const HOLDERS: Readonly<Partial<Record<string, string>>> = {
  LI: 'listitem',
  TR: 'row',
  DIALOG: 'dialog',
  FORM: 'form',
  FIELDSET: 'group',
  ARTICLE: 'article',
  NAV: 'navigation',
}
const HOLDING_ROLES: ReadonlySet<string> = new Set([
  'listitem',
  'row',
  'dialog',
  'form',
  'group',
  'article',
  'navigation',
  'region',
  'toolbar',
  'menu',
  'radiogroup',
  'tabpanel',
  'alert',
])
/** One of several alike, so which one it is says more than the form inside it. */
const REPEATED: ReadonlySet<string> = new Set(['listitem', 'row'])
/** Controls say what can be done with a row, and not which row it is. */
const CONTROLS: ReadonlySet<string> = new Set(['BUTTON', 'SELECT', 'SCRIPT', 'STYLE'])

/**
 * Nodes that may be read for the text of holders, over a whole context.
 *
 * A snapshot can refer to one node many times, and that node to another, so a
 * trace of a few lines can stand for a page with no end. The run under test
 * wrote it.
 */
const READS = 500_000

class Pages {
  /** Every node of every snapshot of a frame, in the order Playwright counts them. */
  private readonly frames = new Map<string, PageNode[][]>()
  private reads = 0

  /** Takes one snapshot in, and says what holds the element the step acted on. */
  add(frameId: string, html: unknown): string | undefined {
    const snapshots = this.frames.get(frameId) ?? []
    this.frames.set(frameId, snapshots)
    const nodes: PageNode[] = []
    const above: PageNode[] = []
    let holders: PageNode[] | undefined
    const visit = (node: unknown): void => {
      if (typeof node === 'string') nodes.push(node)
      if (!isElement(node)) return
      if (TARGET in (node[1] ?? {})) holders ??= [...above]
      above.push(node)
      for (const child of childrenOf(node)) visit(child)
      above.pop()
      nodes.push(node)
    }
    visit(html)
    snapshots.push(nodes)
    return holders === undefined ? undefined : this.describe(holders, snapshots)
  }

  private describe(above: readonly PageNode[], snapshots: PageNode[][]): string | undefined {
    const holders = above.flatMap((node) => {
      const role = roleOf(node)
      return role === undefined ? [] : [{ node, role }]
    })
    const holder = holders.findLast(({ role }) => REPEATED.has(role)) ?? holders.at(-1)
    if (holder === undefined) return undefined
    const { node, role } = holder
    const label = typeof node === 'string' ? undefined : node[1]['aria-label']
    const words: string[] = []
    if (label === undefined) this.read(node, snapshots.length - 1, snapshots, words)
    const text = flat(label ?? words.join(' '))
    return text === '' ? role : `${role} ${JSON.stringify(cut(text, WITHIN))}`
  }

  private read(node: unknown, at: number, snapshots: PageNode[][], words: string[]): void {
    this.reads += 1
    if (this.reads > READS || words.join(' ').length > WITHIN) return
    if (typeof node === 'string') {
      if (node.trim() !== '') words.push(node.trim())
    } else if (isElement(node)) {
      if (CONTROLS.has(node[0])) return
      for (const child of childrenOf(node)) this.read(child, at, snapshots, words)
    } else {
      const reference: unknown = Array.isArray(node) ? node[0] : undefined
      if (!Array.isArray(reference)) return
      const [back, index] = reference as unknown[]
      if (typeof back !== 'number' || typeof index !== 'number') return
      // Only ever back: a reference to its own snapshot could lead to itself.
      const earlier = back > 0 ? snapshots[at - back]?.[index] : undefined
      if (earlier !== undefined) this.read(earlier, at - back, snapshots, words)
    }
  }
}

function roleOf(node: PageNode): string | undefined {
  if (typeof node === 'string') return undefined
  const role = node[1].role ?? HOLDERS[node[0].toUpperCase()]
  return role !== undefined && HOLDING_ROLES.has(role) ? role : undefined
}
