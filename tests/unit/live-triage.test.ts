import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

/**
 * When CI may spend money.
 *
 * The suite carries specs that fail on purpose, so a key handed to every run
 * would pay for seven or more model calls on every push, Dependabot's merges
 * included. The key is handed over only on request, and the request is one
 * expression in YAML, where no type checks it and a slip costs money quietly.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

interface Workflow {
  on: {
    workflow_dispatch: { inputs: Record<string, { type: string; default: boolean } | undefined> }
  }
  jobs: Record<string, { steps: { name?: string; env?: Record<string, string> }[] } | undefined>
}

const workflow = parse(read('.github/workflows/ci.yml')) as Workflow
const key =
  workflow.jobs.analyze?.steps.find((step) => step.name === 'Agent triage')?.env
    ?.ANTHROPIC_API_KEY ?? ''

const LABEL = 'triage: live'

/**
 * The expression, evaluated the way GitHub does for the three values it reads.
 * `&&` and `||` return an operand there as they do here, and `== true` on an
 * absent input is false in both.
 */
function keyFor(event: { input?: boolean; labels?: string[]; secret?: string }): unknown {
  const body = /^\$\{\{ (.*) \}\}$/.exec(key)?.[1] ?? 'undefined'
  const script = body
    .replace('inputs.live_triage == true', 'input === true')
    .replace(
      /contains\(github\.event\.pull_request\.labels\.\*\.name, ('[^']+')\)/,
      'labels.includes($1)',
    )
    .replace('secrets.ANTHROPIC_API_KEY', 'secret')
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the workflow's own text, from this repository
  const evaluate = new Function('input', 'labels', 'secret', `return (${script})`) as (
    ...args: unknown[]
  ) => unknown
  return evaluate(event.input, event.labels ?? [], event.secret ?? '')
}

describe('the key in CI', () => {
  it('is named once across the workflows, in the Agent triage step', () => {
    const uses = readdirSync(join(root, '.github/workflows')).flatMap((file) =>
      (read(`.github/workflows/${file}`).match(/secrets\.ANTHROPIC_\w+/g) ?? []).map(() => file),
    )
    expect(uses).toEqual(['ci.yml'])
    expect(key).toContain('secrets.ANTHROPIC_API_KEY')
  })

  it.each([
    ['a push to main, or a pull request with no label', {}],
    ['another label', { labels: ['area: ci', 'triage'] }],
    ['a manual run that did not ask', { input: false }],
  ])('stays empty for %s', (_name, event) => {
    expect(keyFor({ ...event, secret: 'sk-ant-test' })).toBe('')
  })

  it.each([
    ['the label', { labels: ['area: ci', LABEL] }],
    ['the input of a manual run', { input: true }],
  ])('is handed over for %s', (_name, event) => {
    expect(keyFor({ ...event, secret: 'sk-ant-test' })).toBe('sk-ant-test')
  })

  it('is empty on a fork even with the label, because the secret is', () => {
    expect(keyFor({ labels: [LABEL] })).toBe('')
  })

  it('asks before a manual run spends', () => {
    expect(workflow.on.workflow_dispatch.inputs.live_triage).toMatchObject({
      type: 'boolean',
      default: false,
    })
  })

  it('uses a label the repository declares', () => {
    const labels = parse(read('.github/labels.yml')) as { name: string }[]
    expect(labels.map((label) => label.name)).toContain(LABEL)
  })
})
