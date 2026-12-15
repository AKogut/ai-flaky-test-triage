import { SEED } from '@sentra/taskflow-server'
import { add, items, open, titles } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * The board shows a task once it is added.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ chaos: true })

const BUDGET = 120

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('shows an added task promptly', async ({ page }) => {
  await add(page, 'Book the retrospective room')

  await expect(items(page)).toHaveCount(SEED.length + 1, { timeout: BUDGET })
  await expect(titles(page).last()).toHaveText('Book the retrospective room')
})

test('shows an added task, given the default deadline', async ({ page }) => {
  await add(page, 'Book the retrospective room')

  await expect(items(page)).toHaveCount(SEED.length + 1)
  await expect(titles(page).last()).toHaveText('Book the retrospective room')
})
