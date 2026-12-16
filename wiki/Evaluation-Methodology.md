# Evaluation Methodology

> Normative version, with thresholds, bucket shares, and the full metric list:
> [`docs/eval-methodology.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md).
> Repository: [AKogut/ai-flaky-test-triage](https://github.com/AKogut/ai-flaky-test-triage).

## The trap this is designed to avoid

The tempting setup is: write some deliberately flaky tests, hand-label them, run the classifier,
report accuracy. It would report something like 96%.

That number would be worthless. The fixtures were authored to be classifiable, by the same person
who wrote the rubric and the prompt. A test that fails because the author put an assertion
immediately after a drag event with no wait is identifiable from the stack trace alone — no
language model required.

Any AI project can produce a high number this way. Four mechanisms are what make these numbers mean
something.

## 1. A non-LLM baseline

A deliberately simple heuristic — roughly ninety lines of code, in `agents/baseline.ts` — classifies
the same fixtures. It reads an infrastructure error as `environment`, a commit that changes product
source as `app_code`, a failure that names a locator or a wait as `test_code`, and an unbroken
failure streak as `deterministic`. The rules, in order, are in
[the methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#1-a-non-llm-baseline).

The ownership rule says **any** changed non-test source path, not "the file under test". A heuristic
cannot map a test to the implementation it exercises, and the looser wording pointed in two
opposite directions at once.

Every headline number of the agent is reported next to it, and the **delta** is the headline, not the absolute.
Both classifiers answer the same fixtures, so the delta has a paired interval of its own, and
"beats the baseline" means the lower end of it is above zero.

Two outcomes were agreed before the run, both fine. The agent wins → there is evidence the model
earns its cost. The baseline wins → that goes in the README. **The agent won**, on the development
slice and on the held-out one.

The baseline has a second job: on fork pull requests there is no API key, so it is the only
classifier available — and it is the one the triage job runs on every other pull request too, unless a
maintainer asks for a live run. That forces it to be good enough for a human to read, which also
makes it a fair control rather than a straw man.

### What they score today

**The numbers live in
[`eval/report.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md), the
agent beside the baseline, and
[`eval/baseline-report.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/baseline-report.md),
the baseline alone. Both are committed. `npm run eval` writes the second, and
`SENTRA_REPLAY=1 npm run eval -- --classifier=agent` the first. The reading of them is in
[`docs/eval-methodology.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md).**
They are not repeated here.

That is the wiki's own rule for figures — a number lives in one place, because two copies of a
number means one of them is wrong and it is never obvious which — and this page is where the rule
was broken and proved. A table of baseline figures sat here through two milestones of dataset growth, quietly
describing a dataset a third smaller than the one on disk.

What is worth saying about the baseline without a figure attached, because it does not change when
the dataset does:

- **Joint accuracy sits well below either axis.** Reporting one axis alone describes a classifier
  that half works; joint accuracy is how often the answer is one a developer could act on.
- **`test_code` recall is low.** The baseline's ownership rule fires on the diff, and the synthetic
  fixtures where the test is at fault carry a product diff too; the ones it gets right are captured
  runs with no diff to mislead it. Accuracy hides that entirely; macro-F1 is what makes it visible,
  which is the argument for reporting both.
- **A classifier that answers `app_code` unconditionally beats it on `owner` accuracy**, because
  most fixtures are `app_code`. That is the adversarial dataset doing its job rather than a defect
  in the baseline — on macro-F1 the constant classifier loses badly — and the intervals overlap, so
  neither result is yet evidence of a difference at all.

The counts behind the baseline's figures over the whole dataset are pinned in `eval/metrics.test.ts`, and the merge
gate fails when the committed report no longer matches a fresh run — so a change to the rules or
the dataset cannot move a number without the build saying so.

## 2. An adversarial dataset

A target of 60 fixtures — 55 today, 40 in the development slice and 15 held out — weighted towards
the cases that defeat obvious shortcuts: the hard quadrant, misleading history, environment failures
dressed as regressions, stale tests, unsynchronised tests and cross-file state leaks. Straightforward
cases are the sanity floor, and genuinely ambiguous ones are excluded from the headline. Each
bucket's target share is in
[the methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#2-an-adversarial-dataset).

Fixtures carry their **provenance**: `synthetic` (hand-authored), `captured` (from a real CI run,
labelled after the fact), `mutated` (a real run with an injected defect, none so far). Metrics are broken down by
provenance, so a classifier that only performs on invented failures is visible rather than
flattered.

### Evidence the buckets do what they claim

"Punishes diff-only reasoning" is a claim, not a fact, until something is measured against it.
Scoring the baseline per bucket is that measurement, and the table is in
[`eval/baseline-report.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/baseline-report.md#by-difficulty-bucket).

What it shows, without the figures: a bucket built to attack one axis defeats the baseline **on that
axis, and almost only on that axis**. `stale-test` defeats `owner` and leaves `determinism`
untouched. `misleading-history` is the mirror image — `determinism` defeated, `owner` largely
intact.

That orthogonality is the point. Buckets that all failed together would mean the fixtures were
merely hard, or badly written. Failing on precisely the intended axis is what separates an
adversarial dataset from a difficult one.

`straightforward` is the control on the control: the baseline gets every synthetic one right, so the
failures above are properties of the fixtures rather than of the code being measured. It gets about
half of the captured ones, for want of the product diff its ownership rule keys on — a finding about
provenance, not a broken control.

### Development and held-out slices

Iterating prompts against every fixture fits them to it. `npm run eval` defaults to
`--slice=dev`; the held-out fixtures are scored separately by `--slice=holdout`.

The split is a **pure function of the fixture name** — a hash of it, with about a fifth held out.
Adding, removing or renaming any other fixture cannot move it.

That property costs exact stratification, and the trade is deliberate. A split with guaranteed
per-bucket counts has to look at the other fixtures, so inserting one reshuffles the boundary and
silently moves an existing fixture across it — invalidating every held-out number published before
that moment, with nothing going red. Poor stratification is visible and self-correcting; a moving
split is neither.

The realised share runs above a fifth — ordinary binomial variance at this size, which narrows as the
dataset grows towards 60. The per-bucket split is in
[the report](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md#slices).

**The usage budget.** A held-out set consulted freely is a development set with extra steps.
`eval/holdout-log.json` records every evaluation and is committed, so the record cannot be quietly
reset, and past the budget the methodology sets the harness warns. `--slice=all` counts as a
consultation — it reads the held-out fixtures just as surely as asking for them by name. What the
budget is, and why it over-counts:
[the methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#the-usage-budget).

## 3. Reported uncertainty

Two independent sources of noise, both measured rather than ignored.

**Small-sample noise.** At 90% accuracy, a 95% Wilson interval on the 60-fixture target runs from
about 80% to 95%. On 15 fixtures it runs from 66% to 98% — wide enough that a real regression is
invisible. Every proportion ships with its interval, and the CI gate compares **lower bounds**,
never point estimates.

**Model non-determinism.** There is no temperature to pin — this model rejects the sampling
parameters outright — and pinning it never bought determinism anyway. When a model is classifying,
each fixture is classified five times,
and the harness reports mean accuracy, variance, and per-fixture label stability.

**Self-consistency is a first-class metric.** A classifier that is 85% accurate and 100% stable is
more useful than one that is 88% accurate and flips on a third of fixtures — because the second
cannot be trusted at the level of an individual pull-request comment, which is the only level at
which anyone actually reads it.

There is an obvious irony in a flaky-test triage tool whose own evaluation turns mildly flaky the
moment a model is in it. It is documented rather than hidden.

## 4. Does confidence mean anything?

A model asked for a confidence number returns 0.85 for nearly everything. That number gates whether
the expensive root-cause agent runs, so if it carries no information the gate is decorative.

The harness bins predictions by stated confidence, measures observed accuracy per bin, and reports a
reliability curve plus Expected Calibration Error. Two consequences:

- If calibration is reasonable, the threshold is **read off the curve**, at the lowest confidence where
  the answers given at that confidence reach the target by themselves — not guessed. The average of
  everything above is not enough, because very confident answers can carry weak ones.
- If ECE shows confidence is noise, the honest move is to drop the field and gate on something else.
  That result would be published, not worked around.

The agent's curve supports a threshold, and `eval/report.md` shows how it was read off. The pipeline reads
it from `eval/metrics.json`, and runs root cause and fix suggestion on the `app_code` verdicts that reach
it. When that file describes another triage prompt, both stay off.

## What the report contains

`eval/report.md` is regenerated by `SENTRA_REPLAY=1 npm run eval -- --classifier=agent` and committed, so
a regression appears as a diff:

per-axis and **joint** accuracy with intervals · agent vs baseline deltas · per-class
precision/recall/F1 · two confusion matrices · per-quadrant accuracy with the hard quadrant called
out · breakdown by provenance · self-consistency · reliability curve and ECE · cost per fixture and
projected cost of a 50-failure run · and the prompt version, model ID and dataset revision behind
every number. The baseline's own report has no deltas, self-consistency or cost to give.

There is deliberately no generation date. The report is committed, so `git log eval/report.md`
dates every set of numbers, and a timestamp in the body would make every regeneration a diff even
when nothing measured changed.

**Joint accuracy** — both axes correct on the same fixture — is the headline. It is always the
lowest number reported, and reporting the axes separately without it would be the most natural way
to accidentally flatter the classifier.

## The merge gate

`npm run eval -- --gate` runs on every pull request, once for the agent, replayed from its recorded
answers, and once for the baseline. It verifies the committed report and metrics match a fresh run, then holds those numbers to the thresholds in `eval/gate.ts` — one file, each
value carrying the reason it has the value it does. Every threshold, and when each is active, is in
[the methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#ci-gate).

Nothing may make either classifier measurably worse than what is recorded on `main`. The absolute
floors are held against the **agent** only: the baseline sits far below them, and a permanently red
gate is one people learn to merge past.

The agent clears every check. It missed the floor on joint accuracy by one fixture while there were 31. The
floor was not lowered to fit, and the agent has cleared it since
[the dataset grew](https://github.com/AKogut/ai-flaky-test-triage/issues/171).

Comparisons use interval **lower bounds**, never point estimates: at this dataset size a point
estimate moves several percentage points between two classifiers that are indistinguishable, so
gating on it would fire on the dice.

Ratcheting means editing `gate.ts` in a reviewable commit. There is no runtime override — a gate
you can wave through at 3am is not a gate.

## The ablation study

`npm run eval:ablation` re-runs the development slice once per variant, with parts of the context
withheld, and writes
[`eval/ablation.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/ablation.md). The
agent's answers are recorded, so it runs without a key, and CI checks the committed report against a
fresh run.

On 39 fixtures the agent, on `claude-haiku-5-5`, scores:

| Withheld                         | Joint accuracy    | Change, paired         |
| -------------------------------- | ----------------- | ---------------------- |
| nothing                          | 92.3% [79.7–97.3] |                        |
| the history                      | 79.5% [64.5–89.2] | −12.8pp [−27.6, +1.4]  |
| the diff                         | 64.1% [48.4–77.3] | −28.2pp [−43.2, −12.8] |
| the test source                  | 87.2% [73.3–94.4] | −5.1pp [−16.7, +4.9]   |
| everything but the error message | 38.5% [24.9–54.1] | −53.8pp [−68.3, −33.7] |

- **The diff matters most.**
- **Whether history earns its place is undecided**, by thresholds set in advance: without it `determinism`
  accuracy falls by 7.7 points, and 10 were asked for. On the larger model, which triage ran on before, it fell by
  12.8 and passed. The loss is in the hard quadrant on both.
- **The test source moved two answers.** On the larger model it moved none.
- **The worker run context could not be measured**, because no fixture carries one.

[The methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#what-the-agents-study-found)
says how sure each of these is. Two rows vary the classifier rather than its input.
[A multi-step agent](https://github.com/AKogut/ai-flaky-test-triage/issues/80) is not built.
[A smaller model](https://github.com/AKogut/ai-flaky-test-triage/issues/81) has
[a study of its own](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/model-tier.md), and it did at
least as well on these fixtures at 1/27 of the cost. On the 15 held-out fixtures it lost two and gained one:
73.3% [48.0–89.1] against 80.0% [54.8–93.0]. That
[confirms the choice](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#what-the-held-out-slice-said)
by a rule set in advance, with nothing to spare. So
[triage runs on it](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0012-triage-runs-on-the-smaller-model.md),
and root cause and fix suggestion stay on the larger one.

## Threats to validity

Stated plainly, because a methodology page claiming none is not credible.

- **Author bias.** The fixtures, the rubric, and the prompt share an author. Mitigated by captured
  fixtures from real runs and by labelling rules mechanical enough for someone else to reproduce.
- **Small n.** Fifty-five fixtures — sixty at target — is not a benchmark. Hence the intervals.
- **Distribution shift.** TaskFlow's failure modes are not every codebase's. Nothing here claims to
  generalise beyond this repository.
- **Prompt overfitting.** Iterating against the same fixtures fits them. Mitigated by a held-out
  slice consulted rarely and reported separately.
- **Label leakage.** A lint step checks that no ground-truth term appears in a fixture payload,
  filename, or test title. It catches the careless cases; semantic leakage survives any word list.
