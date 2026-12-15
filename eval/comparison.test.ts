import { describe, expect, it } from 'vitest'
import {
  controlOf,
  jointCorrect,
  outcomeOf,
  pairedDifference,
  pairedInterval,
  renderComparison,
  renderQuadrantComparison,
} from './comparison.js'
import { score, wilsonInterval, type Judgement } from './metrics.js'

const RIGHT = { owner: 'app_code', determinism: 'intermittent' } as const
const WRONG = { owner: 'test_code', determinism: 'deterministic' } as const

/** One judgement per character: `1` is right on both axes, `0` wrong on both. */
const run = (marks: string): Judgement[] =>
  [...marks].map((mark, i) => ({
    name: `fixture-${String(i)}`,
    predicted: mark === '1' ? RIGHT : WRONG,
    actual: RIGHT,
  }))

describe('pairedInterval', () => {
  it('reproduces the worked example published with the method', () => {
    // Newcombe 1998, method 10, for the paired table 36 / 12 / 2 / 0.
    const { lower, upper } = pairedInterval(36, 12, 2, 0)
    expect(lower).toBeCloseTo(0.0569, 4)
    expect(upper).toBeCloseTo(0.3404, 4)
  })

  it('mirrors itself when the two classifiers swap places', () => {
    const forward = pairedInterval(20, 15, 4, 11)
    const back = pairedInterval(20, 4, 15, 11)
    expect(back.lower).toBeCloseTo(-forward.upper, 12)
    expect(back.upper).toBeCloseTo(-forward.lower, 12)
  })

  it('is tighter when the two agree on more of the fixtures', () => {
    // The same two accuracies, 20 and 10 of 31, reached with and without overlap.
    const width = (i: { lower: number; upper: number }): number => i.upper - i.lower
    expect(width(pairedInterval(10, 10, 0, 11))).toBeLessThan(width(pairedInterval(0, 20, 10, 1)))
  })

  it('never claims more than the whole scale, and says nothing about no fixtures', () => {
    expect(pairedInterval(0, 30, 0, 0).upper).toBe(1)
    expect(pairedInterval(0, 0, 30, 0).lower).toBe(-1)
    expect(pairedInterval(0, 0, 0, 0)).toEqual({ lower: -1, upper: 1 })
  })

  it('always contains the difference it was measured from', () => {
    for (let both = 0; both <= 6; both++)
      for (let a = 0; a <= 6 - both; a++)
        for (let b = 0; b <= 6 - both - a; b++) {
          const { lower, upper } = pairedInterval(both, a, b, 6 - both - a - b)
          expect(lower).toBeLessThanOrEqual((a - b) / 6)
          expect(upper).toBeGreaterThanOrEqual((a - b) / 6)
        }
  })
})

describe('pairedDifference', () => {
  it('counts which classifier was right on each fixture', () => {
    expect(pairedDifference(run('1100'), run('1010'), jointCorrect)).toMatchObject({
      n: 4,
      both: 1,
      onlyAgent: 1,
      onlyBaseline: 1,
      neither: 1,
      point: 0,
    })
  })

  it('refuses two runs over different fixtures', () => {
    // A delta between two datasets would look exactly like a result.
    expect(() => pairedDifference(run('11'), run('1'), jointCorrect)).toThrow('same fixtures')
    expect(() => pairedDifference(run('11'), run('11').reverse(), jointCorrect)).toThrow(
      'fixture-0 is paired with fixture-1',
    )
  })
})

describe('the verdict', () => {
  const verdict = (agent: string, baseline: string) =>
    outcomeOf(pairedDifference(run(agent), run(baseline), jointCorrect))

  it('needs the whole interval on one side of zero', () => {
    expect(verdict('1'.repeat(20), '0'.repeat(20))).toBe('agent')
    expect(verdict('0'.repeat(20), '1'.repeat(20))).toBe('baseline')
    expect(verdict('1'.repeat(20), '1'.repeat(20))).toBe('undecided')
  })

  it('does not call a one-fixture lead a win', () => {
    expect(verdict('11111111110000000000', '11111111100000000000')).toBe('undecided')
  })
})

describe('the rendered comparison', () => {
  const render = (agent: string, baseline: string): string =>
    renderComparison(score(run(agent)), run(agent), controlOf(run(baseline)))

  it('says in words who won, including when it is the baseline', () => {
    expect(render('1'.repeat(20), '0'.repeat(20))).toContain('**The agent beats the baseline')
    expect(render('0'.repeat(20), '1'.repeat(20))).toContain('**The baseline beats the agent')
    expect(render('10', '01')).toContain('**Neither classifier is shown to be better')
  })

  it('puts both accuracies and the delta on the joint row', () => {
    const row = render('1100', '1000')
      .split('\n')
      .find((line) => line.includes('joint accuracy**'))
    const { lower, upper } = wilsonInterval(2, 4)
    expect(row).toContain(`50.0% [${(lower * 100).toFixed(1)}–${(upper * 100).toFixed(1)}]`)
    expect(row).toContain('+25.0pp [')
  })

  it('shows both classifiers in every quadrant, and no accuracy where there are no fixtures', () => {
    const table = renderQuadrantComparison(run('1100'), controlOf(run('1000')))
    const hard = table.split('\n').find((line) => line.includes('**`app_code` + `intermittent`**'))
    expect(hard).toMatch(/\| +4 \| +1 — 25\.0% .* \| +2 — 50\.0% /)
    expect(table).toMatch(/`test_code` \+ `deterministic` +\| +0 \| +n\/a \| +n\/a \|/)
  })
})
