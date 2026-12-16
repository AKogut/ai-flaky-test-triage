import { action, open, row } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * Completing two tasks, one straight after the other.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ chaos: true })

const TASKS = ['Write the incident postmortem', 'Draft the release notes']

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('completes two tasks in the order they were clicked', async ({ page, db }) => {
  const completed: string[] = []
  page.on('response', (response) => {
    const id = /\/api\/tasks\/(\d+)\/complete$/.exec(response.url())?.[1]
    const task = stored(db).find((candidate) => String(candidate.id) === id)
    if (task !== undefined) completed.push(task.title)
  })

  for (const title of TASKS) await action(page, title, 'Complete').click()
  for (const title of TASKS) {
    await expect(row(page, title).getByTestId('task-status')).toHaveText('Done')
  }

  await expect.poll(() => completed.length).toBe(TASKS.length)
  expect(completed).toEqual(TASKS)
})
