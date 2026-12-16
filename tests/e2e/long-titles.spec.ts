import { add, open, writeError } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * Adding a task whose title is longer than the server accepts.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const LIMIT = 200
const LONG = 'Agree the agenda for the planning week '.repeat(6).trim()

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('keeps what was typed when the server refuses the title', async ({ page, db }) => {
  await add(page, LONG)

  await expect(writeError(page)).toContainText('the request body is not valid')
  expect(stored(db).map((task) => task.title)).not.toContain(LONG)

  await expect(page.getByPlaceholder('What needs doing?')).toHaveValue(LONG)
})

test('accepts a title of exactly the longest length', async ({ page, db }) => {
  const title = LONG.slice(0, LIMIT)
  await add(page, title)

  await expect(page.getByPlaceholder('What needs doing?')).toHaveValue('')
  expect(stored(db).at(-1)?.title).toBe(title)
})
