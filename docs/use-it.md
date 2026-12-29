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

# A new push ends the run of the one before it, which would write into the same comment.
# On the default branch every run finishes, because each one is remembered. Of two that
# triage at the same moment, the history keeps the one that ends last.
concurrency:
  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}
  cancel-in-progress: true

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
    timeout-minutes: 60 # it starts no call to the model after 15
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
      - uses: AKogut/ai-flaky-test-triage@v1.10.1
        with:
          reports: |
            results.json
            results-unit.json
```

Leave out the report you do not have, in both places. Playwright's `test-results/`, or the `outputDir` you gave it, goes into the
same artifact as the report: the page and the steps of a failed test are read from there. The report may lie beside that directory or
inside it.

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

Give each job an artifact of its own, `results-${{ matrix.shard }}` for example. One line finds the reports of all:

```yaml
- uses: actions/download-artifact@v8
  with:
    pattern: results-*
    path: results
- uses: AKogut/ai-flaky-test-triage@v1.10.1
  with:
    reports: results/**/results.json
```

Keep the `**`. `download-artifact` puts each artifact into a directory with its name, but not when only one matches the pattern, as when
the other jobs were skipped.

A matrix that runs the _same_ tests twice, on two versions of Node for example, gives them one history, and a failure on one
of them then looks as if it came and went. Hand over the report of one.

Playwright's `merge-reports` works too, but the merged report has lost the page and the steps.

### A suite with a repository of its own

Such a suite often keeps its page objects and selectors in `src/`, where a product has its code. Say that they are test code, or the
report blames a change to a selector on the product:

```yaml
with:
  reports: results.json
  test-paths: . # the whole repository, or one path or glob per line
```

`test-paths: .` also says that the product is not there, and then the model triages by other rules (`triage.v7`). A test that was green until
now and fails in every retry is a regression, although nothing in the change explains it
([how that was measured](eval-methodology.md#what-the-second-try-did)). It needs two attempts or more, so set `retries` in Playwright, and
a history. Two things to know:

- A product that fails now and then can fail in every retry of one run. That is called a regression the first time too.
- A test that has never passed gets no such benefit. Whether it or the product is wrong, the report is often mistaken there.

## What you get, with a key and without

|                          | Without a key                                  | With a key                                                                                            |
| ------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Who classifies           | [ninety lines of rules](../agents/baseline.ts) | a small model, and a larger one for root causes and fixes                                             |
| Both answers right, here | 35.9%                                          | 92.3%, and 73.3% on the cases kept aside                                                              |
| The failure itself       | the error, the attempts and the steps          | the same                                                                                              |
| Root cause and a fix     | no                                             | for a failure it blames on the product, as text                                                       |
| Sent to the API          | nothing                                        | see below                                                                                             |
| Cost of the API          | nothing                                        | [about $0.002](agent-design.md#what-a-failure-costs) for a verdict, $0.13 with a root cause and a fix |

**What is sent**, for each failure: the error, the source of the test, the diff, and the earlier results. For a failure of the
product also the source of the files behind it, the steps of the test and the text of the page it was on. All of it is searched
for secrets first, by pattern, and that [is not a guarantee](limitations-and-guardrails.md).

**Those figures are of this repository's dataset. Nobody has measured Sentra on yours**, and the report says so in its footer. The
prompts were written against the failures of one application. Expect less than 92%, and read a verdict as a hint about where to
look first.

It has been tried on one repository that is not this one,
[playwright-ecommerce-framework](https://github.com/AKogut/playwright-ecommerce-framework/pull/182), a Playwright suite for an application
that is deployed elsewhere. On 12 failures whose cause was in the diff the model had both answers right every time. On 12 others the
application was broken and the diff did not say so. There it named the owner in 14 answers of 36, and called all of them
`intermittent` once the runs before were green. That was under `triage.v2`, before a repository without a product had rules of its own ([the tables](limitations-and-guardrails.md#in-a-repository-that-is-not-this-one)).

## Inputs and outputs

| Input               | Default             | What it is                                                                                                                                                            |
| ------------------- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reports`           | `results.json`      | One path or glob per line, from the root of the workspace. A line that leads to no file is a warning, and no file at all is an error                                  |
| `test-paths`        | none                | Test code that its path does not show, one path or glob per line. `tests/`, `e2e/` and `*.spec.ts` are known without it. `.` when the repository has no product in it |
| `anthropic-api-key` | none                | The only way to a paid run. A key in the environment of the job is ignored                                                                                            |
| `token-budget`      | `500000`            | The most input tokens one run may spend, [about $2](agent-design.md#what-a-failure-costs) at the default. Failures past it are listed as unclassified                 |
| `comment`           | `true`              | Keep one comment on the pull request. With `false` the report is only where it always is as well: in the summary of the run and in the `triage-report` artifact       |
| `html-report`       | `false`             | Upload the [interactive report](#the-interactive-report) on its own as well, so that a browser opens it, and link to it from the comment and the summary of the run   |
| `github-token`      | the job's own token | The token that comments                                                                                                                                               |

| Output        | What it is                                                     |
| ------------- | -------------------------------------------------------------- |
| `triaged`     | How many failed or flaky tests the run had                     |
| `report`      | The path of the report. Empty when there was nothing to triage |
| `html-report` | The path of the interactive report. Empty when there is none   |

## The interactive report

The comment is made to be read. `triage-report.html` is made to be worked through: filter it to what the product has to answer for, search,
sort, go from one finding to the next, and copy a link to one. It says the same as the comment, and nothing is cut from it.
[Here is one](https://akogut.github.io/ai-flaky-test-triage/triage-report.html), of the bundled run that `npm run demo` triages.

It is always in the `triage-report` artifact of the run: download that and open the file. To open it without downloading, ask for it on its
own:

```yaml
with:
  reports: results.json
  html-report: true
```

The comment then has a link to it, and so has the summary of the run. In v1.9 only the summary has. The link works for as long as GitHub keeps
the artifacts of the run, 90 days unless the repository says otherwise. To send somebody one finding, press _Copy anchor_ there and put it after that link. Whoever can open the run can open it, and nobody else. It is one file that loads nothing from anywhere, so it can
be passed on as it is. It has the names, errors and steps of your tests in it, searched for secrets as the comment is.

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
- **Playwright's projects are told apart.** With more than one, each test has its project in front, `[webkit] › …`, and a history of
  its own. Adding a second project therefore starts the histories again.
- **The same failure in several projects is one finding,** `[3 projects] › …`, with one verdict that is paid for once. The section below the table names them. A
  test that fails in one browser, or fails there in another way, has a row of its own
  ([ADR-0017](adr/0017-one-verdict-for-a-failure-in-several-projects.md)).
- **Tests with one name in one file are not told apart**, such as the cases of a `test.each` without a placeholder in its title. They share a
  history, and it keeps the worst of them. One file in two projects of Vitest is the same, because its report does not name them.
- **Two workflows are told apart**, by the names of their files. Each has a comment and a history. A workflow that runs on pull
  requests only reads the newest history of any, so with several suites keep `push` and `pull_request` in the file of each.
- **A run that broke outside its tests is triaged too:** a server that did not start, a file that did not load, a hook that threw.
- **A test that is expected to fail and does is not a failure,** and one that no longer does is.

## What it does not do

- **It reads Playwright and Vitest and nothing else.**
- **It runs on Linux runners.** That is where it is tested. The suite may have run on another machine or in a container, if that
  had the whole repository checked out and not a part of it. A suite in Playwright's container has been tried.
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
| No page and no steps under a failed browser test               | The artifact has the report without Playwright's `test-results/`, or `trace` is off and there are no steps to read                |
| "the commit changes product source", and it changes a selector | Page objects and selectors in `src/` look like a product. Name them in `test-paths`                                               |
| No comment, and a notice about the token                       | The job has no `pull-requests: write`, or the pull request is from a fork                                                         |
| No comment, and a notice that the pull request has moved on    | A newer push has a run of its own, and the comment is left to that one                                                            |
| No comment, and nothing else                                   | Nothing failed. A comment is written for a failure, and says so later when it is gone                                             |

## Versions

Pin a release, as above, or the commit of one. There is no `v1` tag that moves, because this action gets your source and maybe your
key, and what it does should not change under a workflow that nobody touched. [CHANGELOG](../CHANGELOG.md) lists what changed.
