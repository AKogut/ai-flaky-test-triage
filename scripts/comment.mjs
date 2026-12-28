import { existsSync, readFileSync } from 'node:fs'

/**
 * Keeps one comment on a pull request: written, then edited in place on every push.
 *
 * Run by `actions/github-script`, in `.github/workflows/ci.yml` and in `action.yml`.
 * JavaScript, because it runs on the Node of that action and not on the one set up here.
 *
 * `report` is the path of the report, or empty when nothing was triaged. `workflow` tells the
 * comments of two workflows apart. Without it the one that finishes last would take the
 * failures of the other out of the comment. `page` is the address of the interactive report,
 * or empty when it was not uploaded on its own. It is added here, because the report is
 * written before there is an address.
 *
 * @public Imported by the two YAML files, where knip does not look.
 */
export default async function comment({ github, context, core, report, workflow = '', page = '' }) {
  // The marker is written by agents/report.ts, which owns the document.
  // Prepending a second one here put it in the comment twice — visible
  // in the first report this pipeline ever posted.
  const WRITTEN = '<!-- sentra:report -->'
  const MARKER = workflow === '' ? WRITTEN : `<!-- sentra:report ${workflow} -->`
  // No report means the step before found nothing to triage. Nothing is
  // posted for that, but a comment from an earlier push must not go on
  // listing failures that are gone.
  const failing = report !== '' && existsSync(report)
  const { sha } = context.payload.pull_request.head
  const head = sha.slice(0, 7)
  const body = failing
    ? linked(readFileSync(report, 'utf8'), page).replace(WRITTEN, () => MARKER)
    : `${MARKER}\n## Flaky-test triage\n\nNo failing or flaky test in the results of \`${head}\`. What this comment listed before is gone from that run.\n`
  const { owner, repo } = context.repo
  const issue_number = context.issue.number
  try {
    // Two pushes in a row are two runs, and the older one can end last. It would put the
    // failures of a commit that is gone back into the comment, or start a second one.
    const latest = await headOf(github, { owner, repo, pull_number: issue_number })
    if (latest !== undefined && latest !== sha) {
      core.notice(
        `The pull request has moved on from ${head} to ${latest.slice(0, 7)}, so its comment is left to that run.`,
      )
      return
    }
    // Anyone can post the marker, so the author is checked as well: a
    // report written into a stranger's comment is theirs to edit.
    const me = await author(github)
    const existing = (
      await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number })
    ).find((c) => me.includes(c.user?.login) && c.body?.startsWith(MARKER))
    if (existing) {
      await github.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body })
    } else if (failing) {
      await github.rest.issues.createComment({ owner, repo, issue_number, body })
    }
  } catch (error) {
    // A pull request from a fork gets a token that can only read (ADR-0007). So does a
    // job without `pull-requests: write`. The report is still in the run.
    if (error.status !== 403) throw error
    core.notice(
      'The token of this job may not comment on the pull request, as on every fork. ' +
        'The report is in the summary of the run and in its triage-report artifact.',
    )
  }
}

/** The report with the address of the interactive one under its first paragraph, which counts the failures. */
function linked(text, page) {
  if (page === '') return text
  const link = `[Open the interactive report](${page}) to filter, search and go through them one at a time.`
  return text.replace(/^## .*\n\n.+$/m, (opening) => `${opening}\n\n${link}`)
}

/** The commit the pull request is at now. Unknown to a token that may comment and not read this. */
async function headOf(github, pull) {
  try {
    const { data } = await github.rest.pulls.get(pull)
    return data.head.sha
  } catch {
    return undefined
  }
}

/** Whom this token comments as. A job can be given another one than its own. */
async function author(github) {
  try {
    const { viewer } = await github.graphql('{ viewer { login } }')
    return [viewer.login, `${viewer.login}[bot]`]
  } catch {
    return ['github-actions[bot]']
  }
}
