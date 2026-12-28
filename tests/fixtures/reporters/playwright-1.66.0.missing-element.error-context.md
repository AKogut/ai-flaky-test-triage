# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: tests/e2e/complete-the-first.spec.ts >> marks the first task done
- Location: tests/e2e/complete-the-first.spec.ts:17:1

# Error details

```
Error: expect(locator).toHaveText(expected) failed

Locator: getByTestId('task-item').filter({ has: getByText('Write the incident postmortem', { exact: true }) }).getByTestId('task-status')
Expected: "Done"
Timeout: 10000ms
Error: element(s) not found

Call log:
  - Expect "toHaveText" getByTestId('task-item').filter({ has: getByText('Write the incident postmortem', { exact: true }) }).getByTestId('task-status') with timeout 10000ms
  - waiting for getByTestId('task-item').filter({ has: getByText('Write the incident postmortem', { exact: true }) }).getByTestId('task-status')

```

```yaml
- main:
  - heading "TaskFlow" [level=1]
  - button "Refresh"
  - text: New task
  - textbox "New task":
    - /placeholder: What needs doing?
  - button "Add task" [disabled]
  - group "Filter tasks":
    - button "All"
    - button "Active"
    - button "Completed" [pressed]
  - list:
    - listitem:
      - text: Done
      - paragraph: Renew the staging certificate
      - button "Move up" [disabled]
      - button "Move down"
      - button "Reopen"
      - button "Edit"
      - button "Delete"
    - listitem:
      - text: Done
      - paragraph: Review the release checklist
      - paragraph: Signed off last week.
      - button "Move up"
      - button "Move down" [disabled]
      - button "Reopen"
      - button "Edit"
      - button "Delete"
```

# Test source

```ts
  1  | import { SEED } from '@sentra/taskflow-server'
  2  | import { open, row } from './board.js'
  3  | import { expect, test } from './fixtures.js'
  4  | 
  5  | /**
  6  |  * Completing the task at the top of the board.
  7  |  *
  8  |  * Notes on this spec are in `tests/e2e/README.md`.
  9  |  */
  10 | 
  11 | const FIRST = SEED[0]?.title ?? ''
  12 | 
  13 | test.beforeEach(async ({ page }) => {
  14 |   await open(page)
  15 | })
  16 | 
  17 | test('marks the first task done', async ({ page }) => {
  18 |   await page.getByRole('button', { name: 'Complete' }).first().click()
  19 | 
> 20 |   await expect(row(page, FIRST).getByTestId('task-status')).toHaveText('Done')
     |                                                             ^ Error: expect(locator).toHaveText(expected) failed
  21 | })
  22 | 
  23 | test('marks the first task done from its own row', async ({ page }) => {
  24 |   await row(page, FIRST).getByRole('button', { name: 'Complete' }).click()
  25 | 
  26 |   await expect(row(page, FIRST).getByTestId('task-status')).toHaveText('Done')
  27 | })
  28 | 
```