import { SEED } from '@sentra/taskflow-server'
import { open } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * The label each task carries, as a reader sees it.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const LABELS = SEED.map((task) => (task.completed === true ? 'Done' : 'To do'))

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('shows a reader which tasks are done', async ({ page }) => {
  await expect(page.getByTestId('task-status')).toHaveText(LABELS, { useInnerText: true })
})

test('marks up which tasks are done', async ({ page }) => {
  await expect(page.getByTestId('task-status')).toHaveText(LABELS)
})
