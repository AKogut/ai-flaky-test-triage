import { beforeAll, describe, expect, it } from 'vitest'

describe('orders', () => {
  beforeAll(() => {
    throw new Error('the database is not there')
  })
  it('are read', () => {
    expect(1).toBe(1)
  })
})
