# Architecture Overview

> Narrative orientation. The normative specification — types, field definitions, failure-mode table —
> is [`docs/architecture.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/architecture.md).
> Repository: [AKogut/ai-flaky-test-triage](https://github.com/AKogut/ai-flaky-test-triage).

## The constraint that shapes everything

Nothing runs persistently. Every component is a function invoked by a CLI script that exits. State
between runs is a file carried by the CI cache.

That is not minimalism for its own sake. The work is triggered exactly once per CI run and takes
seconds. Making it a service would add an availability problem, a deployment problem, and a
credentials problem to a workload with no continuous demand — and it would destroy the property
that matters most: someone can clone the repository and run the whole thing.

Full argument: [ADR-0001](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0001-single-repo-no-persistent-services.md).

## The pipeline, end to end

```mermaid
flowchart TB
    TEST["Tests run<br/>Vitest + Playwright"] -->|results.json| NORM["Normalise to TestRun"]
    NORM --> FM["flakemetry-lib analyze()"]
    HIST[("history.json<br/>CI cache")] <--> FM
    FM -->|analysis.json| BUNDLE["Context bundle assembler"]
    DIFF[("git diff<br/>read-only facade")] --> BUNDLE
    SRC[("test source")] --> BUNDLE
    CODE[("source the stack names")] --> RC
    BUNDLE --> TRIAGE["Triage agent"]
    TRIAGE -->|"app_code above a calibrated threshold"| RC["Root-cause agent"]
    RC --> FIX["Fix-suggestion agent"]
    TRIAGE --> REPORT["report.md"]
    RC --> REPORT
    FIX --> REPORT
    REPORT --> COMMENT["PR comment (upsert)"]
```

Six stages. Each is a pure-ish function over files, which is why each is testable without a
network, a browser, or a git repository.

## Stage by stage, and why each exists

**Normalisation.** Playwright and Vitest emit different shapes; both become a single `TestRun`
type at the boundary. Everything downstream is reporter-agnostic. The payoff is that a Playwright
major version bump breaks one file loudly instead of silently corrupting the flakiness signal three
stages later.

**Flakiness analysis.** Merges the current run against the stored history and produces per-test
signal: an alternation-weighted flakiness score, a failure streak, whether the test is new. The
scoring measures _alternation_, not failure rate — a test that fails 100% of the time is not flaky,
it is broken, and conflating those would put every genuine regression in the `intermittent` bucket.

**Context assembly.** The most consequential and least glamorous stage. It turns one entry in
`analysis.json` into the evidence bundle the model sees: error, stack, snippet, flakiness history,
diff, whether the diff touches the file under test, the test's own source, and the tests that ran
before it on the same worker
([ADR-0008](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0008-run-level-context-is-the-worker-sequence.md)).
In CI the diff is the pull request's own, read through the read-only git facade in `agents/git.ts`.

Because the agents are single-shot with no tools, the ceiling on classification accuracy is set
here, not in the prompt. Improving accuracy means improving what the model can see — which is
ordinary engineering rather than prompt tinkering, and is arguably the point.

**Triage.** One model call, forced output schema, two-axis classification. Details in
[Agent Design](Agent-Design).

**Root cause and fix suggestion.** Run only for `app_code` classifications above a confidence
threshold read off the calibration curve, which the evaluation writes and the pipeline reads. Both produce
text. Neither can write anything. They run after every failure has its verdict, so a budget that runs out
costs explanations before it costs verdicts.

**Report and comment.** One markdown document, posted once and edited in place on subsequent
pushes. Its footer quotes the measured accuracy of whichever classifier ran, so nobody reads it as ground
truth. That is the baseline, unless a maintainer asked for a live run.

## State between runs

The only genuinely stateful thing is the test history, and it lives in the GitHub Actions cache
with a fallback chain from branch history to `main` history.

Two design points worth knowing:

- **Only `main` writes.** Pull-request runs read history but never update it. This eliminates the
  lost-update race between concurrent runs entirely rather than mitigating it. A run on `main` that
  is replaced while it waits still leaves a gap.
- **Cache is not durable.** Eviction after seven days idle is normal. A missing history is an
  expected operating condition, not an error: every test looks new, the `determinism` axis degrades
  to within-run retry evidence, and the report says so rather than quietly getting worse.

Rationale and rejected alternatives: [ADR-0004](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0004-history-persistence-via-ci-cache.md).

## Degradation, not failure

The pipeline never fails a build because of its own problems. A red X caused by the triage tool
rather than by the tests would train everyone to ignore the check, which is the one outcome that
makes the whole project useless.

So a failure degrades and announces itself: no credentials → baseline heuristic only, which is always the case
on a fork PR and is the default on every CI run; API error → that one test is `unclassified`; budget
exhausted → stop dispatching and list what was dropped; no history → every test reads as new, and the report
says so.

The exception is input that cannot be trusted: a malformed test report, or none at all, fails its step loudly.
That one _should_ be noisy — it means a contract broke. The build is still not red because of it.

Each mode was triggered to see what it really does, and some did not do what these pages said. The table, with
the test behind each row, is in
[the architecture doc](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/architecture.md#failure-modes-and-degradation).

## What is deliberately absent

No agent loop ([ADR-0006](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0006-single-shot-agents-no-loop.md)),
no vector store, no fine-tuning, no cross-repository service. Each of those was considered and
rejected for a stated reason rather than overlooked, and each rejection is written as a testable
claim — the ablation study (`npm run eval:ablation`, #78) lists a multi-step agent variant, not
built yet (#80), precisely so that "no loop" remains an empirical position rather than a preference.

## Further reading

- [`docs/architecture.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/architecture.md) — types, field tables, failure modes
- [Agent Design](Agent-Design) — prompts, schemas, orchestration
- [Decision Records](Decision-Records) — the eight ADRs
