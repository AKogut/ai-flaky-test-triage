import { add, open, titles } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * Adding a task, switching to the active list, and typing the next one.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ chaos: true })

const FIRST = 'Book the retrospective room'
const NEXT = 'Send the agenda round'

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('keeps the next title while the last one is being saved', async ({ page }) => {
  const field = page.getByPlaceholder('What needs doing?')

  await add(page, FIRST)
  await page.getByRole('button', { name: 'Completed' }).click()
  await page.getByRole('button', { name: 'All', exact: true }).click()
  await field.fill(NEXT)

  await expect(titles(page).last()).toHaveText(FIRST)
  await expect(field).toHaveValue(NEXT)
})
