# Roadmap

> Machine-readable version with exit criteria:
> [`ROADMAP.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/ROADMAP.md) ·
> Live status: [Milestones](https://github.com/AKogut/ai-flaky-test-triage/milestones) ·
> Repository: [AKogut/ai-flaky-test-triage](https://github.com/AKogut/ai-flaky-test-triage)

## The ordering decision

The natural order is: build the app, write tests, make some flaky, then build the AI layer on their
output. It follows the data flow and feels right.

It is the wrong order for two reasons. The least differentiated part of the project — a small CRUD
app with drag-and-drop — is also the most time-consuming, and it sits in front of everything that
carries value. Worse, it defers the only question that can invalidate the whole thing: _can a model
classify these failures better than a simple heuristic?_ — today about ninety lines of code.
Learning the answer after a week of React work is the expensive way to learn it.

So the evaluation harness and a measurable classifier land first. Fixtures are hand-authored JSON
and need no application to exist. The app arrives at M4 and its job is then to _extend_ the dataset
with real captured runs rather than to bootstrap it.

That was the plan. The order was kept, and the question was still answered last: the agent was ready in August
and scored in December, because scoring it needs paid calls and there was no key. It won, and the plan gets no
credit for that. A milestone that measures something now closes with the number.

[ADR-0011](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0011-a-milestone-that-measures-ends-with-the-number.md), which supersedes
[ADR-0003](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0003-dataset-first-milestone-ordering.md)

## Milestones

Eleven milestones, M0 to M10, run from the foundations and the golden dataset, through the triage
agent, the application and its test suite, to the CI wiring, observability and the release. Each
has one exit criterion. A milestone is not done because its issues are closed; it is done when the
criterion holds. M7 showed why: every issue in it was closed and it was not done, so
[#336](https://github.com/AKogut/ai-flaky-test-triage/issues/336) was opened for what is missing. M5 was the
same until its tenth fixture captured from CI landed.

Every milestone's theme, status and exit criterion are in [`ROADMAP.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/ROADMAP.md); the
overall state is in the status banner on [Home](Home). They are not copied here, because a second copy
of a status is the one that goes stale. All eleven are done, and since v1.0.0 the project is in maintenance.

M9 closed with a narrower criterion than it opened with, and `ROADMAP.md` says so: the multi-step agent was
moved to after v1.0, and closed there without being built.

M3 met its criterion when the agent was scored against the baseline. M7 met its own when root cause and
fix suggestion got recorded answers, and its integration test could run on them in replay mode.

## The milestone that decides the project

**M3.** It is where the first honest comparison against the baseline was published, and it was the
point of maximum temptation to tune until the number looked good. The commitment was made in advance
and in writing: if the baseline won, the README would say so.

The agent won. It missed the project's own accuracy floor by one fixture at 31, and has cleared it since
the dataset grew to 39. Two prompts have been in general use, and each was scored on the held-out slice after it was final. The second was scored there again when the slice grew to 15, next to the smaller model that triage runs on now. A third, `triage.v7`, is used only for a repository that says it holds no product, and has not been scored there.

## Deliberately out of scope for v1

- Any hosted service — [ADR-0001](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0001-single-repo-no-persistent-services.md).
  Other repositories were out of scope for v1.0 too, and [use it as an action](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/use-it.md) since v1.6.0
- Auto-fix, auto-merge, or any agent write access — [Limitations and Guardrails](Limitations-and-Guardrails)
- Fine-tuning — the eval harness exists partly to establish whether prompting suffices
- A live dashboard; a static eval report is already published on the [project site](https://akogut.github.io/ai-flaky-test-triage/)
- Test frameworks beyond Vitest and Playwright

## Open experiments

One is answered, and changed the pipeline:
[a smaller model did as well](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/model-tier.md)
([#81](https://github.com/AKogut/ai-flaky-test-triage/issues/81)), so
[triage runs on it](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0012-triage-runs-on-the-smaller-model.md)
([#397](https://github.com/AKogut/ai-flaky-test-triage/issues/397)).

One was answered on the larger model and reopened by the move.
[History context earned its place](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md#what-the-agents-study-found)
there ([#79](https://github.com/AKogut/ai-flaky-test-triage/issues/79)), and is undecided on the smaller one. It stays.

One was closed without an answer:

- [Does a multi-step agent beat a single call on the hard quadrant?](https://github.com/AKogut/ai-flaky-test-triage/issues/80)
  Not built, because one call already gets 14 of the 15 hard-quadrant fixtures and there is no room left to show a gain.
