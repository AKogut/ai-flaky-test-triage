# ADR-0012: Triage runs on the smaller model

- **Status:** Accepted
- **Date:** 2026-12-16
- **Deciders:** @AKogut
- **Related:** #81, #397, [ADR-0006](0006-single-shot-agents-no-loop.md)

## Context

Every agent ran on `claude-opus-5-5`. #81 asked what a smaller model would lose at triage and expected it to hold on easy
failures and lose the ambiguous ones. It did not. `claude-haiku-5-5` got three development fixtures more and lost none, at
1/27 of the cost. That is the slice it was chosen on, so #397 asked again on the 15 held-out fixtures, under a rule
merged before they were scored: switch if the net loss is one fixture or less.

| Slice       |   n | `claude-opus-5-5` | `claude-haiku-5-5` | Lost | Gained | Difference, paired    |
| ----------- | --: | ----------------- | ------------------ | ---: | -----: | --------------------- |
| Development |  39 | 84.6% [70.3–92.8] | 92.3% [79.7–97.3]  |    0 |      3 | +7.7pp [−3.0, +20.0]  |
| Held out    |  15 | 80.0% [54.8–93.0] | 73.3% [48.0–89.1]  |    2 |      1 | −6.7pp [−31.9, +19.3] |

The rule was met, and the evidence has weak points. They are the reason this is a record and not only a commit:

- **The held-out result is exactly at the limit.** One more fixture lost would have been "undecided", and triage would have
  stayed. A model 10 points worse passes such a test half of the time.
- **Neither slice shows that the two are equally good.** Both intervals include zero, and both reach a loss: 3 points on
  one, 32 on the other.
- **Its confidence says less.** AUROC is 0.739 and was 0.887. The calibration error is 0.284 and was 0.219.
- **It breaks the schema more often.** 14 of 200 first replies were asked for again, against 1.

## Decision

Triage runs on `claude-haiku-5-5`. Root cause and fix suggestion stay on `claude-opus-5-5`. Each agent has its own entry
in `MODEL_CONFIG.models`, and a report names every model that answered.

The threshold for root cause is whatever the existing rule derives from the new answers. It is 0.40.

## Options considered

### Option A — Keep the larger model everywhere

- **Pros:** the better ranking by confidence; one model to reason about; the held-out figure is the higher one.
- **Cons:** 27 times the price for an accuracy that no slice shows to be higher. It would also mean setting a rule and
  ignoring it when it says yes.

### Option B — Move all three agents

- **Pros:** a failure with all three agents would cost under a cent instead of $0.13.
- **Cons:** nothing scores a hypothesis or a fix, so there would be no way to see what was lost. Reading a plausible wrong
  hypothesis is what costs a developer most.

### Option C — A cheap first pass that hands the hard cases to the larger model

- **Pros:** it would keep the larger model where it is better.
- **Cons:** there is no such place in the data. On the development slice it got no fixture that the smaller one missed. And the hand-over
  would go by the confidence, which is the thing the smaller model is worse at.

### Option D — Move triage alone (chosen)

- **Pros:** the one agent that is measured is the one that moves.
- **Cons:** two models in one report, and the accepted costs below.

## Consequences

### Positive

- A verdict costs about $0.002 on a real failure instead of $0.06, so reading a run with many failures costs cents.
- Scoring the agent on the development slice costs $0.13 as a batch instead of about $3.30, so a change to the prompt is cheap to measure.

### Negative / accepted costs

- **The threshold holds almost nothing back.** At 0.40, the lowest confidence the model stated, every `app_code` verdict of
  the development slice gets a root cause: 108 of 195 answers, and 97 before. So an average failure costs about $0.08
  and not 1/27 of the $0.13 it was. The number was not raised by hand to save that.
- **The history no longer passes its test.** Without it `determinism` falls by 7.7 points, and #79 asks for 10. The verdict is
  "undecided", and it was "earns its place" on the larger model. Nothing was removed.
- **The model leans harder on what it is given.** With only the error message it gets 38.5%, where the larger one got 56.4%.
- **The held-out report describes the model that was replaced**, until the slice can be consulted again on 2027-01-15.
- **The comparison has to be kept.** A new fixture needs the answers of both models, or the study has to be closed.

### What would make us revisit this

- A held-out evaluation, on this slice after 2027-01-15 or on new fixtures, where the smaller model has a net loss of two
  or more **against the larger one on the same fixtures**. The new figure alone would not do: both models move with the
  fixtures.
- Verdicts that end `unclassified` in a real run because no reply fitted the schema.
- Root cause explaining so many wrong `app_code` verdicts that people stop reading it. Nothing measures that now.

Going back is one line in `MODEL_CONFIG` and the recordings. It also fails the gate's check on cost, which compares with
what `main` records, so it takes an edit to the gate in the same pull request and a record that supersedes this one.
