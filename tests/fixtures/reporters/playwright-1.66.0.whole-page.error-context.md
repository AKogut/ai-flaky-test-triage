# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: tests/e2e/find-by-name.spec.ts >> finds a newly added task in the active list
- Location: tests/e2e/find-by-name.spec.ts:22:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByText('Review the')
Expected: visible
Error: strict mode violation: getByText('Review the') resolved to 2 elements:
    1) <p class="task-title">Review the migration plan</p> aka getByText('Review the migration plan')
    2) <p class="task-title">Review the incident timeline</p> aka getByText('Review the incident timeline')

Call log:
  - Expect "toBeVisible" getByText('Review the') with timeout 10000ms
  - waiting for getByText('Review the')

```

# Page snapshot

```yaml
- main [ref=e3]:
  - generic [ref=e4]:
    - heading "TaskFlow" [level=1] [ref=e5]
    - button "Refresh" [ref=e6] [cursor=pointer]
  - generic [ref=e7]:
    - generic [ref=e8]: New task
    - textbox "New task" [ref=e9]:
      - /placeholder: What needs doing?
    - button "Add task" [disabled] [ref=e10] [cursor=pointer]
  - group "Filter tasks" [ref=e11]:
    - button "All" [ref=e12] [cursor=pointer]
    - button "Active" [active] [pressed] [ref=e13] [cursor=pointer]
    - button "Completed" [ref=e14] [cursor=pointer]
  - list [ref=e15]:
    - listitem [ref=e16]:
      - generic [ref=e17]: To do
      - generic [ref=e18]:
        - paragraph [ref=e19]: Write the incident postmortem
        - paragraph [ref=e20]: Due Friday. Include the timeline.
      - generic [ref=e21]:
        - button "Move up" [disabled] [ref=e22] [cursor=pointer]
        - button "Move down" [ref=e23] [cursor=pointer]
        - button "Complete" [ref=e24] [cursor=pointer]
        - button "Edit" [ref=e25] [cursor=pointer]
        - button "Delete" [ref=e26] [cursor=pointer]
    - listitem [ref=e27]:
      - generic [ref=e28]: To do
      - generic [ref=e29]:
        - paragraph [ref=e30]: Review the migration plan
        - paragraph [ref=e31]: Second pass — check the rollback path.
      - generic [ref=e32]:
        - button "Move up" [ref=e33] [cursor=pointer]
        - button "Move down" [ref=e34] [cursor=pointer]
        - button "Complete" [ref=e35] [cursor=pointer]
        - button "Edit" [ref=e36] [cursor=pointer]
        - button "Delete" [ref=e37] [cursor=pointer]
    - listitem [ref=e38]:
      - generic [ref=e39]: To do
      - generic [ref=e40]:
        - paragraph [ref=e41]: Draft the release notes
        - paragraph [ref=e42]: Wait for the eval numbers first.
      - generic [ref=e43]:
        - button "Move up" [ref=e44] [cursor=pointer]
        - button "Move down" [ref=e45] [cursor=pointer]
        - button "Complete" [ref=e46] [cursor=pointer]
        - button "Edit" [ref=e47] [cursor=pointer]
        - button "Delete" [ref=e48] [cursor=pointer]
    - listitem [ref=e49]:
      - generic [ref=e50]: To do
      - generic [ref=e51]:
        - paragraph [ref=e52]: Investigate the board spec
        - paragraph [ref=e53]: It has failed four times this week.
      - generic [ref=e54]:
        - button "Move up" [ref=e55] [cursor=pointer]
        - button "Move down" [ref=e56] [cursor=pointer]
        - button "Complete" [ref=e57] [cursor=pointer]
        - button "Edit" [ref=e58] [cursor=pointer]
        - button "Delete" [ref=e59] [cursor=pointer]
    - listitem [ref=e60]:
      - generic [ref=e61]: To do
      - paragraph [ref=e63]: Review the incident timeline
      - generic [ref=e64]:
        - button "Move up" [ref=e65] [cursor=pointer]
        - button "Move down" [disabled] [ref=e66] [cursor=pointer]
        - button "Complete" [ref=e67] [cursor=pointer]
        - button "Edit" [ref=e68] [cursor=pointer]
        - button "Delete" [ref=e69] [cursor=pointer]
```

# Test source

```ts
  1  | import { SEED } from '@sentra/taskflow-server'
  2  | import { add, open } from './board.js'
  3  | import { expect, test } from './fixtures.js'
  4  | 
  5  | /**
  6  |  * Finding a task by the start of its name, in each of the lists.
  7  |  *
  8  |  * Notes on this spec are in `tests/e2e/README.md`.
  9  |  */
  10 | 
  11 | test.use({ chaos: true })
  12 | 
  13 | const PREFIX = 'Review the'
  14 | const NEW_TASK = 'Review the incident timeline'
  15 | 
  16 | const ACTIVE = SEED.filter((task) => task.completed !== true).length
  17 | 
  18 | test.beforeEach(async ({ page }) => {
  19 |   await open(page, '?filter=active')
  20 | })
  21 | 
  22 | test('finds a newly added task in the active list', async ({ page }) => {
  23 |   await expect(page.getByText(PREFIX)).toBeVisible()
  24 | 
  25 |   await add(page, NEW_TASK)
  26 | 
  27 |   await page.getByRole('button', { name: 'Completed' }).click()
  28 |   await expect(page.getByText(NEW_TASK)).toHaveCount(0)
  29 |   await expect(page.getByText('Review the release checklist')).toBeVisible()
  30 | 
  31 |   await page.getByRole('button', { name: 'Active' }).click()
  32 |   await expect(page.getByRole('button', { name: 'Active', pressed: true })).toBeVisible()
  33 |   await expect(page.getByText('Write the incident postmortem')).toBeVisible()
  34 | 
> 35 |   await expect(page.getByText(PREFIX)).toBeVisible()
     |                                        ^ Error: expect(locator).toBeVisible() failed
  36 | })
  37 | 
  38 | test('finds the completed one without ambiguity, because only one is showing', async ({ page }) => {
  39 |   await open(page, '?filter=completed')
  40 | 
  41 |   await expect(page.getByText(PREFIX)).toBeVisible()
  42 |   await expect(page.getByText(PREFIX)).toHaveText('Review the release checklist')
  43 | })
  44 | 
  45 | test('shows how many rows the prefix matches in each list', async ({ page }) => {
  46 |   await expect(page.getByText(PREFIX)).toHaveCount(1)
  47 |   await expect(page.getByTestId('task-item')).toHaveCount(ACTIVE)
  48 | 
  49 |   await page.getByRole('button', { name: 'All' }).click()
  50 |   await expect(page.getByText(PREFIX)).toHaveCount(2)
  51 | 
  52 |   await page.getByRole('button', { name: 'Completed' }).click()
  53 |   await expect(page.getByText(PREFIX)).toHaveCount(1)
  54 | })
  55 | 
```