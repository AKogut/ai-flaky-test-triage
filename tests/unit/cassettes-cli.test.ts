import { readFileSync } from 'node:fs'
import {
  cassetteKey,
  listCassettes,
  resolveMode,
  type Cassette,
  type Expectation,
  type ModelRequest,
  type Transport,
} from '@sentra/agents'
import {
  ABLATION_DEFAULTS,
  ablationRun,
  CHOSEN_MODEL,
  listFixtures,
  REFERENCE_MODEL,
  tierRun,
  type TierModel,
} from '@sentra/eval'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { describe, expect, it, vi } from 'vitest'
import {
  ablationExpectations,
  CONFIRMATION_PURCHASES,
  datasetExpectations,
  demoExpectations,
  main as check,
  TIER_PURCHASES,
  tierExpectations,
  withCorrections,
} from '../../scripts/cassettes.js'
import { main as record, type DemoRecording } from '../../scripts/record.js'

const read = (path: string): string => readFileSync(path, 'utf8')

const VALID = {
  owner: 'app_code',
  determinism: 'intermittent',
  confidence: 0.5,
  reasoning: 'x',
  evidence: ['y'],
}

const asCassette = (request: ModelRequest, raw: unknown = VALID): Cassette => ({
  key: cassetteKey(request),
  promptVersion: request.promptVersion,
  model: request.model,
  recordedAt: '2026-08-12',
  sample: request.sample ?? 0,
  request: {
    effort: request.effort,
    maxTokens: request.maxTokens,
    schemaName: request.schemaName,
    schemaDigest: 'digest',
    system: request.system.split('\n'),
    prompt: request.prompt.split('\n'),
  },
  inputTokens: 100,
  response: {
    raw,
    stopReason: 'end_turn',
    model: request.model,
    usage: { inputTokens: 100, outputTokens: 20 },
  },
})

const keysOf = (rows: readonly Expectation[]): string[] =>
  rows.map((row) => cassetteKey(row.request))

const agentsAsked = (rows: readonly Expectation[]): string[] =>
  rows.map((row) => row.request.schemaName)

const committed = listCassettes()
const dataset = datasetExpectations()
const demo = await demoExpectations(read, committed)
const ablation = ablationExpectations([...dataset, ...demo])

/**
 * A complete set: every dataset request answered by a stand-in, and the demo by
 * its own recordings, since the later questions of the demo quote the earlier
 * answers and a stand-in would lead to questions nobody recorded.
 */
const complete = (): Cassette[] => {
  const wanted = new Set(keysOf(demo))
  return [
    ...dataset.map((row) => asCassette(row.request)),
    ...committed.filter(({ key }) => wanted.has(key)),
  ]
}

describe('what the check expects of the dataset', () => {
  it('asks for every sample the harness runs by default', () => {
    const perFixture = new Map<string, number>()
    for (const row of dataset) {
      const name = row.source.split(' ')[1] ?? ''
      perFixture.set(name, (perFixture.get(name) ?? 0) + 1)
    }
    expect([...new Set(perFixture.values())]).toEqual([5])
  })

  it('names the current triage prompt on every request', () => {
    expect([...new Set(dataset.map((row) => row.request.promptVersion))]).toEqual([
      CURRENT_PROMPT.triage,
    ])
  })

  /**
   * The property that makes this check worth having rather than a second
   * implementation of the pipeline. The keys it expects are the keys the agent
   * would actually request — asserted by running the agent against a transport
   * that records what it was handed, and comparing.
   */
  // Builds every expected request again and runs the agent: 0.6s on an ordinary
  // run, 3.8s on a busy machine.
  it('is the key the agent would really send', { timeout: 30_000 }, async () => {
    const { triage } = await import('@sentra/agents')
    const { loadPayload, listFixtures } = await import('@sentra/eval')

    const sent: ModelRequest[] = []
    const transport: Transport = {
      countInputTokens: () => Promise.resolve(10),
      send: (request) => {
        sent.push(request)
        return Promise.resolve({
          raw: VALID,
          stopReason: 'end_turn',
          model: request.model,
          usage: { inputTokens: 10, outputTokens: 5 },
        })
      },
    }

    const name = listFixtures()[0] ?? ''
    const prompt = loadPrompt(CURRENT_PROMPT.triage)
    await triage(loadPayload(name).payload, {
      transport,
      system: prompt.system,
      promptVersion: prompt.version,
      sample: 3,
    })

    const predicted = new Set(keysOf(datasetExpectations()))
    expect(sent).toHaveLength(1)
    expect(sent.map((request) => predicted.has(cassetteKey(request)))).toEqual([true])
  })
})

/**
 * The demo asks in a chain: a root-cause request quotes the verdict, and a fix
 * request quotes the hypothesis. So what is expected depends on what is recorded.
 */
describe('what the check expects of the demo', () => {
  it('is an answer from each of the three agents, under its own prompt', () => {
    expect(new Set(demo.map((row) => row.request.promptVersion))).toEqual(
      new Set(Object.values(CURRENT_PROMPT)),
    )
    expect(demo.every((row) => row.source.startsWith('demo '))).toBe(true)
  })

  /** Otherwise a threshold that moved would leave the demo without an answer. */
  it('covers every application verdict, whatever its confidence', () => {
    const answers = new Map(committed.map(({ key, response }) => [key, response.raw]))
    const application = demo.filter((row) => {
      const raw = answers.get(cassetteKey(row.request)) as { owner?: string } | undefined
      return raw?.owner === 'app_code'
    })
    expect(application.length).toBeGreaterThan(0)
    // A correction is the second half of a question that was already counted.
    const asked = agentsAsked(
      demo.filter(({ request }) => !request.prompt.includes('did not match the required schema')),
    )
    expect(asked.filter((name) => name === 'root_cause')).toHaveLength(application.length)
    expect(asked.filter((name) => name === 'fix_suggestion')).toHaveLength(application.length)
  })

  it('is only the verdicts when none of them is recorded', async () => {
    const first = await demoExpectations(read, [])
    expect(new Set(agentsAsked(first))).toEqual(new Set(['classification']))
  })

  /** The chain stops at the first question without an answer, and that one is reported. */
  it('stops at the hypothesis that is not recorded, and names it', async () => {
    const verdicts = committed.filter(({ request }) => request.schemaName === 'classification')
    const asked = agentsAsked(await demoExpectations(read, verdicts))
    expect(asked).toContain('root_cause')
    expect(asked).not.toContain('fix_suggestion')
  })

  /**
   * Mirrors what the demo does. If the check assumed a source the demo cannot
   * read, every demo key would differ and the check would report failures that
   * only exist inside itself.
   */
  it('gives up on an unreadable test source exactly as the demo does', async () => {
    const withoutSources = (path: string): string => {
      if (path.includes('sources')) throw new Error('ENOENT')
      return readFileSync(path, 'utf8')
    }
    const without = await demoExpectations(withoutSources, committed)
    const verdicts = demo.filter((row) => row.request.schemaName === 'classification')
    expect(without).toHaveLength(verdicts.length)
    expect(keysOf(without)).not.toEqual(keysOf(verdicts))
  })
})

/**
 * The ablation is recorded by a command of its own, some time after the dataset
 * or never. So its requests are known before they are expected.
 */
describe('what the check expects of the ablation', () => {
  it('is what the study has to buy once the dataset is recorded', () => {
    const answered = new Set(keysOf([...dataset, ...demo]))
    const asked = ablationRun(ABLATION_DEFAULTS).parts.flatMap(({ requests }) =>
      requests.map(({ request }) => cassetteKey(request)),
    )
    const own = new Set(asked.filter((key) => !answered.has(key)))
    expect(new Set(keysOf(ablation))).toEqual(own)
    expect(ablation).toHaveLength(own.size)
    expect(ablation.length).toBeGreaterThan(0)
  })

  it('names the variant, the fixture and the sample', () => {
    expect(ablation[0]?.source).toMatch(/^ablation No history: \S+ #0$/)
    // The full context is the dataset's own run, so none of it is the ablation's.
    expect(ablation.some(({ source }) => source.includes('Full context'))).toBe(false)
  })
})

// Most of these build every expected request and then run the check, which
// builds them again: 1s on an ordinary run, 7.4s on a busy machine.
describe('the check', { timeout: 30_000 }, () => {
  it('passes and says why when nothing is recorded', async () => {
    const lines: string[] = []
    expect(await check({ read, cassettes: () => [], log: (m) => lines.push(m) })).toBe(0)
    expect(lines.join('')).toContain('nothing to go stale')
  })

  it('passes when every expected recording is present', async () => {
    expect(await check({ read, cassettes: complete, log: () => undefined })).toBe(0)
  })

  const failure = async (cassettes: Cassette[]): Promise<string> => {
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    try {
      expect(await check({ read, cassettes: () => cassettes, log: () => undefined })).toBe(1)
    } finally {
      spy.mockRestore()
    }
    return errors.join('')
  }

  it('fails, loudly, when one is missing', async () => {
    const text = await failure(complete().slice(1))
    expect(text).toContain('Missing')
    expect(text).toContain('npm run cassettes:record')
  })

  /** The whole dataset is not asked again for the sake of one hypothesis. */
  it('asks for the demo alone when a hypothesis is missing', async () => {
    const text = await failure(
      complete().filter(({ request }) => request.schemaName !== 'root_cause'),
    )
    expect(text).toContain('demo root_cause request')
    expect(text).toContain('npm run cassettes:record -- --demo')
  })

  /**
   * An answer the schema rejects makes the agent ask again, so the recording of
   * the second answer is wanted as much as the first. Run through the agent
   * itself, so the two cannot disagree about what the second request says.
   */
  it('expects the correction behind an answer the schema rejected', async () => {
    const { triage } = await import('@sentra/agents')
    const { loadPayload, listFixtures } = await import('@sentra/eval')

    const sent: ModelRequest[] = []
    const transport: Transport = {
      countInputTokens: () => Promise.resolve(10),
      send: (request) => {
        sent.push(request)
        return Promise.resolve({
          raw: sent.length === 1 ? { ...VALID, confidence: 7 } : VALID,
          stopReason: 'end_turn',
          model: request.model,
          usage: { inputTokens: 10, outputTokens: 5 },
        })
      },
    }
    const prompt = loadPrompt(CURRENT_PROMPT.triage)
    await triage(loadPayload(listFixtures()[0] ?? '').payload, {
      transport,
      system: prompt.system,
      promptVersion: prompt.version,
      sample: 0,
    })
    const [first, second] = sent
    if (first === undefined || second === undefined) throw new Error('expected two requests')

    const rejected = asCassette(first, { ...VALID, confidence: 7 })
    const others = complete().filter(({ key }) => key !== rejected.key)

    expect(
      await check({
        read,
        cassettes: () => [...others, rejected, asCassette(second)],
        log: () => undefined,
      }),
    ).toBe(0)

    const chain = withCorrections([{ source: 'eval a #0', request: first }], [rejected])
    expect(chain.map(({ source }) => source)).toEqual(['eval a #0', 'eval a #0, correction 1'])
    await failure([...others, rejected])
  })

  describe('and the ablation', () => {
    const study = (): Cassette[] => ablation.map((row) => asCassette(row.request))

    const passing = async (cassettes: Cassette[]): Promise<string> => {
      const lines: string[] = []
      const code = await check({ read, cassettes: () => cassettes, log: (m) => lines.push(m) })
      expect(code).toBe(0)
      return lines.join('')
    }

    it('passes while none of it is recorded, and says so', async () => {
      const text = await passing(complete())
      expect(text).toContain('present and current')
      expect(text).toContain("The agent's ablation is not recorded yet")
      expect(text).toContain(`none of its own ${String(ablation.length)} request(s)`)
      expect(text).toContain('npm run eval:ablation -- --estimate')
    })

    it('counts it with the rest once all of it is recorded', async () => {
      const text = await passing([...complete(), ...study()])
      const expected = complete().length + ablation.length
      expect(text).toContain(`All ${String(expected)} expected cassette(s)`)
      expect(text).not.toContain('not recorded yet')
    })

    /** The state an interrupted recording leaves, and a fixture added after the study. */
    it.each([
      ['one answer is all there is', (): Cassette[] => study().slice(0, 1)],
      ['one answer is all that is missing', (): Cassette[] => study().slice(1)],
    ])('fails when %s, and asks for the ablation alone', async (_case, recorded) => {
      const text = await failure([...complete(), ...recorded()])
      expect(text).toContain(
        `Missing — replay fails on these (${String(ablation.length - recorded().length)})`,
      )
      expect(text).toMatch(/ablation [^:]+: \S+ #\d/)
      expect(text).toContain('SENTRA_RECORD=1 npm run eval:ablation -- --batch')
      expect(text).not.toContain('cassettes:record')
      expect(text).not.toContain('not recorded yet')
    })

    it('expects the correction behind an answer of it the schema rejected', async () => {
      const [first, ...rest] = study()
      const request = ablation[0]?.request
      if (first === undefined || request === undefined) throw new Error('the ablation is empty')
      const rejected = asCassette(request, { ...VALID, confidence: 7 })
      const text = await failure([...complete(), ...rest, rejected])
      expect(text).toMatch(/ablation No history: \S+ #0, correction 1/)

      const second = withCorrections([{ source: 'x', request }], [rejected])[1]?.request
      if (second === undefined) throw new Error('expected a correction')
      await passing([...complete(), ...rest, rejected, asCassette(second)])
    })

    /**
     * Only what the withheld variants are told has changed. The study has to be
     * bought again, the dataset does not, and its old answers are in the way.
     */
    it('fails on answers to a wording it no longer uses, without asking for the dataset', async () => {
      const old = ablation.map((row) =>
        asCassette({ ...row.request, prompt: `${row.request.prompt}\nan older wording` }),
      )
      const text = await failure([...complete(), ...old])
      expect(text).toContain(`nothing asks for them (${String(ablation.length)})`)
      expect(text).toContain('Delete these files')
      expect(text).toContain("The agent's ablation is not recorded yet")
      expect(text).not.toContain('cassettes:record')
    })
  })

  /**
   * A purchase per model, so one of them can be recorded while the other is not.
   * The model triage runs on is not one of them: its answers are the dataset's.
   */
  describe('and the model tier study', () => {
    const kept = REFERENCE_MODEL
    const mid = 'claude-sonnet-5-5'
    const answers = (model: TierModel): Cassette[] =>
      tierExpectations(model).map((row) => asCassette(row.request))
    const held = tierExpectations(kept, 'holdout')

    const passing = async (cassettes: Cassette[]): Promise<string> => {
      const lines: string[] = []
      const code = await check({ read, cassettes: () => cassettes, log: (m) => lines.push(m) })
      expect(code).toBe(0)
      return lines.join('')
    }

    it('expects of a model the run that study buys, the model in use left out', () => {
      const planned = tierRun(kept).parts.flatMap(({ requests }) => requests)
      const expected = tierExpectations(kept)
      expect(keysOf(expected)).toEqual(planned.map(({ request }) => cassetteKey(request)))
      expect(new Set(expected.map(({ request }) => request.model))).toEqual(new Set([kept]))
      const own = new Set(keysOf(expected))
      expect(keysOf([...dataset, ...demo, ...ablation]).filter((key) => own.has(key))).toEqual([])
    })

    it('leaves out the chosen model, whose answers are the dataset’s since triage runs on it', () => {
      expect(TIER_PURCHASES).toEqual([kept, mid])
      expect(CONFIRMATION_PURCHASES).toEqual([kept])
      const asked = new Set(keysOf(dataset))
      const chosen = (['dev', 'holdout'] as const).flatMap((slice) =>
        keysOf(tierExpectations(CHOSEN_MODEL, slice)),
      )
      expect(new Set(chosen)).toEqual(asked)
    })

    it('passes while no model is recorded, and says which', async () => {
      const text = await passing(complete())
      expect(text).toContain(`no answer of ${kept} or ${mid} here`)
      expect(text).toContain('npm run eval:model-tier -- --estimate')
    })

    it('counts the answers of a model once all of them are recorded', async () => {
      const recorded = answers(kept)
      const text = await passing([...complete(), ...recorded])
      expect(text).toContain(`All ${String(complete().length + recorded.length)} expected`)
      expect(text).toContain(`no answer of ${mid} here`)
      const confirmed = held.map((row) => asCassette(row.request))
      expect(
        await passing([...complete(), ...recorded, ...answers(mid), ...confirmed]),
      ).not.toContain('model tier study')
    })

    /** The same model, bought by another command (#397). */
    it('takes the held-out answers of the larger model for a purchase of its own', async () => {
      const { requests = [] } = tierRun(kept, undefined, 'holdout').parts[0] ?? {}
      expect(keysOf(held)).toEqual(requests.map(({ request }) => cassetteKey(request)))
      expect(held.length).toBeGreaterThan(0)
      expect(held.length).toBeLessThan(listFixtures().length * 5)

      const before = await passing([...complete(), ...answers(kept)])
      expect(before).toContain(`has not asked ${kept} about the held-out fixtures`)
      expect(before).toContain(
        `npm run eval:model-tier -- --slice=holdout --model=${kept} --estimate`,
      )

      const some = held.slice(1).map((row) => asCassette(row.request))
      const text = await failure([...complete(), ...answers(kept), ...some])
      expect(text).toContain('Missing — replay fails on these (1)')
      expect(text).toContain(
        `SENTRA_RECORD=1 npm run eval:model-tier -- --model=${kept} --slice=holdout --batch`,
      )
      expect(text).not.toContain(`--model=${kept} --batch`)
    })

    it('fails when a model is recorded in part, and asks for that model alone', async () => {
      const recorded = answers(kept)
      const text = await failure([...complete(), ...recorded.slice(1)])
      expect(text).toContain('Missing — replay fails on these (1)')
      expect(text).toMatch(new RegExp(`model-tier ${kept}: \\S+ #0`))
      expect(text).toContain(`SENTRA_RECORD=1 npm run eval:model-tier -- --model=${kept} --batch`)
      expect(text).not.toContain(`--model=${mid}`)
      expect(text).not.toContain('cassettes:record')
    })

    it('expects the correction behind an answer of it the schema rejected', async () => {
      const [first, ...rest] = tierExpectations(kept)
      if (first === undefined) throw new Error('the study is empty')
      const others = rest.map((row) => asCassette(row.request))
      const rejected = asCassette(first.request, { ...VALID, confidence: 7 })
      expect(await failure([...complete(), ...others, rejected])).toContain('#0, correction 1')

      const second = withCorrections([first], [rejected])[1]?.request
      if (second === undefined) throw new Error('expected a correction')
      expect(second.model).toBe(kept)
      await passing([...complete(), ...others, rejected, asCassette(second)])
    })
  })

  /**
   * The failure the whole check exists for: a prompt reworded, every recording
   * silently answering a question nobody asks any more.
   */
  it('fails when the recordings answer a prompt that no longer exists', async () => {
    const stale = [...dataset, ...demo].map((row) =>
      asCassette({ ...row.request, system: 'an older wording of the rubric' }),
    )
    expect(await failure(stale)).toContain('Orphaned')
  })
})

describe('the recorder', () => {
  /**
   * The only script in the repository that costs money, so it refuses to guess.
   * A recording run that quietly recorded nothing is worse than one that did not
   * start.
   */
  it('refuses to start without credentials', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(await record({ env: { SENTRA_REPLAY: '1' }, log: () => undefined })).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('records the dataset and the demo, in that order, in one run', async () => {
    const steps: string[] = []
    const code = await record({
      env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
      runEval: (argv) => {
        steps.push(`eval ${argv.join(' ')}`)
        return Promise.resolve(0)
      },
      runDemo: () => {
        steps.push('demo')
        return Promise.resolve(0)
      },
      log: () => undefined,
    })
    expect(code).toBe(0)
    expect(steps).toEqual(['eval --classifier=agent', 'demo'])
  })

  /**
   * `--batch` records the dataset at half the price, under `--max-usd` if
   * given. Those reach the dataset pass and nothing else does: another slice
   * or sample count would record something other than the committed run.
   */
  it('passes the batch and cap flags to the dataset pass, and only there', async () => {
    const steps: string[] = []
    const code = await record({
      argv: ['--batch', '--max-usd=12', '--wait=90'],
      env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
      runEval: (argv) => {
        steps.push(`eval ${argv.join(' ')}`)
        return Promise.resolve(0)
      },
      runDemo: () => {
        steps.push('demo')
        return Promise.resolve(0)
      },
      log: () => undefined,
    })
    expect(code).toBe(0)
    expect(steps).toEqual(['eval --classifier=agent --batch --max-usd=12 --wait=90', 'demo'])
  })

  it.each([
    [['--estimate']],
    [['--slice=holdout']],
    [['--n=1']],
    [['--max-usd']],
    [['--demo', '--batch']],
    [['--demo', '--max-usd=lots']],
  ])('refuses %j before anything is spent', async (argv) => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const steps: string[] = []
    try {
      const code = await record({
        argv,
        env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
        runEval: () => {
          steps.push('eval')
          return Promise.resolve(0)
        },
        runDemo: () => {
          steps.push('demo')
          return Promise.resolve(0)
        },
        log: () => undefined,
      })
      expect(code).toBe(2)
      expect(steps).toEqual([])
    } finally {
      spy.mockRestore()
    }
  })

  /**
   * `--demo` is for a change that leaves triage as it was. The dataset pass would
   * cost several dollars and replace the answers the published numbers rest on.
   */
  it.each<[string[], DemoRecording]>([
    [['--demo'], { keepRecorded: true }],
    [['--demo', '--max-usd=1.5'], { keepRecorded: true, maxUsd: 1.5 }],
  ])('records only what the demo is missing for %j', async (argv, expected) => {
    const told: DemoRecording[] = []
    const runEval = vi.fn(() => Promise.resolve(0))
    const code = await record({
      argv,
      env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
      runEval,
      runDemo: (options) => {
        told.push(options)
        return Promise.resolve(0)
      },
      log: () => undefined,
    })
    expect(code).toBe(0)
    expect(runEval).not.toHaveBeenCalled()
    expect(told).toEqual([expected])
  })

  /** After a full dataset pass the demo is asked again too, like everything else. */
  it('keeps nothing in an ordinary recording', async () => {
    const told: DemoRecording[] = []
    await record({
      argv: ['--max-usd=12'],
      env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
      runEval: () => Promise.resolve(0),
      runDemo: (options) => {
        told.push(options)
        return Promise.resolve(0)
      },
      log: () => undefined,
    })
    expect(told).toEqual([{}])
  })

  it('sets record mode for the runs it drives', async () => {
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: 'sk-ant-test' }
    await record({
      env,
      runEval: () => Promise.resolve(0),
      runDemo: () => Promise.resolve(0),
      log: () => undefined,
    })
    expect(env.SENTRA_RECORD).toBe('1')
  })

  /**
   * `SENTRA_LIVE=1` is what the refusal above tells the holder of an
   * `ant auth login` profile to set. It used to survive into the passes beside
   * `SENTRA_RECORD`, where the first of them stopped on a mode conflict.
   */
  it('records for a sign-in profile, asked for with SENTRA_LIVE=1', async () => {
    const env: NodeJS.ProcessEnv = { SENTRA_LIVE: '1' }
    const modes: string[] = []
    const code = await record({
      env,
      runEval: () => {
        modes.push(resolveMode(env))
        return Promise.resolve(0)
      },
      runDemo: () => {
        modes.push(resolveMode(env))
        return Promise.resolve(0)
      },
      log: () => undefined,
    })
    expect(code).toBe(0)
    expect(modes).toEqual(['record', 'record'])
  })

  it('stops at the first failure rather than reporting a clean run', async () => {
    const steps: string[] = []
    const code = await record({
      env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
      runEval: () => Promise.resolve(1),
      runDemo: () => {
        steps.push('demo')
        return Promise.resolve(0)
      },
      log: () => undefined,
    })
    expect(code).toBe(1)
    expect(steps).toEqual([])
  })
})
