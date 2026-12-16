# ADR-0009: The rubric names a stale test, and says which passes count

- **Status:** Accepted
- **Date:** 2026-12-15, recorded on 2026-12-16 (#84)
- **Deciders:** @AKogut
- **Related:** #335, #339, [ADR-0002](0002-two-axis-classification-taxonomy.md), [`docs/taxonomy.md`](../taxonomy.md)

## Context

The first scored run (#38) got one of six stale tests right, and `determinism` wrong on all three fixtures
with a misleading history. #335 read the misses and found that two of the three causes were in the text we
gave the model:

- The rubric defined `test_code` as a test that encodes an unsafe assumption. A stale test makes no unsafe
  assumption. It uses a name, a path or a field that the product replaced on purpose. The labels already
  treated it as `test_code`, and no rule said so.
- `determinism` was judged from the history, and the rubric did not say which earlier passes count. A pass from
  before the cause existed says nothing about whether the failure comes back.

The model was being scored against rules it had not been told. The rubric is also the text a second person
would label by, so that person would have disagreed with the dataset in the same places.

This record was written a day after the change. The [index](README.md) asks for an ADR when the labelling
rules change, and #339 merged without one.

## Decision

`prompts/rubric.v2.md` replaces `prompts/rubric.md` for new work. Rule 2 says what a stale test is: one that
still uses a contract the change under test replaced or withdrew on purpose. The `determinism` rules say
which earlier passes count. The axes, their values and the order of the rules stay as ADR-0002 set them.

The rubric is versioned like a prompt. `rubric.md` stays in the repository unchanged, because published
numbers name the prompt that contains it.

## Options considered

### Option A — Leave the rubric, and explain stale tests in the prompt only

- **Pros:** no change to the labelling rules.
- **Cons:** the model and the labeller would then follow different rules, which is the one thing the shared
  rubric exists to prevent.

### Option B — Relabel the stale tests to fit the old text

- **Pros:** the rubric stays as it was.
- **Cons:** the labels were right. A developer who renamed a button on purpose has a test to fix, not a
  product. It would also have changed the ground truth after seeing the model's answers.

### Option C — Write down the rule the labels already followed (chosen)

- **Pros:** the labels do not move, so the numbers before and after are about the same dataset.
- **Cons:** it was written after reading the model's misses on the development slice, so the gain there
  was expected and proves little.

## Consequences

### Positive

- On the 31 development fixtures both prompts were scored on, stale tests went from 1 of 6 to 5 of 6, and
  `determinism` with a misleading history from 0 of 3 to 3 of 3.
- The dataset can be relabelled by somebody else from the text alone.

### Negative / accepted costs

- It is not shown that the second prompt is better overall. The paired difference is +12.9pp
  [−5.7, +30.7] on the development slice and +8.3pp [−22.7, +38.2] on the held-out one.
- "On purpose" is a judgement about intent. Where the diff does not show it, the rule does not help: the
  agent calls one regression in input validation a stale test in 3 samples of 5.
- Two versions of the rubric are in the tree, and a reader has to know which one is in force.

### What would make us revisit this

Two labellers who disagree on the same fixture while both following rule 2. That would mean the text still
leaves the decision to taste.
