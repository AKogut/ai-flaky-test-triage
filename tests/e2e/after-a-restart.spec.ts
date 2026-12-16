import { once } from 'node:events'
import { rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { Page } from '@playwright/test'
import { createApp, open as openDatabase, seed, type Db } from '@sentra/taskflow-server'
import { action, add, open, row, titles } from './board.js'
import { expect, test as base } from './fixtures.js'
import { BASE_PORT, BUNDLE, databaseFor, WORKERS } from './harness.js'

/**
 * What a user did is still there after the server restarts.
 *
 * Each test starts a TaskFlow of its own, on a database file of its own, and
 * restarts it halfway through. The fleet in `tests/e2e/servers.ts` is started once,
 * before the run, and a spec cannot restart it.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const PORT = BASE_PORT + 2 * WORKERS

interface Running {
  server: Server
  db: Db
}

interface OwnTaskFlow {
  origin: string
  restart: () => Promise<void>
}

async function start(database: string): Promise<Running> {
  const db = openDatabase(database)
  const server = createApp({ db, client: BUNDLE }).listen(PORT, '127.0.0.1')
  try {
    await once(server, 'listening')
  } catch (failure) {
    db.close()
    throw failure
  }
  return { server, db }
}

async function stop({ server, db }: Running): Promise<void> {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  db.close()
}

const test = base.extend<{ own: OwnTaskFlow }>({
  // eslint-disable-next-line no-empty-pattern
  own: async ({}, use, testInfo) => {
    const database = databaseFor(testInfo.parallelIndex).replace(/\.db$/, '-restart.db')
    rmSync(database, { force: true })

    let running = await start(database)
    seed(running.db)

    await use({
      origin: `http://127.0.0.1:${String(PORT)}`,
      restart: async () => {
        await stop(running)
        running = await start(database)
      },
    })

    await stop(running)
  },

  baseURL: async ({ own }, use) => {
    await use(own.origin)
  },
})

test.describe.configure({ mode: 'parallel' })

const ADDED = 'Book the retrospective room'
const ACTIVE = 'Draft the release notes'

const completion = (page: Page): Promise<unknown> =>
  page.waitForResponse((response) => response.url().endsWith('/complete'))

test('keeps an added task after the server restarts', async ({ page, own }) => {
  await open(page)
  await add(page, ADDED)
  await expect(titles(page).last()).toHaveText(ADDED)

  await own.restart()

  await open(page)
  await expect(titles(page).last()).toHaveText(ADDED)
})

test('keeps a completed task completed after the server restarts', async ({ page, own }) => {
  await open(page)
  await Promise.all([completion(page), action(page, ACTIVE, 'Complete').click()])
  await expect(row(page, ACTIVE).getByTestId('task-status')).toHaveText('Done')

  await own.restart()

  await open(page)
  await expect(row(page, ACTIVE).getByTestId('task-status')).toHaveText('Done')
})
