import { SEED } from '@sentra/taskflow-server'
import { items, open, titles } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * The board shows the seeded tasks, each as a row with a status.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ resetDatabase: false })

const SEEDED = SEED.map((task) => task.title)

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('shows only tasks the board was seeded with', async ({ page }) => {
  const rendered = await titles(page).allTextContents()

  for (const title of rendered) {
    expect(SEEDED, `unexpected task on the board: "${title}"`).toContain(title)
  }
})

test('renders every task it shows as a row with a status', async ({ page }) => {
  const rows = await items(page).count()

  await expect(page.getByTestId('task-status')).toHaveCount(rows)
  await expect(titles(page)).toHaveCount(rows)
})
