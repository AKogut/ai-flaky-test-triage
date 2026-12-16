import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import { z } from 'zod'
import { OFF, type Chaos } from './chaos.js'
import { create, find, list, remove, reorder, update, type Db, type Task } from './db.js'

/**
 * The TaskFlow API. Five routes, no service layer, no abstraction to speak of.
 *
 * Routes talk to the database module directly. Validation is by schema and
 * rejects unknown keys, so a client typo is a 400 rather than a silently ignored
 * field. Every error has the same shape, so the client has one thing to render.
 *
 * `tests/e2e/README.md` covers this file. Read it before changing what the code does.
 */

export interface AppDeps {
  db: Db
  /** Injected so a test can pin timestamps rather than assert around them. */
  now?: () => string
  /** Seeded latency injection. Off unless the environment asks for it — see chaos.ts. */
  chaos?: Chaos
  /** Injected so a chaos test does not spend real seconds proving a delay happened. */
  sleep?: (ms: number) => Promise<void>
  /**
   * Directory of the built client bundle, served from the same origin as the API.
   *
   * Absent in development, where Vite serves the client and proxies `/api` to
   * here. Set for the end-to-end run: one process per Playwright worker is what
   * makes a database per worker possible.
   *
   * No single-page fallback. TaskFlow's only route is `/`; the filter lives in a
   * query parameter.
   */
  client?: string
}

const TitleSchema = z.string().trim().min(1).max(200)

const CreateSchema = z
  .object({
    title: TitleSchema,
    description: z.string().max(2000).optional(),
    position: z.number().finite().optional(),
  })
  .strict()

/** At least one field: an empty patch would touch `updated_at` and change nothing. */
const PatchSchema = z
  .object({
    title: TitleSchema.optional(),
    description: z.string().max(2000).optional(),
    status: z.enum(['active', 'completed']).optional(),
    position: z.number().finite().optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: 'a patch must change at least one field',
  })

/**
 * A target **index**, not a position. The server computes the position from its
 * own current list.
 */
const ReorderSchema = z
  .object({
    id: z.number().int().positive(),
    index: z.number().int().min(0),
  })
  .strict()

export interface ApiError {
  error: { code: string; message: string; details?: unknown }
}

export function createApp(deps: AppDeps): Express {
  const { db } = deps
  const now = deps.now ?? (() => new Date().toISOString())

  const chaos = deps.chaos ?? OFF
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const app = express()
  app.use(express.json({ limit: '64kb' }))

  /**
   * Holds each answer back by what the profile says. Off unless asked for.
   *
   * The delay goes on the response, after the handler has run, so requests are
   * handled in the order they arrive. Wrapping `end` rather than `json` covers a
   * 204 with no body too.
   *
   * `route` is the pattern rather than the path, so `/api/tasks/7/complete` and
   * `/api/tasks/9/complete` share a profile.
   */
  if (chaos.enabled) {
    app.use((request, response, next) => {
      const ms = chaos.delay(`${request.method} ${pattern(request.path)}`)
      if (ms > 0) {
        const send = response.end.bind(response) as (...args: unknown[]) => Response
        response.end = ((...args: unknown[]): Response => {
          void sleep(ms).then(() => send(...args))
          return response
        }) as typeof response.end
      }
      next()
    })
  }

  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok' })
  })

  app.get('/api/tasks', (_request, response) => {
    response.json({ tasks: list(db) })
  })

  app.get('/api/tasks/:id', (request, response) => {
    const task = byId(db, request, response)
    if (task !== null) response.json({ task })
  })

  app.post('/api/tasks', (request, response) => {
    const parsed = CreateSchema.safeParse(request.body)
    if (!parsed.success) return invalid(response, parsed.error)

    response.status(201).json({ task: create(db, parsed.data, now()) })
  })

  /**
   * Registered before `/api/tasks/:id`. Express matches in declaration order, so
   * the other way round `:id` would capture the literal string "reorder".
   */
  app.patch('/api/tasks/reorder', (request, response) => {
    const parsed = ReorderSchema.safeParse(request.body)
    if (!parsed.success) return invalid(response, parsed.error)

    const tasks = reorder(db, parsed.data.id, parsed.data.index, now())
    if (tasks === null) return notFound(response)
    // The resulting list, not the moved row: a reordering client needs the order.
    response.json({ tasks })
  })

  app.patch('/api/tasks/:id', (request, response) => {
    const parsed = PatchSchema.safeParse(request.body)
    if (!parsed.success) return invalid(response, parsed.error)

    const id = identifier(request)
    const updated = id === null ? null : update(db, id, parsed.data, now())
    if (updated === null) return notFound(response)
    response.json({ task: updated })
  })

  /** Completing has a route of its own, so it can be given a delay of its own. */
  app.patch('/api/tasks/:id/complete', (request, response) => {
    const id = identifier(request)
    const updated = id === null ? null : update(db, id, { status: 'completed' }, now())
    if (updated === null) return notFound(response)
    response.json({ task: updated })
  })

  app.delete('/api/tasks/:id', (request, response) => {
    const id = identifier(request)
    if (id === null || !remove(db, id)) return notFound(response)
    response.status(204).end()
  })

  // After every API route, so a file called `tasks` could never shadow one.
  if (deps.client !== undefined) app.use(express.static(deps.client))

  app.use((_request, response) => {
    response.status(404).json(error('not_found', 'no such route'))
  })

  // Four parameters, because that is how Express recognises an error handler —
  // dropping the unused `next` turns this into ordinary middleware that never
  // runs, and every malformed body becomes an HTML stack trace.
  app.use((thrown: Error, _request: Request, response: Response, _next: NextFunction) => {
    const status = 'status' in thrown && typeof thrown.status === 'number' ? thrown.status : 500
    response
      .status(status === 400 ? 400 : 500)
      .json(
        status === 400
          ? error('invalid_json', 'the request body is not valid JSON')
          : error('internal', 'something went wrong'),
      )
  })

  return app
}

/**
 * The route a path belongs to, as a pattern.
 *
 * Derived here rather than read from Express, because middleware runs before
 * routing and `request.route` is not populated yet. Six patterns is few enough
 * to spell out, and a path that fits none costs a delay of zero rather than an error.
 */
export function pattern(path: string): string {
  if (path === '/api/tasks/reorder') return '/api/tasks/reorder'
  if (/^\/api\/tasks\/\d+\/complete$/.test(path)) return '/api/tasks/:id/complete'
  if (/^\/api\/tasks\/\d+$/.test(path)) return '/api/tasks/:id'
  return path
}

const identifier = (request: Request): number | null => {
  const id = Number(request.params.id)
  return Number.isInteger(id) && id > 0 ? id : null
}

function byId(db: Db, request: Request, response: Response): Task | null {
  const id = identifier(request)
  const task = id === null ? null : find(db, id)
  if (task === null) {
    notFound(response)
    return null
  }
  return task
}

const error = (code: string, message: string, details?: unknown): ApiError => ({
  error: { code, message, ...(details !== undefined && { details }) },
})

const notFound = (response: Response): void => {
  response.status(404).json(error('not_found', 'no task with that id'))
}

/**
 * The field paths, so a 400 says what to change and not only that it was refused.
 *
 * An unrecognised key is reported per key rather than as one issue at the root,
 * which is where Zod puts it. `path: ""` with the offending name buried in a
 * sentence is the difference between a caller fixing a typo and a caller reading
 * the source.
 */
const invalid = (response: Response, failure: z.ZodError): void => {
  const details = failure.issues.flatMap((issue) =>
    issue.code === 'unrecognized_keys'
      ? issue.keys.map((key) => ({ path: key, message: 'unrecognised field' }))
      : [{ path: issue.path.join('.'), message: issue.message }],
  )
  response.status(400).json(error('invalid_request', 'the request body is not valid', details))
}
