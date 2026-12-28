import { expect, test } from '@playwright/test'

const SHOP = `
  <h1>Shop</h1>
  <p class="total">Total: 12.00</p>
  <button disabled>Pay</button>
`

test.beforeEach(async ({ page }) => {
  await page.setContent(SHOP)
})

test('shows the total with the discount', async ({ page }) => {
  await expect(page.locator('.total')).toHaveText('Total: 10.00')
})

test('pays for the basket', async ({ page }) => {
  await page.getByRole('button', { name: 'Pay' }).click()
})

test('opens in every browser but one', async ({ page, browserName }) => {
  await expect(page.locator('h1')).toHaveText(browserName === 'webkit' ? 'Store' : 'Shop')
})

test('reaches the shop', async ({ page }) => {
  await page.goto('http://127.0.0.1:9/')
})

test('says which browser it is', async ({ page, browserName }) => {
  await expect(page.locator('h1')).toHaveText(`Shop in ${browserName}`)
})
