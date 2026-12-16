import { CassetteTransport, triage } from '@sentra/agents'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { describe, expect, it } from 'vitest'
import { unreachable } from './classifier.js'
import { listFixtures, loadPayload } from './dataset.js'
import { inSlice } from './slices.js'

/**
 * How often the agent quotes something it was not shown.
 *
 * The schema makes the model give evidence, and an invented quotation reads
 * exactly like a real one. The triage agent checks every fragment against its
 * own input and reports the ones it cannot find; this is that rate over the
 * recorded answers, so the figure in docs/eval-methodology.md has something
 * behind it.
 *
 * Both numbers are pinned. The zero is the claim. The count is what stops the
 * zero from holding because nothing was quoted, and it moves when the cassettes
 * are recorded again, which is when the document needs reading again too.
 *
 * Development slice only. Asking this of the held-out fixtures would be looking
 * at them.
 */
const SAMPLES = 5

describe('the evidence in the recorded answers', () => {
  it('is all in the text the model was shown', async () => {
    const prompt = loadPrompt(CURRENT_PROMPT.triage)
    const transport = new CassetteTransport(unreachable(), { mode: 'replay' })

    let answers = 0
    let quoted = 0
    const invented: string[] = []

    for (const name of listFixtures().filter((fixture) => inSlice(fixture, 'dev'))) {
      const { payload } = loadPayload(name)
      for (let sample = 0; sample < SAMPLES; sample += 1) {
        const result = await triage(payload, {
          transport,
          system: prompt.system,
          promptVersion: prompt.version,
          sample,
        })
        answers += 1
        quoted += result.classification.evidence.length
        invented.push(...result.unverifiedEvidence.map((quote) => `${name}: ${quote}`))
      }
    }

    expect(invented).toEqual([])
    expect({ answers, quoted }).toEqual({ answers: 200, quoted: 1117 })
  })
})
