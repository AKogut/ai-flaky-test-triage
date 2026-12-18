# ADR-0013: Triage sees the page at the failure

- **Status:** Proposed
- **Date:** 2026-12-18
- **Deciders:** @AKogut
- **Related:** #425, #424, [ADR-0007](0007-no-github-app-no-pull-request-target.md), [ADR-0012](0012-triage-runs-on-the-smaller-model.md)

## Context

The error of an end-to-end test says what was missing. It does not say what was on the screen instead. For
`complete-the-first.spec.ts` that second half is the cause: the test clicked the "Completed" filter and not a task. The
agent has the right label for it in all 20 recorded answers, and names the cause in none (#424).

Playwright writes the page for every failed test, as text, into `error-context.md`. CI keeps the file. Three things make
using it more than a matter of reading it:

- **The file is not only the page.** It opens with instructions to an AI, to explain the failure and to propose a fix, and it
  ends with the spec's source, comments included. In this dataset a comment can be the answer.
- **The path to it is written by the pull request's own code**, in the report. What that path opens goes into a prompt and
  into an artifact anybody can download.
- **It is not always the page.** When an assertion finds its element and the value is wrong, Playwright saves that element
  alone. That is 5 of the 13 snapshots on the development slice, and they repeat what the error says.

## Decision

Proposed, until [the rule](../eval-methodology.md#the-rule-for-the-page) has its answer:

- The Playwright normaliser takes the page out of `error-context.md`, and nothing else of that file. It travels in
  `analysis.json` as `error.page`.
- A file is opened only if it is an `error-context.md` under the `test-results/` beside the report, and never through a symbolic link.
- Triage gets it as `pageSnapshot`: untrusted, redacted, fenced, and cut at 4,000 characters, like every other field.
- It goes only to a prompt that says what it is. `triage.v3` does. The requests of `triage.v2`, of root cause and of fix
  suggestion do not change by a character.

## Options considered

### Option A — Leave it out

- **Pros:** nothing to carry, and no new text from a pull request in the prompt.
- **Cons:** for a failed end-to-end test the agent argues from the absence of an element. A developer would open the page first.

### Option B — Send the whole `error-context.md`

- **Pros:** one file, no parsing.
- **Cons:** it puts somebody else's instructions into the prompt, and the spec's comments past the rule that strips them.

### Option C — Send the screenshot or the trace

- **Pros:** the screenshot shows layout, and the trace shows every step and not only the last moment.
- **Cons:** neither is text. Nothing here could redact a secret in a picture, quote it as evidence, or keep it in a fixture that a person can review.

### Option D — Send the page alone, to triage alone (chosen)

- **Pros:** the one part that is evidence, through the guards that every other field passes. Triage is the one agent that is measured.
- **Cons:** it depends on the format of a file Playwright does not document. Two real files, named by the pinned version, are
  fixtures, so an upgrade has to look at it.

## Consequences

### Positive

- The agent can say what the test did, and not only what it failed to find.
- A new end-to-end fixture is captured with its page, by the same command.

### Negative / accepted costs

- About 800 more input tokens for a failure with a whole page.
- One more text that a pull request controls reaches the model. It can persuade, as a test title can, and it cannot do more:
  [prompt-injection considerations](../agent-design.md#prompt-injection-considerations).
- `analysis.json` is larger by the pages of the failed tests.

### What would make us revisit this

- The rule says no. Then `triage.v2` stays, the page stays in the fixtures, and this record says so.
- A held-out evaluation, on 2027-01-15 or later, where `triage.v3` is behind `triage.v2` on the same fixtures by two or more.
