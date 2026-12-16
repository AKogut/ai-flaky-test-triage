import { SEED } from '@sentra/taskflow-server'
import { add, open } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * Finding a task by the start of its name, in each of the lists.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ chaos: true })

const PREFIX = 'Review the'
const NEW_TASK = 'Review the incident timeline'

const ACTIVE = SEED.filter((task) => task.completed !== true).length

test.beforeEach(async ({ page }) => {
  await open(page, '?filter=active')
})

test('finds a newly added task in the active list', async ({ page }) => {
  await expect(page.getByText(PREFIX)).toBeVisible()

  await add(page, NEW_TASK)

  await page.getByRole('button', { name: 'Completed' }).click()
  await expect(page.getByText(NEW_TASK)).toHaveCount(0)
  await expect(page.getByText('Review the release checklist')).toBeVisible()

  await page.getByRole('button', { name: 'Active' }).click()
  await expect(page.getByRole('button', { name: 'Active', pressed: true })).toBeVisible()
  await expect(page.getByText('Write the incident postmortem')).toBeVisible()

  await expect(page.getByText(PREFIX)).toBeVisible()
})

test('finds the completed one without ambiguity, because only one is showing', async ({ page }) => {
  await open(page, '?filter=completed')

  await expect(page.getByText(PREFIX)).toBeVisible()
  await expect(page.getByText(PREFIX)).toHaveText('Review the release checklist')
})

test('shows how many rows the prefix matches in each list', async ({ page }) => {
  await expect(page.getByText(PREFIX)).toHaveCount(1)
  await expect(page.getByTestId('task-item')).toHaveCount(ACTIVE)

  await page.getByRole('button', { name: 'All' }).click()
  await expect(page.getByText(PREFIX)).toHaveCount(2)

  await page.getByRole('button', { name: 'Completed' }).click()
  await expect(page.getByText(PREFIX)).toHaveCount(1)
})
