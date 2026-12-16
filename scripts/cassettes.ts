import { readFileSync } from 'node:fs'
import {
  TokenBudget,
  buildRequest,
  cassetteKey,
  compare,
  correctionRequest,
  isStale,
  listCassettes,
  MODEL_CONFIG,
  modelTierSource,
  render,
  runPipeline,
  triageOptions,
  type Cassette,
  type Expectation,
  type Transport,
} from '@sentra/agents'
import { ClassificationSchema } from '@sentra/contracts'
import {
  ABLATION_DEFAULTS,
  ablationRun,
  CANDIDATE_MODELS,
  CHOSEN_MODEL,
  DEFAULT_SAMPLES,
  listFixtures,
  loadPayload,
  REFERENCE_MODEL,
  tierRun,
  type TierModel,
} from '@sentra/eval'
import { CURRENT_PROMPT, loadPrompt } from '@sentra/prompts'
import { RECORD_THRESHOLD, demoPipeline, loadBundle } from './demo.js'

/**
 * `npm run cassettes:check` — are the committed recordings still current?
 *
 * Offline and free. It asks the agents to assemble the requests they would send
 * — triage for every fixture the eval scores, and all three for the demo run —
 * hashes them, and compares against the files on disk. No model is called.
 *
 * The requests of the two studies, the ablation and the model tier, join them
 * once they have been recorded. Until then they are counted and said to be
 * missing, and nothing fails: see `ablationExpectations` and `tierExpectations`.
 *
 * Quiet when there is nothing to protect. A checkout without cassettes cannot
 * hold a stale one, so an empty directory is reported as empty and the exit code
 * is zero.
 */

interface CheckDeps {
  read?: (path: string) => string
  cassettes?: () => Cassette[]
  log?: (message: string) => void
}

/**
 * Every request the evaluation makes.
 *
 * The sample count comes from the same constant the harness defaults to — a
 * check that expected one sample while the harness asks for five would report
 * four imaginary gaps on every run.
 */
export function datasetExpectations(): Expectation[] {
  const prompt = loadPrompt(CURRENT_PROMPT.triage)
  return listFixtures().flatMap((name) => {
    const { payload } = loadPayload(name)
    return Array.from({ length: DEFAULT_SAMPLES.agent }, (_, sample) => ({
      source: `eval ${name} #${String(sample)}`,
      request: buildRequest(
        triageOptions(payload, { system: prompt.system, promptVersion: prompt.version, sample })
          .options,
      ),
    }))
  })
}

/**
 * Every request the demo makes, found by running it on the recordings.
 *
 * The dataset's requests can be listed from its inputs alone. These cannot: a
 * root-cause request quotes the verdict it elaborates on, and a fix request
 * quotes the hypothesis, so the second and third question exist only once the
 * one before has an answer. So the pipeline is run on a transport that answers
 * from the cassettes and writes down what it was asked. Where an answer is not
 * recorded the chain stops there, and the request it stopped at is the one the
 * check reports missing.
 *
 * Run at `RECORD_THRESHOLD` rather than the one in force, like the recording.
 */
export async function demoExpectations(
  read: (path: string) => string,
  onDisk: readonly Cassette[],
): Promise<Expectation[]> {
  const answers = new Map(onDisk.map((cassette) => [cassette.key, cassette]))
  const asked = new Map<string, Expectation>()

  const recorded: Transport = {
    countInputTokens: () => Promise.resolve(0),
    send: (request) => {
      const key = cassetteKey(request)
      asked.set(key, { source: `demo ${request.schemaName} request`, request })
      const answer = answers.get(key)
      return answer === undefined
        ? Promise.reject(new Error(`no cassette for ${key}`))
        : Promise.resolve(answer.response)
    },
  }

  await runPipeline(
    loadBundle(read).analysis,
    demoPipeline(loadBundle(read), recorded, {
      threshold: RECORD_THRESHOLD,
      budget: new TokenBudget(Number.MAX_SAFE_INTEGER),
    }),
  )
  return [...asked.values()]
}

/**
 * The dataset's requests, plus the second one behind each answer the schema rejected.
 *
 * Only the recordings can say which those are, so this reads them: a recorded
 * answer that fails the schema makes the pipeline ask again, and replay needs
 * that answer too. Without this step the second recording would be reported as
 * orphaned, and deleting it as advised would break the run it belongs to. The
 * demo needs no such step: its pipeline asks again by itself.
 */
export function withCorrections(
  wanted: readonly Expectation[],
  onDisk: readonly Cassette[],
): Expectation[] {
  const answers = new Map(onDisk.map(({ key, response }) => [key, response.raw]))

  return wanted.flatMap((first) => {
    const chain = [first]
    let { request } = first
    for (let retry = 1; retry <= MODEL_CONFIG.schemaRetries; retry++) {
      const key = cassetteKey(request)
      if (!answers.has(key)) break
      const parsed = ClassificationSchema.safeParse(answers.get(key))
      if (parsed.success) break
      request = correctionRequest(first.request, parsed.error)
      chain.push({ source: `${first.source}, correction ${String(retry)}`, request })
    }
    return chain
  })
}

/**
 * The requests only the ablation makes: those `elsewhere` does not already expect.
 *
 * From the run `npm run eval:ablation` plans by default, so the check and the
 * recording cannot disagree about what the study asks. Its full context is the
 * dataset's own run, and so is every fixture a variant takes nothing from. Those
 * answers are expected either way and say nothing about whether the ablation was
 * recorded, so they are left out here.
 *
 * Recording it is a separate purchase, which may not have been made. `main`
 * expects these once any of them is on disk. From then on they are like the rest:
 * a study with some of its answers replays no better than a dataset with some.
 */
export function ablationExpectations(elsewhere: readonly Expectation[]): Expectation[] {
  const seen = new Set(elsewhere.map(({ request }) => cassetteKey(request)))
  return ablationRun(ABLATION_DEFAULTS)
    .parts.flatMap(({ requests }) => requests)
    .filter(({ request }) => {
      const key = cassetteKey(request)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .map(({ label, request }) => ({ source: `ablation ${label}`, request }))
}

/**
 * The models the study compares whose answers nothing else asks for. Triage runs
 * on one of the study's models, and the answers of that one are the dataset's.
 */
const notInUse = <T extends TierModel>(models: readonly T[]): T[] =>
  models.filter((model) => model !== MODEL_CONFIG.models.triage)
export const TIER_PURCHASES = notInUse([REFERENCE_MODEL, ...CANDIDATE_MODELS])
/** The same for the held-out slice, where the larger model meets the chosen one (#397). */
export const CONFIRMATION_PURCHASES = notInUse([REFERENCE_MODEL, CHOSEN_MODEL])

/**
 * What the model tier study asks one model, from the run `npm run eval:model-tier`
 * buys.
 *
 * Each model is a purchase of its own and is expected on the same terms as the
 * ablation: once any answer of it is on disk, all of them are. Its held-out
 * answers are one more purchase, on the same terms.
 */
export const tierExpectations = (
  model: TierModel,
  slice: 'dev' | 'holdout' = 'dev',
): Expectation[] => {
  const purchase = slice === 'dev' ? model : `${model} --slice=${slice}`
  return tierRun(model, undefined, slice)
    .parts.flatMap(({ requests }) => requests)
    .map(({ label, request }) => ({ source: modelTierSource(purchase, label), request }))
}

const tierNotRecorded = (models: readonly TierModel[]): string =>
  [
    `The model tier study has no answer of ${models.join(' or ')} here. That is`,
    'allowed, model by model. Once one answer of a model is recorded, this check fails until all of',
    'them are. What recording them costs is free to ask:',
    '',
    '    npm run eval:model-tier -- --estimate',
  ].join('\n')

const confirmationNotRecorded = (model: TierModel): string =>
  [
    `The model tier study has not asked ${model} about the held-out fixtures. That is`,
    'allowed, on the same terms. What recording its answers costs is free to ask:',
    '',
    `    npm run eval:model-tier -- --slice=holdout --model=${model} --estimate`,
  ].join('\n')

const notRecorded = (requests: number): string =>
  [
    `The agent's ablation is not recorded yet: none of its own ${String(requests)} request(s) has an answer`,
    'here. That is allowed, and they are not counted above. Once one of them is recorded, this',
    'check fails until all of them are. What recording them costs is free to ask:',
    '',
    '    npm run eval:ablation -- --estimate',
  ].join('\n')

export async function main(deps: CheckDeps = {}): Promise<number> {
  const read = deps.read ?? ((path: string) => readFileSync(path, 'utf8'))
  const log = deps.log ?? console.log

  const onDisk = (deps.cassettes ?? (() => listCassettes()))()

  // Nothing recorded is a state, not a failure. Expecting requests against an
  // empty directory would report every one of them missing and fail a check
  // nobody can make pass without spending money.
  if (onDisk.length === 0) {
    log('\n  No cassettes are committed yet, so there is nothing to go stale.\n')
    return 0
  }

  const committed = [
    ...withCorrections(datasetExpectations(), onDisk),
    ...(await demoExpectations(read, onDisk)),
  ]
  const ablation = ablationExpectations(committed)
  const keys = new Set(onDisk.map(({ key }) => key))
  const recorded = (asked: readonly Expectation[]): boolean =>
    asked.some(({ request }) => keys.has(cassetteKey(request)))
  const ablationRecorded = recorded(ablation)

  const tiers = TIER_PURCHASES.map((model) => ({ model, asked: tierExpectations(model) }))
  const unrecordedTiers = tiers.filter(({ asked }) => !recorded(asked)).map(({ model }) => model)
  const confirmations = CONFIRMATION_PURCHASES.map((model) => ({
    model,
    asked: tierExpectations(model, 'holdout'),
  }))

  const wanted = [
    ...committed,
    ...[ablation, ...[...tiers, ...confirmations].map(({ asked }) => asked)]
      .filter(recorded)
      .flatMap((asked) => withCorrections(asked, onDisk)),
  ]
  const report = compare(wanted, onDisk, {
    promptVersions: Object.values(CURRENT_PROMPT),
    models: [...Object.values(MODEL_CONFIG.models), REFERENCE_MODEL, ...CANDIDATE_MODELS],
  })

  const text = [
    render(report),
    ...(ablationRecorded ? [] : ['', notRecorded(ablation.length)]),
    ...(unrecordedTiers.length === 0 ? [] : ['', tierNotRecorded(unrecordedTiers)]),
    ...confirmations.flatMap(({ model, asked }) =>
      recorded(asked) ? [] : ['', confirmationNotRecorded(model)],
    ),
  ]
    .join('\n')
    .split('\n')
    .map((line) => (line === '' ? '' : `  ${line}`))
    .join('\n')

  if (isStale(report)) {
    console.error(`\n${text}\n`)
    return 1
  }
  log(`\n${text}\n`)
  return 0
}

if (process.argv[1]?.endsWith('cassettes.ts') === true) {
  process.exitCode = await main()
}
