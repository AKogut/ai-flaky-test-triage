import { readFileSync } from 'node:fs'
import {
  cassetteKey,
  resolveMode,
  type Cassette,
  type ModelRequest,
  type Transport,
} from '@sentra/agents'
import { describe, expect, it, vi } from 'vitest'
import { expectations, main as check, withCorrections } from '../../scripts/cassettes.js'
import { main as record } from '../../scripts/record.js'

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

describe('what the check expects', () => {
  const wanted = expectations(read)

  it('covers the golden dataset and the demo', () => {
    expect(wanted.some((row) => row.source.startsWith('eval '))).toBe(true)
    expect(wanted.some((row) => row.source.startsWith('demo '))).toBe(true)
  })

  it('asks for every sample the harness runs by default', () => {
    const forOneFixture = wanted.filter((row) => row.source.startsWith('eval '))
    const perFixture = new Map<string, number>()
    for (const row of forOneFixture) {
      const name = row.source.split(' ')[1] ?? ''
      perFixture.set(name, (perFixture.get(name) ?? 0) + 1)
    }
    expect([...new Set(perFixture.values())]).toEqual([5])
  })

  /**
   * Mirrors what the demo does. If the check assumed a source the demo cannot
   * read, every demo key would differ and the check would report failures that
   * only exist inside itself.
   */
  it('gives up on an unreadable test source exactly as the demo does', () => {
    const withoutSources = (path: string): string => {
      if (path.includes('sources')) throw new Error('ENOENT')
      return readFileSync(path, 'utf8')
    }
    const wantedWithout = expectations(withoutSources)
    expect(wantedWithout).toHaveLength(wanted.length)
    // The demo requests change; the dataset's do not, since they carry their own source.
    const demoKeys = (rows: typeof wanted): string[] =>
      rows.filter((row) => row.source.startsWith('demo ')).map((row) => cassetteKey(row.request))
    expect(demoKeys(wantedWithout)).not.toEqual(demoKeys(wanted))
  })

  it('names the current prompt version on every request', () => {
    expect(new Set(wanted.map((row) => row.request.promptVersion)).size).toBe(1)
    expect(wanted[0]?.request.promptVersion).toMatch(/^triage\.v\d+$/)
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
    const { loadPrompt, CURRENT_PROMPT } = await import('@sentra/prompts')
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

    const predicted = new Set(expectations(read).map((row) => cassetteKey(row.request)))
    expect(sent).toHaveLength(1)
    expect(sent.map((request) => predicted.has(cassetteKey(request)))).toEqual([true])
  })
})

// Most of these build every expected request and then run the check, which
// builds them again: 1s on an ordinary run, 7.4s on a busy machine.
describe('the check', { timeout: 30_000 }, () => {
  it('passes and says why when nothing is recorded', () => {
    const lines: string[] = []
    expect(check({ read, cassettes: () => [], log: (m) => lines.push(m) })).toBe(0)
    expect(lines.join('')).toContain('nothing to go stale')
  })

  it('passes when every expected recording is present', () => {
    const all = expectations(read).map((row) => asCassette(row.request))
    expect(check({ read, cassettes: () => all, log: () => undefined })).toBe(0)
  })

  it('fails, loudly, when one is missing', () => {
    const all = expectations(read).map((row) => asCassette(row.request))
    const errors: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((m: unknown) => {
      errors.push(String(m))
    })
    try {
      expect(check({ read, cassettes: () => all.slice(1), log: () => undefined })).toBe(1)
    } finally {
      spy.mockRestore()
    }
    expect(errors.join('')).toContain('Missing')
    expect(errors.join('')).toContain('npm run cassettes:record')
  })

  /**
   * An answer the schema rejects makes the agent ask again, so the recording of
   * the second answer is wanted as much as the first. Run through the agent
   * itself, so the two cannot disagree about what the second request says.
   */
  it('expects the correction behind an answer the schema rejected', async () => {
    const { triage } = await import('@sentra/agents')
    const { loadPrompt, CURRENT_PROMPT } = await import('@sentra/prompts')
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
    const others = expectations(read)
      .filter((row) => cassetteKey(row.request) !== rejected.key)
      .map((row) => asCassette(row.request))

    expect(
      check({
        read,
        cassettes: () => [...others, rejected, asCassette(second)],
        log: () => undefined,
      }),
    ).toBe(0)

    const chain = withCorrections([{ source: 'eval a #0', request: first }], [rejected])
    expect(chain.map(({ source }) => source)).toEqual(['eval a #0', 'eval a #0, correction 1'])
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(check({ read, cassettes: () => [...others, rejected], log: () => undefined })).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  /**
   * The failure the whole check exists for: a prompt reworded, every recording
   * silently answering a question nobody asks any more.
   */
  it('fails when the recordings answer a prompt that no longer exists', () => {
    const stale = expectations(read).map((row) =>
      asCassette({ ...row.request, system: 'an older wording of the rubric' }),
    )
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      expect(check({ read, cassettes: () => stale, log: () => undefined })).toBe(1)
    } finally {
      spy.mockRestore()
    }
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

  it.each([['--estimate'], ['--slice=holdout'], ['--n=1'], ['--max-usd']])(
    'refuses %s before anything is spent',
    async (flag) => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const steps: string[] = []
      try {
        const code = await record({
          argv: [flag],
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
    },
  )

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
