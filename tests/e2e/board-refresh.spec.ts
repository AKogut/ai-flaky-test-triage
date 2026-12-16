import { add, open, row } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * Refreshing the board straight after adding a task to it.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ chaos: true })

const ADDED = 'Book the retrospective room'

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('shows an added task once after a refresh', async ({ page, db }) => {
  await add(page, ADDED)
  await page.getByRole('button', { name: 'Refresh' }).click()

  await expect(page.getByPlaceholder('What needs doing?')).toHaveValue('')
  await expect(page.getByTestId('loading-state')).toBeHidden()
  expect(stored(db).filter((task) => task.title === ADDED)).toHaveLength(1)

  await expect(row(page, ADDED)).toHaveCount(1)
})
