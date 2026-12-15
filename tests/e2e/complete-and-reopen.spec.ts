import type { Page } from '@playwright/test'
import { action, open, row } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * A task completed and reopened straight away ends up open.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ chaos: true })

const TASK = 'Draft the release notes'

/** Counts answered status writes. */
function statusWrites(page: Page): () => number {
  let answered = 0
  page.on('response', (response) => {
    if (response.request().method() === 'PATCH' && /\/api\/tasks\/\d+/.test(response.url())) {
      answered += 1
    }
  })
  return () => answered
}

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('keeps a task open when it is completed and reopened straight away', async ({ page, db }) => {
  const answered = statusWrites(page)

  await action(page, TASK, 'Complete').click()
  await expect(row(page, TASK).getByTestId('task-status')).toHaveText('Done')

  await action(page, TASK, 'Reopen').click()
  await expect(row(page, TASK).getByTestId('task-status')).toHaveText('To do')

  await expect.poll(answered).toBe(2)
  await expect.poll(() => stored(db).find((task) => task.title === TASK)?.status).toBe('active')

  await expect(row(page, TASK).getByTestId('task-status')).toHaveText('To do')
})
