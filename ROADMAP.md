# Roadmap

Eleven milestones. Ordering is **dataset-first** ([ADR-0011](docs/adr/0011-a-milestone-that-measures-ends-with-the-number.md)):
the evaluation harness and a measurable classifier were built before the demo application, so that the
project's central claim would be tested before time went into UI work. It was tested later than that, on
2026-12-15, because scoring the agent needs paid calls and there was no key until then.

Each milestone has an **exit criterion** — a single checkable statement. A milestone is not done
because its issues are closed; it is done when the criterion holds.

Live status: [Milestones](https://github.com/AKogut/ai-flaky-test-triage/milestones) ·
[Issues](https://github.com/AKogut/ai-flaky-test-triage/issues)

---

## M0 — Foundations & repository hygiene

Tooling that makes every later milestone cheaper: TypeScript project references, ESLint flat
config, Prettier, Husky, commitlint, the npm workspace layout, and the CI skeleton.

**Status:** done

**Exit criterion:** `npm ci && npm run lint && npm run typecheck` passes on a clean clone, and CI
enforces it on every PR.

## M1 — Contracts, schemas & taxonomy

The type boundaries everything else is written against: `TestRun`, `TestResult`, `FlakySignal`,
`Classification`, and the fixture format. Zod schemas at every boundary so a reporter version bump
fails loudly in one file instead of silently three stages downstream.

**Status:** done

**Exit criterion:** every artifact the pipeline reads or writes has a Zod schema, a TypeScript type
inferred from it, and a round-trip test.

## M2 — Golden dataset, baseline & eval harness

The measurement apparatus, built before the thing it measures. Hand-authored adversarial fixtures,
the non-LLM baseline heuristic, metrics with confidence intervals, confusion matrices, and the CI
gate.

**Status:** done

**Exit criterion:** `npm run eval` scores the baseline heuristic on ≥30 labelled fixtures and
writes a report with per-axis accuracy, intervals, and both confusion matrices — with no model
involved.

## M3 — Triage agent & replay mode

The first model call. Structured output, the shared rubric, prompt versioning, cassette
record/replay, calibration measurement, and self-consistency sampling.

**Status:** done

**Exit criterion:** the triage agent beats the baseline on joint accuracy by a margin that survives
its confidence interval — or the finding that it does not is documented in the README. Either way,
`npm run demo` runs the classifier end to end with no API key.

**Met, on both slices (#38, then #335).** These are the figures the milestone closed with, on `claude-opus-5-5`. On
the 39 scored development fixtures the agent gets both axes right on 84.6% and the baseline on 35.9%. The paired
difference is +48.7pp, with a 95% interval of +26.2 to +65.0, so the margin survives. On the held-out slice it was +58.3pp [+19.7 to +79.0] over 12
fixtures, and it is +40.0pp [+5.0 to +64.0] over the 15 there are now. `npm run demo` replays the agent's
recorded answers with no key.

The criterion is about the baseline, and the project's own floor is stricter. The gate asks for a
joint lower bound of 65%. At 31 fixtures the agent missed it by one. #171 grew the slice to 39, the agent
got 33 of them, and its lower bound was 70.3%, so the floor now blocks a merge like every other check. On the model in
use since #397 it is 36 of 39, and 79.7%.

## M4 — TaskFlow application

The system under test: React + TypeScript client, Express + SQLite API, task CRUD, status filter,
drag-to-reorder, optimistic updates. Deliberately small. Includes a seedable nondeterminism layer
so flakiness can be _emergent_ rather than scripted.

**Status:** done

**Exit criterion:** `npm run dev` serves a working task board, and `SENTRA_CHAOS=<seed>` reproduces
a specific interleaving of the optimistic-update race. Both hold. The reproduction needed a fix the
milestone did not anticipate: the chaos layer delayed the handler rather than the response, which
reordered the writes and made the server and the client agree on an order neither had been asked
for — a race, but not the documented one. See #52.

## M5 — Test suite & emergent flakiness

Vitest for the API and libraries, Playwright for UI flows, and a set of genuinely flaky specs whose
flakiness comes from real races rather than a `Math.random()` in the test. Captured runs feed the
golden dataset.

**Status:** done

**Exit criterion:** ≥10 `captured` fixtures from real CI runs are in the dataset, and eval metrics
are reported broken down by provenance.

**Met.** Twenty-two `captured` fixtures are in the dataset, 21 of them from real CI runs, and the
report breaks every metric down by provenance and states the synthetic-versus-captured gap in
words. The milestone closed at ten from CI; the rest came later, with #171.

The first six arrived with #172, five of them from CI. At that point the suite had six specs that
could fail and CI had run it nine times, so reaching ten meant capturing the same test's failure on
several commits — narrower intervals and no new information, the specific dishonesty the methodology
exists to prevent. The count was left short, and the milestone, once marked done by mistake, was
corrected during an audit.

The next five came from new failures rather than more runs (#286): five specs that fail through
real mechanisms in quadrants the captured set had nothing in — a WebKit build CI never installs, an
expectation copied from the seed before it grew a row, midpoint positions that run out of
floating-point precision, two tests' servers racing for one port, and an arrival-order defect in the
completion path that nothing documented. Their failures were captured from seven runs of the E2E
job in [run 46000694160](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/46000694160).
With them, captured fixtures covered all six quadrants.

Counted strictly, those ten CI fixtures come from ten different tests and nine different defects: the
reorder reconciliation appears through two tests, as #172 recorded it. The criterion counts
fixtures, and it holds; the stricter count is stated so nobody has to work it out.

**Eleven more finished #171.** Each comes from a test of its own: five product defects, four tests that
are wrong, and two runs that broke before any test began. They were captured from two CI runs of the E2E
job, [49757924077](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49757924077) and
[49765532684](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49765532684).

With seventeen captured fixtures against 22 synthetic ones on the development slice, the baseline scores
them 1.1pp apart, and the agent does 16.8pp better on the captured ones. That interval spans zero, and two
buckets that only synthetic fixtures fill explain the gap, so
[the decision is not to reweight](docs/eval-methodology.md#synthetic-against-captured-and-the-decision-not-to-reweight).

## M6 — flakemetry-lib integration

`analyze()` and the history file: EWMA flakiness scoring, streak tracking, atomic capped writes,
and the CI cache strategy with `main`-only writes.

**Status:** done

**Exit criterion:** history survives across CI runs on `main`, a cache miss degrades gracefully
rather than crashing, and both behaviours have tests.

**Met, and observed rather than argued.** ADR-0004 says GitHub's cache scoping across branches is
subtle enough to need checking by observation, so all three clauses were read out of job logs:

- A `main` run wrote `history-main-32115815984` with 1804 tests. The next `main` run restored it,
  analysed against it, and saved 2 runs' worth — history surviving between two jobs that share
  nothing else. ([run 32116732108](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/32116732108))
- A fresh branch restored `main`'s history through the `history-main-` fallback and did **not**
  write. ([run 32116166714](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/32116166714))
- Before any history existed, a run missed the cache, said so, and produced a full analysis with
  exit 0. ([run 32115147442](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/32115147442))

The observation earned its place: the first log showed the branch key was `history-183/merge-`,
because `github.ref_name` is the merge ref on a pull request. Harmless while only `main` writes,
and a silent trap the moment that is revisited. Fixed in the workflow, the ADR and a test that
asserts one against the other.

## M7 — Root-cause & fix-suggestion agents

The two downstream agents, the orchestrator, budget enforcement, concurrency limiting, partial
failure isolation, and the report writer.

**Status:** done

**Exit criterion:** `npm run agents:analyze` turns a fixture `analysis.json` into a `report.md`
whose structure is asserted by an integration test running fully in replay mode.

**Met, by the replay tests in `tests/unit/pipeline-integration.test.ts`.** They run `agents:analyze` on
the bundled CI run with `SENTRA_REPLAY=1` and no transport handed in, so every answer comes from a
committed recording and a question nobody recorded fails the test. They check the report's header, table
and footer, and that each qualified verdict carries its hypothesis and its suggested fix, in that order.
The older scenarios in the same file keep a scripted transport, for what a recording cannot show: a call
that fails part-way, a budget that runs out, eleven failures at once.

**This milestone was short of its criterion with every issue but one closed.** The command worked and
posted its first pull-request comment long before, but root cause and fix suggestion had no recorded
answers and were switched off. #336 recorded them and switched both on, at the threshold the evaluation
derives. The rule that derives it had to become stricter first: the one it replaced chose the lowest
confidence the agent ever gave, which would have let every `app_code` verdict through
([methodology](docs/eval-methodology.md#4-confidence-calibration)).

## M8 — End-to-end CI & PR comment

Wiring the whole thing together in one workflow, plus the comment upsert, the fork degradation
path, and the truncation notice.

**Status:** done

**Exit criterion:** a pull request that touches a flaky spec produces exactly one bot comment, and
pushing again updates that comment rather than adding another.

**Met, by [#353](https://github.com/AKogut/ai-flaky-test-triage/pull/353#issuecomment-7765743290) on
2026-12-16 (#75).** The pull request touches two specs that fail on purpose. Its first push got a comment
from the baseline. Its second, with the label `triage: live`, ran the agents, and the same comment was
edited: one comment, created at 09:29:07 UTC and updated at 09:33:24. It carries a root cause and a
suggested fix for both `app_code` verdicts. `npm run analyze`, the one-command wrapper this milestone
planned, was not needed for that; it now exists for local runs and chains the same two stages CI runs as
separate jobs.

The fork path degrades by construction rather than by observation. GitHub gives a fork's
`pull_request` run no secrets and a read-only `GITHUB_TOKEN`, so the pipeline produces a baseline
report and uploads it as the `triage-report` artifact, and the comment step cannot post. Nobody has
yet tried it from a real fork — the one box #73 closed without.

## M9 — Observability, ablation & cost

OpenTelemetry spans to a file exporter, per-run token and cost accounting, and the ablation study
that measures what each context field actually contributes.

**Status:** done

**Exit criterion:** `eval/ablation.md` reports every variant from
[eval-methodology.md](docs/eval-methodology.md#ablation-study) that withholds an input, and at least one
context field is either justified by the numbers or removed because of them.

Spans are done (#76, closed by #235): `agents:analyze` writes `otel-spans.json` — one root span per
run and one per model call, carrying identifiers, counts, tokens and cost and no untrusted text —
and CI uploads it in the `triage-report` artifact. Cost accounting is done (#77): every request
is recorded once in a usage ledger, refusals and rejected answers included, and the token budget,
the spans, the report footer, the console line after a run and `eval/report.md` all read their
figures from it. The report carries cost per fixture and a 50-failure projection, and the gate's
cost check is enforced whenever a model ran.

**The ablation is measured (#78, #79).** It was recorded on 39 fixtures for $9.58, on `claude-opus-5-5`. History was
justified by the numbers, under thresholds set before the run. The diff is the field that matters most. The test source
changed no answer. `eval/ablation.md` now holds the same study on the model in use (#397). There the verdict on history is
undecided, and the test source does move two answers
([both readings](docs/eval-methodology.md#what-the-agents-study-found)).

**The smaller model is measured (#81).** `claude-haiku-5-5` lost nothing to `claude-opus-5-5` on the same 39
fixtures, at 1/27 of the cost. [`eval/model-tier.md`](eval/model-tier.md) has the comparison, and its rule was on
`main` before the answers were bought. On the 15 held-out fixtures it lost two and gained one, which is the limit
of [the rule set for that](docs/eval-methodology.md#what-the-held-out-slice-said). So the choice is confirmed, just,
and triage has moved (#397, [ADR-0012](docs/adr/0012-triage-runs-on-the-smaller-model.md)).

**The criterion was narrowed to close this milestone, on 2026-12-16.** It said "every variant", and the table
also lists a multi-step agent (#80). That is another agent and not a withheld input, it is not built, and it
moved to "After v1.0". It was closed there without being built: triage gets 14 of the 15 hard-quadrant fixtures, so
the dataset has no room to show that a loop does better. Whether one does is still an open question, and
[ADR-0006](docs/adr/0006-single-shot-agents-no-loop.md) stands untested on it.

## M10 — Documentation, wiki & v1.0

The wiki, the README screenshot of a real PR comment, the honest limitations write-up, and the
release.

**Status:** done

**Exit criterion:** the Definition of Done in the README holds end to end on a clean clone, and
`v1.0.0` is tagged with `eval/report.md` headline numbers in the release notes.

**Met on 2026-12-16 with [v1.0.0](https://github.com/AKogut/ai-flaky-test-triage/releases/tag/v1.0.0) (#87).**
[`clean-clone.yml`](.github/workflows/clean-clone.yml) runs lines 1 and 2 of the Definition of Done on a fresh
Linux and macOS runner every week (#85); line 3 holds since #353, line 4 since #38, and line 5 is the release.

CI publishes the wiki from `wiki/` whenever a merge to `main` changes it (#82). The README shows a comment that CI
posted with the agents' verdicts, root causes and suggested fixes (#83), and fits in under 2,000 words (#377). The
docs were checked against the code (#84), and a review of the whole repository opened eleven issues, which are
closed (#370–#377, #383–#385). The [retrospective](docs/retrospective.md) says which of the project's assumptions
held (#88). The optional local Jaeger (#86) is done.

---

## Maintenance

Since v1.0.0 the project is in maintenance. Dependencies are kept current, the scheduled workflows are kept
running, and a defect that is reported is looked at. No feature is planned. What runs by itself and what is done once
a month is in [CONTRIBUTING](CONTRIBUTING.md#upkeep).

Work that is worth doing and that the release did not need is in the milestone
[After v1.0](https://github.com/AKogut/ai-flaky-test-triage/milestone/12). The first of it is done: triage runs on the smaller
model ([what that changed](docs/eval-methodology.md#what-the-switch-changed), #397). The held-out slice can be scored on
that model from 2027-01-15. Two questions were closed without an answer: whether a loop beats one call (#80), and whether
the application's source helps root cause on an end-to-end failure
([#355](docs/eval-methodology.md#source-for-an-end-to-end-failure)).

---

## Explicitly out of scope for v1

- Any form of hosted service ([ADR-0001](docs/adr/0001-single-repo-no-persistent-services.md)). Other repositories were out of
  scope for v1.0 too, and [use it as an action](docs/use-it.md) since v1.6.0 (#454)
- Auto-fix, auto-merge, or any agent write access ([guardrails](docs/limitations-and-guardrails.md))
- Fine-tuning
- A live dashboard (a static eval report is already published on the
  [project site](https://akogut.github.io/ai-flaky-test-triage/), #297)
- Support for test frameworks beyond Vitest and Playwright
