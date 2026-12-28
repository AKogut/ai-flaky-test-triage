import { testsOf, type Finding } from './findings.js'

interface DebtRow {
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

export function flakyDebt(triaged: readonly Finding[]): FlakyDebt {
  const rows: DebtRow[] = []
  // Every test of a finding, because each has a history of its own.
  const tests = testsOf(triaged)
  for (const test of tests) {
    const { unstableSince, totalRuns, statusHistory } = test.signal
    if (unstableSince === undefined) continue
    rows.push({ testId: test.result.testId, unstableSince, totalRuns, statusHistory })
  }
  rows.sort(byAgeThenId)
  return { count: rows.length, total: tests.length, rows }
}
