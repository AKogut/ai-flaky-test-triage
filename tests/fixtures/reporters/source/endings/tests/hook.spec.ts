import { expect, test } from '@playwright/test'

test.describe('with a hook that throws', () => {
  test.beforeAll(() => {
    throw new Error('the database is not there')
  })

  test('is given the error of the hook', () => {
    expect(1).toBe(1)
  })

  test('never ran', () => {
    expect(1).toBe(1)
  })
})
