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
  params: z.record(z.string(), z.unknown()).optional(),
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
  snapshot: z.looseObject({
    callId: z.string(),
    phase: z.string(),
    frameId: z.string(),
    html: z.unknown(),
  }),
})
const EventSchema = z.discriminatedUnion('type', [
  BeforeSchema,
  AfterSchema,
  LogSchema,
  SnapshotSchema,
])
const READ: ReadonlySet<unknown> = new Set(['before', 'after', 'log', 'frame-snapshot'])

type Step = z.infer<typeof BeforeSchema>

/** What the browser's side of the trace says about one step. */
interface Found {
  /** As Playwright prints it: the tag, its attributes and the start of its text. */
  elements: string[]
  /** The part of the page that holds it, such as the row of a list. */
  within?: string | undefined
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
    const left = { reads: READS }
    const found = new Map(trace.contexts.flatMap((context) => [...foundIn(context, left)]))
    const lines = steps.map((step, i) => {
      const line = `${String(i + 1)}. ${cut(flat(named(step)), LINE)}`
      const { elements = [], within } = found.get(step.callId) ?? {}
      return [
        failed.has(step.callId) ? `${line} (failed)` : line,
        ...elements.map((element) => `   matched ${cut(flat(element), LINE)}`),
        ...(within === undefined ? [] : [`   in ${within}`]),
      ].join('\n')
    })
    return whole(middleLeftOut(lines).join('\n'))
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

/** The events this module reads, one at a time: a file can hold millions of others. */
function* events(file: string): Generator<z.infer<typeof EventSchema>> {
  for (let from = 0; from < file.length;) {
    const newline = file.indexOf('\n', from)
    const end = newline === -1 ? file.length : newline
    const line = file.slice(from, end)
    from = end + 1
    if (line === '') continue
    const raw = JSON.parse(line) as { type?: unknown } | null
    if (!READ.has(raw?.type)) continue
    const event = EventSchema.safeParse(raw)
    if (event.success) yield event.data
  }
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()
const cut = (text: string, limit: number): string =>
  text.length <= limit ? text : `${text.slice(0, limit - 1)}…`
/** Without half of an emoji, which a cut here or in Playwright can leave and no request can carry. */
const whole = (text: string): string => text.replace(/\p{Surrogate}/gu, '')

// ---------------------------------------------------------------------------
// What is left out
// ---------------------------------------------------------------------------

const named = ({ title, method, subtitle = '' }: Step): string => {
  const what = withoutTyped(title ?? method)
  return `${what} ${OPENS.test(what) ? withoutQuery(subtitle) : subtitle}`
}

/** The steps whose subtitle is an address: a page that is opened, and a request by its method. */
const OPENS = /^(?:Navigate|[A-Z]+)$/
/** A reset link has its token here. The names say enough of the rest. */
const withoutQuery = (address: string): string => address.replace(/([?&#][^=&#]*=)[^&#]+/g, '$1…')

/** Typed text can be private, and the source of the test says it where it is not. */
const withoutTyped = (title: string): string =>
  title.replace(/^(Fill|Type|Insert) ".*$/s, '$1').replace(/^(Press|Key down|Key up) "."$/su, '$1')

/**
 * Typed text again, where the page has put it into the element. That there is some is
 * kept: a field that was emptied can be the failure. Playwright cuts long attributes,
 * so a value need not have an end.
 */
const withoutValue = (element: string): string =>
  element
    .replace(/ value="(?!"[ />]).*?(?:"(?= [\w:.@-]+="|\/?>)|$)/s, ' value="…"')
    .replace(/^(<textarea\b[^>]*>|<[^>]* contenteditable\b[^>]*>).+(?=<\/)/is, '$1…')

// ---------------------------------------------------------------------------
// The steps
// ---------------------------------------------------------------------------

/** The hooks that run once the test is over. */
const AFTERWARDS: ReadonlySet<string> = new Set(['After Hooks', 'Worker Cleanup'])

/**
 * The actions and the assertions of the test and of its `beforeEach`.
 *
 * Not what a fixture does, which starts a browser for every test alike, not what
 * happens after the test has failed, and not the single attempts of an assertion
 * that polls a value: there can be a hundred of them, and they all say the same.
 */
function testSteps(file: string): { steps: Step[]; failed: ReadonlySet<string> } {
  const steps: Step[] = []
  const failed = new Set<string>()
  /** Every step so far, and whether what is inside it is the test's own. */
  const known = new Map<string, { step: Step; ours: boolean }>()
  for (const event of events(file)) {
    if (event.type === 'after' && event.error !== undefined) failed.add(event.callId)
    if (event.type !== 'before') continue
    // A step is written after the one it is in, so one look up is enough.
    const parent = known.get(event.parentId ?? '')
    const inside = parent?.ours ?? true
    const ours = inside && event.method !== 'fixture' && !AFTERWARDS.has(event.title ?? '')
    known.set(event.callId, { step: event, ours })
    if (ours && isStep(event) && !isAttempt(event, parent?.step)) steps.push(event)
  }
  return { steps, failed }
}

const isStep = ({ method }: Step): boolean => method === 'pw:api' || method === 'expect'

/** One with a locator is an assertion of its own, as in a block that is retried until it passes. */
const isAttempt = (step: Step, parent: Step | undefined): boolean =>
  step.method === 'expect' && parent?.method === 'expect' && step.subtitle === undefined

// ---------------------------------------------------------------------------
// The elements
// ---------------------------------------------------------------------------

/** One line of the log of a step. The count an assertion prints, `1 element`, is not an element. */
const RESOLVED = /^\s*locator resolved to (?:visible |hidden )?(<.*)$/s
/** Where a step acts on two elements, as a drag does, or on one that was replaced while it waited. */
const ELEMENTS = 2
/** Characters that are looked at of one line of a log. Playwright prints fewer. */
const LOGGED = 2_000

/**
 * The marks Playwright leaves on the page while one call runs.
 *
 * They do not say whose they are, and they stay until the next call takes its first
 * snapshot. So a mark is taken for a call only if it is one that makes marks, if it
 * took that first snapshot, and if no other such call ran beside it. A step that
 * fails this loses a line. One with the line of another step would mislead.
 */
interface Marking {
  cleared: boolean
  alone: boolean
  /** At the moment of the action, and after it, when the action may have changed the page. */
  acting?: Marked
  after?: Marked
}

/** That something is marked, and what holds it if one thing does. */
interface Marked {
  within?: string
}

/** One that only waits looks for an element and marks none. */
const makesMarks = ({ method, params }: Step): boolean =>
  method !== 'waitForSelector' &&
  (typeof params?.selector === 'string' || typeof params?.source === 'string')

function foundIn(file: string, left: { reads: number }): Map<string, Found> {
  const elements = new Map<string, string[]>()
  const markings = new Map<string, Marking>()
  /** The calls that are running, and the one of them that has had no other beside it yet. */
  const running = new Set<string>()
  let only: Marking | undefined
  const pages = new Pages(left)

  for (const event of events(file)) {
    if (event.type === 'before' && makesMarks(event)) {
      const marking: Marking = { cleared: false, alone: running.size === 0 }
      if (only !== undefined && running.size > 0) only.alone = false
      only = marking.alone ? marking : undefined
      running.add(event.callId)
      markings.set(event.callId, marking)
    } else if (event.type === 'after') {
      running.delete(event.callId)
    } else if (event.type === 'log') {
      const element = RESOLVED.exec(event.message.slice(0, LOGGED))?.[1]
      if (element === undefined) continue
      const others = (elements.get(event.callId) ?? []).filter((one) => one !== element)
      elements.set(event.callId, [...others, element].slice(-ELEMENTS))
    } else if (event.type === 'frame-snapshot') {
      const { callId, phase, frameId, html } = event.snapshot
      // Every snapshot is taken in: a later one can refer to it.
      const marked = pages.add(frameId, html)
      const marking = markings.get(callId)
      if (marking === undefined) continue
      if (phase === 'before') marking.cleared = true
      else if (marked !== undefined && marking.cleared)
        // The last one: an action that had to try again may have found another element.
        marking[phase === 'action' ? 'acting' : 'after'] = marked
    }
  }

  return new Map(
    [...new Set([...elements.keys(), ...markings.keys()])].map((callId) => {
      const marking = markings.get(callId)
      return [
        callId,
        {
          elements: (elements.get(callId) ?? []).map(withoutValue),
          within: marking?.alone === true ? (marking.acting ?? marking.after)?.within : undefined,
        },
      ]
    }),
  )
}

/**
 * A page as the trace keeps it: text, `[tag, attributes, ...children]`, or
 * `[[back, index]]`, which is a node of an earlier snapshot of the same frame.
 */
type PageElement = [tag: string, attributes?: Record<string, string>, ...children: unknown[]]
type PageNode = string | PageElement

const isElement = (node: unknown): node is PageElement =>
  Array.isArray(node) && typeof node[0] === 'string'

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
/** Controls say what can be done with a row and not which row it is. A text area has what was typed. */
const SILENT: ReadonlySet<string> = new Set(['BUTTON', 'SELECT', 'TEXTAREA', 'SCRIPT', 'STYLE'])

/**
 * Nodes that may be read for the text of holders, over a whole trace.
 *
 * A snapshot can refer to one node many times, and that node to another, so a
 * trace of a few lines can stand for a page with no end. The run under test
 * wrote it.
 */
const READS = 200_000

interface Holder {
  node: PageElement
  role: string
}

class Pages {
  /** Every node of every snapshot of a frame, in the order Playwright counts them. */
  private readonly frames = new Map<string, PageNode[][]>()

  constructor(private readonly left: { reads: number }) {}

  /**
   * Takes one snapshot in, and says what holds the marked element. When several are
   * marked, as by an assertion about a whole list, only if one thing holds them all.
   */
  add(frameId: string, html: unknown): Marked | undefined {
    const snapshots = this.frames.get(frameId) ?? []
    this.frames.set(frameId, snapshots)
    const nodes: PageNode[] = []
    const holders = new Set<Holder | undefined>()
    const visit = (node: unknown, row?: Holder, nearest?: Holder): void => {
      if (typeof node === 'string') nodes.push(node)
      if (!isElement(node)) return
      const [, attributes = {}, ...children] = node
      if (TARGET in attributes) holders.add(row ?? nearest)
      const role = roleOf(node)
      const own = role === undefined ? undefined : { node, role }
      const ownRow = own !== undefined && REPEATED.has(own.role) ? own : row
      for (const child of children) visit(child, ownRow, own ?? nearest)
      nodes.push(node)
    }
    visit(html)
    snapshots.push(nodes)
    if (holders.size === 0) return undefined
    const [holder] = holders
    if (holders.size > 1 || holder === undefined) return {}
    return { within: this.describe(holder, snapshots) }
  }

  private describe({ node, role }: Holder, snapshots: PageNode[][]): string {
    const label = node[1]?.['aria-label']
    const said = new Words()
    if (label === undefined) this.read(node, snapshots.length - 1, snapshots, said)
    const text = flat(label ?? said.text)
    return text === '' ? role : `${role} ${JSON.stringify(whole(cut(text, WITHIN)))}`
  }

  private read(node: unknown, at: number, snapshots: PageNode[][], said: Words): void {
    this.left.reads -= 1
    if (typeof node === 'string') {
      said.add(node)
    } else if (isElement(node)) {
      const [tag, attributes = {}, ...children] = node
      if (SILENT.has(tag) || 'contenteditable' in attributes) return
      for (const child of children) {
        if (this.left.reads <= 0 || said.enough) return
        this.read(child, at, snapshots, said)
      }
    } else {
      const reference: unknown = Array.isArray(node) ? node[0] : undefined
      if (!Array.isArray(reference)) return
      const [back, index] = reference as unknown[]
      if (typeof back !== 'number' || typeof index !== 'number') return
      // Only ever back: a reference to its own snapshot could lead to itself.
      const earlier = back > 0 ? snapshots[at - back]?.[index] : undefined
      if (earlier !== undefined) this.read(earlier, at - back, snapshots, said)
    }
  }
}

/** The words of a holder, one space between them, and no more than can be shown. */
class Words {
  text = ''

  get enough(): boolean {
    return this.text.length > WITHIN
  }

  add(text: string): void {
    const word = text
      .slice(0, LOGGED)
      .trim()
      .slice(0, WITHIN + 1)
    if (word !== '') this.text += this.text === '' ? word : ` ${word}`
  }
}

function roleOf([tag, attributes = {}]: PageElement): string | undefined {
  const role = attributes.role ?? HOLDERS[tag.toUpperCase()]
  return role !== undefined && HOLDING_ROLES.has(role) ? role : undefined
}
