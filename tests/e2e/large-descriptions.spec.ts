import { expect, stored, test } from './fixtures.js'

/**
 * Descriptions longer than the server stores, sent straight to the API.
 *
 * Notes on this spec are in `tests/e2e/README.md`.
 */

const PATH = '/api/tasks/1'

test('refuses a description a little over the limit', async ({ request, db }) => {
  const before = stored(db)

  const response = await request.patch(PATH, { data: { description: 'x'.repeat(2_001) } })

  expect(response.status()).toBe(400)
  expect(stored(db)).toEqual(before)
})

test('refuses a pasted log file with a client error', async ({ request, db }) => {
  const before = stored(db)

  const response = await request.patch(PATH, { data: { description: 'x'.repeat(70_000) } })

  expect(stored(db)).toEqual(before)
  expect(response.status()).toBeGreaterThanOrEqual(400)
  expect(response.status()).toBeLessThan(500)
})
