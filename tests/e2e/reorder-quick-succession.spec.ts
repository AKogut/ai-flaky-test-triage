import type { Page } from '@playwright/test'
import { action, open, titles } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * Two moves in quick succession, and the list keeps both.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ chaos: true })

const TASK = 'Draft the release notes'
const OTHER = 'Review the migration plan'

/** Counts answered reorder writes. */
function reorderResponses(page: Page): () => number {
  let answered = 0
  page.on('response', (response) => {
    if (response.url().endsWith('/api/tasks/reorder')) answered += 1
  })
  return () => answered
}

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('keeps both moves when a task is moved twice in quick succession', async ({ page, db }) => {
  const answered = reorderResponses(page)

  // The task starts at index 4. Two moves up put it at index 2.
  await action(page, TASK, 'Move up').click()
  await expect(titles(page).nth(3)).toHaveText(TASK)

  await action(page, TASK, 'Move up').click()
  await expect(titles(page).nth(2)).toHaveText(TASK)

  await expect.poll(answered).toBe(2)
  await expect.poll(() => stored(db)[2]?.title).toBe(TASK)

  await expect(titles(page).nth(2)).toHaveText(TASK)
})

test('keeps both moves when two different tasks are moved', async ({ page, db }) => {
  const answered = reorderResponses(page)

  await action(page, TASK, 'Move up').click()
  await expect(titles(page).nth(3)).toHaveText(TASK)

  await action(page, OTHER, 'Move up').click()
  await expect(titles(page).first()).toHaveText(OTHER)

  await expect.poll(answered).toBe(2)
  await expect.poll(() => stored(db)[0]?.title).toBe(OTHER)

  await expect(titles(page).first()).toHaveText(OTHER)
  await expect(titles(page).nth(3)).toHaveText(TASK)
})
