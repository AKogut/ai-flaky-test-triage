# Sentra

**Reads a red CI run and posts one comment on the pull request: who owns each failure (the product, the test or the environment) and whether a rerun would hide it.**

[![CI](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/ci.yml/badge.svg)](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/ci.yml)
[![CodeQL](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/codeql.yml/badge.svg)](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/AKogut/ai-flaky-test-triage/badge)](https://scorecard.dev/viewer/?uri=github.com/AKogut/ai-flaky-test-triage)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D26.0-brightgreen)](package.json)
[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/AKogut/ai-flaky-test-triage)

## The 60-second tour

It gets both answers right on **92.3%** of 39 hand-labelled cases. Simple rules, with no model, get
35.9%. The difference is 56.4pp, 95% interval [+36.3 to +70.5]. On 15 cases kept aside it gets 73.3% [48.0–89.1].
[What that does and does not say](#evaluation-honestly).

<a href="https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pr-comment-top-dark.png">
  <img src="docs/assets/pr-comment-top-light.png" width="700" alt="The top of the triage comment this repository's CI posted on pull request #353. Six tests failed, and a table gives each one a quadrant, a confidence and a reason. The four rows shown are environment+intermittent at 0.80, test_code+intermittent at 0.74, app_code+intermittent at 0.60 and app_code+deterministic at 0.72.">
</picture>
</a>

<sub>The top of a real comment. [All of it](docs/example-report.md), with how it was made and what it does not show.</sub>

The comment can link to an interactive report of the same run.
**[Open one in the browser](https://akogut.github.io/ai-flaky-test-triage/triage-report.html)**, made by the demo below.

- **Why it is hard.** The dangerous failures look like flakes. A race in the product and a race in the
  test fail the same way and need opposite responses. This repository ships both on purpose.
- **What it will not do.** Agents cannot edit code or push: their only output is the report. Test titles,
  stacks and diffs are treated as untrusted, answers are validated against a schema, and a token budget
  bounds every run.
- **Try it.** `git clone`, `npm ci`, `npm run demo`: no API key, no network. In a
  [Codespace](https://codespaces.new/AKogut/ai-flaky-test-triage) only the last step.

<img src="docs/assets/demo.gif" width="700" alt="A terminal running npm run demo: the command prints a banner naming the input, demo/analysis.json, and the classifier that ran — the agent, replaying recorded responses with no network and no key — then reports that it classified 4 of 8 tests and wrote report.md.">

- **Read next:** [`eval/report.md`](eval/report.md) · [architecture](docs/architecture.md) ·
  [decision records](docs/adr/README.md) ·
  [this tour as a website](https://akogut.github.io/ai-flaky-test-triage/), with the eval reports and a demo report

---

## The problem

Flaky-test detectors say _which_ tests are unstable. They do not say what to do about it. After every red
run somebody still opens the trace, reads the stack, looks at the diff and decides: a real bug, a bad
test, or the runner having a bad day? Under a deadline that work is skipped, and a real regression is
rerun until it is green.

Sentra automates that decision, not the detection. It is one step at the end of a CI run, not a service.
It reads the test report, the run history and the diff, classifies every failure, and writes one markdown
report. When a verdict blames the application and is confident enough, two more agents state a hypothesis
for the root cause and suggest a fix, as text.

Every failure gets one cell of this table ([rules and edge cases](docs/taxonomy.md)):

|                   | `deterministic`                                             | `intermittent`                                                                   |
| ----------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **`app_code`**    | Genuine regression. Fails every run.                        | Race / ordering bug in the product. Fails sometimes. **The dangerous quadrant.** |
| **`test_code`**   | Stale test — selector or assertion drifted from the app.    | Badly synchronised test — missing wait, shared state, ordering assumption.       |
| **`environment`** | Broken setup — missing dep, bad config, wrong Node version. | Infrastructure noise — runner timeout, port collision, network blip.             |

## What a report looks like

[One real comment](docs/example-report.md), on six end-to-end tests that failed. Triage got all six right
and the baseline three. It took 55 seconds and cost $0.52, with all three agents on the larger model, which triage has
left since. The two failures it blamed on the product were
bugs in the product, and the baseline blamed the tests for both. Six failures are an example, not a
measurement. The measurement is [below](#evaluation-honestly).

## Quickstart

```bash
git clone https://github.com/AKogut/ai-flaky-test-triage.git
cd ai-flaky-test-triage
npm install
npm run demo                 # the whole pipeline on a bundled run, writes report.md
```

It writes `triage-report.html` too, the same report to filter and search in a browser. In CI the comment
links to it.

The demo answers from [recorded responses](agents/replay/cassettes/), so it shows the plumbing and not how
the model behaves today. To run the stages on this repository's own tests:

```bash
npx playwright install chromium
npm test                     # unit and end-to-end, some of which fail on purpose
npm run analyze              # reports + history → analysis.json → report.md
```

Without `ANTHROPIC_API_KEY` the baseline classifies, and the report says so. With it the agents run, and
that is paid: [about $0.13](docs/agent-design.md#what-a-failure-costs) for a failure that also gets a root
cause and a fix, and about $0.002 for a verdict alone.

### In your repository

After the job that runs your Playwright or Vitest suite:

```yaml
# in a job of its own, with `needs: test` and `if: ${{ !cancelled() }}`
- uses: AKogut/ai-flaky-test-triage@v1.10.1
  with:
    reports: results.json
```

With `html-report: true` the comment links to [the interactive report](docs/use-it.md#the-interactive-report) of the run.
[How to set it up](docs/use-it.md) has the whole workflow, what is sent where and what it costs. Without a key it calls no
model. How often it is right was measured here and not on your failures.

### Here

`npm run help` lists every command, and [Getting Started](https://github.com/AKogut/ai-flaky-test-triage/wiki/Getting-Started)
has the rest: the demo app, reproducing the race with a seed, running live. An optional
[local Jaeger](docs/agent-design.md#optional-view-spans-in-jaeger) in Docker shows the spans of a run.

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
        agents -->|"triage-report.html"| PAGE["Interactive report<br/>artifact, linked from the comment"]
        agents -.->|"spans"| OTEL[("otel-spans.json")]
    end

    EVAL["npm run eval<br/>golden dataset + baseline"] -.->|"gates merge"| T
```

Every box lives and dies inside one CI job or one terminal command. Nothing stays running. Full detail,
and where things are in the tree: [`docs/architecture.md`](docs/architecture.md).

## Evaluation, honestly

The commitment, made before the first scored run, was that if the baseline won, this README would say so.
It did not win. Both classifiers answered the same fixtures, the agent five times each:

| Slice       | Triage model                |   n | Baseline, both axes right | Agent, both axes right | Difference, paired     |
| ----------- | --------------------------- | --: | ------------------------- | ---------------------- | ---------------------- |
| Development | `claude-haiku-5-5`, in use  |  39 | 35.9% [22.7–51.6]         | 92.3% [79.7–97.3]      | +56.4pp [+36.3, +70.5] |
| Held out    | `claude-haiku-5-5`, in use  |  15 | 40.0% [19.8–64.3]         | 73.3% [48.0–89.1]      | not compared yet       |
| Held out    | `claude-opus-5-5`, replaced |  15 | 40.0% [19.8–64.3]         | 80.0% [54.8–93.0]      | +40.0pp [+5.0, +64.0]  |

95% intervals. The prompt was written on the development slice and the model was chosen there, so expect less of a new
failure. The held-out slice is scored rarely, and [every run is logged](eval/holdout-log.json). At that size it
confirms the direction, not the number. Its [report](eval/holdout-report.md) is still of the replaced model.

- **Where it wins** is the case the project exists for, a product race that looks like a flake: all 11
  right, and the baseline 2. All 923 fragments it quoted as evidence are in the text it was shown.
- **Where it fails.** A misleading history: 1 of 3. One of the two it misses is a regression that reads like a rule
  withdrawn on purpose. On one fixture, a port that an earlier job still holds, the baseline is right and the agent is not.
- **What it needs.** Without the diff it drops to 64.1%, without the history to 79.5%
  ([the ablation](eval/ablation.md)).
- **What it did not need** is the larger model. `claude-haiku-5-5` lost none of the 39 fixtures to
  `claude-opus-5-5` and gained three, at [1/27 of the cost](eval/model-tier.md). On the 15 held-out ones it lost
  two and gained one, which [passes the test set in advance](eval/model-tier-holdout.md) with nothing to spare.
  Triage [moved](docs/adr/0012-triage-runs-on-the-smaller-model.md). Root causes and fixes stay on the larger one.
- **What nobody scores:** root causes and suggested fixes. They are there to be read, not trusted.

The author labelled the dataset, so the numbers rest on three things: a [baseline](agents/baseline.ts) of
about ninety lines of rules, fixtures that deliberately favour the hard cases, and intervals on every
figure. CI blocks a merge on the lower bound, not on the point estimate. The method, its history and its
threats to validity: [`docs/eval-methodology.md`](docs/eval-methodology.md). What was assumed and turned out
wrong: [the retrospective](docs/retrospective.md).

## Limitations & guardrails

- **It is wrong about one failure in thirteen on the development cases, and one in four on the held-out ones.** Every comment quotes the measured accuracy of the classifier
  that wrote it. Treat it as a hint about where to look first.
- **It cannot write.** Agents read `analysis.json`, the source and `git diff`. A suggested fix is text in a
  report, and nothing applies it.
- **Forks get the baseline.** GitHub gives a fork's run no secrets, so the model does not run, and a
  read-only token, so the report is an artifact and not a comment. Not yet tried with a real fork.
- **Source leaves the repository when the model runs.** Snippets and diff hunks go to the Anthropic API,
  after a best-effort scrub for secrets. CI here does that only when a maintainer asks, with the label
  `triage: live`.
- **Cost is bounded.** One token budget covers the run. What it did not reach is listed as unclassified.

In full: [`docs/limitations-and-guardrails.md`](docs/limitations-and-guardrails.md).

## Status

<!-- status:start -->

> **Released, and in maintenance.** All 11 milestones are complete, and the
> [Definition of Done](https://github.com/AKogut/ai-flaky-test-triage#definition-of-done) holds end to end on a clean clone. See
> [`eval/report.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md) for how well the classifier actually performs.

<!-- status:end -->

Every milestone with its exit criterion, and what maintenance means here: [`ROADMAP.md`](ROADMAP.md).

## Definition of Done

`v1.0.0` shipped when every line below held on a clean clone ([ROADMAP](ROADMAP.md), M10). Each is
a command to run or a thing to look at. [`clean-clone.yml`](.github/workflows/clean-clone.yml)
runs 1 and 2 on a fresh Linux and macOS runner every week (#85).

1. `git clone` → `npm install` → `npm run demo` writes `report.md` with no API key and no other
   setup, on Linux and macOS, and the time from clone to output is measured and stated here.
   Clone to `report.md` took **15 s on Linux and 22 s on macOS**, measured on 2026-12-16 in
   [run 49810762634](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49810762634):
   a full-history clone, `npm install` with no npm cache, and the demo, with Node 26 already
   installed. Newer numbers, if this date is old, are on the
   [workflow's runs](https://github.com/AKogut/ai-flaky-test-triage/actions/workflows/clean-clone.yml).
2. `npm test` and `npm run eval` run to completion without an API key. `npm test` may be red — the
   suite carries specs that fail on purpose — but it writes `results.json` and `results-unit.json`.
   It needs the Playwright browser first: `npx playwright install chromium`, with `--with-deps` on
   a Linux machine that lacks its libraries. In the same run the whole job, clone to last step
   with the browser download, took 2 min 27 s on Linux and 2 min 50 s on macOS.
3. A pull request that touches a flaky spec gets exactly one comment, and pushing again updates it
   rather than adding another. [#353](https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290)
   did, on 2026-12-16 (#75).
4. `eval/report.md` scores the triage agent and the baseline on the same fixtures, with intervals —
   and if the baseline wins, this README says so (#38).
5. `v1.0.0` is tagged with the `eval/report.md` headline numbers in its release notes (#87).

Met on 2026-12-16: 1 and 2 on a clean runner, as measured above, 3 on the pull request it links to, 4 since the
agent was scored, and 5 with [v1.0.0](https://github.com/AKogut/ai-flaky-test-triage/releases/tag/v1.0.0).

## Contributing

Trunk-based on `main`, short-lived branches, Conventional Commits, squash merge, green CI:
[`CONTRIBUTING.md`](CONTRIBUTING.md). Decisions are recorded in [`docs/adr/`](docs/adr/), and the long-form
documentation is the [wiki](https://github.com/AKogut/ai-flaky-test-triage/wiki).

## License

[MIT](LICENSE) © Andrii Kohut
