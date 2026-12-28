import { describe, expect, it } from 'vitest'
import { flakyDebt } from './debt.js'
import type { TriagedTest } from './pipeline.js'

const triaged = (testId: string, unstableSince?: string, classified = true): TriagedTest => ({
  test: {
    result: {
      testId,
      title: testId,
      file: 'tests/e2e/board.spec.ts',
      status: 'failed',
      attempts: 1,
      flakyWithinRun: false,
      durationMs: 12,
      annotations: [],
    },
    signal: {
      testId,
      flakinessScore: 0.5,
      consecutiveFailures: 1,
      totalRuns: 20,
      firstSeenAt: '2026-05-01T00:00:00.000Z',
      lastPassedAt: null,
      statusHistory: 'PFPF',
      isNew: false,
      ...(unstableSince === undefined ? {} : { unstableSince }),
    },
  },
  ...(classified
    ? {
        classification: {
          owner: 'test_code',
          determinism: 'intermittent',
          confidence: 0.7,
          reasoning: 'the locator matches two rows',
          evidence: ['x'],
        },
      }
    : { unclassified: { reason: 'budget', detail: 'the run reached its token budget' } }),
})

describe('flaky debt', () => {
  it('is empty when no test was unstable before this run', () => {
    expect(flakyDebt([triaged('a'), triaged('b')])).toEqual({ count: 0, total: 2, rows: [] })
  })

  it('is empty for a run with nothing to triage', () => {
    expect(flakyDebt([])).toEqual({ count: 0, total: 0, rows: [] })
  })

  it('counts every test of a finding, and gives each its own history', () => {
    const finding = { ...triaged('a', '2026-06-03T10:00:00.000Z'), alsoIn: [triaged('b').test] }
    expect(flakyDebt([finding])).toMatchObject({ count: 1, total: 2, rows: [{ testId: 'a' }] })
  })

  it('counts the tests that carry a date, out of every test in the report', () => {
    const debt = flakyDebt([
      triaged('a', '2026-06-03T10:00:00.000Z'),
      triaged('b'),
      triaged('c', '2026-07-01T00:00:00.000Z'),
    ])
    expect(debt.count).toBe(2)
    expect(debt.total).toBe(3)
  })

  it('carries what the report shows for each', () => {
    expect(flakyDebt([triaged('a', '2026-06-03T10:00:00.000Z')]).rows).toEqual([
      {
        testId: 'a',
        unstableSince: '2026-06-03T10:00:00.000Z',
        totalRuns: 20,
        statusHistory: 'PFPF',
      },
    ])
  })

  it('lists the oldest first, and tests of one age by id', () => {
    const debt = flakyDebt([
      triaged('d', '2026-07-01T00:00:00.000Z'),
      triaged('c', '2026-06-03T10:00:00.000Z'),
      triaged('a', '2026-07-01T00:00:00Z'),
      triaged('b', '2026-07-01T00:00:00.000Z'),
    ])
    expect(debt.rows.map((row) => row.testId)).toEqual(['c', 'a', 'b', 'd'])
  })

  it('includes a test the classifier never reached', () => {
    const debt = flakyDebt([triaged('a', '2026-06-03T10:00:00.000Z', false)])
    expect(debt.count).toBe(1)
  })

  it('leaves the rows it was given in their order', () => {
    const rows = [triaged('b', '2026-07-01T00:00:00Z'), triaged('a', '2026-06-01T00:00:00Z')]
    flakyDebt(rows)
    expect(rows.map((row) => row.test.result.testId)).toEqual(['b', 'a'])
  })
})
