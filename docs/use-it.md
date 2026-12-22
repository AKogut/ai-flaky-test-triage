# Use it in your repository

Sentra is a GitHub Action. It reads the JSON report of your Playwright or Vitest run, compares it with earlier runs and with the
change, and keeps one comment on the pull request. For each failure the comment has two answers:

- **Who owns the fix:** the product (`app_code`), the test (`test_code`) or the runner (`environment`).
- **Whether a rerun would hide it:** `intermittent` when it comes and goes, `deterministic` when it fails every time.

[This is one](example-report.md), and [the taxonomy](taxonomy.md) has what each answer means. You need GitHub Actions with a
Linux runner, and a suite in Playwright or Vitest. An API key is optional.

## Set it up

**1. Have the suite write a JSON report.** One of the two, or both:

```ts
// playwright.config.ts
reporter: [['html'], ['json', { outputFile: 'results.json' }]],
use: { trace: 'retain-on-failure' }, // optional: the report then shows what the test did, step by step
```

```ts
// vitest.config.ts
test: { reporters: ['default', 'json'], outputFile: { json: 'results-unit.json' } }
```

**2. Hand the report to a job of its own**, on pull requests and on pushes to the default branch.

```yaml
on:
  push:
    branches: [main] # your default branch: only its runs are remembered
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      # ... your suite, as it is
      - uses: actions/upload-artifact@v7
        if: ${{ !cancelled() }}
        with:
          name: test-results
          path: |
            results.json
            results-unit.json
            test-results/

  triage:
    needs: test
    if: ${{ !cancelled() }} # a failed suite is what this is for
    runs-on: ubuntu-latest
    continue-on-error: true # a triage that breaks must not turn the build red
    permissions:
      contents: read
      pull-requests: write # for the comment
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # the change is read from git
      - uses: actions/download-artifact@v8
        with:
          name: test-results
      - uses: AKogut/ai-flaky-test-triage@v1.6.0
        with:
          reports: |
            results.json
            results-unit.json
```

Leave out the report you do not have, in both places. Playwright's `test-results/` has to lie beside its report, under that name:
that is where the page and the steps of a failed test are read from.

**3. See it work.** Break a test on a branch and open a pull request. The first comment has three warnings, that there is no
history, that no model ran and that a heuristic answered, and all three are right. When nothing fails there is no comment, and
the summary of the run says so.

**4. Let the model answer, when you want it.** Add the key as a secret and hand it over. The next section says what that sends and
costs. A failure on the default branch is paid for as well.

```yaml
with:
  reports: results.json
  anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

To pay only when somebody asks, as this repository does ([ADR-0010](adr/0010-the-model-runs-in-ci-only-when-asked.md)), hand it over
behind a label. The label counts from the next push.

```yaml
anthropic-api-key: ${{ contains(github.event.pull_request.labels.*.name, 'triage') && secrets.ANTHROPIC_API_KEY || '' }}
```

### Several jobs, a matrix or shards

Give each job an artifact of its own, `results-${{ matrix.shard }}` for example. `download-artifact` puts each into a directory with
its name, and one line finds them all:

```yaml
- uses: actions/download-artifact@v8
  with:
    pattern: results-*
- uses: AKogut/ai-flaky-test-triage@v1.6.0
  with:
    reports: results-*/results.json
```

A matrix that runs the _same_ tests twice, on two versions of Node for example, gives them one history, and a failure on one
of them then looks as if it came and went. Hand over the report of one.

Playwright's `merge-reports` works too, but the merged report has lost the page and the steps.

## What you get, with a key and without

|                          | Without a key                                  | With a key                                                                                            |
| ------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Who classifies           | [ninety lines of rules](../agents/baseline.ts) | a small model, and a larger one for root causes and fixes                                             |
| Both answers right, here | 35.9%                                          | 92.3%, and 73.3% on the cases kept aside                                                              |
| Root cause and a fix     | no                                             | for a failure it blames on the product, as text                                                       |
| Sent to the API          | nothing                                        | see below                                                                                             |
| Cost of the API          | nothing                                        | [about $0.002](agent-design.md#what-a-failure-costs) for a verdict, $0.13 with a root cause and a fix |

**What is sent**, for each failure: the error, the source of the test, the diff, and the earlier results. For a failure of the
product also the source of the files behind it, the steps of the test and the text of the page it was on. All of it is searched
for secrets first, by pattern, and that [is not a guarantee](limitations-and-guardrails.md).

**Those figures are of this repository's dataset. Nobody has measured Sentra on yours**, and the report says so in its footer. The
prompts were written against the failures of one application. Expect less than 92%, and read a verdict as a hint about where to
look first.

One live run on another project has been made, by hand on 2026-12-22: a made-up shop with five faults planted in it. It cost $0.07.
It found the changed line behind the one fault of the product and blamed nothing else on the product. That is an example, and not a
measurement.

## Inputs and outputs

| Input               | Default             | What it is                                                                                                                                                      |
| ------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reports`           | `results.json`      | One path or glob per line, from the root of the workspace. A line that leads to no file is a warning, and no file at all is an error                            |
| `anthropic-api-key` | none                | The only way to a paid run. A key in the environment of the job is ignored                                                                                      |
| `token-budget`      | `500000`            | The most input tokens one run may spend, [about $2](agent-design.md#what-a-failure-costs) at the default. Failures past it are listed as unclassified           |
| `comment`           | `true`              | Keep one comment on the pull request. With `false` the report is only where it always is as well: in the summary of the run and in the `triage-report` artifact |
| `github-token`      | the job's own token | The token that comments                                                                                                                                         |

| Output    | What it is                                                     |
| --------- | -------------------------------------------------------------- |
| `triaged` | How many failed or flaky tests the run had                     |
| `report`  | The path of the report. Empty when there was nothing to triage |

## How it behaves

- **It never edits anything.** The files it makes are in the runner's temporary directory. A suggested fix is text.
- **It learns from the default branch.** Whether a failure comes and goes is read from earlier runs, which are kept in the
  Actions cache. Only a push, a schedule or a manual run on the default branch adds to them
  ([ADR-0004](adr/0004-history-persistence-via-ci-cache.md)). Until there are some, the report says that every test reads as new.
  GitHub drops a cache that nothing reads for seven days.
- **A flaky test is reported from a green run too.** One that failed and passed when it was retried is in the comment.
- **A pull request from a fork gets the rules and no comment.** GitHub gives its run no secrets and a token that only reads. The
  report is in the summary of the run.
- **`pull_request_target` is refused.** It would hand your secrets to a stranger's change
  ([ADR-0007](adr/0007-no-github-app-no-pull-request-target.md)).
- **Browser projects are told apart.** With more than one, each test has its project in front, `[webkit] › …`, and a history of
  its own. Adding a second project therefore starts the histories again.
- **Two workflows are told apart**, by the names of their files. Each has a comment and a history. A workflow that runs on pull
  requests only reads the newest history of any, so with several suites keep `push` and `pull_request` in the file of each.
- **A run that broke outside its tests is triaged too:** a server that did not start, a file that did not load, a hook that threw.
- **A test that is expected to fail and does is not a failure,** and one that no longer does is.

## What it does not do

- **It reads Playwright and Vitest and nothing else.**
- **It runs on Linux runners.** That is where it is tested. The suite may have run on another machine or in a container, if that
  had the whole repository checked out and not a part of it.
- **It installs Node 26 in the job it runs in**, which is one more reason for a job of its own.
- **It runs once in a workflow run,** because its artifact has one name. Give it all the reports at once.
- **It is often not shown the code it explains.** The source goes to the root-cause agent when the stack names it, or when the
  test lies beside it. A browser test does neither, and the agent then works from the diff.

## When something is wrong

| What you see                                                   | What it is                                                                                                                        |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| "None of the paths in `reports` leads to a file"               | The suite wrote no JSON report, or the job did not download it. `ls -R` before the action shows what it has                       |
| The download of the artifact fails                             | The suite stopped before it wrote anything to upload                                                                              |
| "The diff could not be read from git"                          | The checkout has no history. `fetch-depth: 0`                                                                                     |
| "every test reads as new" on every pull request                | No run on the default branch has written a history yet. The workflow has to run on `push`, for the branch that is the default one |
| A key was given, and the report says that a heuristic answered | The API answered none of the calls. The report has its first error: a key that was rejected, or an account without credit         |
| No page and no steps under a failed browser test               | `test-results/` is not beside the report, or has another name                                                                     |
| No comment, and a notice about the token                       | The job has no `pull-requests: write`, or the pull request is from a fork                                                         |
| No comment, and nothing else                                   | Nothing failed. A comment is written for a failure, and says so later when it is gone                                             |

## Versions

Pin a release, as above, or the commit of one. There is no `v1` tag that moves, because this action gets your source and maybe your
key, and what it does should not change under a workflow that nobody touched. [CHANGELOG](../CHANGELOG.md) lists what changed.
