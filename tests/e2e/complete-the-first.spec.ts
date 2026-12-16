import { SEED } from '@sentra/taskflow-server'
import { open, row } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * Completing the task at the top of the board.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const FIRST = SEED[0]?.title ?? ''

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('marks the first task done', async ({ page }) => {
  await page.getByRole('button', { name: 'Complete' }).first().click()

  await expect(row(page, FIRST).getByTestId('task-status')).toHaveText('Done')
})

test('marks the first task done from its own row', async ({ page }) => {
  await row(page, FIRST).getByRole('button', { name: 'Complete' }).click()

  await expect(row(page, FIRST).getByTestId('task-status')).toHaveText('Done')
})
