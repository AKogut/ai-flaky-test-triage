# FAQ

> Repository: [AKogut/ai-flaky-test-triage](https://github.com/AKogut/ai-flaky-test-triage).

## Is this just an LLM wrapper?

Partly, and the interesting question is how much value the LLM part adds — which is why the project
answers it with numbers instead of assertions.

A non-LLM heuristic of about ninety lines classifies the same dataset, and every agent number is
reported next to it. If the heuristic wins, the README says the heuristic wins. That comparison,
plus an ablation study that measures what each piece of context contributes
(`npm run eval:ablation`), is the part that is not a wrapper.

The heuristic did not win. On the development slice and on the held-out one the agent is ahead by a
margin whose confidence interval excludes zero. It is clearly weak in places too, and
[the README](https://github.com/AKogut/ai-flaky-test-triage#evaluation-honestly) lists them beside
the result.

## How is this different from Flakemetry or similar tools?

Those detect _which_ tests are unstable. This decides _what to do about a specific failure_ — is it
the product, the test, or the runner, and will rerunning help. Flakemetry-style analysis is consumed
here as a library; this project is the layer above it.

## Why two axes instead of one label?

Because a flat list overlaps with itself. A race in the product is both "a real bug" and "a race
condition", so the person labelling has to choose arbitrarily and chooses differently a week later.
Once ground truth stops being reproducible, every metric built on it is decoration.

[Classification Taxonomy](Classification-Taxonomy) ·
[ADR-0002](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0002-two-axis-classification-taxonomy.md)

## Can I run it without an API key?

Yes. `npm run demo` classifies a bundled CI run offline and free, with the agent answering from
recorded responses, and `npm run eval -- --classifier=agent` scores it on the golden dataset the same
way. The test suite uses the same recordings or a scripted transport, so it needs no key either.

You need a key to ask the model something nobody has recorded: a failure of your own, or a changed
prompt. Without one, `npm run agents:analyze` uses the baseline heuristic and says so. If you signed in
with `ant auth login` there is no key to set: run it with `SENTRA_LIVE=1`.

## What does the model's report look like?

[Here is one](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/example-report.md), a comment CI posted about six real
failures of this repository, with what the baseline said about the same six, how it was made and what it
does not show.

The same report exists as [one interactive HTML file](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/use-it.md#the-interactive-report),
to filter, search and go through one failure at a time. [Open an example](https://akogut.github.io/ai-flaky-test-triage/triage-report.html). `npm run demo` writes one, and in CI the comment can link to it.

## Why is the accuracy number not higher?

Because the dataset is built to be hard on purpose. It over-weights the hard quadrant and the cases
designed specifically to defeat the obvious shortcuts — a test flaky for 200 runs that today fails
for a new reason, an environment failure inside a suspicious diff.

A dataset of clearly-flaky tests would produce a much better number and would measure nothing. The
headline is also **joint accuracy** — both axes correct on the same fixture — which is always lower
than either axis alone.

## Why do the tests deliberately fail sometimes?

The flaky specs are input, not oversight. They exist so the pipeline has realistic failures to
classify, and `tests/e2e/README.md` explains each one's mechanism and why the label is what it is —
a reader can check the ground truth rather than take it on trust. The specs themselves do not say,
because a failing test's source is part of what the agent is given.

There are twenty, and one more that failed by accident and has been fixed. Of the twenty-one below, eight
are the application's fault, four are the runner's, and nine fail on every run rather than some of
the time:

| Spec                               | Owner         | Rerun           | Why it fails                                                                |
| ---------------------------------- | ------------- | --------------- | --------------------------------------------------------------------------- |
| `reorder-quick-succession.spec.ts` | `app_code`    | `intermittent`  | The client applies whichever reorder response arrives last                  |
| `complete-and-reopen.spec.ts`      | `app_code`    | `intermittent`  | The same, in the completion path — found by writing the spec                |
| `next-task.spec.ts`                | `app_code`    | `intermittent`  | The form clears its field when a create is answered, next title included    |
| `board-refresh.spec.ts`            | `app_code`    | `intermittent`  | A created task is added to a list that a refresh already brought it in      |
| `back-and-forth.spec.ts`           | `app_code`    | `deterministic` | Midpoint positions run out of precision; the 55th move stores a tie         |
| `long-titles.spec.ts`              | `app_code`    | `deterministic` | A refused title is erased from the field it was typed into                  |
| `large-descriptions.spec.ts`       | `app_code`    | `deterministic` | A body over the size limit is answered with a 500 rather than a 413         |
| `editing-together.spec.ts`         | `app_code`    | `deterministic` | The edit form sends every field, so an old description overwrites a new one |
| `find-by-name.spec.ts`             | `test_code`   | `intermittent`  | A partial-title locator matches two rows in some list states                |
| `visible-tasks.spec.ts`            | `test_code`   | `intermittent`  | Another spec leaves a row behind — cause and symptom in different files     |
| `board-updates.spec.ts`            | `test_code`   | `intermittent`  | An assertion given a fixed 120ms deadline instead of a condition            |
| `complete.spec.ts` (fixed)         | `test_code`   | `intermittent`  | Read a stored value straight after an optimistic paint                      |
| `complete-several.spec.ts`         | `test_code`   | `intermittent`  | Expects two answers in the order the requests were sent                     |
| `day-added.spec.ts`                | `test_code`   | `intermittent`  | Compares a date in UTC with the date in Auckland                            |
| `board-on-open.spec.ts`            | `test_code`   | `deterministic` | A hand-copied list of the seed, from before the seed grew a row             |
| `list-labels.spec.ts`              | `test_code`   | `deterministic` | Reads the text as CSS draws it, which is in capitals                        |
| `complete-the-first.spec.ts`       | `test_code`   | `deterministic` | A partial-name locator finds a filter button that was added above the list  |
| `after-a-restart.spec.ts`          | `environment` | `intermittent`  | Two tests' own servers race for one fixed port                              |
| `known-browser.spec.ts`            | `environment` | `intermittent`  | Two tests share one saved browser profile, and only one can open it         |
| `board-in-webkit.spec.ts`          | `environment` | `deterministic` | Asks for WebKit on a runner that installs Chromium only                     |
| `board-by-name.spec.ts`            | `environment` | `deterministic` | Opens a host name the runner cannot resolve                                 |

That spread is the point. A flat "flaky" label would put all of them in one bucket while they need
completely different responses, and `reorder-quick-succession` beside `find-by-name` — same
symptom, opposite owner — is what makes the two-axis taxonomy earn its keep.

The distinction that matters for all of them: their failures are **emergent**, not scripted. They
come from seeded latency in the server, from how the runner happens to schedule files, from
floating-point arithmetic, from the time of day or from what the machine has installed — never from a
sleep, a `throw` or a random number inside a test. A guard test holds every spec in the suite to that,
including the deliberate ones. Scripted flakiness makes the classification problem trivial and
worthless.

## Why aren't retries enabled in CI?

Because retrying erases intermittency, and intermittency is the signal the whole pipeline consumes.
`retries: 2` is the conventional setting and it would delete the data before it reached the
analysis.

## Why doesn't it fix things automatically?

Two reasons, one principled and one practical.

Principled: the system reads a trace after the fact. It cannot rerun a test in isolation, bisect, or
verify a fix. Every root cause is a hypothesis, and auto-applying hypotheses to a codebase is a bad
trade.

Practical: the guardrail is what makes the rest of it trustworthy. Agents have no filesystem-write
capability and no git-write capability — not as a promise, but as an absence enforced by lint rules
and asserted by tests.

## Why is there no agent loop?

Triage is one decision over a fixed, complete input — error, stack, history, diff, source. Nothing
needs discovering, so a loop would mostly re-read text the model already has, at the cost of
latency, money, and non-determinism.

That is a claim rather than an axiom, and it has not been tested. A bounded multi-step variant
([#80](https://github.com/AKogut/ai-flaky-test-triage/issues/80)) was planned and not built: one call already gets 14
of the 15 hardest fixtures right, so this dataset could not show that a loop does better.

## Does it need a large model?

For triage, probably not, and it no longer uses one. On the 39 development fixtures `claude-haiku-5-5` lost nothing against `claude-opus-5-5`, at 1/27
of the cost ([the study](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/model-tier.md)). On the 15
held-out fixtures it lost two and gained one
([the confirmation](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/model-tier-holdout.md)). That was
the most the rule allowed, so it is a yes, and a narrow one. What got worse is in
[ADR-0012](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0012-triage-runs-on-the-smaller-model.md): its stated
confidence says less, and it has to be asked again more often.

Root cause and fix suggestion still run on the larger model. Nothing scores them, so nothing could show what a smaller
one loses. They are almost all of what a failure costs: about $0.13 with all three agents, and $0.002 for a verdict alone.

## What happens on a pull request from a fork?

GitHub does not give fork-triggered workflows access to secrets, so there is no API key and the
pipeline runs the baseline heuristic only. The workflow token is read-only as well, so the report
is produced and uploaded as the `triage-report` artifact, but the comment cannot be posted. That
path has not yet been exercised by a real fork pull request.

The popular workaround, `pull_request_target`, runs untrusted code with a write-scoped token and
secrets in the environment. It is not used here and a CI check asserts it never appears.

## Will it work on my repository?

It runs there, as a GitHub Action after a Playwright or Vitest suite.
[Use it in your repository](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/use-it.md) has
the workflow, the permissions and the price.

How often it is right there, nobody knows. The prompts and the dataset come from one application's
failures, and the report says in its footer that the accuracy was measured on those. Read a verdict as a
hint about where to look first.

## Why is the evaluation itself slightly flaky?

In CI it is not: the gate replays recorded answers, and the baseline is a pure function. The model behind
the recording is. Asked the same question five times, it gave a few fixtures more than one answer, because
model output is non-deterministic and this model exposes no sampling controls to pretend otherwise. A small dataset adds wide intervals on top — 55 fixtures today, 60
at target, and even at 60 the lower bound of a 95% interval around 90% accuracy sits ten points
below it. Rather than pretending otherwise, the harness samples each fixture five times when a
model is classifying, reports variance and label stability, and gates CI on interval lower bounds.

A flaky-test triage tool with a mildly flaky test suite is a fair irony, and hiding it would be
worse than owning it.

## What is the project actually for?

It is a portfolio artifact, built to be evaluated by someone who clones it and runs two commands. It
is also a real attempt at a question worth asking: how much of failure triage can be automated
honestly, and how would you know?

## Where should I start reading?

[Getting Started](Getting-Started) if you want to run it,
[Evaluation Methodology](Evaluation-Methodology) if you want to know whether it works, and
[Decision Records](Decision-Records) if you want to know how it was reasoned about.
