# One real report

This is the comment CI posted on [#353](https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290),
where six end-to-end tests failed. All three agents wrote it. Triage got all six verdicts right. The
baseline heuristic, which needs no model, got three on the same analysis.

**All three agents ran on `claude-opus-5-5` then.** Triage has moved to `claude-haiku-5-5` since
([why](adr/0012-triage-runs-on-the-smaller-model.md)). The verdicts, the confidence and the cost below are of the larger
model. The first comment with the models in use is on
[#410](https://github.com/AKogut/ai-flaky-test-triage/pull/410#issuecomment-7802602340): 17 failures, 16 verdicts right,
$0.29. It is an example as well. Several of those tests are where fixtures of the dataset come from. Its token budget, 200,000 then and [500,000 now](agent-design.md#what-a-failure-costs), ran out, so
only four of the eight verdicts that blame the product have a root cause. On
[#419](https://github.com/AKogut/ai-flaky-test-triage/pull/419#issuecomment-7837725577) all seven of them have one, and a fix: 15 failures, 13
verdicts right, $0.72. One of the two wrong ones blames the product for a fault of the test, and so it was explained as well.

| Failure                                                     | What it is                  | Baseline                    | Agent |
| ----------------------------------------------------------- | --------------------------- | --------------------------- | ----- |
| Two quick moves of two tasks, and the second one is undone  | `app_code+intermittent`     | `test_code+deterministic`   | right |
| The 55th move of a task is not stored                       | `app_code+deterministic`    | `test_code+deterministic`   | right |
| Two tests take the same port at the same time               | `environment+intermittent`  | `environment+deterministic` | right |
| A test expects an old list of tasks                         | `test_code+deterministic`   | right                       | right |
| A text locator that matches two rows once the new one is in | `test_code+intermittent`    | right                       | right |
| The WebKit browser is not installed on the runner           | `environment+deterministic` | right                       | right |

The first two are bugs in the product, and the baseline blamed the tests for both.

## How it was made

#353 is a small cleanup of two specs that fail on purpose. Its first push ran
without the model, and the baseline posted the comment. Then the pull request got the label
`triage: live`, and the second push ran the agents, which updated the same comment instead of adding
another. They took 55 seconds and cost $0.52, and the whole run finished four minutes after the push. The
picture is the comment as posted, neither cropped nor retouched ([text](assets/pr-comment.md)). The
right answers were written down before the run, in
[a page about the deliberate failures](../tests/e2e/README.md), and nothing from it was in the prompts. The
baseline column comes from `agents:analyze` run by hand, without a key, on the analysis that
[the same CI run](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49764393359) uploaded.

## What it does not show

Six failures are an example, not a measurement, and six out of six is a good
run, not the rate to expect. All six defects are also in the golden dataset, captured from earlier runs,
and there the model that wrote this comment gets two of them wrong on one axis: the old list of tasks and the text locator. Both
hypotheses name the real cause here, but nobody scores hypotheses, so these are two good cases and no
more. They are also guesses by construction: an end-to-end failure does not name the application's
files, so the agent was not shown the code it explains, and it says so. The measurement is
[what the agent scores](eval-methodology.md#what-the-agent-scores) on the golden dataset.

## The whole comment

<a href="https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pr-comment-dark.png">
  <img src="assets/pr-comment-light.png" width="700" alt="The triage comment this repository's CI posted on pull request #353, whole: a table of six failing end-to-end tests with a quadrant, a confidence between 0.60 and 0.92 and a reason for each, then a hypothesis, an alternative, a suggested fix, its risks and a test gap for each of the two app_code ones. The footer names the model, the three prompt versions, 90342 tokens, $0.5232 and a measured accuracy of 81% joint, and says that root causes and suggested fixes are not scored.">
</picture>
</a>
