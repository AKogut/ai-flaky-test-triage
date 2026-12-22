import { test } from '@playwright/test'

test('is stopped by the failure of the other one', async () => {
  await new Promise((done) => setTimeout(done, 10_000))
})
