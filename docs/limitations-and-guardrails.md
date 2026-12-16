# Limitations & guardrails

An honest account of what this system cannot do, what it is not allowed to do, and where it will
be wrong. This page is a deliverable, not a disclaimer.

## Capability guardrails

Each of these is either **enforced today** — by a lint rule, a token scope, or a test that fails
when it is broken — or **planned**, with the issue that lands it. The distinction is in the table
rather than in a reader's head, because a guardrail nobody has built yet reads exactly like one
that works, and a document that blurs the two is the wrong document to be publishing in a project
about honest reporting.

| Guardrail                                            | Status       | How                                                                                                                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Agents never modify the working tree                 | **enforced** | The pure agent modules cannot import `fs` or `child_process` at all — `eslint.config.js` fails the build on it, and `tests/unit/lint-guardrails.test.ts` feeds the config an actual violation, because a rule that silently does nothing passes as loudly as one that works.                                                                                                         |
| The pipeline cannot fail the build on its own errors | **enforced** | The flakiness-analysis and agent jobs are `continue-on-error: true`. What turns CI red is the repository's own checks — hygiene, PR title, static analysis, the test jobs and the eval gate — never a triage stage.                                                                                                                                                                  |
| Agents never approve or merge                        | **enforced** | The workflow's token is scoped `contents: read, pull-requests: write` on that job and `contents: read` globally. It cannot approve its own pull requests or merge one.                                                                                                                                                                                                               |
| Cost cannot run away                                 | **enforced** | `TokenBudget` is checked before dispatch against a real `count_tokens` call, one budget per run, and charged what the API billed, from the same usage ledger the footer prints. Once it refuses a call the orchestrator stops dispatching, and every test it never reached appears in the report as `not-dispatched` rather than as silence.                                         |
| Agents never push, tag, or open PRs                  | **enforced** | `agents/git.ts` hands out four reads — `diff`, `log`, `show`, `fileAtRef` — and holds the client in a closure, so there is no field to reach through and no cast that recovers one. Lint makes it the only module allowed to import `simple-git`, and `tests/unit/lint-guardrails.test.ts` checks that by feeding the config a violation rather than by trusting the config's shape. |
| Fix suggestions are never applied                    | **enforced** | `agents/fix-suggestion.ts` exports two functions, both of which return objects. There is no apply step to switch off, which is stronger than one that is — `tests/unit/guardrails.test.ts` asserts the module's whole export list, and that a run through triage writes exactly two files: `report.md` and `otel-spans.json`.                                                        |

## The bug that is left in on purpose

TaskFlow's optimistic reorder applies responses in the order they **arrive** and never checks that
an arriving response is the newest one. Two drags in quick succession, with the first response
landing last, leave the list showing the server's order as of the _first_ drag — the second is
visibly undone, and a refresh brings it back because the server had it all along.

It is `app_code` + `intermittent`, the hard quadrant, and it is the failure this whole project is
built to classify. Documented in `app/client/useTasks.ts` with the exact interleaving, pinned by a
test that fails if somebody fixes it, and reproducible on demand under `SENTRA_CHAOS` (#47) rather
than by a sleep in a spec. The point is that the classifier has to work it out from a trace, not
that the bug is a secret.

## What the system genuinely cannot do

- **It cannot reproduce a failure.** It reads a trace after the fact. It cannot rerun a test in
  isolation, bisect, or check whether a fix works. Every root cause is a hypothesis.
- **It cannot see runtime state.** No heap, no logs beyond what the reporter captured, no network
  timeline. If the evidence is not in the report, the diff, or the source, it does not exist.
- **It often explains code it was not shown.** The root-cause agent is given the source of the files a
  stack trace names, and an end-to-end failure names none: its stack stops at the spec. The agent then
  works from the diff, the test and the error, and its prompt tells it that the source is missing.
- **It cannot see history it was not given.** History lives in a CI cache. A cache miss (first run
  on a branch, eviction, expiry) means every test looks new, and the `determinism` axis degrades
  to within-run retry evidence only. The context bundle says so in those words rather than leaving
  the absence to be inferred — "no history" alone invites absence to be read as stability, which
  turns every uncached run into a page of confident `deterministic`.
- **It cannot detect flakiness on a single run.** Flakiness is a property of a distribution.
  One run with one failure carries almost no intermittency signal.
- **It does not generalise beyond this repository.** Prompts, heuristics, and the dataset are
  tuned to TaskFlow's failure modes and this test stack. Nothing here claims otherwise.

## Where it will be wrong

The numbers are from the development slice, 39 fixtures with five samples each. They are published in
[`eval/report.md`](../eval/report.md) and [`eval/ablation.md`](../eval/ablation.md), and
[eval-methodology.md](eval-methodology.md#what-the-agent-scores) says how to read them.

| Measured                                                    | Triage agent        | Baseline heuristic |
| ----------------------------------------------------------- | ------------------- | ------------------ |
| Both axes right                                             | 84.6% [70.3–92.8]   | 35.9% [22.7–51.6]  |
| `owner` right                                               | 87.2% [73.3–94.4]   | 46.2% [31.6–61.4]  |
| `determinism` right                                         | 97.4% [86.8–99.5]   | 84.6% [70.3–92.8]  |
| Hard quadrant, `app_code` + `intermittent`                  | 10 of 11            | 2 of 11            |
| Fixtures that got more than one answer in five samples      | 3 of 39             | none, it is fixed  |
| Cost of one classification, at the standard rate            | $0.0326             | $0                 |
| Cost of a real failure, triage only / with all three agents | about $0.06 / $0.19 | $0                 |

So about one verdict in six is wrong on one axis or both. The last row is from
[a live run](agent-design.md#what-a-failure-costs), and is higher because a real failure comes with a
larger diff than a fixture.

**Known failure patterns**, the ones that cost most first:

- **`app_code + intermittent` is the most consequential quadrant, and the baseline is weak there.** A
  missed product race gets rerun until green and ships. The agent gets 10 of 11 development fixtures right
  and the baseline 2. A fork PR only has the baseline, and so does every run here that nobody asked to be
  live, so that is where this bites.
- **Nothing scores a root cause or a suggested fix.** The golden dataset labels who owns a failure and how
  it behaves, not why it happened. The accuracy in a report's footer covers the verdicts alone, and the
  footer says so. The threshold means the verdict behind a hypothesis is usually right; the hypothesis can
  still be wrong.
- **Intent that only the diff can show.** A stale test and a regression differ in whether the product
  changed on purpose. The rubric calls a test stale when the diff replaces or withdraws a contract it
  uses, and the agent gets 6 of 7 such development fixtures right. Where the diff does not show the
  intent it guesses: it calls a regression in input validation a stale test in 3 samples of 5.
- **Infrastructure failures next to a suspicious diff.** When the commit moved a default URL to a host
  whose certificate has expired, the agent blames the commit in 3 samples of 5. On the three
  development fixtures of this kind it gets 1 right, and the first prompt got all 3.
- **Confidence is not automatically trustworthy.** See the calibration section of
  [eval-methodology.md](eval-methodology.md#4-confidence-calibration). Measured, it orders answers better
  than chance and is not the observed rate: the calibration error is 0.219. Treat the number as a sortable
  hint, not a probability.
- **It leans on two inputs, and either can be missing.** Without the diff the agent gets 59.0% right
  instead of 84.6%, and a first commit, a shallow clone or a failed `git` call leaves it without one.
  Without the history it gets 76.9%, and 6 of the 11 product races instead of 10. After a cache miss every
  verdict is made that way. The report says when either is missing, but nothing in the pipeline lowers the
  agent's stated confidence to match.
- **Misleading history is a known trap.** A test flaky for 200 runs that today fails for a new,
  deterministic reason invites `intermittent`. The history file stores no commit for a run, so the
  agent is told that and reasons from the cause instead. It now gets `determinism` right on all 3 such
  development fixtures, and `owner` on 1.
- **Large diffs dilute the signal.** A 40-file refactor makes "the diff touches the file under
  test" nearly always true and the strongest heuristic feature goes flat.
- **Non-English or heavily templated assertion messages** degrade extraction quality; the dataset
  does not currently cover them.
- **Capping evidence can remove the answer.** A stack trace cut at 4000 characters may lose the
  frame that explained the failure, and the secret scrub is broad enough to redact a hard-coded
  value a test was asserting on. The prompt says how much was removed, and the finding's section in the
  report says it too. Neither can say whether the missing part mattered.
- **The model reads at most 12,000 characters of a diff.** A longer one loses its middle. One over 20,000
  has already lost its end by then: it is cut to that length first, in the order git prints files, not by
  what matters to the test. The measured signals are computed from every changed file, so they hold. The
  finding's section says how much was cut. The notice at the top of the report appears only past 20,000,
  and it names that number, which is more than the model read.
- **A comment can give the answer away.** The agent reads the failing test's source, comments included. A
  comment that explains a known failure hands it the verdict, and the report then looks better than the
  classifier is. This repository's own specs did that until #340, and a test now keeps the labels out of them.

## Security posture

**Threat model.** The realistic adversary is a contributor opening a PR from a fork with hostile
content in test names, assertion messages, source comments, or diff hunks — all of which flow
into a prompt.

| Concern                               | Position                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secrets in fork PRs                   | GitHub does not expose secrets to fork-triggered workflows. That is correct and is not worked around. `pull_request_target` is **not** used — it would run untrusted code with a write-scoped token.                                                                                                                                                                                                                                                                                                                                                                                                             |
| Degraded mode on forks                | With no API key the pipeline runs the baseline heuristic only and the report says so explicitly. A fork's token is read-only, so that report is uploaded as the `triage-report` artifact rather than posted as a comment. Not yet tried with a real fork.                                                                                                                                                                                                                                                                                                                                                        |
| Prompt injection                      | Untrusted text is delimited, capped, and introduced as data by `agents/sanitise.ts`; harness markers are escaped out of content so nothing can close its own block. Output is schema-constrained, so the model can emit enum values and bounded strings, not instructions.                                                                                                                                                                                                                                                                                                                                       |
| Hidden text in evidence               | Bidirectional overrides and zero-width characters are removed, not escaped. Their only use here is to make a line render as something other than what it says — to the reviewer of the input first, then to the reader of the report that quotes it.                                                                                                                                                                                                                                                                                                                                                             |
| Injection impact ceiling              | Nothing executes agent output. The worst outcome is a wrong label and a misleading comment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Markdown/HTML injection in the report | Agent output is escaped before rendering, so injected content cannot forge report structure or embed hidden markers.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Data leaving the repository           | Source files and diff hunks are sent to the Anthropic API whenever the agent runs live. This repository's CI sends something only when a maintainer asks, with the `triage: live` label or the `live_triage` input. What has been sent from a maintainer's machine is the golden dataset, the demo, three failures of #255, seven of #344 and seven of `main` on 2026-12-15, all of them public. This is stated in the README and is the one genuine data-egress path. Private forks should not enable the agent job without understanding it.                                                                   |
| Secret leakage into prompts           | A secret-pattern scrub runs over every untrusted field before it enters a prompt, and before the field's length cap is applied so a credential cannot be sliced past its own pattern. The exception is a diff over 20,000 characters: that first cut comes before the scrub, so a multi-line private key lying across it is not recognised. One pattern list, shared with the cassette writer. Best-effort, not a guarantee. A source file is opened only where its path says it is: no path that leaves the checkout, and no symbolic link, so a pull request cannot point a file at the job's own environment. |
| Untrusted text in spans               | `otel-spans.json` holds identifiers, counts, enums and numbers only. Run id, commit and branch must look like identifiers, or are recorded as `[withheld]`, and go through the secret scrub, which leaves `[redacted]`. Failures are recorded by class, never by message. Tested against a hostile title.                                                                                                                                                                                                                                                                                                        |
| Token scope                           | Least privilege on the triage job: `pull-requests: write`, `contents: read`. No `actions: write`, no `packages`, no org scope. The one `contents: write` in any workflow is the wiki publish, on `main` only.                                                                                                                                                                                                                                                                                                                                                                                                    |

## Operational limitations

- **Cache write contention.** Concurrent runs can lose a history update. Mitigation: only the
  `main` job writes history; PR jobs read. Documented in ADR-0004.
- **The history has gaps.** Until #375 a push to `main` cancelled the CI run of the push before it. Of 134
  runs on `main` between 2026-08-18 and 2026-12-16, 24 were cancelled, and in 21 of them no history was
  written. A run in progress now finishes. GitHub keeps one waiting run behind it, so three merges within
  the few minutes of one run still lose the middle one.
- **Deleted tests stay in the history.** The cap limits the runs kept for each test, and nothing removes a
  test that was deleted or renamed. On 2026-12-16 the file held 3,628 tests where the run had 3,463. It is
  16 MB, and 0.1 MB compressed in the cache. CI warns at 25 MB that the cache may stop persisting, but it
  measures the uncompressed file, so that warning would come far too early.
- **Cache eviction.** GitHub evicts caches after 7 days of no access and at a 10 GB repo cap. `keep-history.yml`
  reads it twice a week, so that a quiet week does not cost the history.
  History is not durable storage.
- **A history the pipeline cannot use is a warning, not a failure.** `flakemetry:analyze` continues
  with an empty history and records `historySource: "unreadable"` in `analysis.json`, so the run
  still produces output and the degradation is legible rather than inferred from a thin signal. Only
  a problem with the file's _contents_ degrades; a permission error or a full disk still fails,
  because swallowing those would hide a real fault behind a warning nobody reads. A run permitted to
  write history replaces the unusable file, so the next one starts clean.
- **Comment upsert relies on a marker.** If a user deletes the bot comment, the next run posts a
  fresh one. Harmless, occasionally confusing.
- **A fixed pull request keeps its old comment.** When nothing failed there is no `report.md`, and the
  comment step runs only when there is one. So after a push that fixes everything, the comment from the
  push before still lists the failures. This is read from the workflow and has not been seen on a pull
  request.
- **A very long report loses its end for good.** GitHub takes 65,536 characters in a comment, so
  `report.md` is cut to fit. With 400 failures, 354 kept their row. The notice in the report says that
  the full version is in the workflow artifact, and that is wrong: the artifact holds the same cut file.
- **Non-determinism in the eval gate.** Asked again, the model would not answer every fixture the same way,
  so the classifier's own eval is mildly flaky. That is why the gate uses a confidence lower bound
  and five samples per fixture. In CI it replays recorded answers, so it is stable there and says
  nothing about what the model would answer today. Acknowledged irony.
- **Rate limits.** A run with many failures serialises behind API rate limits. Concurrency is
  capped at 4, and the budget stops dispatch on a long tail, listing what it never reached.
- **An API that fails leaves no verdicts.** The baseline replaces the model only when there is no key. With
  a key that is rejected, or an API that is down, every test is listed as `unclassified` and the baseline
  is not asked, so a run with a broken key says less than a run with none.
- **An API that does not answer holds the job.** There is no timeout of the project's own on a request, so the
  SDK's default of ten minutes applies. The SDK tries three times, the pipeline tries four times on top of
  that, and the job has no `timeout-minutes`. One call could hang for about two hours. This was triggered
  with a 60 ms timeout, not waited for, and has not been seen in CI.
- **Retries are undercounted.** The SDK's own retries are in no ledger entry and no span. A rate limit that
  never clears is reported as 4 requests and is 12. The cost is still right, because a rate limit is not
  billed.
- **A model fallback is only partly accounted for.** On the PR-comment path a refused call can be
  answered by a second model inside the same request. The call's span carries both the requested
  and the answering model, and its tokens and cost are the answering attempt's. A declined attempt
  before it is not counted, though it may be billed: the API reports it only inside
  `usage.iterations`, which the transport does not read, so the usage ledger never sees it. The
  token budget is checked against one attempt, not two. The comment's footer names the first
  call's model even when a later call fell back. No such answer has been recorded from a live run; the
  evaluation path does not fall back at all.
- **A request that timed out is costed at zero.** The usage ledger records every request, but a
  request with no response carries no usage, so it is recorded at zero tokens. (A request that already
  failed at `count_tokens` was never sent, and is not recorded.) That is right for a
  rate limit or a 4xx, which the API does not bill. It can be wrong for a connection that dropped
  after the server had done the work, and nothing on this side can tell the two apart.

## What we got wrong

Beliefs this project held, and acted on or published, until something was measured. Each was corrected
where it stood. They are listed here because a corrected page does not show that it was ever wrong.

- **That the premise would be tested first.** The milestones were ordered so that "can a model beat a
  simple heuristic?" was answered before the application was built. The agent was ready on 2026-08-12 and
  first scored on 2026-12-15, after everything else, because there was no key to call the model with. The
  answer was yes, and nothing about the order earned that.
  [ADR-0011](adr/0011-a-milestone-that-measures-ends-with-the-number.md) supersedes the reasoning.
- **That the rubric was complete.** It never said what a stale test is. The first prompt got 1 of 6 right,
  and the gap was in our definition, not in the model ([ADR-0009](adr/0009-the-rubric-names-a-stale-test.md)).
- **That a missing fact can be reported as "no".** The bundle told the agent that a diff did not touch the
  code under test when the pipeline could not tell, and let it read old passes as evidence about a new
  change. Both now say what is not known (#335).
- **That the test's own source carries the signal in a product race.** [taxonomy.md](taxonomy.md) said so from
  the first day. 26 of the 39 scored fixtures carry that source, and without it no label changed. The history
  is what moves that quadrant.
- **That our own specs were a fair demonstration.** The header of each planted failure named its class, and
  the agent reads comments. Three live verdicts on them proved nothing. No published number came from those
  specs, and the headers were moved out before CI called the model (#340).
- **That the failure modes behaved as written.** The table in
  [architecture.md](architecture.md#failure-modes-and-degradation) was written before the pipeline and not
  checked by triggering it until #84. It promised less confidence without a history, which nothing does, and
  it left out the hanging request, the stale comment and the truncated artifact listed above.
- **That the diff limit was 20,000 characters.** That is the first of two cuts. The model has never read more
  than 12,000.

## Ethical and practical caveats

- **The output is advisory.** It is a prioritisation aid for a human reviewer, not a verdict.
  Every comment carries the measured accuracy of the classifier that produced it, so
  nobody mistakes it for one.
- **Automation bias is a real risk.** A confident wrong classification is worse than no
  classification, because it redirects attention. This is why `alternativeHypothesis` is mandatory
  on a root cause stated below 0.7 confidence and why `risks` is a required field on fix
  suggestions.
- **It is not a substitute for fixing flaky tests.** A system that makes flakiness comfortable to
  live with can entrench it. The report counts the failures that were already failing before the
  run, and lists them as flaky debt with the date each became unstable. That date is only as old as
  the history restored for the run: on a pull request it is the default branch's cache, at most 50
  runs per test by default, so months of flakiness can read as weeks. The report states it and
  stops there. It does not say a failure is unrelated to the change, nothing fails a build over
  debt, and a test that passed this run is not listed however flaky it was before.
