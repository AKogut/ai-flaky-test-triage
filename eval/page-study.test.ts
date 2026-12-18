import { CassetteTransport, MODEL_CONFIG, triage, triageOptions } from '@sentra/agents'
import { loadPrompt } from '@sentra/prompts'
import { describe, expect, it } from 'vitest'
import { headline } from './ablation.js'
import { unreachable } from './classifier.js'
import { listFixtures, loadPayload } from './dataset.js'
import { CHOSEN_MODEL, difference } from './model-tier.js'
import { DEFAULTS, DEFAULT_SAMPLES, evaluate, type Evaluation } from './run-eval.js'
import { sliceOf } from './slices.js'

/**
 * The numbers in "The page in triage" (docs/eval-methodology.md), from the answers
 * they were read from (#425).
 *
 * `triage.v3` is not in force, so nothing else replays its answers, and no check
 * would notice an edit to the prompt they were given to. This one does: another
 * wording asks another question, and there is no answer to it here.
 */

const VERSION = 'triage.v3'
const recorded = () =>
  new CassetteTransport(unreachable(), { mode: 'replay', dir: 'eval/page-study/answers' })

const scored = (over: Parameters<typeof evaluate>[1]): Promise<Evaluation> =>
  evaluate(
    { ...DEFAULTS, classifier: 'agent', samples: DEFAULT_SAMPLES.agent },
    { env: { SENTRA_REPLAY: '1' }, ...over },
  )

const [before, after] = await Promise.all([
  scored({ promptVersion: 'triage.v2', model: CHOSEN_MODEL }),
  scored({ promptVersion: VERSION, model: CHOSEN_MODEL, transport: recorded() }),
])

const flat = (text: string): string => text.replace(/\s+/g, ' ')
const BLOCK = /\[BEGIN UNTRUSTED DATA: pageSnapshot\]([^]*?)\[END UNTRUSTED DATA/

/** For one fixture, the quotes of each answer that are in the page and nowhere else in the request. */
async function quotesOfThePage(name: string): Promise<string[][]> {
  const { system } = loadPrompt(VERSION)
  const { payload } = loadPayload(name)
  return Promise.all(
    Array.from({ length: DEFAULT_SAMPLES.agent }, async (_, sample) => {
      const call = { system, promptVersion: VERSION, sample }
      const { prompt } = triageOptions(payload, call).options
      const page = flat(BLOCK.exec(prompt)?.[1] ?? '')
      const rest = flat(prompt.replace(BLOCK, ''))
      const { classification } = await triage(payload, { ...call, transport: recorded() })
      return classification.evidence
        .map((quote) => flat(quote).trim())
        .filter((quote) => page.includes(quote) && !rest.includes(quote))
    }),
  )
}

describe('the page in triage, as measured', () => {
  const pageOf = (name: string) => loadPayload(name).payload.subject.result.error?.page
  const dev = listFixtures().filter((name) => sliceOf(name) === 'dev')

  it('was asked of the model triage runs on', () => {
    expect(MODEL_CONFIG.models.triage).toBe(CHOSEN_MODEL)
    expect(after.classifier).toMatchObject({ promptVersion: VERSION, model: CHOSEN_MODEL })
  })

  it('lost one fixture of 39 and gained none, so the first condition fails', () => {
    const { onlyAgent, onlyBaseline, n } = difference(after, before, 'all')
    expect({ lost: onlyBaseline, gained: onlyAgent, n }).toEqual({ lost: 1, gained: 0, n: 39 })
  })

  it('lost it on a failure that has no page', () => {
    const right = (evaluation: Evaluation) =>
      headline(evaluation)
        .filter(
          ({ judgement: { predicted, actual } }) =>
            predicted.owner === actual.owner && predicted.determinism === actual.determinism,
        )
        .map(({ judgement }) => judgement.name)
    const kept = new Set(right(after))
    const lost = right(before).filter((name) => !kept.has(name))
    expect(lost).toEqual(['delete-resurrected-by-in-flight-refetch'])
    expect(lost.map(pageOf)).toEqual([undefined])
  })

  /** That none of them says what pressed the filter is a reading, and no pattern can make it. */
  it('shows the pressed filter to every answer about the test that pressed it', async () => {
    const quotes = await quotesOfThePage('top-row-missing-after-it-is-completed')
    expect(quotes).toHaveLength(5)
    for (const answer of quotes) expect(answer).toContain('button "Completed" [pressed]')
  })

  it('is quoted on 6 of the 8 whole pages, so the fourth condition holds', async () => {
    const whole = dev.filter((name) => pageOf(name)?.startsWith('- main'))
    const used = await Promise.all(
      whole.map(
        async (name) => (await quotesOfThePage(name)).filter((quotes) => quotes.length > 0).length,
      ),
    )
    expect(whole).toHaveLength(8)
    expect(used.filter((answers) => answers >= 3)).toHaveLength(6)
  })
})
