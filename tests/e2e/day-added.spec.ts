import { add, open, titles } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * The day a task was added, for somebody in Auckland.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ timezoneId: 'Pacific/Auckland' })

const ADDED = 'Book the retrospective room'

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('stamps a new task with the day it was added', async ({ page, db }) => {
  const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA'))

  await add(page, ADDED)
  await expect(titles(page).last()).toHaveText(ADDED)

  expect(stored(db).at(-1)?.createdAt.slice(0, 10)).toBe(today)
})
