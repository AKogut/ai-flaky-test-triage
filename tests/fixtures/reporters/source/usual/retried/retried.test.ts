import { expect, it } from 'vitest'

let runs = 0

it('passes the second time', { retry: 2 }, () => {
  runs += 1
  expect(runs).toBe(2)
})

it('never passes', { retry: 1 }, () => {
  expect(1).toBe(2)
})

it.fails('is expected to fail', () => {
  expect(1).toBe(2)
})
