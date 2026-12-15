import { SEED } from '@sentra/taskflow-server'
import { open, titles } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * What the board shows when it opens.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('opens on the seeded tasks, in order', async ({ page }) => {
  await expect(titles(page)).toHaveText([
    'Write the incident postmortem',
    'Review the migration plan',
    'Renew the staging certificate',
    'Draft the release notes',
    'Investigate the board spec',
  ])
})

test('opens on every task the seed defines, in seed order', async ({ page }) => {
  await expect(titles(page)).toHaveText(SEED.map((task) => task.title))
})
