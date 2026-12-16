import type { Page } from '@playwright/test'
import { open, row, titles } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * Two tasks trade places, again and again, and the list keeps every move.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

/** The two rows that trade places, below the first row and above the rest. */
const PAIR = ['Renew the staging certificate', 'Review the migration plan'] as const
const MOVES = 60

const moveUp = (page: Page, title: string): Promise<void> =>
  row(page, title).getByRole('button', { name: 'Move up' }).click()

const answered = (page: Page): Promise<unknown> =>
  page.waitForResponse((response) => response.url().endsWith('/api/tasks/reorder'))

test.beforeEach(async ({ page }) => {
  await open(page)
})

test('keeps every move when two tasks trade places sixty times', async ({ page, db }) => {
  for (let move = 0; move < MOVES; move++) {
    const title = PAIR[move % PAIR.length] ?? ''

    await Promise.all([answered(page), moveUp(page, title)])
    await expect
      .poll(() => stored(db)[1]?.title, `second stored row after move ${String(move + 1)}`)
      .toBe(title)

    await expect(titles(page).nth(1)).toHaveText(title)
  }
})

test('keeps every move when two tasks trade places a few times', async ({ page, db }) => {
  for (let move = 0; move < 4; move++) {
    const title = PAIR[move % PAIR.length] ?? ''

    await Promise.all([answered(page), moveUp(page, title)])
    await expect.poll(() => stored(db)[1]?.title).toBe(title)

    await expect(titles(page).nth(1)).toHaveText(title)
  }
})
