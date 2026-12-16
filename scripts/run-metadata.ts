import { spawnSync } from 'node:child_process'
import type { RunMetadata } from '@sentra/contracts'

/**
 * Who ran this, on what.
 *
 * The reporters record none of it — run identity comes from CI, not from the
 * test tool — so it is assembled here, from the job's environment and then from
 * git. `unknown` rather than a crash when git is unavailable: a report that says
 * it does not know which commit it describes is more useful than no report, and
 * `TestRun` requires seven characters, which is why the placeholder has seven.
 *
 * On a pull request `GITHUB_SHA` and `GITHUB_REF_NAME` name a merge commit GitHub
 * made for the test and a ref like `353/merge`. The report is read by somebody
 * looking for their own push, so the branch's head comes first: `HEAD_SHA` is set
 * by `ci.yml`, and `GITHUB_HEAD_REF` by GitHub, empty when there is no pull request.
 */
export function metadata(
  env: NodeJS.ProcessEnv,
  root: string,
  runId = `local-${String(process.pid)}`,
): RunMetadata {
  const given = (name: string): string | null => {
    const value = env[name]?.trim() ?? ''
    return value === '' ? null : value
  }
  const git = (args: string[]): string | null => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    const value = result.stdout?.trim() ?? ''
    return result.status === 0 && value !== '' ? value : null
  }

  return {
    runId: given('GITHUB_RUN_ID') ?? runId,
    commitSha: given('HEAD_SHA') ?? given('GITHUB_SHA') ?? git(['rev-parse', 'HEAD']) ?? 'unknown',
    branch:
      given('GITHUB_HEAD_REF') ??
      given('GITHUB_REF_NAME') ??
      git(['rev-parse', '--abbrev-ref', 'HEAD']) ??
      'unknown',
  }
}
