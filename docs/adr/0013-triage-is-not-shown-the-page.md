# ADR-0013: Triage is not shown the page at the failure

- **Status:** Accepted
- **Date:** 2026-12-18
- **Deciders:** @AKogut
- **Related:** #425, #428, #431, #424, [ADR-0007](0007-no-github-app-no-pull-request-target.md), [ADR-0012](0012-triage-runs-on-the-smaller-model.md)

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

Triage stays on `triage.v2`, which is not given the page. The way for the page to reach a prompt is built and kept.

`triage.v3` is given it, and [the rule](../eval-methodology.md#the-rule-for-the-page) that was merged before the run says no
([what the page did](../eval-methodology.md#what-the-page-did)). It lost one fixture of 39 and gained none, and no answer
named the cause it was written to show. What is kept:

- The Playwright normaliser takes the page out of `error-context.md`, and nothing else of that file. It travels in
  `analysis.json` as `error.page`.
- A file is opened only if it is an `error-context.md` that lies where the report says, in the directory of the report or in one above it, and never through a symbolic link.
- A prompt gets it as `pageSnapshot`: untrusted, redacted, fenced, and cut at 4,000 characters, like every other field.
- It goes only to a prompt that says what it is. `triage.v3` does, and it is not in force. The requests of `triage.v2`, of root cause and of fix
  suggestion do not change by a character.

**Confirmed on 2026-12-18 (#428).** `triage.v4` asks about a failure without a page exactly what `triage.v2` asks, and explains the page
beside the page. It lost no fixture, and it named the cause on four of five new failures where `triage.v2` named none. It named the
cause this record starts with in 2 answers of 5, and [its rule](../eval-methodology.md#the-rule-for-the-note) asked for 3. So the
decision stands ([what the note did](../eval-methodology.md#what-the-note-did)).

**And again on 2026-12-18 (#431).** `triage.v5` has the page and the steps of the test, with the element each one acted on. It named
the cause in 22 answers of 25 where a step had acted on another element, and `triage.v2` in none. It also lost a fixture, and
[its rule](../eval-methodology.md#the-rule-for-the-steps) allowed none. So the decision stands
([what the steps did](../eval-methodology.md#what-the-steps-did)). The steps travel in `analysis.json` as `error.steps`, under the same
guards as the page. Root cause is given them since #438 ([ADR-0014](0014-root-cause-is-given-the-steps.md)). Triage is not.

## Options considered

### Option A — Leave it out of the prompt (chosen, after the measurement)

- **Pros:** no new text from a pull request in the prompt, and no accuracy given up for a page that changed no verdict for the better.
- **Cons:** for a failed end-to-end test the agent argues from the absence of an element. A developer would open the page first.

### Option B — Send the whole `error-context.md`

- **Pros:** one file, no parsing.
- **Cons:** it puts somebody else's instructions into the prompt, and the spec's comments past the rule that strips them.

### Option C — Send the screenshot or the trace

- **Pros:** the screenshot shows layout, and the trace shows every step and not only the last moment.
- **Cons:** neither is text. Nothing here could redact a secret in a picture, quote it as evidence, or keep it in a fixture that a person can review.

### Option D — Send the page alone, to triage alone (built, measured, not in force)

- **Pros:** the one part that is evidence, through the guards that every other field passes. Triage is the one agent that is measured.
- **Cons:** it depends on the format of a file Playwright does not document. Two real files, named by the pinned version, are
  fixtures, so an upgrade has to look at it.

## Consequences

### Positive

- A new end-to-end fixture is captured with its page, by the same command, so the next prompt can be measured on more of them.
- `analysis.json` has the page for whoever reads it, without the rest of Playwright's file.

### Negative / accepted costs

- The agent goes on arguing from the absence of an element, and names no cause for such a failure.
- A field, a reader and a prompt version are kept that no run in production uses.
- `analysis.json` is larger by the pages of the failed tests.

### What would make us revisit this

- A version that asks about a failure without a page exactly what `triage.v2` asks, under a rule written before its answers. _Tried in
  #428, and not enough._
- A model that draws the conclusion. This one quoted the pressed filter in all five answers and did not see that the test had pressed it.
- Evidence of which element each step acted on. That is what both tries left the model to work out. _Tried in #431. The
  model drew the conclusion, and lost a fixture that the steps say nothing about._
- Failures that no version was chosen on. The development slice has been asked three times. The held-out slice can be consulted from
  2027-01-15.
