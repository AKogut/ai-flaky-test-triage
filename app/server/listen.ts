import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Express } from 'express'

/** Loopback, and IPv4 by number: what every caller fetches from, and what `npm run dev` probes. */
export const HOST = '127.0.0.1'

export interface Listening {
  server: Server
  port: number
}

/**
 * Binds an app to 127.0.0.1 and resolves once it has a port. Zero picks a free one.
 *
 * **The host is not optional.** Without one Node binds the wildcard address, and
 * macOS allows that on a port another program already holds on 127.0.0.1. The
 * bind succeeds, requests to 127.0.0.1 go to the more specific address, and a
 * test gets the other program's answer. Port zero does not avoid it: macOS hands
 * ports out in order, and steps over the held ones only for a bind that names the
 * address. That made the failure rare, and in a different test each time (#343).
 *
 * **Neither is the wait.** With a host Node binds on a later tick, so
 * `server.address()` is null until `listening`. `once` rejects if `error` comes
 * first, which is how a port that is taken reaches the caller.
 */
export async function listen(app: Express, port = 0): Promise<Listening> {
  const server = app.listen(port, HOST)
  await once(server, 'listening')
  return { server, port: (server.address() as AddressInfo).port }
}
