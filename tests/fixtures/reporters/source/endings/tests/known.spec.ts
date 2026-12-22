import { expect, test } from '@playwright/test'

test.fail('a known bug that is still there', () => {
  expect(1).toBe(2)
})

test.fail('a known bug that is gone', () => {
  expect(1).toBe(1)
})

test('', () => {
  expect(1).toBe(1)
})
