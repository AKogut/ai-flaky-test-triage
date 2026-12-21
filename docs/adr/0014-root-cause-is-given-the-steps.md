# ADR-0014: Root cause is given the steps of the test

- **Status:** Accepted
- **Date:** 2026-12-21
- **Deciders:** @AKogut
- **Related:** #438, #431, [ADR-0013](0013-triage-is-not-shown-the-page.md), [ADR-0006](0006-single-shot-agents-no-loop.md)

## Context

Root cause runs on verdicts that blame the application, and some of them are wrong. In an end-to-end test a locator can match an
element its author did not mean. The test then clicks something else, the application does what it was asked, and the report explains a
defect that does not exist. The agent cannot see that: it is given the test, the error and the diff.

Playwright's trace has the answer, and the analysis already takes it out as `error.steps`: which element each step acted on. Triage
is not given the steps, because they cost it a fixture ([ADR-0013](0013-triage-is-not-shown-the-page.md)). Its verdict is what is
scored. Root cause has no score to lose, but it also has nothing that would notice a loss.

## Decision

Root cause runs on `root-cause.v3`. It has the text of `root-cause.v1`, and a failure with steps gets them, with a note above them
that says what they are. A failure without steps is asked exactly what `root-cause.v1` asks.

[The rule](../eval-methodology.md#the-rule-for-the-steps-in-root-cause) was merged before the answers were bought, and all four of its
conditions hold ([what the steps did for root cause](../eval-methodology.md#what-the-steps-did-for-root-cause)). Where a step had acted
on another element, the cause is named in 30 answers of 30, and in 4 of 30 without the steps.

## Options considered

### Option A — Give the steps to root cause alone (chosen)

- **Pros:** the report corrects a wrong verdict of this kind next to the verdict. The headline does not move, because triage is asked
  what it was asked before.
- **Cons:** more text from a pull request in a prompt. It passes the same guards as every other field: redacted, fenced, cut to a cap.

### Option B — Give them to triage too

- **Pros:** the verdict itself would be right, and no hypothesis would be needed to correct it.
- **Cons:** measured in #431, and it lost a fixture that the steps say nothing about.

### Option C — Leave them to the person who reads the report

- **Pros:** nothing to measure. The steps have been in the report since #435.
- **Cons:** the reader finds them beside a hypothesis that was written without them and contradicts them.

### Option D — Send the page as well

- **Pros:** it shows what a step cannot, such as a dialog that waits for an answer.
- **Cons:** two changes at once, and no way to say which one did it. It was not measured.

## Consequences

### Positive

- A click on the wrong element is named in the report, with the element, and the hypothesis says that it contradicts the verdict.
- On the failures of the application, the cause is named no less often: in 54 answers of 60, and in 49 before.

### Negative / accepted costs

- **Steps that are all right can point away from the test.** `remove` deletes a task and never confirms it. Every step it has did what
  it should, so all five answers blame the application, and three did before. The step that is missing is not in the list.
- The verdict in the table stays wrong. The correction is in the section below it. Since #445 the row has a mark that says so.
- A request is longer by the steps, 5,000 characters at most.

### What would make us revisit this

- A correction that is wrong: a hypothesis that blames a step in a report where the application was at fault. None of the 60 answers did.
- A measurement of the page for root cause, which may help where a step is missing.
- Scores for root causes on failures that this repository did not write.
