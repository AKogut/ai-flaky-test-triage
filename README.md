# Sentra

**An AI triage layer for CI test failures — packaged as a pipeline step, not a service.**

[![CI](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/ci.yml/badge.svg)](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/ci.yml)
[![CodeQL](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/codeql.yml/badge.svg)](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AKogut/ai-flaky-test-triage/badge)](https://scorecard.dev/viewer/?uri=github.com/AKogut/ai-flaky-test-triage)
[![Open issues](https://img.shields.io/github/issues/AKogut/ai-flaky-test-triage?label=open%20issues)](https://github.com/AKogut/ai-flaky-test-triage/issues)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D26.0-brightgreen)](package.json)
[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/AKogut/ai-flaky-test-triage)

<!-- status:start -->

> **Project status: M9 — Observability, ablation & cost.**
> 9 of 11 milestones complete.
> Current exit criterion: `eval/ablation.md` reports every variant from [eval-methodology.md](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#ablation-study), and at least one context field is either justified by the numbers or removed because of them.
>
> Progress is tracked as [milestones](https://github.com/AKogut/ai-flaky-test-triage/milestones), not dates.

<!-- status:end -->

---

## The 60-second tour

- **What it does.** One step at the end of a CI run. It reads what the run already produced — the
  test report, the run history, the pull request's diff — and posts **one PR comment** that
  classifies every failure on two axes: who owns the fix (`app_code` / `test_code` /
  `environment`) and how it behaves on rerun (`deterministic` / `intermittent`). A failure that
  was already failing before the run is also listed as flaky debt, with the date it became unstable.
- **Why it is hard.** The dangerous failures look like flakes. A race in the product and a race in
  the test fail the same way and need opposite responses. This repository ships both on purpose,
  and the classifier has to tell them apart from a trace.
- **How it stays honest.** Every classifier is scored on a hand-labelled golden dataset
  (55 fixtures, 15 held out), against a non-LLM baseline, with confidence intervals, and gated in
  CI. The agent gets both axes right on **84.6%** of the development slice and the baseline on
  35.9%, a lead of 48.7pp [+26.2 to +65.0]. [What that does and does not say](#evaluation-honestly).
- **What it will not do.** Agents cannot edit code or push; their only output is the report. Untrusted text — test
  titles, stacks, diffs from fork PRs — is fenced, length-capped and scanned in linear time; output
  is schema-validated; a token budget bounds every run. CodeQL and OpenSSF Scorecard watch the
  repository itself.
- **Try it.** `git clone`, `npm ci`, `npm run demo` — no API key, no network, and in a [Codespace](https://codespaces.new/AKogut/ai-flaky-test-triage) only the last step:

<img src="docs/assets/demo.gif" width="760" alt="A terminal running npm run demo: the command prints a banner naming the input, demo/analysis.json, and the classifier that ran — the agent, replaying recorded responses with no network and no key — then reports that it classified 4 of 8 tests and wrote report.md.">

<sub>The text is the real output of `npm run demo`; only the pacing is the GIF's.</sub>

- **Read next:** [what a report looks like](#what-a-report-looks-like) ·
  [`eval/report.md`](eval/report.md) · [architecture](docs/architecture.md) ·
  [decision records](docs/adr/README.md) ·
  [this tour as a website](https://akogut.github.io/ai-flaky-test-triage/), with the eval reports and a demo report, rebuilt by CI when they change

---

## The problem

Flaky-test detectors tell you _which_ tests are unstable. They do not tell you _what to do
about it_. After every red CI run somebody still has to open the trace, read the stack, look
at the diff, and decide: is this a real bug, a badly written test, or the runner having a bad
day? That decision is repetitive, requires context from several places at once, and is exactly
the kind of work that gets skipped under deadline pressure — which is how a real regression
ends up rerun-until-green.

Sentra automates the **decision layer**, not the detection layer. It runs once, right after
the test step, reads what already exists in the CI checkout (test report, run history, git
diff), classifies every failure, and writes a single markdown report that gets posted as one PR
comment. When a verdict blames the application and is confident enough, two more agents state a
hypothesis for the root cause and suggest a fix, as text. How confident is enough is read from the
evaluation, not chosen.

## What this is

- A **single repository** that contains a small app, a test suite with genuine flakiness, and
  the AI pipeline that analyses the results.
- A **one-shot CLI pipeline**. Every part is `npm run <script>`. Nothing stays running.
- An **evaluated** system: the classifier is measured against a hand-labelled golden dataset,
  compared against a non-LLM baseline, and gated in CI —
  see [Evaluation, honestly](#evaluation-honestly).
- **Reproducible without credentials**: anyone can clone the repo and run the whole pipeline end
  to end with no API key. The model's answers to the golden dataset and the demo run are recorded
  and committed, and replayed from there.

## What this is not

- Not a service. No server, no queue, no webhook listener, no database to host.
- Not a GitHub App. PR comments are posted by a normal workflow step using the built-in
  `GITHUB_TOKEN`.
- Not an auto-fixer. Agents never write to the working tree, never push, never open PRs.
  Fix suggestions are text in a report that a human reads and decides on.
- Not a Flakemetry replacement. Flakemetry-style analysis is consumed here as a library; this
  project is the layer above it.

---

## What a report looks like

This is the comment CI posted on [#353](https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290),
where six end-to-end tests failed. All three agents wrote it. **Triage got all six verdicts right. The
baseline heuristic, which needs no model, got three on the same analysis.**

| Failure                                                     | What it is                  | Baseline                    | Agent |
| ----------------------------------------------------------- | --------------------------- | --------------------------- | ----- |
| Two quick moves of two tasks, and the second one is undone  | `app_code+intermittent`     | `test_code+deterministic`   | right |
| The 55th move of a task is not stored                       | `app_code+deterministic`    | `test_code+deterministic`   | right |
| Two tests take the same port at the same time               | `environment+intermittent`  | `environment+deterministic` | right |
| A test expects an old list of tasks                         | `test_code+deterministic`   | right                       | right |
| A text locator that matches two rows once the new one is in | `test_code+intermittent`    | right                       | right |
| The WebKit browser is not installed on the runner           | `environment+deterministic` | right                       | right |

The first two are bugs in the product, and the baseline blamed the tests for both.

<a href="https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pr-comment-dark.png">
  <img src="docs/assets/pr-comment-light.png" width="700" alt="The triage comment this repository's CI posted on pull request #353, whole: a table of six failing end-to-end tests with a quadrant, a confidence between 0.60 and 0.92 and a reason for each, then a hypothesis, an alternative, a suggested fix, its risks and a test gap for each of the two app_code ones. The footer names the model, the three prompt versions, 90342 tokens, $0.5232 and a measured accuracy of 81% joint, and says that root causes and suggested fixes are not scored.">
</picture>
</a>

**How it was made.** #353 is a small cleanup of two specs that fail on purpose. Its first push ran
without the model, and the baseline posted the comment. Then the pull request got the label
`triage: live`, and the second push ran the agents, which updated the same comment instead of adding
another. They took 55 seconds and cost $0.52, and the whole run finished four minutes after the push. The
picture is the comment as posted, neither cropped nor retouched ([text](docs/assets/pr-comment.md)). The
right answers were written down before the run, in
[a page about the deliberate failures](tests/e2e/README.md), and nothing from it was in the prompts. The
baseline column comes from `agents:analyze` run by hand, without a key, on the analysis that
[the same CI run](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49764393359) uploaded.

**What it does not show.** Six failures are an example, not a measurement, and six out of six is a good
run, not the rate to expect. All six defects are also in the golden dataset, captured from earlier runs,
and there the agent gets two of them wrong on one axis: the old list of tasks and the text locator. Both
hypotheses name the real cause here, but nobody scores hypotheses, so these are two good cases and no
more. They are also guesses by construction: an end-to-end failure does not name the application's
files, so the agent was not shown the code it explains, and it says so. The measurement is this:

| Classifier                      | Joint accuracy, dev slice (n = 39) | Hard quadrant, `app_code` + `intermittent` (n = 11) |
| ------------------------------- | ---------------------------------: | --------------------------------------------------: |
| Baseline heuristic              |                  35.9% [22.7–51.6] |                                    18.2% [5.1–47.7] |
| Triage agent, `claude-opus-5-5` |                  84.6% [70.3–92.8] |                                   90.9% [62.3–98.4] |

95% Wilson intervals, from [`eval/report.md`](eval/report.md). The two intervals for joint accuracy
do not overlap. Both classifiers answered the same fixtures, and the paired difference is +48.7pp
[+26.2 to +65.0].

---

## Architecture

```mermaid
flowchart TB
    subgraph ci["GitHub Actions run (ephemeral)"]
        direction TB
        BUILD["Build TaskFlow"] --> TEST["Run tests<br/>Vitest + Playwright"]
        TEST -->|"results.json"| FM["flakemetry-lib<br/>analyze()"]
        HIST[("history.json<br/>actions/cache")] <--> FM
        FM -->|"analysis.json"| ORCH["agents/run.ts"]

        subgraph agents["Agents (one-shot, structured output)"]
            direction LR
            T["Triage<br/>model, or baseline without a key"] -->|"app_code + confident"| RC["Root Cause"] --> FIX["Fix Suggestion"]
        end

        ORCH --> agents
        DIFF[("git diff<br/>via simple-git")] --> agents
        agents -->|"report.md"| COMMENT["PR comment<br/>actions/github-script"]
        agents -.->|"spans"| OTEL[("otel-spans.json")]
    end

    EVAL["npm run eval<br/>golden dataset + baseline"] -.->|"gates merge"| T
```

Every box lives and dies inside one CI job or one terminal command. There is deliberately no
box that stays on.

Full detail: [`docs/architecture.md`](docs/architecture.md).

---

## Classification taxonomy

A single flat label list (`real_bug | flaky_infra | stale_test | race_condition`) collapses under its own
weight — a race condition in application code _is_ a real bug, so the labels overlap and the
ground truth stops being reproducible. Sentra classifies on **two orthogonal axes** instead:

|                   | `deterministic`                                             | `intermittent`                                                                   |
| ----------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **`app_code`**    | Genuine regression. Fails every run.                        | Race / ordering bug in the product. Fails sometimes. **The dangerous quadrant.** |
| **`test_code`**   | Stale test — selector or assertion drifted from the app.    | Badly synchronised test — missing wait, shared state, ordering assumption.       |
| **`environment`** | Broken setup — missing dep, bad config, wrong Node version. | Infrastructure noise — runner timeout, port collision, network blip.             |

The first axis answers _who owns the fix_. The second answers _how it will behave on rerun_.
Neither is derivable from the other, and every failure has exactly one cell.

Rationale, edge cases, and labelling rules: [`docs/taxonomy.md`](docs/taxonomy.md).

---

## Quickstart

```bash
git clone https://github.com/AKogut/ai-flaky-test-triage.git
cd ai-flaky-test-triage
npm install
```

**Run the full pipeline with no API key** — no configuration, no network, no build:

```bash
npm run demo            # writes report.md
```

It classifies the bundled run in [`demo/`](demo/) with the triage agent, answering from responses
recorded in [`agents/replay/cassettes/`](agents/replay/cassettes/), and says so rather than implying
a live classification happened. Replay proves the plumbing — context assembly, the fences around untrusted text, the forced output
schema, the report — never the model's behaviour today; that is measured separately in
[`eval/report.md`](eval/report.md).

**Run the pipeline's stages yourself:**

```bash
npx playwright install chromium   # once: the browser the e2e half of npm test drives
npm test                     # unit + e2e, produces results.json and results-unit.json
npm run flakemetry:analyze   # test reports + history → analysis.json
npm run agents:analyze       # analysis.json → report.md
npm run analyze              # the two stages above as one command
```

`agents:analyze` calls the agents when `ANTHROPIC_API_KEY` is set, and runs the baseline
heuristic when it is not, naming which in the report. Signed in with `ant auth login` instead of a
key? Put `SENTRA_LIVE=1` in front. A live run is paid: the seven failures above cost $0.41, and a
failure that also gets a root cause and a fix costs
[about $0.19](docs/agent-design.md#what-a-failure-costs). CI runs the two stages as separate jobs, so
each can be read, retried and cached on its own; `npm run analyze` is the same two steps for a
terminal.

**Run TaskFlow locally:**

```bash
npm run dev             # API on :3001, client on :5173, Ctrl-C stops both
```

Ports come from `PORT` and `VITE_PORT`; a collision says so in a sentence rather than a stack
trace. The client proxies `/api` to the API, so there is no CORS layer to reason about.

**Reproduce the deliberate bug:**

```bash
SENTRA_CHAOS=284549 npm run dev     # seeded latency, off unless you ask
```

TaskFlow's optimistic reorder applies responses in the order they _arrive_ and never checks that an
arriving response is the newest one. Drag two tasks less than about 200ms apart and the second drag
is visibly undone — then refresh, and it comes back, because the server had it all along.

That is `app_code` + `intermittent`, the hard quadrant, and it is the failure this project exists to
classify. It is left in on purpose and
[documented](docs/limitations-and-guardrails.md#the-bug-that-is-left-in-on-purpose) rather than
hidden: the point is that the _classifier_ has to work it out from a trace.

`SENTRA_CHAOS=<seed>` delays API responses on a seeded schedule — the same seed always produces the
same interleaving, so a failure can be got back. The generator advances once per delayed request,
board loads included, so which delays a pair of drags receives depends on how many requests came
first. Under `npm run dev`, which loads the board twice, seed 284549 delays the first reorder by
199ms and the second by 1ms; a production build loads it once and gets 397ms then 199ms. Either way
the responses cross for drags less than about 198ms apart. The seed was measured in a browser, not
chosen, and a test pins both sequences. Off by default, and a test asserts that too.

**Check the classifier's accuracy yourself:**

```bash
SENTRA_REPLAY=1 npm run eval -- --classifier=agent   # the recorded answers → eval/report.md
npm run eval                                         # the baseline alone → eval/baseline-report.md
```

### Script reference

| Script                       | Milestone | What it does                                                                            |
| ---------------------------- | --------- | --------------------------------------------------------------------------------------- |
| `npm run help`               | M0        | Annotated listing of every pipeline command and its status                              |
| `npm run dev`                | M4        | Start TaskFlow (API + client) locally                                                   |
| `npm run build`              | M4        | Build the TaskFlow client bundle                                                        |
| `npm run test:unit`          | M0        | Vitest — API, flakemetry-lib, prompt builders, contracts; emits results-unit.json       |
| `npm run test:coverage`      | M2        | Vitest with coverage, enforcing the floor in vitest.config.ts                           |
| `npm run test:e2e`           | M5        | Playwright — TaskFlow UI flows, one server per worker; emits results.json               |
| `npm test`                   | M5        | Unit and E2E together                                                                   |
| `npm run flakemetry:analyze` | M6        | Test report + history → analysis.json                                                   |
| `npm run agents:analyze`     | M7        | analysis.json → report.md                                                               |
| `npm run analyze`            | M8        | flakemetry and agents in sequence                                                       |
| `npm run capture`            | M5        | Turn a real Playwright report into golden-dataset payloads                              |
| `npm run eval`               | M2        | Golden-dataset evaluation, the baseline by default; --classifier=agent → eval/report.md |
| `npm run eval:ablation`      | M9        | Context-ablation study → eval/ablation.md                                               |
| `npm run eval:model-tier`    | M9        | Smaller models against the one in use → eval/model-tier.md                              |
| `npm run demo`               | M3        | Full pipeline with no credentials, from recorded model responses                        |

Every script here runs today, and `npm run help` prints this table from the terminal. A script that is
planned but not implemented would be marked 🚧, and running it would name its issue.

**Spans.** Every `agents:analyze` run writes `otel-spans.json` beside `report.md`, and `jq` reads
it; there is nothing to install or start. To browse spans in a UI instead, there is an optional
local Jaeger: one `docker compose` command, and `SENTRA_OTLP_ENDPOINT` set for the runs you want
sent there. See [Optional: view spans in Jaeger](docs/agent-design.md#optional-view-spans-in-jaeger).
Nothing needs it, and CI never starts it.

---

## Repository layout

```
.
├── .github/
│   ├── workflows/ci.yml         # the entire pipeline, one workflow
│   ├── workflows/*.yml          # beside it: clean clone, wiki publish, Pages, CodeQL, Scorecard
│   ├── ISSUE_TEMPLATE/          # task / bug / experiment / dataset fixture / ADR forms
│   └── CODEOWNERS
├── .devcontainer/               # the Codespace: Node 26, npm ci before the first terminal
├── contracts/                   # Zod schemas + inferred types for every artifact
│                                #   the pipeline reads or writes
├── prompts/                     # versioned prompt files + the rubric they share
│                                #   with docs/taxonomy.md, and the loader
├── app/                         # TaskFlow — the system under test
│   ├── client/                  # React + TypeScript
│   └── server/                  # Express + SQLite, and the SENTRA_CHAOS layer
├── tests/
│   ├── unit/                    # Vitest — scripts, workflow and guardrails; package
│   │                            #   tests sit beside their code
│   ├── e2e/                     # Playwright, incl. genuinely flaky specs
│   └── fixtures/                # pipeline inputs and real reporter output
├── flakemetry-lib/              # flakemetry consumed as a library
│   ├── analyze.ts               # report + history → flakiness signal
│   └── history.ts               # history file I/O: merge, cap, atomic write
├── agents/                      # one flat package
│   ├── triage.ts                # two-axis classification
│   ├── root-cause.ts            # a hypothesis, for confident app_code verdicts
│   ├── fix-suggestion.ts        # a text-only suggestion for each hypothesis
│   ├── baseline.ts              # the non-LLM heuristic control
│   ├── context.ts               # the evidence bundle; sanitise.ts fences and caps it
│   ├── git.ts                   # read-only git access, the only simple-git import
│   ├── cassettes.ts             # record/replay for model calls
│   ├── replay/cassettes/        # recorded responses, for the eval and the demo
│   ├── assembly.ts              # which evidence and source each agent is given
│   ├── pipeline.ts              # fan-out, concurrency, budget, per-test isolation
│   ├── report.ts                # report.md, escaped and size-capped
│   └── run.ts                   # npm run agents:analyze
├── eval/
│   ├── golden-dataset/          # hand-labelled fixtures + ground truth
│   ├── metrics.ts               # accuracy, intervals, per-class F1
│   ├── calibration.ts           # reliability curve, ECE, threshold derivation
│   ├── gate.ts                  # the CI thresholds
│   ├── run-eval.ts              # npm run eval
│   ├── ablation.ts              # npm run eval:ablation → ablation.md
│   ├── model-tier.ts            # npm run eval:model-tier → model-tier.md
│   ├── report.md                # the committed result, with metrics.json
│   ├── baseline-report.md       # the control on its own
│   └── holdout-report.md        # the held-out slice
├── scripts/                     # CLI entry points — demo, dev, capture, cassettes,
│                                #   status banner, changelog, help
├── demo/                        # the bundled run `npm run demo` classifies
├── observability/               # optional: a local Jaeger for spans (docker-compose.yml)
├── docs/                        # architecture, taxonomy, methodology, ADRs
└── wiki/                        # source of the GitHub wiki, published by CI on merge
```

Run history, `.flakemetry/history.json`, is deliberately not in the tree: CI restores it from the
Actions cache and only `main` writes it back ([ADR-0004](docs/adr/0004-history-persistence-via-ci-cache.md)).

---

## Evaluation, honestly

The commitment, made before the first scored run, was that if the baseline won, this README would
say so. It did not win. Both classifiers answered the same fixtures, with the agent sampled five
times on each:

| Slice       |   n | Baseline, joint   | Agent, joint      | Difference, paired     |
| ----------- | --: | ----------------- | ----------------- | ---------------------- |
| Development |  39 | 35.9% [22.7–51.6] | 84.6% [70.3–92.8] | +48.7pp [+26.2, +65.0] |
| Held out    |  12 | 33.3% [13.8–60.9] | 91.7% [64.6–98.5] | +58.3pp [+19.7, +79.0] |

The held-out row was scored before the dataset last grew, and covers 12 of the 15 fixtures now in that
slice. The answers for the other three are recorded and have not been scored.

These are the second prompt's numbers. Eight of the development fixtures were added after it was final
(#171). On the 31 before them it scored 80.6% and the first prompt 67.7%, and on the held-out slice
91.7% and 83.3%. The first prompt's misses on the development slice showed what to change: a rule for
stale tests, and two facts the pipeline stated more firmly than it knew them. Each prompt was scored
on the held-out slice once, after it was final. At 12 fixtures that confirms the direction, not the
size. The second prompt leads the first on both slices, by 12.9pp [−5.7, +30.7] and 8.3pp [−22.7,
+38.2], and neither interval excludes zero.

**Where it wins** is the case the project exists for: a product race that looks like a flake. The
agent gets 10 of those 11 development fixtures right and the baseline 2. It also invented no
quotations: all 1,117 fragments it cited as evidence are in the text it was shown.

**What it needs.** [An ablation](eval/ablation.md) took the context away one part at a time. Without the diff
the agent drops to 59.0%. Without the history it drops to 76.9%, and gets 6 of the 11 races instead of 10.
With nothing but the error message it gets 56.4%, and 2 of the 11. The test's own source changed no label at
all ([what was decided from that](docs/eval-methodology.md#what-the-agents-study-found)).

**Where it fails** is just as clear, and it is not spread evenly.

- **An infrastructure failure next to a suspicious diff: 1 of 3.** When the commit touched the line
  that met the broken host, it leans towards blaming the commit. The first prompt got all 3.
- **A misleading history: 1 of 3.** Both misses name the wrong owner. One of them is the next point.
- **A change whose intent the diff does not show.** A regression in input validation reads like a
  contract withdrawn on purpose, and the agent calls the test stale in 3 samples of 5.
- **The baseline alone is right on 3 fixtures** that the agent gets wrong.

**It clears the project's own accuracy floor, because the dataset grew.** The gate asks for a lower
bound of 65%. At 31 fixtures the agent missed it by one, with 25 right. #171 added eight captured
failures, the agent got all eight, and the lower bound is now 70.3%. It did not get better at the older
31, where it is still 25. Four of the eight are straightforward cases. Without those four it would be 29
of 35, 82.9% [67.3–91.9], which clears the floor as well.

Scoring both slices cost $3.67 as Message Batches. At the standard rate a CI run with 50 failures
costs about $1.63. CI triage here runs the baseline unless a maintainer asks for a live run with the
label `triage: live`, because every live run costs money.

An AI classifier that reports its own accuracy on data its author wrote is measuring nothing.
Three things keep the numbers meaningful:

**A non-LLM baseline.** [`agents/baseline.ts`](agents/baseline.ts), about ninety lines of rules. An
infrastructure error in the failure message means `environment`; otherwise any changed non-test
source file in the diff means `app_code`; otherwise a failure that names a selector or a wait means
`test_code`; otherwise `app_code`. An unbroken failure streak of two or more, with no pass on
retry, means `deterministic`, and anything else `intermittent`. On the development slice it scores
35.9% joint accuracy [22.7–51.6] over 39 fixtures
([`eval/baseline-report.md`](eval/baseline-report.md)). The
agent's number is only interesting relative to that.

**Adversarial fixtures.** The golden dataset deliberately over-weights the hard quadrants: real
races that look like flakes, environment noise that looks like a regression, stale tests that
look like bugs. Obvious cases are the minority. It holds 55 fixtures — 40 for development, 15 held
out — against a target of 60.

**Reported uncertainty.** At n=39 that 95% interval is 29 points wide, and LLM output is
non-deterministic, and this model exposes no sampling controls to pretend otherwise — so the
evaluator runs N samples per fixture (five for the agent, one for the deterministic baseline) and
reports mean, variance, and confidence intervals. The CI gate fires on the lower bound, not the
point estimate.

There is a pleasing irony in a flaky-test triage tool having a flaky test suite of its own. It
is documented rather than hidden: [`docs/eval-methodology.md`](docs/eval-methodology.md).

---

## Limitations & guardrails

- **No write access, by construction.** Agents read `analysis.json`, the checked-out source,
  and `git diff`. They have no filesystem-write tool and no git-push tool. A fix suggestion is
  a string in a markdown file.
- **No auto-merge, no auto-fix, no approving reviews.** Sentra's output is a comment. Every
  decision stays with a human.
- **Fork PRs do not get secrets.** GitHub gives a `pull_request` workflow from a fork no secrets
  and a read-only `GITHUB_TOKEN`, and `pull_request_target` is not used because it would run
  untrusted code with write-scoped credentials. On a fork PR the pipeline still produces a
  baseline report that says why the model did not run, and uploads it as the `triage-report`
  artifact; the comment step cannot post with a read-only token. Not yet tried with a real fork.
- **The classifier is wrong sometimes.** The agent gets about one failure in six wrong on the
  golden dataset. Measured accuracy and the confusion matrices are in `eval/report.md`, and every PR comment quotes the measured
  accuracy of the classifier that produced it. Treat output as a prioritisation hint, not a verdict.
- **Prompt injection surface.** Test names, assertion messages, and diff content flow into
  prompts. They are wrapped, escaped, and length-capped, and the agent's output is
  schema-validated so a hostile string cannot change what the pipeline does.
- **Source leaves the repository once a key is set.** With an API key configured, source snippets
  and diff hunks from the checkout go to the Anthropic API after a best-effort secret scrub. CI here
  passes its key to the agents only when asked: the `triage: live` label on a pull request, or the
  `live_triage` input of a manual run. Every other run gets the baseline's report and sends nothing.
- **Cost is bounded per run.** One token budget covers the whole run and is checked before each
  call. Once it refuses one, the orchestrator stops dispatching rather than fanning out over a
  300-failure run, and lists every test it never reached as unclassified.

Full write-up: [`docs/limitations-and-guardrails.md`](docs/limitations-and-guardrails.md).

---

## Roadmap

Work is tracked as milestones, dataset-first — the evaluation harness and a measurable
classifier were built _before_ the demo app, so that the core hypothesis would be tested before time went into
UI. The order held and the test did not: the agent was first scored four months later, when there was a key to
call the model with ([ADR-0011](docs/adr/0011-a-milestone-that-measures-ends-with-the-number.md)).

| Milestone | Theme                                   |
| --------- | --------------------------------------- |
| **M0**    | Foundations & repo hygiene              |
| **M1**    | Contracts, schemas & taxonomy           |
| **M2**    | Golden dataset, baseline & eval harness |
| **M3**    | Triage agent + replay mode              |
| **M4**    | TaskFlow application                    |
| **M5**    | Test suite & emergent flakiness         |
| **M6**    | flakemetry-lib integration              |
| **M7**    | Root-cause & fix-suggestion agents      |
| **M8**    | End-to-end CI & PR comment              |
| **M9**    | Observability, ablation & cost          |
| **M10**   | Documentation, wiki & v1.0              |

[Browse the milestones →](https://github.com/AKogut/ai-flaky-test-triage/milestones)

## Definition of Done

`v1.0.0` ships when every line below holds on a clean clone ([ROADMAP](ROADMAP.md), M10). Each is
a command to run or a thing to look at. [`clean-clone.yml`](.github/workflows/clean-clone.yml)
runs 1 and 2 on a fresh Linux and macOS runner every week (#85).

1. `git clone` → `npm install` → `npm run demo` writes `report.md` with no API key and no other
   setup, on Linux and macOS, and the time from clone to output is measured and stated here.
   Clone to `report.md` took **11 s on Linux and 22 s on macOS**, measured on 2026-12-15 in
   [run 49550072006](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49550072006):
   a full-history clone, `npm install` with no npm cache, and the demo, with Node 26 already
   installed. Newer numbers, if this date is old, are on the
   [workflow's runs](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/clean-clone.yml).
2. `npm test` and `npm run eval` run to completion without an API key. `npm test` may be red — the
   suite carries specs that fail on purpose — but it writes `results.json` and `results-unit.json`.
   It needs the Playwright browser first: `npx playwright install chromium`, with `--with-deps` on
   a Linux machine that lacks its libraries. In the same run the whole job, clone to last step
   with the browser download, took 1 min 30 s on Linux and 2 min 42 s on macOS.
3. A pull request that touches a flaky spec gets exactly one comment, and pushing again updates it
   rather than adding another. [#353](https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290)
   did, on 2026-12-16 (#75).
4. `eval/report.md` scores the triage agent and the baseline on the same fixtures, with intervals —
   and if the baseline wins, this README says so (#38).
5. `v1.0.0` is tagged with the `eval/report.md` headline numbers in its release notes (#87).

Not met yet. 1 to 4 hold: 1 and 2 on a clean runner, as measured above, 3 on the pull request it links
to, and 4 since the agent was scored. 5 is the release.

---

## Contributing & workflow

Branch naming, commit convention, review requirements, and the merge strategy are documented in
[`CONTRIBUTING.md`](CONTRIBUTING.md) and [`docs/branching-strategy.md`](docs/branching-strategy.md).
The short version: trunk-based on `main`, short-lived `feat/…` branches, Conventional Commits,
squash merge, green CI required.

Architectural decisions are recorded as ADRs in [`docs/adr/`](docs/adr/).

## Further reading

- [Wiki](https://github.com/AKogut/ai-flaky-test-triage/wiki) — the long-form documentation
- [`docs/architecture.md`](docs/architecture.md) — component design and data flow
- [`docs/agent-design.md`](docs/agent-design.md) — prompts, schemas, and why there is no loop
- [`docs/taxonomy.md`](docs/taxonomy.md) — the classification scheme and labelling rules
- [`docs/eval-methodology.md`](docs/eval-methodology.md) — how accuracy is measured

## License

[MIT](LICENSE) © Andrii Kohut
