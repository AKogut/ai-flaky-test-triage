import type { Page } from '@playwright/test'
import { open, rowById } from './board.js'
import { expect, stored, test } from './fixtures.js'

/**
 * Two people edit the same task, each a different field of it.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const TASK = 6

const edit = (page: Page): Promise<void> =>
  rowById(page, TASK).getByRole('button', { name: 'Edit', exact: true }).click()

const save = async (page: Page, field: string, value: string): Promise<void> => {
  const form = rowById(page, TASK).getByTestId('edit-form')
  await form.getByLabel(field).fill(value)
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toBeHidden()
}

test('keeps both changes when two people edit different fields', async ({ page, context, db }) => {
  const colleague = await context.newPage()
  await open(page)
  await open(colleague)

  await edit(page)
  await edit(colleague)

  await save(page, 'Description', 'Five times now.')
  await save(colleague, 'Title', 'Investigate the reorder spec')

  const task = stored(db).find((row) => row.id === TASK)
  expect(task?.title).toBe('Investigate the reorder spec')
  expect(task?.description).toBe('Five times now.')
})
