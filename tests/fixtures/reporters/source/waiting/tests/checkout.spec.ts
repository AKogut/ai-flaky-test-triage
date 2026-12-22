import { expect, test } from '@playwright/test'
import { Checkout } from '../pages/checkout.js'

test('waits for a page that never comes', async ({ page }) => {
  await page.setContent('<h1>Your information</h1>')
  await new Checkout(page).waitForOverview()
})

test('has two things wrong', () => {
  expect.soft('Lamp').toBe('Desk')
  expect.soft(1).toBe(2)
})
