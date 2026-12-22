import { expect, test } from '@playwright/test'

test('fails while the other one runs', async () => {
  await new Promise((done) => setTimeout(done, 1_000))
  expect(1).toBe(2)
})
