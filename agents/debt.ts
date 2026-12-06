import type { TriagedTest } from './pipeline.js'

export interface DebtRow {
  testId: string
  unstableSince: string
  totalRuns: number
  statusHistory: string
}

export interface FlakyDebt {
  count: number
  total: number
  rows: DebtRow[]
}

const byAgeThenId = (a: DebtRow, b: DebtRow): number => {
  const age = Date.parse(a.unstableSince) - Date.parse(b.unstableSince)
  if (age !== 0) return age
  return a.testId < b.testId ? -1 : 1
}

export function flakyDebt(triaged: readonly TriagedTest[]): FlakyDebt {
  const rows: DebtRow[] = []
  for (const { test } of triaged) {
    const { unstableSince, totalRuns, statusHistory } = test.signal
    if (unstableSince === undefined) continue
    rows.push({ testId: test.result.testId, unstableSince, totalRuns, statusHistory })
  }
  rows.sort(byAgeThenId)
  return { count: rows.length, total: triaged.length, rows }
}
