# Roadmap

Eleven milestones. Ordering is **dataset-first** ([ADR-0003](docs/adr/0003-dataset-first-milestone-ordering.md)):
the evaluation harness and a measurable classifier land before the demo application, so the
project's central claim is tested before time goes into UI work.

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

**Met, on both slices (#38, then #335).** On the 31 scored development fixtures the agent gets both
axes right on 80.6% and the baseline on 35.5%. The paired difference is +45.2pp, with a 95% interval of
+19.0 to +64.0, so the margin survives. On the held-out slice, scored once for each prompt, it is
+58.3pp [+19.7 to +79.0] over 12. `npm run demo` replays the agent's recorded answers with no key.

The criterion is about the baseline, and the project's own floor is stricter. The gate asks for a
joint lower bound of 65%, which takes 26 of 31, and the agent gets 25: 63.7%. #171 grows the dataset,
which is what can settle it.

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

**Met.** Eleven `captured` fixtures are in the dataset, ten of them from real CI runs, and the
report breaks every metric down by provenance and states the synthetic-versus-captured gap in
words.

The first six arrived with #172, five of them from CI. At that point the suite had six specs that
could fail and CI had run it nine times, so reaching ten meant capturing the same test's failure on
several commits — narrower intervals and no new information, the specific dishonesty the methodology
exists to prevent. The count was left short, and the milestone, once marked done by mistake, was
corrected during an audit.

The other five came from new failures rather than more runs (#171): five specs that fail through
real mechanisms in quadrants the captured set had nothing in — a WebKit build CI never installs, an
expectation copied from the seed before it grew a row, midpoint positions that run out of
floating-point precision, two tests' servers racing for one port, and an arrival-order defect in the
completion path that nothing documented. Their failures were captured from seven runs of the E2E
job in [run 46000694160](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/46000694160).
Captured fixtures now cover all six quadrants, and three of them are `deterministic`.

Counted strictly, the ten CI fixtures come from ten different tests and nine different defects: the
reorder reconciliation appears through two tests, as #172 recorded it. The criterion counts
fixtures, and it holds; the stricter count is stated so nobody has to work it out.

On the development slice the baseline scores captured fixtures 3.0pp below synthetic ones on joint
accuracy, nine against 22, with intervals that overlap almost entirely — at four captured the gap read 11.4pp. #171
stays open for its own bar, twenty captured fixtures with no near-duplicates, and for the
reweighting decision, which waits on intervals that separate.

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

**Status:** in progress

**Exit criterion:** `npm run agents:analyze` turns a fixture `analysis.json` into a `report.md`
whose structure is asserted by an integration test running fully in replay mode.

**Every issue but #336 is closed and the criterion is not met, so the milestone is not done.** The
command exists and does its job: on this repository's own CI it reads `analysis.json`, writes
`report.md`, and posts it as a pull-request comment — the first one the pipeline has ever produced.
An integration test drives it end to end over six scenarios with no network, no key and no cost;
the first five ran in 216 ms.

What is missing is the two words "replay mode". The triage agent has recorded answers since #38, for
the golden dataset and the demo run. Root cause and fix suggestion have none, so the integration
test still uses a scripted transport, which buys everything replay would — determinism, zero cost, a
run that cannot touch the network — except real model responses.

Both agents are also off in the shipped pipeline: `agents:analyze` passes `threshold: null`, which
means neither runs. `eval/report.md` derives a threshold, 0.45 under `triage.v2`, which is also the lowest
confidence the agent gave, so it would let every `app_code` verdict through. Choosing the threshold,
switching the agents on and recording their answers is #336.

## M8 — End-to-end CI & PR comment

Wiring the whole thing together in one workflow, plus the comment upsert, the fork degradation
path, and the truncation notice.

**Status:** in progress

**Exit criterion:** a pull request that touches a flaky spec produces exactly one bot comment, and
pushing again updates that comment rather than adding another.

**It is wired, and the criterion is not yet demonstrated.** What is open is #75, the
demonstration. One workflow runs tests, `Flakiness analysis` and `Agent triage` as jobs, and the
comment upsert is live: a later push edits the comment carrying the `<!-- sentra:report -->` marker
instead of adding one. `npm run analyze`, the one-command wrapper this milestone planned, was not
needed for that; it now exists for local runs and chains the same two stages CI runs as separate jobs.

The fork path degrades by construction rather than by observation. GitHub gives a fork's
`pull_request` run no secrets and a read-only `GITHUB_TOKEN`, so the pipeline produces a baseline
report and uploads it as the `triage-report` artifact, and the comment step cannot post. Nobody has
yet tried it from a real fork — the one box #73 closed without. #75 is the deliberate end-to-end
pull request the criterion asks for.

## M9 — Observability, ablation & cost

OpenTelemetry spans to a file exporter, per-run token and cost accounting, and the ablation study
that measures what each context field actually contributes.

**Status:** in progress

**Exit criterion:** `eval/ablation.md` reports every variant from
[eval-methodology.md](docs/eval-methodology.md#ablation-study), and at least one context field is
either justified by the numbers or removed because of them.

Spans are done (#76, closed by #235): `agents:analyze` writes `otel-spans.json` — one root span per
run and one per model call, carrying identifiers, counts, tokens and cost and no untrusted text —
and CI uploads it in the `triage-report` artifact. Cost accounting is done (#77): every request
is recorded once in a usage ledger, refusals and rejected answers included, and the token budget,
the spans, the report footer, the console line after a run and `eval/report.md` all read their
figures from it. The report carries cost per fixture and a 50-failure projection, and the gate's
cost check is enforced whenever a model ran.

The ablation harness (#78) exists: `npm run eval:ablation` runs every context variant in the
methodology and writes `eval/ablation.md`. What that file holds today is the baseline control,
because the agent's variants need model calls of their own and none are recorded yet — so the exit
criterion's "justified by the numbers" is still the agent's to answer. The command can now estimate,
cap and batch those calls, and it buys only the answers that are not recorded already. The three
experiments built on the harness (#79–#81) have no results yet, and each needs those calls. The second
triage prompt (#335) is done. It took the agent from 21 to 25 of 31 development fixtures.

## M10 — Documentation, wiki & v1.0

The wiki, the README screenshot of a real PR comment, the honest limitations write-up, and the
release.

**Status:** in progress

**Exit criterion:** the Definition of Done in the README holds end to end on a clean clone, and
`v1.0.0` is tagged with `eval/report.md` headline numbers in the release notes.

**Three of the Definition of Done's five lines hold, so the criterion is not met.**
[`clean-clone.yml`](.github/workflows/clean-clone.yml) runs lines 1 and 2 on a fresh Linux and
macOS runner every week (#85); line 4 holds since #38; line 3 waits on #75, and line 5 is the
release itself (#87). The releases so far are pre-1.0, v0.1.0 to v0.5.0.

The rest has started. CI publishes the wiki from `wiki/` whenever a merge to `main` changes it (#82). The
README shows a report the agent wrote about seven failures of this repository's own CI, run by hand, beside
the comment CI posted about them, which is the baseline's. #83 stays open for a comment that CI posts with a
model's classification, which needs an API key in CI. The optional local Jaeger (#86) is done.

---

## Explicitly out of scope for v1

- Multi-repository support, or any form of hosted service ([ADR-0001](docs/adr/0001-single-repo-no-persistent-services.md))
- Auto-fix, auto-merge, or any agent write access ([guardrails](docs/limitations-and-guardrails.md))
- Fine-tuning
- A live dashboard (a static eval report is already published on the
  [project site](https://akogut.github.io/ai-flaky-test-triage/), #297)
- Support for test frameworks beyond Vitest and Playwright
