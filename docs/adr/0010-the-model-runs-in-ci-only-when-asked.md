# ADR-0010: The model runs in CI only when a maintainer asks

- **Status:** Accepted
- **Date:** 2026-12-16
- **Deciders:** @AKogut
- **Related:** #351, #75, [ADR-0005](0005-replay-cassettes-for-credential-free-demo.md), [ADR-0007](0007-no-github-app-no-pull-request-target.md)

## Context

[ADR-0007](0007-no-github-app-no-pull-request-target.md) assumed two kinds of run: a pull request from this
repository, which has the API key and gets the agent, and one from a fork, which does not and gets the
baseline. That was written before there was a key.

When the key arrived (#75), the numbers were known. The suite carries specs that fail on purpose, so every
run has something to classify. A live run over the seven failures of that time cost $0.41. Giving the key to
every run would have charged that on each push and on each merge to `main`, mostly for classifying the same
planted failures again. After v1.0 the repository goes into maintenance, where nobody watches a bill.

## Decision

`Agent triage` receives `ANTHROPIC_API_KEY` only on a pull request with the `triage: live` label, or in a
manual run with the `live_triage` input. Every other run gets an empty value and posts the baseline's report,
which says which classifier wrote it.

## Options considered

### Option A — Give the key to every run in this repository

- **Pros:** what ADR-0007 assumed; every comment shows the better classifier.
- **Cons:** about $0.41 a push for the same answers; the cost follows the number of pushes, dependency
  updates included.

### Option B — Give it to every run, with a lower token budget

- **Pros:** a bounded price for each run.
- **Cons:** the budget bounds one run, not their number. A budget low enough to matter would leave failures
  unclassified.

### Option C — Only when asked (chosen)

- **Pros:** money is spent when somebody wants the answer; the default path costs nothing and sends nothing
  outside the repository; putting a label on a pull request takes triage rights, so a fork's author cannot
  do it.
- **Cons:** the default comment comes from the weaker classifier.

## Consequences

### Positive

- A forgotten pull request costs nothing.
- Source leaves the repository only when a maintainer decided that it should.
- The degraded path is exercised on every run, so it cannot rot.

### Negative / accepted costs

- Most comments here come from a classifier that gets 35.9% right on the development slice, where the agent
  got 84.6% when this was decided. The footer quotes the figure of the one that ran.
- The label is read from the event that started the run, so it takes effect on the next push.
- A reader who sees only a default comment sees the project at its weakest. The README shows a live one.

### What would make us revisit this

A suite whose failures are news rather than planted, where a wrong verdict costs more than $0.06. Then the
key belongs on every pull request, and the label becomes the way to switch it off.

**Updated after acceptance.** The prices here are of `claude-opus-5-5`. Since #397 triage runs on a model that costs 1/27,
and root cause and the fix do not ([what a failure costs](../agent-design.md#what-a-failure-costs)). The decision stands: a
run here still pays for the same planted failures again, and it would still send source out on every push.
