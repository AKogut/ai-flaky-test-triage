import { SEED } from '@sentra/taskflow-server'
import { items, open } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * The board at the host name the team uses, rather than at an address.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const HOST = 'board.taskflow.test'

test.use({
  baseURL: async ({ taskflow }, use) => {
    await use(taskflow.origin.replace('127.0.0.1', HOST))
  },
})

test('opens the board by its host name', async ({ page }) => {
  await open(page)

  await expect(items(page)).toHaveCount(SEED.length)
})
