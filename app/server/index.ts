import { createApp } from './app.js'
import { chaosFrom, type Chaos } from './chaos.js'
import { open } from './db.js'
import { HOST, listen } from './listen.js'
import { seed } from './seed.js'

/**
 * @sentra/taskflow-server
 *
 * TaskFlow API — the system under test. Express and SQLite, deliberately small.
 *
 * The entry point does the three things a module cannot: reads the environment,
 * opens a file, and binds a port. Everything it calls takes what it needs as an
 * argument, which is what lets the whole API be tested against `:memory:`
 * without a port or a temporary directory.
 */

export * from './chaos.js'
export * from './db.js'
export * from './app.js'
export * from './seed.js'

/** Defaults to a file, never to `:memory:` — a dev server that forgets everything on restart. */
export const DEFAULT_DB = '.taskflow/tasks.db'
export const DEFAULT_PORT = 3001

export interface ServeOptions {
  port?: number
  database?: string
  /** Replace the contents with the deterministic seed before serving. */
  reseed?: boolean
  /** Serve the built client bundle from this origin too — see `AppDeps.client`. */
  client?: string
  /**
   * Seeded latency injection, when the caller wants it for *this* instance
   * rather than for the process.
   *
   * The environment stays the default, because that is how a developer switches
   * it on. The end-to-end launcher needs something the environment cannot say:
   * one chaotic server and one calm one, side by side, so the flaky spec gets
   * its interleaving without every other spec paying for it.
   */
  chaos?: Chaos
  log?: (message: string) => void
}

export interface Running {
  close: () => Promise<void>
  port: number
}

/** Resolves once the server is listening, and rejects if the port is taken — see listen.ts. */
export async function serve(options: ServeOptions = {}): Promise<Running> {
  const log = options.log ?? console.log
  const path = options.database ?? process.env.SENTRA_DB ?? DEFAULT_DB
  const port = options.port ?? Number(process.env.PORT ?? DEFAULT_PORT)

  const db = open(path)
  if (options.reseed === true) seed(db)

  const chaos = options.chaos ?? chaosFrom(process.env)
  const app = createApp({
    db,
    chaos,
    ...(options.client !== undefined && { client: options.client }),
  })
  const { server, port: bound } = await listen(app, port).catch((failure: unknown) => {
    db.close()
    throw failure
  })
  log(`  TaskFlow API on http://${HOST}:${String(bound)} (${path})`)
  if (chaos.enabled) {
    // Said out loud, every time. A server quietly injecting latency is a server
    // that makes every test in the suite suspect.
    log(`  SENTRA_CHAOS=${String(chaos.seed)} — seeded latency injection is ON`)
  }

  return {
    port: bound,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((failure) => {
          db.close()
          if (failure) reject(failure)
          else resolve()
        })
      }),
  }
}

if (process.argv[1]?.endsWith('index.ts') === true) {
  await serve({ reseed: process.argv.includes('--seed') })
}
