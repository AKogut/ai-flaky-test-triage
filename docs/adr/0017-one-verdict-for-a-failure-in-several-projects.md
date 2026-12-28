# ADR-0017: One verdict for a failure in several projects

- **Status:** Accepted
- **Date:** 2026-12-28
- **Deciders:** @AKogut
- **Related:** #461, #459, [ADR-0006](0006-single-shot-agents-no-loop.md), [ADR-0016](0016-other-repositories-use-it-as-an-action.md)

## Context

A Playwright suite often runs in Chromium, Firefox and WebKit. A broken test then fails three times. The first report in
[another repository](https://github.com/AKogut/playwright-ecommerce-framework/pull/183) had 12 rows for 4 problems, and a live run pays for
each: three verdicts, and three hypotheses at about $0.13 when the product is blamed.

The projects are not copies of each other, though. A test that fails in WebKit alone is a different finding from one that fails everywhere, and that
difference is evidence. So the question is what may be joined, and whether the verdict is asked once and shared, or asked for each and shown together.

## Decision

The failures of one test in several projects are one finding, and the verdict is asked once, on the test with the longest history. They are joined only
when everything a verdict rests on agrees: the file and the title, how the test ended, the number of attempts, the error, the line it points at and the
earlier runs. The name of a browser or a project in the error does not count as a difference, nor does how often Playwright looked for an element. The
rules are in `agents/findings.ts`.

The report names the projects, says which one the verdict was reached on, and still counts tests above the table. So does the action's output `triaged`.

## Options considered

### Option A — Ask once and share the verdict (chosen)

- **Pros:** a third of the calls in a suite with three browsers, and a budget that reaches three times as many problems.
- **Cons:** it assumes that the same failure has the same cause, and a wrong verdict is wrong for all of them.

### Option B — Ask for each, and show them together

- **Pros:** three answers that disagree would show that the case is hard.
- **Cons:** the requests differ in the name of the browser, so it is the same question three times. On those 12 failures all 24 answers were the same in
  every browser. Repeated answers measure how steady the model is, and the evaluation does that with five samples a fixture.

### Option C — Join on the test alone, whatever the errors say

- **Pros:** the shortest table.
- **Cons:** it hides a failure of one browser behind another. An address that refuses a connection is an error that each browser has in its own words, and
  this option is the only one that would join those.

## Consequences

### Positive

- One row, one section and one payment for each problem.
- Nothing the model reads has changed, so the recorded answers and every published figure stand.

### Negative / accepted costs

- The model is not told that the test failed in the other projects too, or passed in them. That would be a new prompt, and needs a measurement.
- Two failures with one cause stay two findings when the browsers word it differently. That costs a row, as before.
- The `project` of a test is one more optional field that only Playwright fills.

### What would make us revisit this

A report where a joined finding had two causes. Then the rules are too wide, and what told the two apart belongs in them.
