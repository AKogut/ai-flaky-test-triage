import { afterAll, expect, it } from 'vitest'

afterAll(() => {
  throw new Error('could not close the connection')
})

it('passes', () => {
  expect(1).toBe(1)
})
