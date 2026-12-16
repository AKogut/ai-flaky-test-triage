import { join } from 'node:path'
import { SEED } from '@sentra/taskflow-server'
import { add, items, open, titles } from './board.js'
import { expect, test as base } from './fixtures.js'
import { REPO_ROOT } from './harness.js'

/**
 * The board in a browser that has visited it before.
 *
 * Each test opens a saved browser profile rather than a blank one, so the
 * bundle comes out of that profile's cache the way it does for a returning user.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const PROFILE = join(REPO_ROOT, '.playwright', 'returning-user')

const test = base.extend({
  context: async ({ playwright, baseURL }, use) => {
    const context = await playwright.chromium.launchPersistentContext(PROFILE, {
      channel: 'chromium',
      ...(baseURL !== undefined && { baseURL }),
    })
    await use(context)
    await context.close()
  },
})

test.describe.configure({ mode: 'parallel' })

test('opens the board for a returning user', async ({ page }) => {
  await open(page)
  await expect(items(page)).toHaveCount(SEED.length)

  await page.reload()
  await expect(items(page)).toHaveCount(SEED.length)
})

test('adds a task for a returning user', async ({ page }) => {
  await open(page)
  await add(page, 'Book the retrospective room')

  await page.reload()
  await expect(titles(page).last()).toHaveText('Book the retrospective room')
})
