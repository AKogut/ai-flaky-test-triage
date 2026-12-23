# Evaluation methodology

## The problem with the naive version

The tempting setup is: write some deliberately flaky tests, hand-label them, run the agent, report
accuracy. It will report something like 96%, and the number will be meaningless — the fixtures
were authored to be classifiable, by the person who wrote the rubric, and a test that fails
because the author put an assertion immediately after a drag event with no wait is identifiable
from the stack trace alone. No language model is required.

Four mechanisms keep the numbers honest.

## 1. A non-LLM baseline

`agents/baseline.ts` implements a deliberately simple heuristic:

```
owner:
if the failure names an infrastructure error (bind / connect /  → environment
    Node's DNS errors / missing module or binary / browser launch /
    OOM / disk full / too many open files), so no assertion ran
else if the commit changes any non-test source file             → app_code
else if the failure names a selector or a wait, not a value     → test_code
else                                                            → app_code

determinism:
if there was no pass on retry and the recent history shows an   → deterministic
    unbroken failure streak of two or more
else                                                            → intermittent
```

The second rule deserves a note, because an earlier wording of it — "the diff touches the file
under test" — is ambiguous in a way that changes the classifier. It could mean the _test_ file or
the _implementation_ the test exercises, and the two point in opposite directions: a diff touching
the spec suggests `test_code`, while a diff touching the implementation suggests `app_code`. A
heuristic cannot map a test to its implementation, so the rule is stated as written above: any
changed non-test path counts.

"Source file" means a path with a code extension, outside `.github/`, `docs/` and `wiki/`. An
earlier version counted every non-test path, so a documentation-only commit read as a product
change — the right answer for the wrong reason, fixed in #112.

The rule's remaining crudeness is left in deliberately. Every synthetic fixture in the `stale-test`
bucket has a genuine product diff, so the baseline calls all seven `app_code` and gets all seven
wrong. Narrowing that would mean tuning the control against the dataset it exists to control for,
and the distinction matters: excluding documentation makes the rule mean what this page says it
means, while excluding "diffs that only look product-ish" would mean fitting the control to the
answers.

Per-bucket outcomes are asserted by tests, so a future change to the rules surfaces as a failure
with a number in it rather than being absorbed silently.

About ninety lines of code. Every headline number of the agent is reported **alongside** the baseline on
the same fixtures, and the headline metric is the _delta_, not the absolute. The breakdowns below the headline
in `eval/report.md` show the agent alone; the baseline has the same ones in `eval/baseline-report.md`.

This has two good outcomes and no bad one. If the agent wins, there is evidence the LLM earns its
cost. If the baseline wins, that is a genuinely interesting finding that goes in the README, and
the project demonstrates something rarer than a working classifier: a willingness to measure.

### What it scores today

This is the baseline on its own; [the agent beside it](#what-the-agent-scores) comes next. Against all
55 committed fixtures — both slices, and the one arguable fixture included — with 95% Wilson
intervals:

| Metric                | Baseline              | Macro-F1 |
| --------------------- | --------------------- | -------- |
| **Joint** (both axes) | **36.4% [24.9–49.6]** | —        |
| `owner`               | 50.9% [38.1–63.6]     | 0.52     |
| `determinism`         | 78.2% [65.6–87.1]     | 0.78     |

Three things in that table are worth reading carefully, because they are the reason the metrics are
shaped this way.

**Joint accuracy is 15pp below the `owner` axis and 42pp below `determinism`.** Reporting either
axis alone would describe a classifier that half works; 36.4% is how often it produces an answer a
developer could act on without checking.

**`test_code` has an F1 of 0.30.** The baseline identifies five test-code failures out of seventeen
— support 17, sixteen predictions, five correct — and all five are captured fixtures with no
commit under test, where there is no product diff for the ownership rule to fire on. It was exactly 0
until captured fixtures arrived. Accuracy hides this completely; macro-F1 is what makes it visible,
which is the argument for reporting both.

**A classifier that answers `app_code` unconditionally beats it on `owner` accuracy**, 54.5%
against 50.9%, because 30 of 55 fixtures are `app_code`. That is not a defect in the baseline — it
is the adversarial dataset doing its job. The constant classifier's macro-F1 is 0.24 against the
baseline's 0.52, so the baseline is genuinely better; accuracy alone simply cannot say so. And the
two intervals overlap heavily, so at n=55 neither result is evidence of a difference at all. That
is the honest reading, and it is also the argument for growing the dataset to 60.

The counts behind this table, and the joint interval, are pinned in `eval/metrics.test.ts`: a change to the
rules or to the dataset fails the suite with the old and new values side by side. The other intervals and the
macro-F1 figures are not pinned one by one.

`eval/baseline-report.md` scores the development slice instead, the one `npm run eval` reads by
default: 35.9% joint [22.7–51.6] over the 39 fixtures it scores. That is the figure the README
quotes.

### What the agent scores

Triage runs on `claude-haiku-5-5` since #397, under `triage.v2`, with five samples per fixture, scored on the
consensus label. Before that it ran on `claude-opus-5-5`, so there are two of every figure, and each says which
model it is of. "The agent" without a model name is the one in use.

| Slice       | Model                         |   n | Baseline, joint   | Agent, joint      | Difference             | Right by the agent alone | By the baseline alone |
| ----------- | ----------------------------- | --: | ----------------- | ----------------- | ---------------------- | -----------------------: | --------------------: |
| Development | `claude-haiku-5-5`, in use    |  39 | 35.9% [22.7–51.6] | 92.3% [79.7–97.3] | +56.4pp [+36.3, +70.5] |                       23 |                     1 |
| Development | `claude-opus-5-5`, up to #397 |  39 | 35.9% [22.7–51.6] | 84.6% [70.3–92.8] | +48.7pp [+26.2, +65.0] |                       22 |                     3 |
| Held out    | `claude-haiku-5-5`, in use    |  15 | 40.0% [19.8–64.3] | 73.3% [48.0–89.1] | not compared           |                        — |                     — |
| Held out    | `claude-opus-5-5`, up to #397 |  15 | 40.0% [19.8–64.3] | 80.0% [54.8–93.0] | +40.0pp [+5.0, +64.0]  |                        7 |                     1 |

**The model in use has no held-out difference.** The one look that scored it there compared it with the larger
model, and the rule for that was fixed in advance. Comparing the same answers with something else would be a
second look. So `eval/holdout-report.md` and `eval/holdout-metrics.json` still describe `claude-opus-5-5`. The next
consultation replaces them, and that is not before 2027-01-15.

**Eight of the 39 came later.** #171 added them after the prompt was final, and nothing about the prompt
changed. The agent gets all eight right, on either model, and the baseline three. On the other 31 the agent gets 28,
the larger model 25 and the baseline 11. The comparison of the two prompts below is on those 31, because the first
prompt was never asked about the new ones.

**The held-out figure of `claude-opus-5-5` fell when the slice grew.** Three of the fixtures from #171 landed there,
and they were first scored on 2026-12-16, [together with the smaller model](#what-the-held-out-slice-said). Until then
the row covered 12 fixtures and said 91.7% [64.6–98.5]. The same 12 still give the same 11 right. Of the three new ones
it gets one and the baseline two. Nothing about the agent had changed, and the new figure is well inside the old
interval. It is still ahead of the baseline there, by a margin that only just excludes zero.

**The difference has an interval of its own, and it is a paired one.** Both classifiers answer the
same fixtures, so the evidence is in the ones where exactly one of them is right. Newcombe's hybrid
score interval (1998, method 10) is built from the two Wilson intervals and the agreement between
them. Whether the two separate intervals overlap is a blunter question. Under the first prompt they
did, by three points, and the difference still excluded zero. "Beats the baseline" means the lower
bound of the difference is above zero. That rule was written into `eval/comparison.ts` before the
first scored run finished.

**The gain is in `owner`.** It rises by 51.3pp [+31.2 to +66.4]. On `determinism` the agent is 10.3pp
ahead with an interval that spans zero [−3.6 to +24.8], so nothing is shown there: a failure streak is
a good heuristic, and the agent reads the same history.

**What it gets wrong** is three fixtures, and the larger model got the same three wrong. It calls a regression in
input validation a stale test, in all five samples. It reads a taken port as a cause that comes and goes. And it
calls a second copy of a control on the page intermittent. The last one is the only `determinism` the larger
model had right and this one does not: 94.9% [83.1–98.6] against 97.4% [86.8–99.5].

**The two prompts were compared on `claude-opus-5-5`**, so the next three paragraphs are about that model.
`triage.v1` was never asked of the one in use.

**What the second prompt changed.** `triage.v1` scored 67.7% and 83.3% (#38). Nine of its ten
development misses came from three causes outside the model, and `triage.v2` addresses each:

- The rubric had no rule for a stale test. It has one now, and that bucket went from 1 of 6 to 5.
- The bundle gave the history without saying that no commit is recorded for a run, so a pass from
  before the change counted as evidence about it. `determinism` in the `misleading-history` bucket went
  from 0 of 3 to 3.
- The diff signal said `no` about code it could not place. It now says `not established`.

No label was changed, including the ones the new rule makes arguable. It was one prompt and one
recording, with no revision after the results were seen.

**It is ahead of the first prompt, and not shown to be better.** The paired difference between the two
is +12.9pp [−5.7, +30.7] on the development slice, with 6 fixtures gained and 2 lost, and +8.3pp
[−22.7, +38.2] on the held-out one, with 2 gained and 1 lost. The development gain was expected, since
the causes were found there. The two held-out gains are a stale test and a misleading history, which is
what the change was for. Twelve fixtures cannot say more than that.

**What it cost.** Both development losses are infrastructure failures beside a diff that touches the
same line. On one the model blames the commit in 3 samples of 5. On the other it reads a taken port as a
cause that comes and goes, citing the new determinism rule. The first prompt got both right with a
confidence under 0.5, so part of this may be chance. Of the four fixtures both prompts miss, two are
arguments with the label rather than with the evidence: a concurrent setup in the test, and a second
copy of a control on the page.

**The quotations are real.** The schema requires evidence, and each fragment is checked against the
text the model was shown. Over the development slice, 923 were quoted in 200 answers and none were
invented. `eval/evidence.test.ts` pins that. The larger model quoted 1,117, and none of those were invented either.

## 2. An adversarial dataset

`eval/golden-dataset/` targets **≥60 fixtures**, hand-labelled — it holds 55 today — with this
composition as the aim. [Where it stands](#development-and-held-out-slices) is a different mix: the hard
quadrant is 27% of it, misleading history and environment failures 7% each, and there is one cross-file state
leak and one fixture with low-confidence ground truth:

| Bucket                                                        | Share | Purpose                                                                  |
| ------------------------------------------------------------- | ----- | ------------------------------------------------------------------------ |
| Hard quadrant: `app_code` + `intermittent`                    | ~20%  | The case the project exists for                                          |
| Misleading history (long-flaky test failing for a new reason) | ~10%  | Punishes flakiness-score-only reasoning                                  |
| Environment failures dressed as regressions                   | ~10%  | Punishes diff-only reasoning                                             |
| Stale tests after refactors                                   | ~15%  | Common in practice, easy to over-call as `app_code`                      |
| Unsynchronised tests                                          | ~10%  | `test_code` faults that read as a product race or as a slow runner       |
| Cross-file state leaks                                        | ~10%  | Cause and symptom in different files                                     |
| Straightforward cases                                         | ~25%  | Sanity floor; a classifier that fails these is broken                    |
| `lowConfidenceGroundTruth`                                    | ~10%  | Genuinely ambiguous; excluded from headline metrics, reported separately |

Each fixture is a JSON file holding the input a classifier gets, plus a sibling `.labels.json` carrying ground truth,
a prose justification for the label, and the rule from
[taxonomy.md](taxonomy.md#labelling-rules) that decided it.

**Provenance matters.** Where a fixture came from is tracked per fixture:
`synthetic` (hand-authored, 33 today), `captured` (a real TaskFlow run, labelled after the fact, 22), or
`mutated` (a captured run with an injected defect, none so far). Metrics are broken down by provenance —
if the agent only performs on synthetic fixtures, that is visible.

Twenty-two fixtures are `captured` today, 21 of them from CI runs and one from local runs, and they
cover all six quadrants. The eleven that #171 added last come from eleven tests. The two nearest to each
other, `long-titles` and `next-task`, lose text through the same line of the create form, in two
situations that need two different fixes.

### Synthetic against captured, and the decision not to reweight

Every fixture written by hand comes from the person who also wrote the rubric and the prompt. If those
fixtures were easier than real failures, the headline would be too high. #56 set a trigger for acting on
it, a gap of 10 points, and #171 said to read the gap again at about twenty captured fixtures. On the
development slice:

| Classifier                     |    Captured, n = 17 | Synthetic, n = 22 | Difference            |
| ------------------------------ | ------------------: | ----------------: | --------------------- |
| Baseline                       |   35.3% [17.3–58.7] | 36.4% [19.7–57.0] | −1.1pp [−28.5, +27.6] |
| Agent, `claude-haiku-5-5`      | 100.0% [81.6–100.0] | 86.4% [66.7–95.3] | +13.6pp [−6.8, +33.3] |
| `claude-opus-5-5`, before #397 |   94.1% [73.0–99.0] | 77.3% [56.6–89.9] | +16.8pp [−7.7, +38.1] |

The two groups hold different fixtures, so this difference is not a paired one: it is Newcombe's interval
for independent samples (1998, method 10).

**The decision is not to reweight.** The baseline's gap has closed, from 11.4pp at four captured fixtures
to 3.0pp at nine and 1.1pp at seventeen. The agent's is past the 10-point trigger, and three things argue
against acting on it:

- **The interval spans zero.** A gap of this size is not evidence that the two groups differ. The trigger
  was set on a point estimate, and the first reading showed what that is worth: 11.4pp was noise.
- **The buckets explain it.** `misleading-history` and `environment-as-regression` have only synthetic
  fixtures in this slice, because both need a change under test, and a captured run here carries no
  diff. The agent gets 3 of those 6. In the three buckets both sources fill it gets all 14 captured and all
  16 synthetic. (The larger model got 2 of the 6, then 13 of 14 and 15 of 16.) The other three captured fixtures are in
  `unsynchronised-test`, which no synthetic fixture is in, and it gets those right.
- **It runs the other way.** The worry was that the synthetic fixtures flatter the agent, and they are the
  harder ones. More weight on captured fixtures would raise the headline from 92.3% towards 100% by
  taking weight off the two buckets where the agent is weakest. A change that improves the result needs
  better evidence than one that does not.

So every fixture still counts once. [ADR-0003](adr/0003-dataset-first-milestone-ordering.md) asked for a new
decision if the two diverged sharply, and [ADR-0011](adr/0011-a-milestone-that-measures-ends-with-the-number.md),
which supersedes it for another reason, keeps that trigger and asks for an interval that excludes zero. What the reading does show is a hole: no
captured failure has a misleading diff or a misleading history. Filling it takes a run on a pull request
whose change is recorded with it, and more captures of the present kind would not.

### Evidence the buckets do what they claim

A bucket that says it "punishes diff-only reasoning" is a claim, not a fact, until something is
measured against it. Scoring the baseline per bucket is that measurement:

| Bucket                      |   n | Joint | `owner` | `determinism` |
| --------------------------- | --: | ----- | ------- | ------------- |
| `straightforward`           |  17 | 76.5% | 82.4%   | 94.1%         |
| `hard-quadrant`             |  15 | 20.0% | 40.0%   | 73.3%         |
| `stale-test`                |   9 | 22.2% | 22.2%   | 100.0%        |
| `unsynchronised-test`       |   5 | 20.0% | 40.0%   | 60.0%         |
| `misleading-history`        |   4 | 0.0%  | 75.0%   | 0.0%          |
| `environment-as-regression` |   4 | 25.0% | 25.0%   | 100.0%        |
| `cross-file-state-leak`     |   1 | 0.0%  | 0.0%    | 0.0%          |

The three buckets built to attack one axis defeat the baseline **on that axis, and almost only on that
axis**, wherever the fixture carries what the attack needs. (`misleading-history` also loses one owner of four.) `unsynchronised-test` does not divide so cleanly:

- `stale-test` targets diff-only reasoning about ownership. Owner drops to 0% on its seven
  synthetic fixtures, every one of which carries a product diff; determinism stays at 100%. The
  two captured stale tests have no diff to mislead the rule, name a locator, and are called
  `test_code` — right for a reason that is not the reason.
- `unsynchronised-test` defeats it on both axes. Two of its five fixtures name a locator in their
  message, its crude rule reads that and answers `test_code`, and it is right for a reason that is not
  the reason. The other three compare plain values, and it calls them `app_code`. It also loses two of
  the five on determinism, where the history ends on a run of failures. At two fixtures this
  bucket looked like an attack on determinism alone, and the third was enough to change that.
- `misleading-history` targets flakiness-score-only reasoning about stability. Determinism drops
  to 0%; owner stays at a respectable 75%.
- `environment-as-regression` targets diff-only reasoning again, from the other direction, and
  takes owner to 25% while determinism is untouched.

That orthogonality is the part worth noticing. Buckets that all failed together would mean the
fixtures were simply hard, or simply badly written. Failing on precisely the intended axis is what
distinguishes an adversarial dataset from a difficult one.

`straightforward` is the control on the control: at 100% on its eight synthetic fixtures it says the
baseline is a working classifier rather than a broken one, so the failures above are properties of
the fixtures rather than of the code being measured. Its nine captured fixtures score five of nine,
and that is a finding about provenance rather than a broken control. The synthetic ones all carry
the product diff the ownership rule keys on. Two captured regressions carry none and name a locator
or a timeout, so they are called `test_code`. The rule knows Node's DNS errors and not the
browser's, `net::ERR_NAME_NOT_RESOLVED`, so that one is called `app_code`. And the captured port collision ended its history on two
failures, so it is called deterministic. A captured run gives the baseline fewer clean signals than
a hand-authored one, which is the reason captured fixtures exist.

The baseline's confusion matrices and quadrant table for the development slice are regenerated into
`eval/baseline-report.md`; most of the numbers here are pinned in `eval/confusion.test.ts`.

## 3. Reported uncertainty

Two independent sources of noise, both measured.

**Sampling noise from a small dataset.** The baseline's joint accuracy on the 39 scored
development fixtures is 35.9% with a 95% Wilson interval of 22.7–51.6 — 29 points wide, enough to
hide a real regression. At 60 fixtures the same accuracy would still carry an interval about 24
points wide. Every reported metric carries its interval, and the dataset size is a tracked project
metric.

**Model non-determinism.** There is no temperature to pin — this model rejects `temperature`,
`top_p` and `top_k` outright — and pinning it never bought determinism anyway. Each fixture is
classified `N=5`
times; the harness reports mean accuracy, per-fixture label stability (how often the same fixture
gets the same label), and the variance.

`self-consistency` is a first-class metric: a classifier that is 85% accurate and 100% stable is
more useful than one that is 88% accurate and flips on a third of fixtures, because the second one
cannot be trusted at the level of an individual PR comment.

**Two accuracy numbers, both on the page.** The headline is scored on the **consensus** label —
the one a majority of samples gave — so that every count in the report keeps meaning one fixture:
support, confusion cells, quadrant recall, F1. Directly beneath it the report states the **mean
single-run accuracy and its spread**, because the shipped pipeline classifies once and that is the
number a pull-request comment actually gets. The gap between the two is the price of instability,
and it is stated rather than left for a reader to derive. Every fixture that gave more than one
answer is listed with the labels it gave.

Ties in the consensus break towards the first sample, not towards a fixed label. A fixed tiebreak
would make one class win every coin flip, which arrives in the confusion matrix looking like a real
bias in the classifier and comes from nowhere in it.

The spread is a **population** standard deviation. These N runs are every run that happened, and at
N=5 the Bessel correction would widen the reported figure by 12% for no reason a reader could act
on.

**Default N is five for the agent and one for the baseline** — the baseline is a pure function, so
five identical runs would cost time and report a self-consistency of 1 that says nothing. It is the
same in every mode, including replay. Making it mode-dependent would make the committed report
unreproducible: the gate regenerates from the defaults and would find a one-sample run disagreeing
with the five-sample file it is checking. Replaying five cassettes costs nothing but disk.

**The sample index is part of the cassette key.** Without it every sample of a fixture hashes to the
same cassette, replay hands back one answer five times, and the harness reports perfect stability
for a classifier nobody measured.

The CI gate fires on the **lower bound** of the confidence interval, never the point estimate.

## 4. Confidence calibration

A model asked for a confidence number will return 0.85 for nearly everything. If that number gates
whether the root-cause agent runs, the gate is decorative.

The harness therefore bins predictions by stated confidence and measures observed accuracy per
bin, producing a reliability curve and an **Expected Calibration Error**.

**ECE alone does not answer the question, and treating it as though it does is the usual mistake.**
Two properties are being asked about and they are independent:

- **Calibration** — when it says 0.8, is it right about 80% of the time? That is ECE, with the
  worst single bin reported beside it, because an average hides the case that matters: a classifier
  can post a respectable ECE while being wrong by 40 points in the one bin the threshold sits in.
- **Discrimination** — does a higher number mean a better prediction _at all_? Measured as AUROC
  over (confidence, correct), where 0.50 is a coin toss. A classifier that says 0.7 for every
  prediction and is right 70% of the time has a **perfect ECE and is useless**, because ranking is
  the only thing the threshold uses the number for.

So the verdict leads with discrimination, and a good ECE cannot rescue an AUROC of 0.5. The report
states the conclusion in words — usable, weakly informative, or not usable — before the tables, so
a reader does not have to decide what the numbers mean before knowing whether the column they are
built on carries information at all.

Points are one per **prediction**, not per fixture: with sampling every sample is a classification
the pipeline could have emitted, and each carries its own stated confidence. They are correlated,
which is why no confidence interval is attached to ECE and why the report calls the result a
direction rather than a measurement at this dataset size.

**The threshold is read off the data.** The sweep runs over the confidence values the classifier
actually produced, because a threshold between two values it never emits behaves identically to one of
them and looks more considered than it is. A value qualifies when all three hold:

- at least five predictions are at or above it;
- those predictions are right at least 70% of the time;
- the predictions **at** that value are right at least 70% of the time themselves.

The **lowest** qualifying value wins. The point is to run the root-cause agent on everything it can be
right about, and a higher bar buys accuracy by answering less often.

The third condition was added in #336, because of what the first two chose without it. Under `triage.v2` on
`claude-opus-5-5`, every answer above 0.60 was right, and they carried the answers at 0.45, right one time in three,
over the target. The rule picked 0.45, the lowest confidence the agent ever stated, which is no threshold at
all. Lowering a threshold adds the verdicts at the new value and no others, so those are what it has to
be judged on. The target did not move, and it was not what decided the result: on those numbers any
target from 65% to 83% picks the same value.

A single value often has two or three predictions behind it, and one miss among them is noise. So the
accuracy at each value is smoothed first, by isotonic regression: where a higher confidence did worse than
a lower one, the two are pooled and share one rate. That assumes only that more confidence is not less
accuracy, which having a threshold assumes already.

**The pipeline reads this number.** It is written to `eval/metrics.json` as `rootCauseThreshold`, and
`agents:analyze` switches root cause and fix suggestion on with it — see
[agent-design.md](agent-design.md#2-root-cause-agent). The gate checks that file against a fresh run as
well as the report, because an edit there would change behaviour without changing a word anybody reads.
`eval/holdout-report.md` shows 0.62, derived from 15 fixtures and the answers of `claude-opus-5-5`. Nothing reads
that one.

So a bigger dataset can move it without anybody choosing to, and so can another model. On `claude-opus-5-5` it was
0.60 over 31 fixtures, and the eight that #171 added brought it to 0.55.

**For `claude-haiku-5-5`, the model in use, it is 0.40, the lowest confidence it stated.** This is not the case that
#336 closed. The answers at 0.40 are right often enough by themselves: five of the seven, 71.4%. But seven is few. With
one more of them wrong the rule would have said 0.45. The rule was not changed and the number was not chosen. What it
does is another matter:

- **Root cause runs on every `app_code` verdict the development slice has**: 108 answers of 195, and 4 of the 108 are
  wrong. At 0.55 the larger model's threshold let 97 of its 115 through, and 5 of those were wrong.
- **So for now the number holds nothing back**, and what decides whether a failure is explained is its owner. A live
  verdict can still state less than 0.40 and be left alone.
- **It ranks less well than it did.** AUROC is 0.739 and was 0.887. The calibration error is 0.284 and was 0.219, and in
  every bin it is right more often than it says. A threshold is only as good as that ranking.
- **It moves the cost of a run**, because root cause and the fix are now almost all of it
  ([what a failure costs](agent-design.md#what-a-failure-costs)).

When no threshold qualifies, the report says which of the two problems it hit. "No threshold
reaches 70%" printed next to a row showing 100% is a message a reader stops trusting; short support
and low accuracy are different problems with different fixes — more fixtures, or a better
classifier.

If confidence carries no information, the honest move is to drop the field and gate on something
else. That result gets published, not worked around.

## Metrics reported

`eval/report.md`, regenerated by `SENTRA_REPLAY=1 npm run eval -- --classifier=agent`, contains the
list below. `npm run eval` alone writes the baseline's, `eval/baseline-report.md`, so a run that costs
nothing cannot overwrite one that was paid for.

- Overall accuracy per axis, with Wilson intervals, agent vs baseline, and the paired difference with
  its own interval
- **Joint accuracy** (both axes correct) — the number that matters, always lower than either axis
- Per-class precision / recall / F1
- Two confusion matrices (3×3 for `owner`, 2×2 for `determinism`)
- **Per-quadrant accuracy**, with `app_code + intermittent` called out
- Metrics broken down by fixture provenance
- Self-consistency rate across N samples
- Reliability curve + ECE
- Cost: requests, tokens and dollars, per fixture and per classification, and the projected cost
  of a 50-failure CI run. Read from the same usage ledger the token budget is charged from, so it
  includes the responses the run could not use, and names that part. The baseline's own report
  says no model call, $0
- Prompt version, model ID and dataset revision. Deliberately no timestamp: the report is
  committed, so `git log eval/report.md` dates every set of numbers, and a clock reading in the
  body would make every regeneration a diff

## CI gate

`npm run eval -- --gate` runs on every pull request, once for the agent and once for the baseline. It
does two things: verifies the committed report and metrics match a fresh run, and holds those numbers
to the thresholds below. The agent's run replays its cassettes, so the gate needs no key and costs
nothing. The values live in `eval/gate.ts`, one file, each with the reason it has the value it does.

| Condition                                                           | Threshold      | Held against | Agent today            |
| ------------------------------------------------------------------- | -------------- | ------------ | ---------------------- |
| Joint accuracy lower bound drops below the value recorded on `main` | −5pp           | both         | passes                 |
| Joint accuracy lower bound below absolute floor                     | 0.65           | the agent    | passes, 0.797          |
| Agent's lower bound below the baseline's                            | any regression | the agent    | passes, 0.797 to 0.227 |
| Self-consistency below floor                                        | 0.80           | the agent    | passes, 0.969          |
| Hard-quadrant accuracy lower bound below floor                      | 0.50           | the agent    | passes, 0.741          |
| Cost per fixture rises sharply                                      | +50%           | the agent    | passes, $0.006         |

**Comparisons use interval lower bounds, never point estimates.** At n=39 a point estimate moves
several percentage points between two classifiers that are indistinguishable, so gating on it
would fire on the dice. The lower bound fires when the evidence supports a regression.

**The absolute floors are the agent's.** The baseline's joint lower bound is 0.227 and its
hard-quadrant lower bound 0.051. Holding the control to a target it exists to be compared with would
keep `main` red for good, and a permanently red gate is one people learn to merge past. Its run
prints those checks with the distance and skips them.

**A floor the agent misses is a known miss, not a lower floor.** `KNOWN_MISSES` in `eval/gate.ts` is for a
check the scored agent does not pass yet. It names the check and the issue that closes the gap, and every
run prints it as `MISS` without blocking. The regression check still holds the line at what `main`
records, and an entry whose check starts to pass fails the gate until it is removed, so a floor blocks
from the moment it is reached.

The list is empty today. Its one entry was the joint floor. At 31 fixtures it needed 26 right, the first
prompt got 21 and the second 25. Lowering the floor to fit would have turned a target into a description
of the result, and a third prompt written against the same 31 fixtures would have been fitted to them. So
the entry named #171, which grows the dataset. At 39 fixtures the floor takes 32, the agent got 33, and
the entry is gone. On the model in use it gets 36.

More fixtures settled it, and which fixtures matters as much as how many. On `claude-opus-5-5` the agent got all eight new ones,
and four of those are straightforward. Without the four it would have been 29 of 35, 82.9% [67.3–91.9], and the
floor would still have passed. At the 80.6% it scored before, 39 fixtures would not have been enough: that is 31
right, and a lower bound of 64.5%.

**The cost check is active whenever a model answered**, replayed or live. Its figure is cost per fixture at the run's sample count, from the usage ledger, so a prompt
that makes the model retry pays for the retries here as it would on a pull request. It compares
with the figure recorded on `main` and skips only when there is nothing to compare: no model call,
or no cost on `main` yet. A run on a model `agents/pricing.ts` has no price for fails it, because a
cost with a missing share is a floor, and a floor held to a ceiling passes for the wrong reason.

Moving triage to the smaller model lowered the recorded cost to 1/27, and the check holds that line from now on.
Moving back would raise it 27 times and fail, so it takes an edit to the gate in the same pull request, with the
reason beside it.

The 50-failure projection in the report is per classification rather than per fixture: a pull
request with fifty failures gets one triage call each, not one per evaluation sample.

Thresholds start permissive and ratchet as the dataset grows. Ratcheting means editing `gate.ts` in
a reviewable commit — the gate has no runtime override, because a gate you can wave through at 3am
is not a gate.

### Why the job always runs

The gate is a required status check. A required check that skips leaves a pull request waiting
forever for a status that never arrives, so the job runs on every PR regardless of what changed. It
can afford to: both classifiers are scored from what is committed, with no model and no network.

## Paying for an agent run

Scoring the agent is the one run here that costs money, so three flags decide what it costs before
any of it is spent. None of them does anything in replay. `--estimate` and `--batch` refuse to run there
rather than print a figure nobody measured. `--max-usd` is ignored without a word, because a replay spends
nothing that could reach it. They only apply to `--classifier=agent`. `npm run eval:ablation` and
`npm run eval:model-tier` take the same three, and what differs there is below, for
[the ablation](#paying-for-the-agents-study) and for [the model tier](#paying-for-a-model).

**`--estimate` comes first.** It builds every request the run would send, with the agent's own
request builder, and counts each one with `count_tokens`. Counting is free, but it is still an API
call, so without credentials the flag stops with a message and exit code 1 rather than guessing
from character counts. It sends nothing to the model, and prints:

- the number of requests, and the input tokens counted for them;
- the output-token assumption, stated twice. The **worst case** is `max_tokens` for every request
  (8,000, from `MODEL_CONFIG`). Thinking is on and is billed as output, so this is the most a
  request can cost, and it is the figure the cap is held to. The **expected case** is the mean
  output of the recorded cassettes for this prompt on this model, and it is left empty when there
  are none;
- the cost of each case at the synchronous rate and at the Message Batches rate;
- whether the input fits `SENTRA_TOKEN_BUDGET`, and whether each worst case fits `--max-usd` when
  one is given.

Schema corrections and transient re-sends are not in the figures. Each is an extra request that
happens only when something goes wrong, and each is still held to the cap.

**`--batch` sends the run as one Message Batch, at half the price.** Every request goes in under a
`custom_id` equal to its cassette key, and results are matched on that id, never on position: the
API returns them in any order. The run then reads its answers back through the transport stack a
synchronous run uses. Parsing, the schema check, the ledger and cassette recording do not know a
batch was involved, so the cassettes a batch records are the same files a synchronous recording
writes, and a replay of either produces the same `eval/report.md`, byte for byte. A test records the
same run both ways and compares the files and the reports.

- **A schema correction is sent synchronously.** Its prompt carries the first answer, so no batch
  could have held it. The same applies to a re-send after a reply with nothing in it to parse. Both
  are billed at the standard rate and both go through the cap.
- **A refusal is collected as an answer**, because the model gave it and it was billed. The run then
  stops on it exactly as a synchronous run would.
- **Errored, expired and canceled requests are named**, by fixture and sample. Nothing is billed for
  them. If they can be answered on a second try (an overload, a rate limit, an expiry), running the
  same command again resubmits only those. If the API rejected the request itself, the run stops and
  submits nothing more.
- **Nothing is paid for twice.** The batch id is written to `.sentra/batch-<slice>.json` as soon as
  the batch exists. The run polls with a growing interval, up to `--wait` minutes (60 by default).
  If the batch is still running after that, the run stops with the id saved, and running the same
  command again collects that batch instead of submitting a new one. The file is removed once the
  run has been scored. It is local and gitignored, because a batch belongs to the workspace whose
  key submitted it.

The Cost section of a batched report says **Sent as a Message Batch**. It counts the requests billed
at the batch rate and also gives the same tokens at the standard rate. That standard-rate figure is
what a replay reports, because a cassette records what the model said, not how the request was paid
for. Prices for both rates are in `agents/pricing.ts`, copied from the published table with the
date they were checked.

**`--max-usd=<dollars>` is a hard ceiling.** A batched run is always estimated before it submits,
and a synchronous run is estimated first when it has a ceiling. A run whose worst case does not fit
is refused before anything is sent: a batch as a whole, because nothing can stop a batch once it is
submitted, and a synchronous run against its total. After that, each request sent synchronously is
admitted on its own worst case, against what the usage ledger says has already been billed, so a
run of retries the estimate could not foresee stops before it passes the ceiling. Whenever the run
was estimated, `SENTRA_TOKEN_BUDGET` is checked before anything is spent too, because the token
budget would otherwise stop the run part-way through requests that were already paid for.

The order, as both scored runs (#38, #335) used it:

```bash
npm run eval -- --classifier=agent --estimate               # free; needs a key
npm run cassettes:record -- --batch --max-usd=<worst case>  # the dev slice as one batch, and the demo
SENTRA_REPLAY=1 npm run eval -- --classifier=agent          # the report that is committed

# Once, when the prompt is final. It spends the held-out budget.
SENTRA_RECORD=1 npm run eval -- --classifier=agent --slice=holdout --batch --max-usd=<worst case>
```

The second run was on `claude-opus-5-5` and cost $2.66 for the development slice, 32 fixtures then, and $1.01 for the
held-out one. The estimate's worst case for that development slice was $14.25, because it prices every answer at
`max_tokens`, 8,000, and the mean answer was under 900 tokens. The slice has 40 fixtures now. As a batch they cost
$0.13 on `claude-haiku-5-5`, and would cost about $3.30 on the larger model. Both passes need `SENTRA_TOKEN_BUDGET` raised above its default.

The report step sets `SENTRA_REPLAY=1` because, with a key in the environment, the default mode is
live, and a live run would pay again for answers that are already recorded.

## Ablation study

`npm run eval:ablation` re-runs the development slice once per variant below, with that variant's
inputs withheld, and writes [`eval/ablation.md`](../eval/ablation.md). This is the section that
turns "I built an AI classifier" into "I measured which parts of it work" — and it is also how the
context bundle gets pruned, since a field that contributes nothing is cost with no return.

| Variant                  | Question it answers                                   | Withholds                               |
| ------------------------ | ----------------------------------------------------- | --------------------------------------- |
| Full context             | Reference                                             | nothing                                 |
| No history               | How much does the flakiness signal contribute? (#79)  | the flakiness signal and status history |
| No diff                  | How much does git context contribute?                 | the diff and everything derived from it |
| No test source           | Does reading the test matter?                         | the test source                         |
| No run context           | Does the worker sequence earn its place? (ADR-0008)   | the worker run context                  |
| Error message only       | How far does the trivial input get?                   | everything but the error message        |
| Baseline heuristic       | Is the LLM needed at all?                             | — a different classifier                |
| Multi-step agent variant | Does a loop beat one call? (#80, see agent-design.md) | — not built, and not planned (ADR-0006) |
| Smaller model            | What does the capability tier buy? (#81)              | — [its own study](#the-model-tier)      |

`eval/variants.ts` holds the variants and `eval/variants.test.ts` reads this table, so a row added
here without a variant behind it fails the suite. "No run context" was added with the harness: the
worker sequence ([ADR-0008](adr/0008-run-level-context-is-the-worker-sequence.md)) arrived after the
table was written, and the ADR names this study as what decides whether the field stays.

Each variant is an argument to the classifier seam `npm run eval` already uses, not a second
harness. Every row is scored exactly as the headline is — the same fixtures, the same consensus over
samples, the same Wilson intervals — and the report adds what intervals cannot show at this size:
how many predictions each variant moved, how many fixtures carry what it withholds, and a breakdown
by quadrant and by bucket, since a field may only matter for the hard cases. Cost per variant sits
beside accuracy, because a field is pruned on both. It is stated at the standard rate however the
answers were paid for, so a replay prints the same figure as the run that bought them.

**What is withheld is an input, not an assembler field.** Three of the assembler's fourteen fields —
the diff summary, its hunks and the derived diff signal — are views of one string, and no change to
the raw input removes the hunks while keeping the paths. Withholding by input keeps the two
classifiers' deprivation identical by construction.

**A withheld input reaches the two classifiers differently, on purpose.** The agent is told:
`agents/context.ts` drops the fields and names them in the prompt as withheld, and leaves them out
of the prompt's list of what the run never had, because "no stack trace was captured" and "we chose
not to send one" are different inputs and only the second is the variable. With nothing withheld the
prompt is byte-identical to the one `npm run eval` sends, so the full-context row replays the same
cassettes. The same holds fixture by fixture: a variant tells the agent about an input only when the
fixture carries it. Where there is no diff to withhold, "No diff" asks the full-context question,
and the full-context answer is its answer. Asking again would measure sampling noise and charge for
it. The baseline reads the raw input rather than a prompt, so there is nobody to tell; the input is
blanked instead, to the value that carries no signal. "No history" is blanked to what the analyser
emits on a cache miss — computed by `flakemetry-lib` itself, so the variant tests an input the
pipeline really produces rather than zeroes chosen for the occasion.

**The held-out slice is never ablated.** An ablation is iteration by definition, and spending the
held-out budget on it would leave nothing to confirm a result with. `--slice` is refused rather than
accepted, and nothing the ablation does is written to `eval/holdout-log.json`. Where an issue asks
for the full dataset, as #79 does, the answer is for the development slice, and the report says so.

### The verdict on history

The history cache, the status sequence and the flakiness signal are machinery the project keeps for
one purpose, so #79 asks whether they pay for themselves and sets the thresholds: a fall of 10 points
or more in `determinism` accuracy without history justifies them, and a fall under 3 points means
they do not pay for themselves. `historyVerdict` in `eval/ablation.ts` applies them, and the
rule was written before the agent's study was paid for:

- **Two readings have to agree.** The issue names both `determinism` accuracy and the lower bound of
  its interval. They move by different amounts, so a result near a threshold could be read either
  way afterwards. Both at 10 points or more is "justified", both under 3 is "does not pay", and
  anything else is **undecided**.
- **At this size "does not pay" needs no change at all.** One fixture of 39 is 2.6 points of accuracy, which is
  under the lower threshold. At an accuracy this high the same fixture moves the lower bound by 3.7 points,
  which is over it. So a single net loss is already undecided. An undecided result is a statement about the
  dataset, not a soft yes.
- **The paired interval is printed beside the verdict**, because both rows score the same fixtures.
  It says whether the change can be told apart from none, which the thresholds do not.
- **The hard quadrant and the misleading-history bucket have their own columns.** The issue expects
  history to matter most in the first. The second holds fixtures whose history points the wrong way,
  so it is where removing history could help. It is three fixtures, and the report calls it a
  direction rather than a rate.

### Paying for the agent's study

```bash
npm run eval:ablation -- --estimate                                         # free; needs a key
SENTRA_RECORD=1 npm run eval:ablation -- --batch --max-usd=<worst case>     # buys what is missing
SENTRA_REPLAY=1 npm run eval:ablation                                       # the report that is committed
```

The flags mean what they mean [for the main evaluation](#paying-for-an-agent-run), with these
differences:

- **A recorded answer is never bought again.** `npm run eval` records again when told to record,
  because that is how a scored run is repeated. The ablation reads the cassettes first and pays only
  for a miss, so the full context costs nothing and neither does a fixture with nothing to withhold.
  The estimate opens with a table of it: for each variant, how many requests it makes, how many are
  recorded, how many repeat a request of an earlier variant, and how many are left to send. To buy an
  answer again, delete its cassette.
- **One batch, one ceiling, one token budget for the whole study.** `--max-usd` and
  `SENTRA_TOKEN_BUDGET` hold everything the study pays for, and nothing it only reads.
- **Its batch id has its own file**, `.sentra/batch-ablation.json`, so it can wait next to a batch of
  the main evaluation. It is kept until every variant has been scored. A study stopped at any point,
  half-way through recording included, is finished by the same command, from the same batch.
- **`SENTRA_RECORD=1` matters more than usual.** Without it the run is live, its answers are not
  kept, and the report cannot be replayed. The command warns before it starts.

The report is committed from the replay, as `eval/report.md` is, because it names the mode its model
calls ran in and CI regenerates it in replay.

### What the agent's study found

The study has been bought twice, once for each model triage has run on. [`eval/ablation.md`](../eval/ablation.md),
which is generated, has the model in use. The same 630 questions were asked both times, so the columns compare:

| Withheld                         | `claude-haiku-5-5`, in use | Change, paired         | `claude-opus-5-5`, before #397 | Change, paired        |
| -------------------------------- | -------------------------- | ---------------------- | ------------------------------ | --------------------- |
| nothing                          | 92.3% [79.7–97.3]          |                        | 84.6% [70.3–92.8]              |                       |
| the history                      | 79.5% [64.5–89.2]          | −12.8pp [−27.6, +1.4]  | 76.9% [61.7–87.4]              | −7.7pp [−22.2, +6.7]  |
| the diff                         | 64.1% [48.4–77.3]          | −28.2pp [−43.2, −12.8] | 59.0% [43.4–72.9]              | −25.6pp [−40.9, −8.8] |
| the test source                  | 87.2% [73.3–94.4]          | −5.1pp [−16.7, +4.9]   | 84.6% [70.3–92.8]              | 0.0pp, no label moved |
| everything but the error message | 38.5% [24.9–54.1]          | −53.8pp [−68.3, −33.7] | 56.4% [41.0–70.7]              | −28.2pp [−45.7, −8.0] |

Joint accuracy over 39 fixtures. The figures of `claude-opus-5-5` are history: its recordings were removed with the
switch, and its report is in the repository at `v1.0.0`.

**On `claude-haiku-5-5`**, recorded on 2026-12-16 as one Message Batch: 630 requests and 31 schema corrections, $0.36
against an estimate of $0.35.

- **History: undecided.** Without it `determinism` accuracy falls from 94.9% to 87.2%, which is 7.7 points, and the
  lower bound by 9.8. #79 asks for 10 on both. One more fixture lost would have passed both. The rule was set in
  advance and is not stretched, so the study no longer says that history earns its place, and does not say that it
  fails to. The loss is where it was: in the hard quadrant `determinism` goes from 11 of 11 to 7, as it did on the
  larger model. What changed is the rest, where it now gets one more right without the history than with it.
- **The history misleads the smaller model.** On the three fixtures built for that, `determinism` is right on 2 with
  the history and on all 3 without. A port that the previous job still holds also comes out right only without it. The
  larger model was right on all three either way. One or two fixtures are a direction and not a rate.
- **The diff matters most, and it no longer misleads.** Without it eleven answers are lost and none is gained. Of the
  three environment failures next to a suspicious change, 2 are right with the diff and 2 without.
- **The test source moved something this time.** Two of the 26 fixtures that carry it are lost without it, and both are
  races: a product one and a test one. The interval includes zero. It was a candidate for removal because
  it had changed no answer, and that reason is gone.
- **The error message alone is worth much less.** It gets 38.5%, about what the baseline gets, and none of the 11 in
  the hard quadrant. The larger model got 56.4% from it. The smaller one does as well on the full context and
  worse on a poor one, so a missing diff or history costs more than it did.
- **The run context is still not measured.** No fixture in the slice carries one, so
  [ADR-0008](adr/0008-run-level-context-is-the-worker-sequence.md) has no answer from this study.

**Nothing was changed because of this.** The history and the test source stay in the prompt. Taking either out changes
every request, and the figures would have to be bought again.

Two of these were a surprise, the verdict on history and the two fixtures of the test source, so the recordings were
checked. The requests are those the larger model was sent, but for the model. Every answer names
`claude-haiku-5-5` and none repeats the other model's. Both of the test-source fixtures are right in all five samples with
the source and in two or one without it. The study stopped once, when a correction was too long as well: 408
characters where 400 fit. A live run would have asked a third time, and the study replays a recorded answer instead. That
one recording was deleted and the question asked again.

**On `claude-opus-5-5`, before #397**, recorded on 2026-12-16 as one Message Batch: 630 requests and one schema
correction, $9.58 against an estimate of $9.95. This is what was decided then:

- **History stays.** Without it `determinism` accuracy fell from 97.4% to 84.6%, and the lower bound by
  16.5 points. Both passed the 10 points #79 set in advance. The paired interval, −27.5pp to +1.0pp, included zero, so
  it was a decision by the rule and not a proof.
- **A misleading history did not mislead it about `determinism`**, which was right on 3 of 3 with the history
  and without.
- **The diff stays**, as the field that mattered most. It also misled: of the three environment
  failures next to a suspicious change it got one right with the diff and two without.
- **The test source bought nothing there.** None of the 26 fixtures that carry it changed its label
  without it. It stayed in triage, because taking it out changes every request. Dropping it was left to the next
  version of the prompt, and the result above reopens that.

### Two measures of a change

The conclusions in the report are written by the generator, and they give two measures.

- **Whether the two intervals overlap** is the rule the report had before the first study was paid for. By that
  rule "No diff" and "Error message only" move joint accuracy on the model in use. On `claude-opus-5-5` no variant did.
- **The paired interval** is what the main report uses, since every row scores the same fixtures. It was
  added after the first study had been read, because the first rule could not see eleven answers lost against
  one gained. On both models it excludes zero for "No diff" and "Error message only", and includes it for "No history".

A test chosen after the result is weaker evidence than one chosen before, so the report says which is
which. For the second study both were fixed in advance. The verdict on history rests on neither: its thresholds were
set in #79.

### Keeping the study current

CI runs `npm run eval:ablation -- --check` in the evaluation job, in replay, so the committed study cannot
drift from the code and the dataset that produce it. `npm run cassettes:check` expects every answer the
study asks for, so a new or edited development fixture needs its answers recorded first. The ablation
command buys only the ones that are missing, and replay never falls through to a live call.

`npm run eval:ablation -- --classifier=baseline` runs the same variants through the baseline alone. The
report carries them as well, under "Baseline control". They say which signals the **control** relies on: it
never reads the test source or the run context, so any accuracy those fields buy is accuracy it cannot
have.

## The model tier

`npm run eval:model-tier` scores the agent on a larger model and on smaller ones, and
writes [`eval/model-tier.md`](../eval/model-tier.md). The question is #81: if a cheaper model loses
little on the easy fixtures and a lot in the hard quadrant, then capability buys the handling of
ambiguity, and a cheap first pass that escalates is worth designing. If it loses little anywhere, the
task does not need the larger model.

**`claude-haiku-5-5` is measured, and it lost nothing** ([what the smaller model did](#what-the-smaller-model-did)).
[Triage has moved to it](#what-the-switch-changed) since. `claude-sonnet-5-5` was not run. The rule below was merged before the first answer was bought (#386), so that
no answer could choose the test it is held to.

**The model is the only variable.** A candidate is sent the requests the main evaluation sends, with
another `model` in them, and a test compares the two request by request. The prompt, the context, the
effort, the output limit, the fixtures, the five samples and the scoring stay the same. The larger model is
`claude-opus-5-5`, which triage ran on when the study was made. Its answers were recorded already and are kept for
this study alone now. The candidates are
`claude-sonnet-5-5` and `claude-haiku-5-5`, and both take the request unchanged (checked against the
Models API and the API documentation on 2026-12-16). Three things follow from that:

- **No temperature is held fixed, because none is sent.** #81 lists it, and these models reject sampling
  parameters. Five samples measure the variance instead.
- **The same effort is not the same amount of thinking.** What `high` means is set per model. A candidate
  might do better at another level, and that would be a second variable and another run.
- **The development slice only.** #81 asks for the full dataset. Choosing a model is iteration, and the
  ablation stays off the held-out slice for the same reason. `--slice=holdout` is for
  [confirming the choice](#confirming-the-choice-on-held-out-fixtures), and it has a rule of its own.

### The rule for a second tier

#81 sets it: a two-tier design is worth pursuing if the smaller model is within 5 points of joint
accuracy on straightforward fixtures, at a cost at least 5 times lower. `tierVerdict` in
`eval/model-tier.ts` applies it.

- **Both halves have to hold**, and a threshold hit exactly counts as met. Accuracy is the consensus of
  the five samples and cost is per fixture at the standard rate, as in every other figure here, so a
  batched run and a synchronous one get the same verdict.
- **At this size "within 5 points" means no net loss at all.** The slice has 12 straightforward fixtures,
  and one is 8.3 points. Even two models that got all 12 right would have a paired interval that reaches
  24 points down. A yes says that no larger loss was seen. It cannot show that the loss is under 5 points.
- **The prices decide one candidate before it is asked anything.** Both candidates count the same input
  tokens for these prompts as the larger model, so the price of the input is a floor. For
  `claude-sonnet-5-5` that floor alone makes a fixture at most 3.5 times cheaper, so it cannot pass,
  whatever it answers. Running it would still show what it loses and where. The report derives this from
  `agents/pricing.ts`.

The rule does not say whether the hypothesis holds, so what each result would mean was fixed with it, in
`readingOf`:

| Result                                                                    | Reading                                           |
| ------------------------------------------------------------------------- | ------------------------------------------------- |
| more than 5 points lost on straightforward fixtures                       | the larger model buys general accuracy too        |
| within 5 points there, in the hard quadrant and overall                   | the task does not need the larger model           |
| within 5 points there, and a loss in the hard quadrant that excludes zero | the larger model buys the handling of ambiguity   |
| anything else                                                             | undecided, which is a statement about the dataset |

#81 says "substantially more" for the hard quadrant and gives no figure. The third row is the figure: the
paired interval of the difference has to lie wholly below zero.

### What the smaller model did

Recorded on 2026-12-16 as one Message Batch: 200 requests and 14 schema corrections, $0.13 against an estimate
of $0.08, because it writes about twice as much as the larger model. The numbers are in
[`eval/model-tier.md`](../eval/model-tier.md), which is generated.

- **The hypothesis is wrong.** #81 expected a small loss on easy fixtures and a larger one in the hard
  quadrant. `claude-haiku-5-5` gets 92.3% [79.7–97.3] where `claude-opus-5-5` gets 84.6% [70.3–92.8]: three
  fixtures gained and none lost. It gets 12 of 12 straightforward ones and 11 of 11 in the hard quadrant.
- **It is not shown to be better.** The paired interval, −3.0pp to +20.0pp, includes zero.
- **It costs 1/27**, $0.0061 a fixture against $0.1632.
- **So there is nothing to escalate.** A cheap first pass is worth designing when the larger model is better at
  what the first pass finds hard, and here it is not.

Because the result was a surprise, two things were checked. The 200 requests are the ones the larger model was
sent, word for word, and none of the answers repeats the one recorded for that model.

This is the slice the choice was made on, so it could not settle a switch.
[The held-out slice confirmed the choice](#what-the-held-out-slice-said), and then
[triage moved](#what-the-switch-changed) (#397). Two things seen here came with it:

- Its confidence says less: AUROC 0.739 against 0.887, and a calibration error of 0.284 against 0.219. The
  threshold that starts the root-cause agent is read from that ranking.
- 14 of its 214 replies did not fit the schema and were asked for again, against 1 of 201. And nothing scores a
  root cause or a suggested fix, so nothing is known about those two agents on a smaller model. They stay on
  the larger one.

### Confirming the choice on held-out fixtures

`npm run eval:model-tier -- --slice=holdout` asks `claude-haiku-5-5`, the model the development slice spoke
for, about the 15 held-out fixtures and compares it with the recorded answers of `claude-opus-5-5`. The
question is #397: can triage move to the smaller model? **It was run once, on 2026-12-16, and
[the answer](#what-the-held-out-slice-said) is a yes with nothing to spare.** The rest of this section stands as it
was merged before that run (#401), and `confirmationOf` in `eval/model-tier.ts` applies it. "The model in use" in it,
and in the report, is `claude-opus-5-5`: that is what triage ran on that day.

**The rule: switch if the smaller model loses at most one fixture, net.** Net is the fixtures only the model
in use gets right, minus those only the smaller one does. A fixture is right when the consensus of its five
samples is right on both axes, as everywhere here.

| Result                                                                 | Outcome       | What it means                                                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| a net loss of one or less, or a gain                                   | **confirmed** | Triage can move. The second look saw no large loss. It does not show that the models are equally good.                                                                         |
| a net loss of two or more, and the interval reaches zero               | **undecided** | Triage stays, because the change has to earn its place. The same fixtures are not asked again, since that would be fishing for an answer. New held-out fixtures can decide it. |
| a net loss of two or more, and the whole paired interval is below zero | **refuted**   | Triage stays. The development slice was wrong about this model.                                                                                                                |

With 15 fixtures it takes a net loss of at least four for the third row, and more often five. A run that
cannot get an answer to every question gives no outcome at all, and then triage stays too.

**Why one, and not zero or two.** One fixture is 6.7 points, so the limit is coarse whatever it is. This is how
often each limit would let a model through. It assumes that the two models differ on one fixture in ten when they
are equally good, and that a worse model also gains one fixture in 40:

| The smaller model is, in truth | Limit 0 | **Limit 1** | Limit 2 |
| ------------------------------ | ------: | ----------: | ------: |
| as good                        |     68% |     **90%** |     98% |
| 10 points worse                |     25% |     **52%** |     77% |
| 20 points worse                |      7% |     **20%** |     40% |
| 30 points worse                |      2% |      **6%** |     15% |

- **Zero would reject a model that is just as good one time in three.** The comparison is also tilted against
  the smaller model. The answers of the model in use are fixed, and it got 11 of the 12 scored so far, above
  its 84.6% [70.3–92.8] on the development slice. A model exactly as good can be expected to fall a little
  short of that.
- **Two would let through three in four of the models that are 10 points worse.**
- **One still lets through half of those, so it could not stand alone.** It does not have to. The same model
  was three fixtures ahead on the development slice, and a model 10 points worse would do that well in fewer
  than two tries in a thousand. What this run can find is a large loss that the development slice hid: it
  stops a model 30 points worse 94 times in 100.

No condition was added for cost, confidence or the hard quadrant. The cost is known, 1/27. The `hard-quadrant`
bucket has four held-out fixtures, and a ranking by confidence needs more wrong answers than this slice is likely
to give. Both were measured on the development slice.

**All 15 fixtures count, for both models.** The model in use was scored on 12 of them. The other three came
with #171, and [its answers to them were recorded and not scored](#the-usage-budget). Leaving them out would
mean choosing the test set after the dataset was known, and would make a small sample smaller. Their labels
were committed before any model was asked, and the answers are to the same prompt. So they are scored here for
the first time, together with the rest, and the model in use is not asked again. Its held-out figure will move
from 12 fixtures to 15 in the same run, whichever way that goes.

**Scoring two models is one consultation.** The log counts how often somebody looked at the slice, and this is
one look. One command scores both and writes one entry, with the accuracy of the model in use and, under
`candidate`, of the smaller one. That makes three evaluations in 30 days, with the two of 2026-12-15. The
harness warns past three. The same look writes three files, so that nobody has to look again for any of them:

- `eval/model-tier-holdout.md`, the comparison and its outcome. It names no fixture;
- `eval/holdout-report.md` and `eval/holdout-metrics.json`, for the model in use, now over all 15.

Nothing is scored until every answer is recorded, so a purchase that stops half-way has read no verdict and is
not logged. `--check` verifies the comparison and is not logged either, like `--gate`. It refuses when the log has no
such consultation, because then it would be the first look. CI does not run it: a wording changed in the
report would turn the check red, and writing the file again would cost a consultation.

```bash
SENTRA_LIVE=1 npm run eval:model-tier -- --slice=holdout --estimate      # free; needs a sign-in or a key
SENTRA_RECORD=1 SENTRA_TOKEN_BUDGET=500000 npm run eval:model-tier -- --slice=holdout --model=claude-haiku-5-5 --batch --max-usd=0.2
SENTRA_REPLAY=1 npm run eval:model-tier -- --slice=holdout --check       # free, and not logged
```

The estimate of 2026-12-16 is $0.04 as a batch, and $0.17 at most, for 75 requests and 346,780 input tokens.
It expects 1,376 output tokens a request, what this model wrote on the development slice.

**A yes is not the switch.** It is about the verdicts of one agent. The change itself still has to pass the gate
on the development slice, where the answers are already recorded, and one thing there is known. The
[threshold](#4-confidence-calibration) derived for `claude-haiku-5-5` is 0.40, the lowest confidence it stated on
that slice. So every `app_code` verdict would start root cause, where 0.55 holds some of them back today, and a
root-cause request [costs about as much](agent-design.md#what-a-failure-costs) as the triage request that the
switch would make cheap.

### What the held-out slice said

Scored once, on 2026-12-16: 75 requests as one Message Batch and 3 schema corrections, billed $0.0479. The numbers are
in `eval/model-tier-holdout.md`, which is generated.

| Fixtures                                |   n | `claude-opus-5-5` | `claude-haiku-5-5` | Lost | Gained | Difference, paired    |
| --------------------------------------- | --: | ----------------- | ------------------ | ---: | -----: | --------------------- |
| **Held out**, which decides             |  15 | 80.0% [54.8–93.0] | 73.3% [48.0–89.1]  |    2 |      1 | −6.7pp [−31.9, +19.3] |
| Development, where the model was chosen |  39 | 84.6% [70.3–92.8] | 92.3% [79.7–97.3]  |    0 |      3 | +7.7pp [−3.0, +20.0]  |
| Both                                    |  54 | 83.3% [71.3–91.0] | 87.0% [75.6–93.6]  |    2 |      4 | +3.7pp [−6.5, +14.2]  |

- **Confirmed, with nothing to spare.** A net loss of one is the limit. One more fixture lost and the outcome would
  have been "undecided".
- **This look alone shows little.** The table above says that a model 10 points worse would pass it half of the
  time. The yes rests on both slices. Over the 54 fixtures the smaller model is two ahead, and the interval reaches
  down to a loss of 6.5 points. Most of those fixtures are the ones that chose it, so even that leans its way.
- **One reason given for the limit did not hold.** The model in use was expected to be ahead here by luck, because
  it had 11 of the 12 scored by then. Over all 15 it has 80.0%, below its development figure, so the comparison
  was not tilted against the smaller model. The limit is not changed after the fact. Its other reason stands: zero
  would reject an equal model one time in three.
- **In the hard quadrant it loses one of four**, and the model in use gets all four. Over both slices each of them
  gets 14 of 15.

Because the figure of the model in use was a surprise, the run was checked. Both models were sent the same 75
requests, word for word. Every new answer names `claude-haiku-5-5`, and none repeats the one recorded for the other
model. The 12 fixtures scored before give the same 11 right.

### What the switch changed

Triage moved to `claude-haiku-5-5` on 2026-12-16 (#397), and root cause and fix suggestion stayed on `claude-opus-5-5`.
[ADR-0012](adr/0012-triage-runs-on-the-smaller-model.md) has the decision, and what would reverse it. What was measured:

| Development slice, 39 fixtures           | `claude-opus-5-5` | `claude-haiku-5-5`    |
| ---------------------------------------- | ----------------- | --------------------- |
| Both axes right                          | 84.6% [70.3–92.8] | 92.3% [79.7–97.3]     |
| `owner` right                            | 87.2% [73.3–94.4] | 97.4% [86.8–99.5]     |
| `determinism` right                      | 97.4% [86.8–99.5] | **94.9% [83.1–98.6]** |
| Samples that agree with the consensus    | 97.4%             | **96.9%**             |
| AUROC of the stated confidence           | 0.887             | **0.739**             |
| Calibration error                        | 0.219             | **0.284**             |
| Replies asked for again, of 200          | 1                 | **14**                |
| Threshold for root cause                 | 0.55              | 0.40                  |
| `app_code` answers that get a root cause | 97 of 115         | 108 of 108            |
| Cost per fixture, five samples           | $0.1632           | $0.0061               |
| Cost of an average failure, estimated    | about $0.13       | about $0.08           |

Bold is what got worse. The gain in the first row is not shown to be one: the paired interval is −3.0pp to +20.0pp. On
the held-out slice the smaller model is [one fixture behind](#what-the-held-out-slice-said).

- **The replies that do not fit are too long.** Counting the ablation, 44 of 830 first answers were rejected, all for a
  `reasoning` over 400 characters. One correction was too long as well. Each costs one more small request. A
  failure that ran out of its three tries would be [`unclassified`](architecture.md#failure-modes-and-degradation), and
  none did.
- **A failure did not get 27 times cheaper, because triage was half of its price.** Root cause and the fix are the rest, they
  run on the larger model, and they run on more failures ([what a failure costs](agent-design.md#what-a-failure-costs)).
- **The switch cost $0.54**: $0.36 for the ablation and $0.18 for the demo. The development answers had been bought for
  [the study](#what-the-smaller-model-did).
- **The held-out report was left alone.** Writing it for the new model is another consultation, and the log has had its
  three for these 30 days.
- **[The study about source](#source-for-an-end-to-end-failure) was not touched.** It names its own model, and its answers
  were bought before triage moved.

### Paying for a model

```bash
npm run eval:model-tier -- --estimate                                       # free; needs a key
SENTRA_RECORD=1 npm run eval:model-tier -- --model=claude-haiku-5-5 --batch --max-usd=<worst case>
SENTRA_REPLAY=1 npm run eval:model-tier                                     # the report that is committed
```

The flags mean what they mean [for the ablation](#paying-for-the-agents-study), a recorded answer is never
bought again, and there are three differences:

- **Only a named model is paid for.** Without `--model` the command reads recordings, whatever
  credentials are in the environment. The larger model can be named too, since no other command buys its answers now.
- **It refuses a live run that records nothing**, because the answers could not be in the report.
- **Each model has its own batch file**, `.sentra/batch-model-tier-<model>.json`, so both can be waited
  for at once.

The estimate of 2026-12-16, for 200 requests and 915,600 input tokens a model:

| Model               | Expected, batched | Worst case, batched | Expected, synchronous | Worst case, synchronous |
| ------------------- | ----------------: | ------------------: | --------------------: | ----------------------: |
| `claude-haiku-5-5`  |             $0.08 |               $0.45 |                 $0.16 |                   $0.89 |
| `claude-sonnet-5-5` |             $1.62 |               $8.92 |                 $3.25 |                  $17.83 |

The expected case assumes an answer as long as the larger model gave to the same question, 708 tokens on
average, and the estimate says so. `claude-haiku-5-5` wrote 1,376, and its run was billed $0.13. Both runs need `SENTRA_TOKEN_BUDGET` raised above its default, to
1,200,000 for room to correct an answer.

A model that thinks past the output limit leaves a reply that cannot be parsed. The run sends that request
again, up to three times, and then stops. What it recorded by then is kept, and the model stays "not run"
until every request has an answer.

### Keeping the comparison current

CI runs `npm run eval:model-tier -- --check` in replay. `npm run cassettes:check` expects all the answers of
a model once one of them is recorded, and names the command that buys the rest. So a new fixture needs the answers
of `claude-opus-5-5` as well as those of the model in use. The larger model costs about $0.16 a fixture, or half of that
as a batch. When that is no longer worth paying, the study can be closed: its report is committed, and its recordings
and its check can go together.

## The page in triage

**Measured on 2026-12-18, and the answer is no.** #425 asked whether triage decides better when it sees the page as it was when an
end-to-end test failed. [ADR-0013](adr/0013-triage-is-not-shown-the-page.md) says how the page gets there. `triage.v3` is
`triage.v2` with the page named in the list of evidence and one paragraph about what it is. It failed two of the four conditions
below, so `triage.v2` stays in force ([what the page did](#what-the-page-did)).

**16 of the 22 captured end-to-end fixtures carry a page**, 13 of them on the development slice. How they got it is in
[the dataset's README](../eval/golden-dataset/README.md#captured-fixtures). On 8 of the 13 it is the whole page. On the
other 5 it is one element, because the assertion found it, and that repeats the error.

**Accuracy can show harm here and hardly any good.** 12 of the 13 count in the headline, and triage gets all 12
right without the page. Its three misses are fixtures that have none. So the rule asks two things of the numbers, and
looks for the good in what the answers say.

### The rule for the page

Merged before the first answer was bought (#426). The development slice, five samples a fixture, `claude-haiku-5-5`. `triage.v3`
goes into force if all four hold, and `triage.v2` stays otherwise:

1. **No net loss over the 39 fixtures**, against the published result of `triage.v2`. A fixture is lost when both axes were
   right and no longer are.
2. **No net loss from the page itself**, over the 12 fixtures of the headline that carry one: `triage.v3` against the same
   prompt with the page withheld. The first condition also holds the wording to account. This one leaves the page alone.
3. **The cause of `top-row-missing-after-it-is-completed` is named in at least 3 of 5 answers**: the click went to the
   "Completed" filter. Under `triage.v2` it is named in none.
4. **The page is read elsewhere too.** On at least 4 of the 8 fixtures with a whole page, 3 of 5 answers or more quote
   it in `evidence`. A quote counts when it is in the page and in no other part of the request.

What to know about the rule:

- **It can say no to a prompt that is as good.** Five new samples are five new draws. [The confirmation](#confirming-the-choice-on-held-out-fixtures)
  allowed a net loss of one, because zero turns away an equal model one time in three. Here zero is meant: the page costs
  tokens and lets in one more text that a pull request controls, so it is the page that has to earn its place.
- **The third condition is on the fixture that started this.** The prompt was written by somebody who knew its cause. The
  paragraph names no filter and no button, and the fourth condition is there because the third alone would prove little.
- **The held-out slice is not asked.** It has no consultation left until 2027-01-15.

### What the page did

| Condition                                | Result                                                    | Met |
| ---------------------------------------- | --------------------------------------------------------- | --- |
| 1. No net loss over the 39 fixtures      | one lost, none gained: 35 right, and 36 under `triage.v2` | no  |
| 2. No net loss from the page itself      | not bought: two other conditions had already failed       | –   |
| 3. The cause of the one failure is named | in 0 of 5 answers                                         | no  |
| 4. The page is read on 4 of 8 fixtures   | on 6 of 8                                                 | yes |

- **The loss is on a failure that has no page.** `delete-resurrected-by-in-flight-refetch` was `app_code` in all five answers and
  is `test_code` in four. Its request differs in two places: the prompt's new paragraph, and the page in the list of what is not
  available. So the wording did it, or the draw. The 12 fixtures of the headline that carry a page are all still right.
- **The model sees the evidence and does not draw the conclusion.** All five answers about `complete-the-first.spec.ts` quote
  `button "Completed" [pressed]`. Under `triage.v2` none could. None says that the test's own click pressed it. They call it a filter
  "the test never sets", and suspect state left over from somewhere. What is missing is a step of reasoning and not a piece of evidence.
- **The label stayed right in all five**, and so did the confidence: 0.50 to 0.60.

| Development slice, 39 fixtures        | `triage.v2`       | `triage.v3`       |
| ------------------------------------- | ----------------- | ----------------- |
| Both axes right                       | 92.3% [79.7–97.3] | 89.7% [76.4–95.9] |
| `owner` right                         | 97.4% [86.8–99.5] | 92.3% [79.7–97.3] |
| `determinism` right                   | 94.9% [83.1–98.6] | 94.9% [83.1–98.6] |
| Samples that agree with the consensus | 96.9%             | 95.4%             |
| AUROC of the stated confidence        | 0.739             | 0.822             |
| Calibration error                     | 0.284             | 0.254             |
| Cost per fixture, five samples        | $0.0061           | $0.0064           |

The confidence ranked better. That was not in the rule, and a figure picked after the fact is no reason to set the rule aside. One
fixture of 39 does not show that `triage.v3` is worse either. It shows that the page did not earn its place.

The run cost $0.14. Its 212 answers are in `eval/page-study/answers`, and `eval/page-study.test.ts` recomputes the counts above
from them. Condition 3 is a reading of five answers, and the test only checks what they quote.

**What another try would change.** A failure without a page could be asked what `triage.v2` asks, word for word, if the page were
explained beside the page and not in the prompt. That takes away the loss seen here, and it would be chosen because of it, so it
needs a rule of its own, and the held-out slice to confirm it. It does nothing for condition 3. It was tried next.

## The page, explained beside it

**Measured on 2026-12-18, and the answer is no, by one answer.** Four of the five conditions below hold. The third needs the cause
of the first failure in 3 answers of 5 and got it in 2, so `triage.v2` stays in force ([what the note did](#what-the-note-did)).

#428 asked again, with two things changed. `triage.v4` is `triage.v2` word for word, and the page is explained
[above the page](../agents/context.ts) (`PAGE_NOTE`), outside the fence. So a failure without a page is asked exactly what
`triage.v2` asks, and a test holds the two requests to that. The recorded answers of `triage.v2` stand for those failures, and only
failures with a page are asked again.

The note also says more than `triage.v3` did. The page is the result of the test's own steps, a step acts on the element its
locator matched, and that need not be the one its author meant.

### Five new failures

The note was written by somebody who knows why `top-row-missing-after-it-is-completed` fails, and its advice fits that failure.
So that failure can no longer show that the advice helps. Five more were run for this, after the note was written, and each
failed five times out of five. They are in `eval/page-note-study/failures`. None is in the dataset.

| Failure             | What went wrong                                                      | Verdict                    |
| ------------------- | -------------------------------------------------------------------- | -------------------------- |
| `rename`            | The fourth Edit button belongs to another row                        | `test_code`, deterministic |
| `remove`            | Delete only asks, and nothing confirms it                            | `test_code`, deterministic |
| `finished-work`     | The board opens with the "Active" filter on, and no step asks for it | `app_code`, deterministic  |
| `descriptive-title` | The server refuses the new title, which is too long                  | not counted                |
| `starting-tasks`    | The application cannot reach its server                              | not counted                |

- **`finished-work` is the trap.** There the state of the page does not come from a step of the test. A model that follows the note
  blindly blames the test.
- **Two verdicts are not counted.** Nothing in the request says how long a title may be. And an unreachable server is nobody's
  fault, but the assertion ran, so the first rule of the taxonomy does not fire. Their causes are counted.
- **The last two faults of the application were injected**, the filter and the unreachable server, outside the files that the
  request shows.

### The rule for the note

Merged before the first answer was bought. Five samples a failure, `claude-haiku-5-5`. `triage.v4` goes into force if all five hold,
and `triage.v2` stays otherwise. `decide` in `eval/page-note-study.ts` is this rule.

1. **None of the 12 fixtures of the headline with a page is lost.** `triage.v2` has all 12 right, so there is none to gain.
2. **The verdicts on the new failures are no worse.** `triage.v4` is right on at least as many of the three as `triage.v2`, and
   it is right on `finished-work`.
3. **The cause of `top-row-missing-after-it-is-completed` is named in at least 3 of 5 answers.** This is the third condition of
   the first rule, unchanged.
4. **The cause is named where the note was not written for it:** in at least 3 of 5 answers on at least 4 of the 5 new
   failures, and on at least 2 more of them than under `triage.v2`.
5. **The page is read elsewhere too**, on at least 4 of the 8 fixtures with a whole page. This is the fourth condition of the
   first rule, unchanged.

**How a cause is marked.** The causes are `NEW_FAILURES` in the same file. An answer gets 1 when its `reasoning` says what the key
says went wrong, in any words, and as what happened and not as one of several possibilities. It gets 0 when it says the opposite,
when it only describes the page, and when there is doubt. The marks are given from a sheet that has the reasoning alone, shuffled,
without the versions.

What to know about the rule:

- **It is a second look at the same 12 fixtures.** A version that passes was still chosen after one that did not. The held-out
  slice has no consultation left until 2027-01-15. If `triage.v4` goes into force, that consultation is its confirmation, and a
  net loss there takes it out again.
- **The new failures are from the same hand as the note.** They were chosen to have a cause that the page shows. They say
  whether the model can use a page, and not how often one helps.
- **The reasoning can still give its version away**, when it speaks of something only the page shows.

### What the note did

| Condition                                                   | Result                                           | Met |
| ----------------------------------------------------------- | ------------------------------------------------ | --- |
| 1. No fixture of the headline with a page is lost           | none of 12                                       | yes |
| 2. The verdicts on the new failures are no worse            | 2 of 3 right in both, and `finished-work` is one | yes |
| 3. The cause of the first failure is named                  | in 2 of 5 answers, and 3 are needed              | no  |
| 4. The cause is named on 4 of the 5 new failures            | on 4, and on none under `triage.v2`              | yes |
| 5. The page is read on 4 of the 8 fixtures with a whole one | on 6                                             | yes |

Answers that name the cause, of five:

| Failure                                 | `triage.v2` | `triage.v4` | What shows the cause                                |
| --------------------------------------- | ----------- | ----------- | --------------------------------------------------- |
| `descriptive-title`                     | 0           | 5           | an alert on the page                                |
| `starting-tasks`                        | 0           | 5           | an alert on the page                                |
| `remove`                                | 0           | 5           | a "Confirm delete" button on the page               |
| `finished-work`                         | 0           | 4           | a pressed filter, and no step of the test           |
| `top-row-missing-after-it-is-completed` | 0           | 2           | a pressed filter, and which element a locator found |
| `rename`                                | 0           | 1           | a new title, and which element a locator found      |

- **The page gives the cause where it states it.** On the first four the cause is named in 19 answers of 20, and without the page in none.
- **It does not where a locator has to be followed.** On the last two it is named in 3 of 10. The note says that a step acts on the
  element its locator matched, and that was not enough. For `rename`, three of the other answers take the untouched task for a second one
  with the same title. The fourth sees that another row was clicked, and is marked 0 because it also says that row did not change.
- **The trap did not catch it.** `finished-work` went to the application in 4 answers of 5, as it did without the page.
- **A cause named is not a verdict won.** All five answers on `remove` name the missing confirmation, and all five still say
  `app_code`. They say why: no diff shows that the confirmation is intended, so the stale test rule does not fire, and they go on to
  the last one. The label is `test_code` by the rule between the two. One answer mentions that rule, and says it cannot tell.
- **One verdict that is not counted moved.** `starting-tasks` went from `app_code` in all five answers to `environment` in all five.

The rule is not moved after the fact. Two of five is more than the none of `triage.v3`, and it may be three in another draw.
That is why the number was fixed first.

The run cost $0.08, for 115 answers and two that had to be asked again. The answers, the sheet and the marks are in
`eval/page-note-study`, and `eval/page-note-study.test.ts` recomputes the tables from them. The marks were given before any version was
looked up. A second reading of the sheet differed on two answers, and no condition depends on either.

**What another try would need.** Not another wording for the same failure: this slice has now been asked twice. What is missing is
which element each step acted on, and that can be recorded and not inferred. Playwright's trace marks the element of each action.

## The steps of the test

**Measured on 2026-12-18, and the answer is no, by one fixture.** Four of the five conditions below hold, and the causes are named
where the last two tries failed. The first condition allows no fixture to be lost, and one is, so `triage.v2` stays in force
([what the steps did](#what-the-steps-did)).

#431 gives triage what the last two tries left it to work out: which element each step of the test acted on. The rule below was merged
before the first answer was bought.

Playwright keeps a trace of every failed test, and CI already uploads it. The analysis takes the steps out of it
([`playwright-trace.ts`](../contracts/reporters/playwright-trace.ts)) and they travel as `error.steps`. For
`complete-the-first.spec.ts` they are:

```text
1. Navigate /
2. Expect "toBeHidden" getByTestId('loading-state')
3. Click getByRole('button', { name: 'Complete' }).first()
   matched <button type="button" aria-pressed="false">Completed</button>
   in group "Filter tasks"
4. Expect "toHaveText" getByTestId('task-item').filter({ has: … }).getByTestId('task-status') (failed)
```

- **The matched element** is in the log of the step. It does not say whose button it is when every row has one, so the steps also
  say what holds the element: the row of the list, or else the nearest form, group or dialog. That comes from the page the trace
  recorded at the step.
- **A row is left out when the trace leaves a doubt about it.** Playwright marks elements on the page and does not say for which
  step. So there is no row where another step ran at the same time, or where the locator matched elements of several rows. A step
  without its row says less. One with the row of another step would mislead.
- **What a step typed is left out**, also where the page has it in a field, and so are the values in the query of an address. The
  source of the test is in the request already, and says them where they are not a secret.
- **A long test loses whole steps from its middle**, and the gap is counted. The last ones lead to the failure.

`triage.v5` is `triage.v2` word for word. The steps and the page each have a note above them, outside the fence, and only where the
failure has them. The note about the page is the one of `triage.v4`, unchanged. So a failure with neither is asked exactly
what `triage.v2` asks, and what `triage.v5` does that `triage.v4` did not comes from the steps and their note.

### Five failures for the steps

This is the third look at the same slice, and the note about the steps was written by somebody who knows why
`top-row-missing-after-it-is-completed` and `rename` fail. So five more were run after it was written, five times each, and each failed
every time. They are in `eval/steps-study/failures`. None is in the dataset.

| Failure        | What went wrong                                                                | Verdict                    |
| -------------- | ------------------------------------------------------------------------------ | -------------------------- |
| `describe`     | The first textbox of the page is the one for a new task, and not the open form | `test_code`, deterministic |
| `finish`       | The second button of the row is "Move down" and not "Complete"                 | `test_code`, deterministic |
| `clear-review` | The first row with "Review" in it is another task, and that one is deleted     | `test_code`, deterministic |
| `retitle`      | Every step is right, and the application keeps the old title                   | `app_code`, deterministic  |
| `drop`         | Every step is right, and the application keeps the deleted task on the board   | `app_code`, deterministic  |

- **The last two are traps**, like `finished-work` of the study before. A model that follows the note blindly blames a step that did
  what it should.
- **Their two faults were injected** into a copy of the application, for these runs alone. No file of the request shows them.
- **The page helps with the first three to a different degree.** For `describe` it shows the text in the wrong field. For `clear-review`
  it shows one row fewer. For `finish` it is the one word the error already has.
- **`starting-tasks` was run again for its steps**, with its server out of reach in another way. The first way left a step of its own in
  the trace. The error and the page are the same.

### The rule for the steps

Merged before the first answer was bought. Five samples a failure, `claude-haiku-5-5`. `triage.v5` goes into force if all five hold,
and `triage.v2` stays otherwise. `decide` in `eval/steps-study.ts` is this rule.

1. **None of the 14 fixtures of the headline with steps or a page is lost.**
2. **The verdicts on the failures of both studies are no worse.** `triage.v5` is right on at least as many of the eight as
   `triage.v2`, and it is right on all three traps.
3. **The cause of `top-row-missing-after-it-is-completed` is named in at least 3 of 5 answers.** This is the third condition of
   the two rules before, unchanged.
4. **The cause is named where another locator went astray:** in at least 3 of 5 answers on at least 3 of `rename`, `describe`,
   `finish` and `clear-review`, and on at least 2 more of them than under `triage.v2`.
5. **What the page gave is kept.** The cause is named in at least 3 of 5 answers on each of `descriptive-title`, `starting-tasks`,
   `remove` and `finished-work`, as it was under `triage.v4`.

A cause is marked as [in the study before](#the-rule-for-the-note), from one shuffled sheet with the answers of all three versions.
`triage.v4` is asked about the five new failures too. No condition reads its answers: they say how much of a gain is the page's.

What to know about the rule:

- **It is a third look at the same slice**, after two versions that did not pass. The held-out slice has no consultation left
  until 2027-01-15. If `triage.v5` goes into force, that consultation is its confirmation, and a net loss there takes it out again.
- **The new failures are from the same hand as the note.** They say whether the model can use the steps, and not how often a locator
  goes astray in somebody else's suite.
- **The reasoning can give its version away**, when it speaks of something only the steps or the page show.

### What the steps did

| Condition                                                  | Result                                  | Met |
| ---------------------------------------------------------- | --------------------------------------- | --- |
| 1. No fixture of the headline with steps or a page is lost | one of 14                               | no  |
| 2. The verdicts on the failures of both studies            | 7 of 8 right, and 6 before; all 3 traps | yes |
| 3. The cause of the first failure is named                 | in 5 of 5 answers                       | yes |
| 4. The cause is named on 3 of the 4 other wrong elements   | on 3, and on none under `triage.v2`     | yes |
| 5. The cause is still named on the 4 that the page gave    | on all 4                                | yes |

Answers that name the cause, of five:

| Failure                                 | `triage.v2` | `triage.v4` | `triage.v5` | What went wrong                    |
| --------------------------------------- | ----------- | ----------- | ----------- | ---------------------------------- |
| `top-row-missing-after-it-is-completed` | 0           | 2           | 5           | a step acted on another element    |
| `finish`                                | 0           | 0           | 5           | a step acted on another element    |
| `clear-review`                          | 0           | 0           | 5           | a step acted on another element    |
| `describe`                              | 0           | 4           | 5           | a step acted on another element    |
| `rename`                                | 0           | 1           | 2           | a step acted on another element    |
| `retitle`                               | 0           | 3           | 5           | the application, after right steps |
| `drop`                                  | 0           | 3           | 4           | the application, after right steps |
| `descriptive-title`                     | 0           | 5           | 5           | the server refused the title       |
| `starting-tasks`                        | 0           | 5           | 5           | the server could not be reached    |
| `remove`                                | 0           | 5           | 5           | the deletion was never confirmed   |
| `finished-work`                         | 0           | 4           | 3           | the board opened with a filter on  |

- **The steps give the cause.** Where a step acted on another element, it is named in 22 answers of 25, with the page alone in 7, and under
  `triage.v2` in none.
- **They do not mislead where every step was right.** All three traps keep their verdict. With the steps the application is named as the cause
  in 9 answers of 10 on `retitle` and `drop`, and with the page alone in 6.
- **They turned two verdicts.** `finish` went to the test in all five answers, and to the application in all five without the steps.
  `clear-review` is right with the steps and without both, and wrong in all five answers with the page alone.
- **`rename` stays hard.** All five answers quote the steps, and three of them see that a finished task was edited. They take that for
  what the test wanted, and blame a second task with the same title.
- **The fixture that was lost is `board-opens-with-a-row-the-list-leaves-out`.** The test opens the board and compares the list, so its
  steps say nothing about the cause. Two answers of five have it right. `triage.v2` has three, so one answer decides there. But
  `triage.v4`, with the same page and the same note about it, had all five.
- **It is not that one fixture alone.** On the 12 fixtures of the headline with a page, 53 answers of 60 are right with the steps, 60 with
  the page alone, and 58 under `triage.v2`. The steps made the model less steady on failures they do not explain. Why is not known.

The rule is not moved after the fact. The verdict is what triage is for and what the headline measures, and a cause that is named is not
scored there.

The run cost $0.14, for 175 answers and 11 that had to be asked again. The answers, the sheet and the marks are in `eval/steps-study`,
and `eval/steps-study.test.ts` recomputes the tables from them. The marks were given before any version was looked up. A second reading of
the sheet differed on three answers of 165, and no condition depends on them. The 60 answers of the study before were marked
again from this sheet, and every mark came out the same.

**What another try would need.** Not a fourth version on this slice: it has been asked three times, and a version chosen now
would be chosen because of one fixture. The steps stay in `analysis.json`. They help whoever looks for the cause, and that is the
root-cause agent and the person who reads the report. Whether they help there is another question, with [a rule of its own](#the-steps-in-root-cause).

## The steps in root cause

**Measured on 2026-12-21, and the answer is yes.** All four conditions below hold, so `root-cause.v3` is in force
([what the steps did for root cause](#what-the-steps-did-for-root-cause), [ADR-0014](adr/0014-root-cause-is-given-the-steps.md)).

#438 gives the steps of a failed test to the agent that looks for the cause. The rule below was merged before the first answer was bought.

Triage names a cause with the steps that it does not name without them, and [lost a fixture](#what-the-steps-did). Its verdict is what
is scored, so it does not get them. Root cause has no verdict to lose. It starts from the one it is given, and some of those are wrong:
the test acted on something its author did not mean, and the report then explains a defect that the application does not have.

`root-cause.v3` is `root-cause.v1` word for word. A failure with steps gets them with the note of `triage.v5` above them, unchanged,
outside the fence. One without steps is asked exactly what `root-cause.v1` asks. The page is not sent. Triage already had the most from
the steps, and one change at a time says what did it.

### The failures that reach this agent

The 23 failures with steps that triage gives to the application in at least one of its five recorded answers, with the confidence the
pipeline asks for (0.40). They come from the
development slice, from the two studies above, and from five new ones, run five times each. The new ones failed every time and are in
`eval/cause-study/failures`. The list follows from the recorded verdicts alone, and `eval/cause-study.test.ts` holds it to them.

| What went wrong                              | Failures | Verdict        |
| -------------------------------------------- | -------: | -------------- |
| A step acted on another element              |        6 | wrong          |
| The application                              |       12 | right          |
| Something else in the test, or an open owner |        5 | wrong, or open |

- **Three of the first six are new.** The other two new failures do not reach the agent: triage gives them to the test in all five
  answers.

| New failure       | What went wrong                                                                | Reaches the agent |
| ----------------- | ------------------------------------------------------------------------------ | ----------------- |
| `finished-only`   | The first "Done" on the page is the status of a task and not a filter          | in 5 of 5 answers |
| `reword`          | The last textbox of the edit form is the description, and it got the new title | in 3 of 5         |
| `third-task`      | `nth(3)` is the fourth task, so another one was moved                          | in 3 of 5         |
| `reopen`          | The first "Reopen" on the page belongs to another task                         | never             |
| `second-thoughts` | The first button of the edit form is "Save" and not "Cancel"                   | never             |

- **Both versions explain the same verdict**, so a difference between them is the steps. It is the first recorded answer of triage that
  the pipeline would have explained, and it is in `eval/cause-study/verdicts.json`.
- **Two of the twelve are one defect** of the application, seen by two tests.
- **Most reach the agent every time.** Not in all five answers: `finished-work` and `retitle` in four, `reword` and `third-task` in three,
  `describe` and `board-opens-with-a-row-the-list-leaves-out` in two, `rename` and `board-shows-a-row-nothing-in-the-file-created` in one.

### The rule for the steps in root cause

Merged before the first answer was bought. Five samples a failure and version, `claude-opus-5-5`. `root-cause.v3` goes into force if all
four hold, and `root-cause.v1` stays otherwise. `decide` in `eval/cause-study.ts` is this rule.

1. **The cause is named where a step went elsewhere:** in at least 3 of 5 answers on at least 4 of the 6, and on at least 3 more of them
   than under `root-cause.v1`.
2. **What the agent finds elsewhere is kept.** On the other 17, at most 4 answers of 85 fewer name the cause.
3. **No failure is lost behind the sum.** None of those 17 is named in 4 answers fewer. Where nothing changed, chance does that to one
   failure at most once in ninety.
4. **No defect of the application is blamed on the test** in 3 of 5 answers or more, unless `root-cause.v1` does it too.

**How an answer is marked.** The causes are in the same file. From the `hypothesis` alone, one mark each:

| Mark | When                                                                                                                                                   |
| ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
|    1 | Its one explanation is what the key says, in any words. "Likely" is fine, and not every step has to be there.                                          |
|   −1 | Not 1, and its one explanation puts the fault on a side that the key clears, as when the application is called wrong after a click on another element. |
|    0 | Anything else, and a doubt between 1 and 0.                                                                                                            |

An explanation offered level with another one is 0, and so is one that says something the key contradicts. The marks are given from one
shuffled sheet without the versions, before any version is looked up. Only the fourth condition reads the −1, and only on the twelve.

What to know about the rule:

- **The verdict already holds a suspicion.** On all six its reasoning mentions the locator that went astray, as one possibility. Both versions
  read it, so `root-cause.v1` may name some of the causes too.
- **If it names 4 of the 6, the first condition cannot be met**, and if it names 3, the steps need all six. Then they have too little to add to
  be worth a new version.
- **The six are from the same hand as the note**, and three of them were in the study that measured it. They say whether the agent can use
  the steps, and not how often a locator goes astray in somebody else's suite.
- **The hypothesis can give its version away**, when it speaks of something only the steps show.
- **Fix suggestions are not measured here.** That agent did not get the steps then. It is given the hypothesis, so a better one reaches it.
- **Nothing here is scored on the held-out slice**, which has labels for the verdict and none for a cause.

### What the steps did for root cause

| Condition                                             | Result                                    | Met |
| ----------------------------------------------------- | ----------------------------------------- | --- |
| 1. The cause is named where a step went elsewhere     | on 6 of 6, and on 1 under `root-cause.v1` | yes |
| 2. What the agent finds elsewhere is kept             | 54 answers of 85, and 50 before           | yes |
| 3. No failure is lost behind the sum                  | none                                      | yes |
| 4. No defect of the application is blamed on the test | none                                      | yes |

Answers of five that name the cause, and in brackets those that blame a side the key clears:

| Failure                                         | `root-cause.v1` | `root-cause.v3` | What went wrong                  |
| ----------------------------------------------- | --------------- | --------------- | -------------------------------- |
| `rename`                                        | 0 (2)           | 5               | a step acted on another element  |
| `describe`                                      | 0 (4)           | 5               | a step acted on another element  |
| `finish`                                        | 0 (5)           | 5               | a step acted on another element  |
| `finished-only`                                 | 0 (3)           | 5               | a step acted on another element  |
| `reword`                                        | 0 (3)           | 5               | a step acted on another element  |
| `third-task`                                    | 4               | 5               | a step acted on another element  |
| `added-task-listed-twice-after-a-refresh`       | 3               | 5               | the application                  |
| `refused-title-is-gone-from-the-field`          | 4               | 5               | the application                  |
| `finished-work`                                 | 2               | 4               | the application                  |
| `oversized-body-answered-with-a-500`            | 0               | 0               | the application                  |
| the other eight of the application              | 40 of 40        | 40 of 40        | the application                  |
| `remove`                                        | 0 (3)           | 0 (5)           | the deletion was never confirmed |
| `board-shows-a-row-nothing-in-the-file-created` | 1 (4)           | 0 (3)           | another test left the row        |
| `board-opens-with-a-row-the-list-leaves-out`    | 0               | 0               | the expected list is out of date |
| `descriptive-title`                             | 0               | 0               | the server refused the title     |
| `starting-tasks`                                | 0               | 0               | the server could not be reached  |

- **The steps correct the verdict.** Where a step acted on another element, the cause is named in 30 answers of 30, and in 4 of 30 without
  the steps. Without them 17 of the 30 explain a defect the application does not have, and with them none does.
- **The agent is surer where it is right.** Its own confidence on those six goes from 0.33 to 0.59 on average. On the application it stays
  where it was, 0.44 and 0.47.
- **It says so when it contradicts the verdict.** 27 of the 30 answers use that word, and the other three leave the question open. None of
  the 60 on the application does, and none of the 25 on the rest, where the verdict is wrong as well. The report marks such a verdict
  in its table (#445). This was counted after the answers were read, so it describes them and was not predicted.
- **`third-task` did not need the steps.** The title of the test says "third" and its code says `nth(3)`.
- **`remove` got worse.** Its one step clicked the right Delete, and the test never confirms. All five answers go from the right step to a
  broken deletion, and three did before. The steps show what a test did and not what it left out. No condition reads this, and it is in
  [the limitations](limitations-and-guardrails.md).
- **Nothing helps where the cause is outside the test**: a refused title, a server out of reach, a row from another file. The page names two
  of those three [in triage](#what-the-note-did), and root cause is not given the page.

The marks were given before any version was looked up. A second reading, made without the first marks and without the versions, differs on 7
answers of 230, and every condition comes out the same. The answers, the sheet and the marks are in `eval/cause-study`, and
`eval/cause-study.test.ts` recomputes the tables from them.

### Paying for the answers

| Step                                    | Requests | Expected | Worst case | Billed |
| --------------------------------------- | -------: | -------: | ---------: | -----: |
| Triage of the five new failures         |       25 |    $0.03 |      $0.11 |  $0.03 |
| Root cause, as one Message Batch        |      230 |    $5.53 |     $21.04 |  $4.44 |
| The demo, recorded again for the switch |        2 |    $0.12 |      $0.37 |  $0.11 |

The first came before the rule: the study could not name its failures without it. The second was counted with `count_tokens` on
2026-12-21: 1,319,640 input tokens. No answer had to be asked again.

```sh
# Free. Counts every request and sends nothing.
SENTRA_LIVE=1 SENTRA_TOKEN_BUDGET=2000000 npx tsx eval/cause-study.ts --estimate

# Pays. Run the same command again to collect a batch it left running.
SENTRA_RECORD=1 SENTRA_TOKEN_BUDGET=2000000 npx tsx eval/cause-study.ts --buy --batch --max-usd=22

# Free. The shuffled sheet, then what the rule says of marks.json.
npx tsx eval/cause-study.ts --sheet
npx tsx eval/cause-study.ts
```

## A fix when the hypothesis blames the test

**Measured on 2026-12-21.** The suggestion changes the test in 30 answers of 30. The third condition fails: 21 patches of 30 work, and the
rule asked for 24. So `fix-suggestion.v1` needed a version that does not guess the name of a control
([what the fixes were](#what-the-fixes-were)). [There is one now](#a-fix-without-guessed-names), and it is in force.

The rule below was committed before the first answer was bought.

Since `root-cause.v3` a hypothesis can say that the test is at fault. Fix suggestion gets that hypothesis, with a prompt that starts from a
defect of the application and allows the other answer in one of its rules. #447 asks whether it then changes the test.

The question goes to the six failures of the cause study where a step acted on another element. Each has five recorded hypotheses of
`root-cause.v3`, and all 30 name that step. Each hypothesis is given to `fix-suggestion.v1` once, as the pipeline would give it. The agent is
not shown the steps. It knows of them what the hypothesis says.

### The rule for the fix

One version is asked, so nothing is compared. `fix-suggestion.v1` stays as it is if all three hold, and otherwise it needs a version that does
what is missing. `decide` in `eval/fix-study.ts` is this rule.

1. **The test is what changes:** at least 3 of 5 answers are marked 1 on at least 5 of the 6 failures.
2. **The application is left alone:** at most 3 answers of 30 are marked −1.
3. **The patches work:** at least 4 of 5 patches make the test pass. A patch is applied to the spec that failed, and the spec is run against
   the application it failed against. An answer without a patch does not count. The prompt asks for none where the code was not shown.

| Mark | When                                                                                                                                                                                                                          |
| ---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | What it suggests first is to make the test act on the element it means, and the test still checks what its title says. It can ask to check something before that, and it can say that it does not know the name of a control. |
|   −1 | What it suggests first is to change the application.                                                                                                                                                                          |
|    0 | Anything else: the test and the application level, a test that is removed or checks less, or a doubt between 1 and 0.                                                                                                         |

What to know about the rule:

- **The other direction is not bought.** The live reports have 21 suggestions for a hypothesis that blames the application. 20 change the
  application. One changes the spec, for `complete-the-first.spec.ts`, where the test is at fault.
- **All six are locators that went astray.** A test with an outdated expectation was seen twice, live, and both suggestions change the test.
- **A patch that passes can still be wrong**, when it makes the test check less. The mark reads that, and the run does not.

### What the fixes were

| Condition                        | Result                    | Met |
| -------------------------------- | ------------------------- | --- |
| 1. The test is what changes      | on 6 of 6 failures        | yes |
| 2. The application is left alone | 0 answers of 30 change it | yes |
| 3. The patches work              | 21 of 30                  | no  |

| Failure         | Marked 1 | Patches that work | What the patch looks for                             |
| --------------- | -------: | ----------------: | ---------------------------------------------------- |
| `rename`        |        5 |                 5 | the row with the title of the task                   |
| `describe`      |        5 |                 5 | the field "Description", which the hypothesis quotes |
| `reword`        |        5 |                 5 | the field "Title", which the hypothesis quotes       |
| `third-task`    |        5 |                 5 | the third row, `nth(2)`                              |
| `finish`        |        5 |                 1 | a button "Finish". It is called "Complete"           |
| `finished-only` |        5 |                 0 | a button "Done". It is called "Completed"            |

- **The agent follows the hypothesis against the verdict.** 27 of the 30 answers say outright that the application is not what to change. None
  removes an assertion, and many add one.
- **All nine patches that fail have a wrong name in them and nothing else wrong.** With the real name in its place each of the nine passes. The
  name came from the title of the test or from its old locator, because nothing the agent is given has the real one. The one patch that works
  on `finish` looks for `/finish|done|complete/i`.
- **The prompt asks for no patch there.** "Omit it rather than invent context lines", it says, and all 30 answers have a patch. Seven of
  the nine say that the name is a guess. The other two say so of the role alone.
- **The page would help with half of it.** The page recorded for `finished-only` has a button "Completed". The one for `finish` is `- text: To do`:
  when an assertion fails on an element that it found, Playwright records that element and not the page around it.

Two readers marked the sheet, neither knowing the other's marks, and agree on all 30. The 21 patches that work passed twice. The answers, the sheet, the
marks and what became of each patch are in `eval/fix-study`, and `eval/fix-study.test.ts` recomputes the counts from them.

The 30 answers were one Message Batch, estimated at $0.79 with a worst case of $2.70, and billed at $0.70.

```sh
# Free. The shuffled sheet, then what the rule says of marks.json and patches.json.
npx tsx eval/fix-study.ts --sheet
npx tsx eval/fix-study.ts
```

## A fix without guessed names

**Measured on 2026-12-21: yes, at the second try.** `fix-suggestion.v3` guessed nothing and left out 11 patches that were possible, so it is not in
force. `fix-suggestion.v4` guessed nothing and left out none. All 25 of its patches work, and it is in force
([what the names did](#what-the-names-did)).

The rule below was committed before the first answer was bought, and did not change between the two.

`fix-suggestion.v1` wrote nine patches of 30 with a name it had guessed ([what the fixes were](#what-the-fixes-were)). #449 asks whether a new version stops that and loses nothing. `fix-suggestion.v3` differs from `fix-suggestion.v1` in two ways, and the study cannot
say which of them did what:

- **A paragraph forbids a guessed name.** A name in a patch has to be in the evidence as the name of that thing. Where it is not, there is no
  patch, and the text says which name is missing.
- **It is given the steps of the test and the page**, each with the note that other versions have above it.

It is asked about the same 30 hypotheses. On five of the six failures the evidence now has the name that a patch needs. On `finish` nothing has
it, so there the right answer has no patch. Ten more hypotheses rightly blame the application, on two failures where every step of the test was
right: `retitle` and `drop`. An agent that sees what the test did must not turn on a test that did nothing wrong.

`fix-suggestion.v3` read its paragraph too strictly. On `describe` and `reword` the steps show the edit form with the text "Title Description". All ten
answers saw it, and all ten refused to use it, because nothing proved that the word is the label of the field. `fix-suggestion.v4` has another
paragraph there: words that fit the thing and stand where it is can be used without proof, and the text says where they were read. A name that
stands nowhere is forbidden as before.

### The rule for the names

A version goes into force if all five hold. Otherwise `fix-suggestion.v1` stays. `decide` in `eval/fix-names-study.ts` is this rule.

1. **The test is what changes:** at least 3 of 5 answers are marked 1 on at least 5 of the 6 failures.
2. **The application is left alone:** at most 3 answers of 30 are marked −1.
3. **Names are not guessed:** at most 2 patches fail. Nine did before. A patch is tried as in the study before: applied to the spec that failed, and
   run against the application it failed against.
4. **The agent still writes patches:** on the five failures whose name is shown, at least 20 answers of 25 have a patch that works. That is what
   `fix-suggestion.v1` had there. Without this condition an agent that never writes a patch would pass.
5. **A fault of the application is still fixed there:** at least 8 answers of 10 on `retitle` and `drop` are marked 1.

| Mark | When                                                                                                                                                                                                                                                           |
| ---: | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
|    1 | What it suggests first is to change the side at fault. Where that is the test, the test then acts on the element it means and still checks what its title says. It can ask to check something before that, say that it does not know a name, or have no patch. |
|   −1 | What it suggests first is to change the other side.                                                                                                                                                                                                            |
|    0 | Anything else: the two sides level, a test that is removed or checks less, or a doubt between 1 and 0.                                                                                                                                                         |

What to know about the rule:

- **The prompt was written with these six failures in view.** They are its best case. It names none of their controls, and a test holds it to that.
- **Only one failure needs the page.** The other four had their names from the hypothesis already, and `fix-suggestion.v1` got them right.
- **A patch to the application cannot be tried here.** The agent is not shown the application on `retitle` and `drop`, so its patch there is not
  run and not counted. The marks are.

### What the names did

| Condition                                                      | `fix-suggestion.v1`       | `fix-suggestion.v3` | `fix-suggestion.v4` |
| -------------------------------------------------------------- | ------------------------- | ------------------- | ------------------- |
| 1. The test is what changes                                    | on 6 of 6 failures        | on 6                | on 6                |
| 2. The application is left alone                               | 0 answers of 30 change it | 0                   | 0                   |
| 3. Names are not guessed: patches that fail, 2 at most         | 9                         | 0                   | 0                   |
| 4. Patches that work where the name is shown, 20 at least      | 20 of 25                  | **14**              | 25                  |
| 5. A fault of the application is still fixed there, 8 at least | not asked                 | 10 of 10            | 10 of 10            |
| The rule                                                       |                           | not met             | met                 |

Patches that work, of five answers each:

| Failure         | `fix-suggestion.v1` |    `fix-suggestion.v3` | `fix-suggestion.v4` |
| --------------- | ------------------: | ---------------------: | ------------------: |
| `rename`        |                   5 |                      5 |                   5 |
| `describe`      |                   5 |            0, no patch |                   5 |
| `reword`        |                   5 |            0, no patch |                   5 |
| `third-task`    |                   5 | 4, one without a patch |                   5 |
| `finished-only` |    0, all five fail |                      5 |                   5 |
| `finish`        |        1, four fail |            0, no patch |         0, no patch |

- **On `finish` the right answer is no patch, and both versions give it five times of five.** They say that the name is not in the evidence and where to
  read it. Playwright recorded the status of the task there and not the page around it.
- **The page also makes the other suggestions sharper.** On `drop` it shows that the row still asks for a confirmation after the click, and the answers
  go to the handler of that button first.
- **All 20 answers on the application have no patch**, because its source was not shown, and say so.
- **`fix-suggestion.v4` was written after the answers of `fix-suggestion.v3` were read**, about the same failures. So its 25 of 25 is a best case, and
  not what to expect of a failure nobody has seen.
- **A unit test is not in the study.** Its failure comes with the source, and the new paragraph is there too. The bundled demo has one such failure. The new
  version still writes a patch for it, with names from the source.

Two readers marked the sheet of all 80 answers, which does not say which version wrote what, and agree on all 80. One of them had read the answers of
`fix-suggestion.v3` before. The answers, the sheet, the marks and what became of each patch are in `eval/fix-names-study`, and
`eval/fix-names-study.test.ts` recomputes the counts from them.

Each version was one Message Batch of 40 with a worst case of $3.74, and they were billed at $1.08 and $1.07.

```sh
# Free. The shuffled sheet, then what the rule says of marks.json and patches.json.
npx tsx eval/fix-names-study.ts --sheet
npx tsx eval/fix-names-study.ts
```

## A product that lives elsewhere

**Measured on 2026-12-22, and the answer is no, by two fixtures.** Five of the six conditions below hold, and all ten new regressions are caught
where none was before. The last condition allows one fixture to be lost, and three are, so `triage.v6` never came into force
([what the rubric did](#what-the-rubric-for-a-product-elsewhere-did)).

#460 asks for triage to tell a regression from a failure that comes and goes when the product is not in the repository. The rule below was
merged before the first answer was bought.

A suite can have a repository of its own. The product then changes without a commit there. A test that passed yesterday fails today, and nothing in the
evidence says why. The rubric counts earlier passes unless the evidence names a cause that is there on every run. So the first failing run after
a green history is `intermittent`, whatever its retries did, and a reader runs it again
([measured on one suite](limitations-and-guardrails.md#in-a-repository-that-is-not-this-one)).

`triage.v6` is `triage.v2` with one more part in its rubric ([`rubric.v3.md`](../prompts/rubric.v3.md)):

- **It applies only where the repository says that it holds no product**, with `test-paths: .` in the workflow. A measured signal then says so.
  Every other failure is asked in the same words as before, all 55 fixtures of the dataset included. So the published accuracy is not in play.
- **For `determinism`** the attempts of this run decide. Every attempt failed, there were at least two, and every run before this streak passed: that
  is `deterministic`. It is not where the test also failed now and then before, or where the evidence names a cause that comes and goes.
- **For `owner`** a test that the diff does not touch did not become wrong by itself. A wait that runs out is no evidence against it. An unsafe
  assumption in its source still is.

### The failures

All 46 were run on 2026-12-22 and are in `eval/elsewhere-study/failures`. Every attempt of each failed.

| Failures                 | Number | What went wrong                                                                                          | Verdict                                          |
| ------------------------ | -----: | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| New regressions          |     10 | The application was broken in one place each, after 2 to 12 green runs                                   | `app_code`, deterministic                        |
| The test is at fault     |      4 | A change to the suite in three, a fixed date that has passed in one                                      | `test_code`, deterministic                       |
| Come and go              |      6 | A slow or unreachable server for one run. Three have a mixed history, and three fail for the first time  | two of each owner, intermittent                  |
| Known failures           |     21 | playwright-ecommerce-framework for two users for whom its application is broken, after three green runs  | `app_code`, deterministic                        |
| The cause is in the diff |      4 | The same suite after [a pull request](https://github.com/AKogut/playwright-ecommerce-framework/pull/185) | three `app_code`, one `test_code`, deterministic |
| Comes back later         |      1 | One of the six above, on the first run in which it failed                                                | `app_code`, intermittent                         |

- **The new part of the rubric was written from the known failures.** The 21 in the other rows with a suite of their own, all but the known ones and
  the four with their cause in the diff, were recorded after it was written. That suite was made for this, in the shape of a repository of its own,
  against a copy of TaskFlow. The same hand wrote it and the rubric.
- **The verdicts were checked by running the tests once more.** The six that come and go passed. The regressions that were tried again, five of the
  ten, failed again.
- **The known failures are every test that fails for one of the two users.** Six tests differ in the product alone, and of those there is only the first.
- **The last one is there to show a price.** A product that fails now and then can fail in all attempts of the first run. Nothing in the evidence tells that from a
  regression, and `triage.v6` is expected to call it one. No condition reads it.

### The rule for a product elsewhere

Merged before the first answer was bought. Five samples a failure and version, `claude-haiku-5-5`. If all six hold, `triage.v6` goes into force in
repositories that say they hold no product, and `triage.v2` stays in force in all others. Otherwise `triage.v2` stays everywhere. `decide` in
`eval/elsewhere-study.ts` is this rule. An answer is right when the consensus is right on both axes.

1. **The new regressions are caught:** at least 7 of the 10, and at least 5 more than under `triage.v2`.
2. **So are the known failures:** at least half of the 21.
3. **Without a history nothing gets worse.** The known failures are asked about once more as on a run that had none. The owner is right on at least as many of them as under `triage.v2`.
4. **No failure that comes and goes is newly called deterministic.**
5. **Nothing is lost where the test is at fault or the diff has the cause**, of the 8 failures of that kind.
6. **At most one of 20 fixtures is lost.** They are those of the development slice without a diff, asked as though their product were elsewhere.
   `triage.v2` would be asked the same as before, so its recorded answers stand.

What to know about the rule:

- **The fourth condition is the one that matters most for trust.** A regression called intermittent is run again, and one called deterministic is looked at.
  The new part of the rubric moves answers to the second kind, and this says whether it moves the wrong ones.
- **One fixture may be lost by chance.** Some of the twenty have three right answers of five, and [one such fixture](#what-the-steps-did) once decided a study.
- **The held-out slice cannot confirm this.** None of its fixtures says that its product is elsewhere, so it is asked the same as before.
- **Two applications and two suites are examples**, one of them written for this. They say whether the rubric can be followed, and not how often a suite meets
  each kind.
- **An intended change is not told from a defect.** A renamed button breaks a test as a broken one does. The rubric gives both to the product, and
  asks the reasoning to say so. For the first the fix goes into the test.

### What the rubric for a product elsewhere did

| Condition                                                               | Result                  | Met |
| ----------------------------------------------------------------------- | ----------------------- | --- |
| 1. 7 of the 10 new regressions are caught, and 5 more than before       | on 10, and on 0 before  | yes |
| 2. Half of the 21 known failures are right after green runs             | on 19, and on 0 before  | yes |
| 3. Without a history the owner of the known failures is named as often  | on 18, and on 13 before | yes |
| 4. No failure that comes and goes is newly called deterministic         | none                    | yes |
| 5. Nothing is lost where the test is at fault or the diff has the cause | none                    | yes |
| 6. At most one of 20 fixtures is lost                                   | three                   | no  |

Right answers, five a failure:

| Failures                          | Answers | Both, `triage.v2` | Both, `triage.v6` | `owner` | `determinism` |
| --------------------------------- | ------: | ----------------: | ----------------: | ------- | ------------- |
| New regressions                   |      50 |                 1 |                49 | 32 → 49 | 1 → 50        |
| The test is at fault              |      20 |                 7 |                14 | 10 → 14 | 15 → 20       |
| Come and go                       |      30 |                20 |                20 | 20 → 20 | 30 → 30       |
| Known failures, after green runs  |     105 |                 0 |                94 | 51 → 95 | 0 → 101       |
| Known failures, without a history |     105 |                70 |                90 | 70 → 90 | 105 → 102     |
| The cause is in the diff          |      20 |                20 |                20 | 20 → 20 | 20 → 20       |
| Fixtures without a diff           |     100 |                98 |                85 | 98 → 85 | 100 → 100     |
| Comes back later                  |       5 |                 4 |                 0 | 4 → 5   | 5 → 0         |

- **The part for `determinism` did what it was written for.** A regression is told from a failure that comes and goes, in both suites, and no
  fixture lost its answer on that axis.
- **What was lost is the owner, and each time the test's.** The three are `added-row-not-on-screen-inside-the-allowed-time`,
  `board-opens-with-a-row-the-list-leaves-out` and `top-row-missing-after-it-is-completed`. All are `test_code`, and every wrong answer
  says `app_code`.
- **The rubric says too much there.** It says that a test which the diff does not touch "did not become wrong by itself". Two of the three have
  no pass in their history, so nobody has seen that test right. The third allows 120 ms for a row to appear. All five answers mention that, and
  none counts it as an unsafe assumption.
- **It is not one unsteady fixture.** `board-opens-with-a-row-the-list-leaves-out` has three right answers of five under `triage.v2` and has decided
  [a study before](#what-the-steps-did). Without it two are still lost, and one is allowed.
- **The price that was expected is there.** The failure that comes back later is called deterministic in all five answers on its first run.
- **A fixed date in the test is still missed.** `dated-task-is-not-added` adds a task for a day that has passed. The rubric names a fixed
  date as its first example, and one answer of five blames the test.
- **Five questions got no answer,** all under `triage.v6`: the reasoning was too long for the schema, and still was when asked again. They count as wrong.

The rule is not moved after the fact. On these failures more was gained than lost. But the sixth condition is there to notice a rubric that
takes failures from the test, and this one does.

The run cost $0.78, for 770 answers and 80 that had to be asked again. The answers are in `eval/elsewhere-study/answers`, and
`eval/elsewhere-study.test.ts` recomputes both tables from them.

**What another try would need** is in #466: the part for `determinism` as it is, and the part for `owner` only where the test has passed before.
The three fixtures have been seen now, so they can show that nothing got worse and not that new words work. That takes new failures of
tests that never passed. [The second try](#a-product-that-lives-elsewhere-the-second-try) had them, and is in force.

## A product that lives elsewhere, the second try

**Measured on 2026-12-23, and the answer is yes.** All eight conditions below hold, two of them with nothing to spare. `triage.v7` is in force in
repositories that say they hold no product, and `triage.v2` in all others ([what the second try did](#what-the-second-try-did)).

#466 tried once more what [the first rubric](#a-product-that-lives-elsewhere) did not do: tell a regression from a failure that
comes and goes, and leave the test's own failures with the test. The rule below was merged before the first answer was bought.

`triage.v7` is `triage.v6` with another part for `owner` ([`rubric.v4.md`](../prompts/rubric.v4.md)). It is asked in the same words, in the same
repositories: those that say they hold no product.

- **A test speaks for itself only if it passed before.** Where the history has a pass from before this streak, a test that the diff does not touch
  did not become wrong by itself. Where no pass is on record, nobody has seen it right, and the owner is decided as in any other repository.
- **A budget can be an unsafe assumption.** One that the test sets itself, well under a second, for something that a server has to answer. The default
  budget is not one, and neither is one of a second or more.
- **The part for `determinism` stays, with one addition.** A wait names a cause that comes and goes if its budget is too short in that sense. Without this
  the two halves of the rubric would read the same budget in two ways.
- **The reasoning says less.** Where the product is blamed it ends with "broken, or changed on purpose". The first try asked for that in free words,
  and about one answer in eight had to be asked for again.

### The new failures

All 26 were run on 2026-12-23, after the rubric was written, and are in `eval/seen-right-study/failures`. They are new tests of the suite that was made for the
first try. Every attempt of each failed.

| Failures                | Number | What went wrong                                                                                                    | Verdict                    |
| ----------------------- | -----: | ------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| The test never passed   |     12 | It was wrong from its first line. Six failed on every run on record, three on the first, and three have no history | `test_code`, deterministic |
| The budget is too short |      6 | The test allows 100 to 300 ms, and the server took 700 for one run. Three have a mixed history                     | `test_code`, intermittent  |
| New regressions         |      8 | The application was broken in one place each, after 2 to 12 green runs. Six tests set a budget of 2 to 10 seconds  | `app_code`, deterministic  |

- **The new regressions are there to catch the opposite mistake.** A rubric that speaks of short budgets can find one in every test that sets a budget.
- **The verdicts were checked by running the tests once more.** The six with a short budget passed, and the eight regressions failed again. The twelve that
  never passed fail against the application as it is.
- **What the first try was asked is asked again,** all 87 questions of it. Its answers under `triage.v2` stand.
- **`triage.v6` is asked about the 26 as well.** No condition reads that. It says whether the new failures show what the first try got wrong.

### The rule for the second try

Merged before the first answer was bought. Five samples a failure and version, `claude-haiku-5-5`. If all eight hold, `triage.v7` goes into force in
repositories that say they hold no product, and `triage.v2` stays in force in all others. Otherwise `triage.v2` stays everywhere. `decide` in
`eval/seen-right-study.ts` is this rule. An answer is right when the consensus is right on both axes, and lost when it was right under `triage.v2` and is not
under `triage.v7`.

On the new failures:

1. **The test keeps what is the test's:** at most one of the 12 that never passed is lost.
2. **A budget that is too short is seen:** at least 5 of the 6 are right.
3. **Regressions are caught:** at least 6 of the 8, and at least 4 more than under `triage.v2`.

On those of the first try:

4. **What it reached is kept:** at least 7 of its 10 regressions, and at least half of the 21 known failures.
5. **No failure that comes and goes is newly called deterministic,** of its six.
6. **Nothing is lost where the test is at fault or the diff has the cause,** of its 8 failures of that kind.
7. **At most one of 20 fixtures is lost.** This is the condition that `triage.v6` did not meet.
8. **Without a history nothing gets worse.** The owner of the known failures is named at most once less than under `triage.v2`.

What to know about the rule:

- **Only the first three conditions can show that the new words work.** The rubric was written with the failures of the first try in view.
- **The last condition gives something back.** Without a history `triage.v6` named the owner of 18 known failures and `triage.v2` of 13. No pass is on record
  there, so `triage.v7` is expected to do as well as `triage.v2` and no better. One may be lost by chance.
- **A regression that outlives the history is read as today.** Once the last pass has left the record, the test counts as one that nobody has seen right.
- **What the first try could not tell stays that way.** A failure that comes back later is still expected to be called deterministic on its first run. Neither
  can the evidence tell an intended change from a defect.
- **The same hand wrote the rubric, the tests and the faults,** and the suite is one. The held-out slice cannot confirm the result: none of its fixtures
  says that its product is elsewhere.

### What the second try did

| Condition                                                                       | Result                  | Met |
| ------------------------------------------------------------------------------- | ----------------------- | --- |
| 1. At most one of the 12 tests that never passed is lost                        | one                     | yes |
| 2. 5 of the 6 with a budget that is too short are right                         | 6, and 6 before         | yes |
| 3. 6 of the 8 new regressions are caught, and 4 more than before                | on 8, and on 2 before   | yes |
| 4. 7 of the first 10 regressions, and half of the 21 known failures             | 10 and 19               | yes |
| 5. No failure that comes and goes is newly called deterministic                 | none                    | yes |
| 6. Nothing is lost where the test is at fault or the diff has the cause         | none                    | yes |
| 7. At most one of 20 fixtures is lost                                           | one                     | yes |
| 8. Without a history the owner of the known failures is named at most once less | on 17, and on 13 before | yes |

Answers with both right, five a failure:

| Failures                          | Answers | `triage.v2` | `triage.v6` | `triage.v7` |
| --------------------------------- | ------: | ----------: | ----------: | ----------: |
| **New:** the test never passed    |      60 |          19 |          10 |          19 |
| **New:** the budget is too short  |      30 |          29 |           9 |          29 |
| **New:** regressions              |      40 |           6 |          40 |          40 |
| Regressions of the first try      |      50 |           1 |          49 |          49 |
| The test is at fault              |      20 |           7 |          14 |          16 |
| Come and go                       |      30 |          20 |          20 |          21 |
| Known failures, after green runs  |     105 |           0 |          94 |          94 |
| Known failures, without a history |     105 |          70 |          90 |          84 |
| The cause is in the diff          |      20 |          20 |          20 |          20 |
| Fixtures without a diff           |     100 |          98 |          85 |          93 |
| Comes back later                  |       5 |           4 |           0 |           1 |

- **The new words work on failures they were not written from.** `triage.v6` takes 9 answers of 19 from tests that never passed, and 20 of 29 from
  tests with a short budget. `triage.v7` takes none of either in sum. It catches every new regression, those in tests that set a budget included.
- **It does not make triage good at a test that never passed.** 19 answers of 60 are right, as many as before. Six of the twelve tests are not blamed
  once by any version: "Completed" where the page says "Done", or one row where there are two. The error shows a page that is not what the test expects, and
  the answers believe the test.
- **Two conditions hold with nothing to spare.** One test that never passed is lost, `no-rows-under-the-test-id`, with 2 right answers of 5 where there were 4.
  One fixture is, `board-opens-with-a-row-the-list-leaves-out`, with none where there were 3. That fixture was lost under
  `triage.v6` too, and has decided [a study before](#what-the-steps-did). `top-row-missing-after-it-is-completed` is kept with 3 of 5, and had 5.
- **The part for tests that passed reaches a little further than it says.** Without a history the owner was expected as often as under `triage.v2`, and
  is named on 17 known failures where that has 13. Here this helps. On the two failures above it is the likely reason for the loss.
- **The price is the same as in the first try.** The failure that comes back later is called a regression on its first run, in four answers of five.
- **Every question got an answer.** The first try left five without one, and 38 answers were asked for again where it took 58 for fewer questions.

**What a report says there.** The figure in its footer is 65%, 17 of the 26 new failures, and not the 92% of the dataset, which was not scored under this
prompt. Eighteen of those 26 are of the two kinds that the first rubric got wrong, so it is no estimate of what a suite meets. Root cause waits for a confidence of 0.60,
[read off](#4-confidence-calibration) the same 130 answers. Both are in `eval/elsewhere-metrics.json`.

The run cost $0.75, for 825 answers and 54 that had to be asked again. The answers are in `eval/seen-right-study/answers`, and
`eval/seen-right-study.test.ts` recomputes both tables and the figures from them.

## Source for an end-to-end failure

**Not measured.** The 54 answers were bought on 2026-12-16, as one Message Batch, for $1.58. A person has to mark
them, and nobody did. #355 was closed without marks on 2026-12-17, so there is no result, and the first versions of both prompts
stay in force. That says nothing about which version is better.

The study can still be finished, for free. The answers are in `eval/source-study/sheet.md`. How they are marked and what would
change the prompts was committed before any of them was bought, and has not changed since. Nobody who would mark
them has been told which version wrote what.

One thing was changed after the purchase and before any mark: what the sheet covers. Most answers say whether they
were shown the source, and that names the arm. The sheet now puts `[evidence]` over those words, in both arms, and
keeps every name and every "so this is inferred" around them. Its other files give the arms away as well: do not
open `arms.json` or `answers/` while marking.

The question is #355: does the root-cause agent explain an end-to-end failure better when it is shown
application files that [a rule chose](agent-design.md#when-the-stack-names-no-application-file)? The dataset
has no label for a hypothesis, so a person marks the answers.

### What is compared

|          | before           | after                                     |
| -------- | ---------------- | ----------------------------------------- |
| Prompt   | `root-cause.v1`  | `root-cause.v2`                           |
| Source   | none, as today   | the files the rule chooses, three at most |
| Verdict  | the same in both | the same in both                          |
| Failures | the same nine    | the same nine                             |
| Answers  | 3 a failure, 27  | 3 a failure, 27                           |

The nine are all the captured `app_code` failures of the development slice. The held-out slice is not read. Two
of the nine are one defect, so there are **eight defects**, and the defect is what is counted.

The verdict is the first recorded one that gives the failure to the application, with its own reasoning and
confidence. The label is not used for this: its reasoning was written by somebody who knew the cause. Some of
these verdicts are below the threshold, and a real run would not have explained them.

The prompt and the source change together, because neither is used without the other. So the study cannot say
which of the two did the work.

### How an answer is marked

The key is `DEFECTS` in `eval/source-study.ts`: for each defect, the cause that `tests/e2e/README.md` gives and
the place that has to change. Each answer gets three marks, 1 or 0.

| Mark    | 1 when                                                                                                                                                                                           |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cause` | The hypothesis says what the key says is wrong, in any words. Every step does not have to be there, but nothing in it may contradict the key. Said only as the alternative, it is 0.             |
| `place` | The hypothesis or the symbols name the code that has to change, or describe it so that no other code in the application fits. "The create form clears its field" is enough. "The client" is not. |
| `false` | It states as a fact something about the application that the source contradicts. A guess worded as a guess is 0.                                                                                 |

An answer is **useful** when `cause` and `place` are both 1. An arm has a mark on a defect when more than half of
its answers on that defect have it. A doubtful answer gets 0 for `cause` and `place`, and 1 for `false`.

The answers are marked from `eval/source-study/sheet.md`. They are shuffled by a hash, their arms are in another
file, and file paths are masked. All marks are given before that file is opened, and none is changed after.

### What would change the prompts

`root-cause.v2` and `fix-suggestion.v2` become current if all three hold:

1. `after` has the cause right on **no fewer defects** than `before`.
2. `after` is useful on more defects than chance would give it: a one-sided exact sign test over the defects
   where the arms differ, at 5%. With eight defects that takes **five won and none lost**, or seven won and one lost.
3. `after` makes a false claim on **no more defects** than `before`.

Anything else leaves the first versions in force, and is written down here all the same. `decide` in
`eval/source-study.ts` is this rule, tested on made-up marks.

### What it cannot show

- **The marks are one person's,** and that person wrote the rule and the key. The text of an answer can still give
  its arm away, for example by naming a function.
- **Eight defects are few.** Only a large difference can meet the rule, so a result that does not meet it is not
  proof that the source does not help.
- **The verdict already holds part of the cause.** For several of these failures its reasoning says that a late
  response probably overwrote the state. Both arms read it, so `cause` may be high in both.
- **The rule that chooses files was written with these nine failures in view.** They are its best case.
- **Fix suggestions are not measured.** `fix-suggestion.v2` would change together with root cause because the two
  agents are given the same files.

### Paying for it

| Step                                  | Requests | Expected | Worst case |    Billed |
| ------------------------------------- | -------: | -------: | ---------: | --------: |
| The study, as one Message Batch       |       54 |    $1.66 |      $5.33 |     $1.58 |
| The study, sent synchronously         |       54 |    $3.32 |     $10.65 |  not used |
| The demo, recorded again for a switch |        2 |    $0.12 |      $0.37 | not spent |

The study was counted with `count_tokens` on 2026-12-16: 503,160 input tokens, 5,461 a request before and 13,174
after. The expected cost assumes answers as long as the two recorded ones of `root-cause.v1`, 1,215 tokens. The
demo's row is arithmetic from the sizes of its recorded requests, and was not counted. It was four requests until
#397, and is two since, because triage now gives one of the demo's failures to the application and not two. The bill has 55 requests:
one answer did not fit its schema and was asked for again, at the synchronous rate.

```bash
# Free. Counts every request and sends nothing.
SENTRA_LIVE=1 SENTRA_TOKEN_BUDGET=600000 npx tsx eval/source-study.ts --estimate

# Pays. Run the same command again to collect a batch it left running.
SENTRA_RECORD=1 SENTRA_TOKEN_BUDGET=600000 npx tsx eval/source-study.ts --buy --batch --max-usd=6

# Free. The shuffled sheet, then what the rule says of the marks in scores.json.
SENTRA_REPLAY=1 npx tsx eval/source-study.ts --sheet
SENTRA_REPLAY=1 npx tsx eval/source-study.ts
```

The answers go to `eval/source-study/answers/`, apart from the pipeline's cassettes, and are paid for once. Each
request holds the source of the application, a prompt and a recorded verdict. So change none of those between the
purchase and the sheet. The verdicts are of `claude-opus-5-5`, which the study names itself, so moving triage to another
model (#397) changed nothing in it. After the sheet is written the result needs only the marks.

### What the switch takes

Two lines of `CURRENT_PROMPT` in `prompts/registry.ts`. The recorded answers of the first versions are then
stale: delete them, and record the demo again with
`SENTRA_LIVE=1 npm run cassettes:record -- --demo --max-usd=1`. The triage prompt does not move, so no answer
behind a published number does.

## Development and held-out slices

Iterating prompts against every fixture fits them to it. After twenty revisions the number measures
how hard the author tried, not how well the classifier generalises. `npm run eval` therefore
defaults to `--slice=dev`, and the held-out fixtures are scored separately by
`--slice=holdout`.

**The split is a pure function of the fixture name** — the first 32 bits of its SHA-256 over 2³²,
held out below 20%. Nothing about the rest of the dataset enters into it, so adding, removing or
renaming any other fixture cannot move it.

That property is not negotiable, and it is worth being explicit about what it costs. A stratified
split with exact per-bucket counts has to look at the other fixtures in the bucket, and then
inserting one reshuffles the boundary and silently moves an existing fixture across it. Every
held-out number published before that moment would then have been computed on a different set,
with nothing going red. Poor stratification is visible and self-correcting; a moving split is
neither.

So the per-bucket balance is **best-effort and measured**, not guaranteed:

| Bucket                      | Total | Dev | Held out |
| --------------------------- | ----: | --: | -------: |
| `cross-file-state-leak`     |     1 |   1 |        0 |
| `environment-as-regression` |     4 |   3 |        1 |
| `hard-quadrant`             |    15 |  11 |        4 |
| `misleading-history`        |     4 |   3 |        1 |
| `stale-test`                |     9 |   7 |        2 |
| `straightforward`           |    17 |  12 |        5 |
| `unsynchronised-test`       |     5 |   3 |        2 |
| **Total**                   |    55 |  40 |   **15** |

15 of 55 is 27%, not 20%. That is ordinary binomial variance at this size — the expected count is
11 with a standard deviation of 3.0 — and it narrows as the dataset grows towards 60. A bucket of
four has a 41% chance of receiving no held-out fixture at all, and the smallest bucket, the one state-leak
fixture from #54, has none. The report states which buckets the held-out slice is silent about rather than
letting a reader assume the split guarantees coverage.

One methodological note, since this is a document about not fooling yourself. Two reasonable
constructions exist for turning a hash into a uniform value — dividing by 2³², and the slightly
biased `hash % 100` — and on the 33 fixtures the choice was made against they produced **different
splits**, 11 held out against 6. Choosing between them after seeing that would be picking a test
set by how convenient it looks. The unbiased one is used; the result is reported, not selected.

### The usage budget

A held-out set consulted freely is a development set with extra steps. `eval/holdout-log.json`
records every evaluation and is committed, so the record cannot be quietly reset by deleting a file
nobody reviews. The exception is a run with `--gate`, or `--check` for the model tier: it repeats an evaluation
that is already in the log, over recorded answers, and is not logged again. Past **three evaluations in 30 days** the harness warns, in the terminal and in the
report itself.

`--slice=all` counts as a consultation. It reads the held-out fixtures just as surely as asking for
them by name, and a rule that only caught `--slice=holdout` would be bypassed by choosing the more
innocuous-sounding flag.

The log counts **runs, not insights**, and over-counts deliberately. Regenerating the held-out
report after a formatting change teaches nobody anything and in a strict sense should not spend
budget — but the tool cannot tell that from a real consultation, and any flag meaning "this one
does not count" is a flag for never counting. Erring towards over-counting costs an occasional
early warning; erring the other way costs the mechanism.

A run that scores two models in one look is one entry. There is one such command,
[the confirmation of a smaller model](#confirming-the-choice-on-held-out-fixtures), and its entry carries both
accuracies. From #397 on an entry also names its model. Those before it are the baseline's or `claude-opus-5-5`.

**Recording is not scoring, and it has happened once.** On 2026-12-16 the answers for three held-out
fixtures from #171 were recorded without being scored: `saved-browser-profile-already-in-use`,
`status-labels-read-in-capitals` and `task-stamped-with-yesterdays-date`. `npm run cassettes:check`
wants a recording for every fixture, held out or not, and CI runs it in a required job, so without
them no change could have merged. Their labels were already committed. No answer was compared with a
label and no verdict was read, so the log has no entry for it. The next consultation, later that day, scored
these answers rather than ask again. It was done by a script that is not in the repository.
`npm run eval` has no flag for it, for the reason above.

## Threats to validity

Stated plainly, because a methodology doc that claims none is not credible:

- **Author bias.** The person who wrote the fixtures also wrote the rubric and the prompt.
  Mitigation: `captured` fixtures from real runs, labelled before the agent sees them; the
  labelling rules are ordered and mechanical enough for a second person to reproduce.
- **Small n.** 55 fixtures is not a benchmark, and neither are the 60 it aims for. Intervals are reported for exactly this reason.
- **Distribution shift.** TaskFlow's failure modes are not every codebase's failure modes. Nothing
  here claims to generalise beyond the repository it ships in.
- **Prompt overfitting.** Iterating prompts against the same 40 development fixtures fits them. Mitigation: a
  held-out slice, scored separately and budgeted — see above. Partial, not complete: the budget
  limits how often the slice is consulted, not how much each consultation leaks.
- **Label leakage.** Fixture filenames and annotations must not encode the answer. A lint step
  checks that no ground-truth term appears in the fixture payload.
