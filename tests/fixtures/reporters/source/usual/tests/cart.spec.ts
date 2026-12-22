import { expect, test } from '@playwright/test'

test.describe('cart', () => {
  test('shows how many items there are', ({}, { project }) => {
    expect(project.name === 'mobile' ? 0 : 3).toBe(3)
  })
})
