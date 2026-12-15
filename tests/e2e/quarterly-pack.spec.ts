import { items, open, row } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * Adding a task from a template.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ resetDatabase: false })

const TEMPLATE = 'Prepare the quarterly review pack'

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('adds a task from a template and shows it at the end of the list', async ({ page, db }) => {
  await page.getByPlaceholder('What needs doing?').fill(TEMPLATE)
  await page.getByRole('button', { name: 'Add task' }).click()

  await expect(row(page, TEMPLATE)).toBeVisible()
  expect(stored(db).at(-1)?.title).toBe(TEMPLATE)
})

test('offers the same controls on a task added from a template', async ({ page }) => {
  await expect(row(page, TEMPLATE).getByRole('button', { name: 'Complete' })).toBeVisible()
  await expect(row(page, TEMPLATE).getByRole('button', { name: 'Edit' })).toBeVisible()
  await expect(row(page, TEMPLATE).getByRole('button', { name: 'Delete' })).toBeVisible()

  await expect(items(page)).not.toHaveCount(0)
})
