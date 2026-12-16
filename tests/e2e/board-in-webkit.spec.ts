import { open, titles } from './board.js'
import { expect, test } from './fixtures.js'

/**
 * Adding a task from the keyboard, in Safari's engine.
 *
 * Enter in a field submits its form implicitly, which is one of the places browsers
 * differ, and the create form in `app/client/App.tsx` relies on it.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

test.use({ browserName: 'webkit' })

const TITLE = 'Book the retrospective room'

test('adds a task from the keyboard in WebKit', async ({ page }) => {
  await open(page)

  await page.getByPlaceholder('What needs doing?').fill(TITLE)
  await page.getByPlaceholder('What needs doing?').press('Enter')

  await expect(titles(page).last()).toHaveText(TITLE)
})
