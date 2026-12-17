# ADR-0011: A milestone that measures is finished by the number, not by the harness

- **Status:** Accepted
- **Date:** 2026-12-16
- **Deciders:** @AKogut
- **Related:** supersedes [ADR-0003](0003-dataset-first-milestone-ordering.md); #38, #84

## Context

[ADR-0003](0003-dataset-first-milestone-ordering.md) put the dataset, the baseline and the agent before the
application. Its reason was that one question can invalidate the project: can a model classify these
failures better than a simple heuristic? Asking it first would give "a go/no-go signal on the premise"
before the expensive work.

The code was built in that order. The question was not answered in it:

| Date             | What landed                                                         |
| ---------------- | ------------------------------------------------------------------- |
| 2026-08-10       | The first 15 fixtures and the baseline, with its score (M2)         |
| 2026-08-12       | The triage agent and the seam that scores it (M3)                   |
| 2026-08-17 to 18 | TaskFlow, its end-to-end suite and the analysis library (M4–M6)     |
| **2026-12-15**   | **The agent is scored for the first time** (#338), and M3 is closed |

Scoring the agent needs paid calls, and there was no key. ADR-0003 counted the order of the work and not the
cost of the experiment, so the falsifying experiment ran last, as it would have in the order ADR-0003
rejected. The premise held: +48.7pp [+26.2 to +65.0] over the baseline. That was luck with respect to the
plan. Had it failed, four months of work would already have rested on it.

Two more of its claims did not hold:

- "Prompt development never happens without a measurement." `triage.v1` was written in August and measured in
  December. The root-cause and fix-suggestion prompts are in use, and nothing scores them.
- "Can a model classify these failures better than a thirty-line heuristic?" The heuristic is about ninety
  lines of code, and is still simple.

## Decision

The dataset and the evaluation still come before what they judge. In addition, **a milestone whose exit
criterion is a measurement closes when the number is published, and work that depends on the answer waits for
it.** What the measurement costs, in money and in access, is estimated when the milestone is planned. If it
cannot be paid for, the dependent work is either postponed or started with a note that its premise is
untested.

ADR-0003's trigger for reweighting the dataset moves here unchanged, with the reading it got at 17 captured
fixtures: no reweighting ([eval-methodology.md](../eval-methodology.md#synthetic-against-captured-and-the-decision-not-to-reweight)).

## Options considered

### Option A — Correct ADR-0003 in place

- **Pros:** one document fewer; the order of the code was followed.
- **Cons:** what failed is the reasoning and not a fact. A reader who copies "dataset first" from ADR-0003
  would copy the gap with it.

### Option B — Go back to application first

- **Pros:** captured failures from the start. They are now 22 of the 55 fixtures.
- **Cons:** the harness existing early did pay: when a key came, the first scored run, the second prompt and
  the ablation took two days.

### Option C — Keep the order and change what "done" means (chosen)

- **Pros:** fixes the step that failed and nothing else.
- **Cons:** a milestone can stay open for months for want of a few dollars. That is the truth about it.

## Consequences

### Positive

- The next experiments, the multi-step agent (#80) and the model tiers (#81), are planned with their price,
  which `--estimate` gives without spending anything. (#81 was run. #80 was closed without a run, for the reason in
  [ADR-0006](0006-single-shot-agents-no-loop.md).)
- An open milestone says that a premise is untested. M3 did stay open until the number existed, and the work
  after it went ahead regardless. Now the dependent work has to say so too.

### Negative / accepted costs

- Work can be blocked by money. The way out is the note, and a note is easier to ignore than an open
  milestone.
- The root-cause and fix-suggestion agents do not meet this rule today. They are shown as unscored in every
  report, and no milestone promises to score them.

### What would make us revisit this

A measurement that is needed to choose between designs and cannot be made before one of them is built. Or
captured and synthetic accuracy that differ with an interval that excludes zero, which is ADR-0003's trigger
in a form that noise cannot set off.
