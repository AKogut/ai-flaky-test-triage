# Use it in your repository

Sentra is a GitHub Action. It reads the JSON report of your Playwright or Vitest run, compares it with the
earlier runs and with the change, and keeps one comment on the pull request.

What you need: a workflow on GitHub Actions, a JSON report from Playwright or Vitest, and a Linux runner. An API key is
optional.

## Set it up

**1. Have the suite write a JSON report.** Playwright's trace is optional. With it the report shows what the test did, step
by step, and the root-cause agent reads that too.

```ts
// playwright.config.ts
reporter: [['html'], ['json', { outputFile: 'results.json' }]],
use: { trace: 'retain-on-failure' },
```

```ts
// vitest.config.ts
test: { reporters: ['default', 'json'], outputFile: { json: 'results-unit.json' } }
```

**2. Hand the report to a job of its own**, on pull requests and on pushes to the default branch.

```yaml
on:
  push:
    branches: [main]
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
            test-results/

  triage:
    needs: test
    if: ${{ !cancelled() }}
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
          reports: results.json
```

That is all of it. This much calls no model and costs nothing.

**3. Let the model answer, when you want it.** Add the key as a secret and hand it over. The next section says what that
sends and costs.

```yaml
with:
  reports: results.json
  anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

To pay only when somebody asks, as this repository does
([ADR-0010](adr/0010-the-model-runs-in-ci-only-when-asked.md)), hand it over behind a label:

```yaml
anthropic-api-key: ${{ contains(github.event.pull_request.labels.*.name, 'triage') && secrets.ANTHROPIC_API_KEY || '' }}
```

## What you get, with a key and without

|                         | Without a key                                  | With a key                                                                                                         |
| ----------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Who classifies          | [ninety lines of rules](../agents/baseline.ts) | a small model, and a larger one for root causes and fixes                                                          |
| Both axes right, here   | 35.9%                                          | 92.3%, and 73.3% on the cases kept aside                                                                           |
| Root cause and a fix    | no                                             | for failures it blames on the product, as text                                                                     |
| What leaves your runner | nothing                                        | the error, the test's source, the diff and the source of files in the stack, after a best-effort scrub for secrets |
| Cost                    | nothing                                        | [about $0.002](agent-design.md#what-a-failure-costs) for a verdict, $0.13 with a root cause and a fix              |

**Those figures are of this repository's dataset. Nobody has measured Sentra on yours**, and the report says so in its
footer. The prompts were written against the failures of one application. Expect less than 92%, and read a verdict as a hint
about where to look first.

One live run on another project has been made, by hand on 2026-12-22: a made-up shop with five faults planted in it. It cost
$0.07. It found the changed line behind the one fault of the product and blamed nothing else on the product. That is an
example, and not a measurement.

## Inputs and outputs

| Input               | Default             | What it is                                                                                                                                             |
| ------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reports`           | `results.json`      | One path or glob per line, from the root of the workspace. One that leads nowhere is a warning, and none at all is an error                            |
| `anthropic-api-key` | none                | The only way to a paid run. Any other credential of the job is ignored                                                                                 |
| `token-budget`      | `500000`            | The most input tokens one run may spend, [about $2](agent-design.md#what-a-failure-costs) at the default. Failures past it are listed as unclassified  |
| `comment`           | `true`              | Keep one comment on the pull request. With `false` the report is in the summary of the run and in the `triage-report` artifact, where it always is     |
| `github-token`      | the job's own token | The token that comments. The comment is found again by its author, `github-actions[bot]`, so a token of somebody else gets a new comment on every push |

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
- **Turn retries off, or down, if you can.** A test that fails and then passes is marked as flaky, but a suite that hides it
  gives Sentra less to go by.
- **A pull request from a fork gets the rules and no comment.** GitHub gives its run no secrets and a token that only reads. The
  report is in the summary of the run.
- **`pull_request_target` is refused.** It would hand your secrets to a stranger's change
  ([ADR-0007](adr/0007-no-github-app-no-pull-request-target.md)).
- **Browser projects are told apart.** With more than one, each test has its project in front, `[webkit] › …`, and a history of
  its own. Adding a second project therefore starts the histories again.
- **A run that broke outside its tests is triaged too:** a server that did not start, a file that did not load, a hook that threw.

## What it does not do

- **It reads Playwright and Vitest and nothing else.** Merge the reports of a sharded Playwright run with `merge-reports`, or give
  each shard's report its own directory, with its `test-results/` beside it, and name them with a glob.
- **It runs on Linux runners.** That is where it is tested. The suite may have run on another system or in a container.
- **It installs Node 26 in the job it runs in**, which is one more reason for a job of its own.
- **It uploads one artifact, `triage-report`,** so it can run once in a workflow run. Give it all the reports at once.
- **It is often not shown the code it explains.** The source goes to the root-cause agent when the stack names it, or when the
  test lies beside it. A browser test does neither, and the agent then works from the diff.

## When something is wrong

| What you see                                     | What it is                                                                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| "None of the paths in `reports` leads to a file" | The suite wrote no JSON report, or the job did not download it. `ls -R` before the action shows what it has |
| "The diff could not be read from git"            | The checkout has no history. `fetch-depth: 0`                                                               |
| "Every test reads as new" on every pull request  | No run on the default branch has written a history yet: the workflow has to run on `push` as well           |
| No comment, and a notice about the token         | The job has no `pull-requests: write`, or the pull request is from a fork                                   |
| No comment, and nothing else                     | Nothing failed. A comment is written for a failure, and says so later when it is gone                       |

## Versions

Pin a release, as above, or the commit of one. There is no `v1` tag that moves, because this action gets your source and maybe your
key, and what it does should not change under a workflow that nobody touched. [CHANGELOG](../CHANGELOG.md) lists what changed.
