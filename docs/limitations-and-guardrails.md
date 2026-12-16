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
| Fix suggestions are never applied                    | **enforced** | `agents/fix-suggestion.ts` exports two functions, both of which return objects. There is no apply step to switch off, which is stronger than one that is — `tests/unit/guardrails.test.ts` asserts the module's whole export list, and that a full run writes exactly two files: `report.md` and `otel-spans.json`.                                                                  |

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

Measured, published in `eval/report.md`, and expected:

- **`app_code + intermittent` is the most consequential quadrant, and a weak one.** A missed
  product race gets rerun until green and ships. The agent gets 8 of 9 development fixtures right
  there and the baseline 2, so a fork PR, which only has the baseline, is where this bites.
- **Nothing scores a root cause or a suggested fix.** The golden dataset labels who owns a failure and how
  it behaves, not why it happened. The accuracy in a report's footer covers the verdicts alone, and the
  footer says so. The threshold means the verdict behind a hypothesis is usually right; the hypothesis can
  still be wrong.
- **Intent that only the diff can show.** A stale test and a regression differ in whether the product
  changed on purpose. The rubric calls a test stale when the diff replaces or withdraws a contract it
  uses, and the agent gets 5 of 6 such development fixtures right. Where the diff does not show the
  intent it guesses: it calls a regression in input validation a stale test in 3 samples of 5.
- **Infrastructure failures next to a suspicious diff.** When the commit moved a default URL to a host
  whose certificate has expired, the agent blames the commit in 3 samples of 5. On the three
  development fixtures of this kind it gets 1 right, and the first prompt got all 3.
- **Confidence is not automatically trustworthy.** See the calibration section of
  [eval-methodology.md](eval-methodology.md#4-confidence-calibration). Measured, it orders answers better
  than chance and is not the observed rate: the calibration error is 0.194. Treat the number as a sortable
  hint, not a probability.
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
- **A diff over 20,000 characters is cut before the model reads it**, and the report says how long it was.
  The measured signals are computed from every changed file, so they hold. What changed in the files past
  the cut is not shown, and the cut follows the order git prints files in, not what matters to the test.
- **A comment can give the answer away.** The agent reads the failing test's source, comments included. A
  comment that explains a known failure hands it the verdict, and the report then looks better than the
  classifier is. This repository's own specs did that until #340, and a test now keeps the labels out of them.

## Security posture

**Threat model.** The realistic adversary is a contributor opening a PR from a fork with hostile
content in test names, assertion messages, source comments, or diff hunks — all of which flow
into a prompt.

| Concern                               | Position                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secrets in fork PRs                   | GitHub does not expose secrets to fork-triggered workflows. That is correct and is not worked around. `pull_request_target` is **not** used — it would run untrusted code with a write-scoped token.                                                                                                                                                                                                                                                                                                                                           |
| Degraded mode on forks                | With no API key the pipeline runs the baseline heuristic only and the report says so explicitly. A fork's token is read-only, so that report is uploaded as the `triage-report` artifact rather than posted as a comment. Not yet tried with a real fork.                                                                                                                                                                                                                                                                                      |
| Prompt injection                      | Untrusted text is delimited, capped, and introduced as data by `agents/sanitise.ts`; harness markers are escaped out of content so nothing can close its own block. Output is schema-constrained, so the model can emit enum values and bounded strings, not instructions.                                                                                                                                                                                                                                                                     |
| Hidden text in evidence               | Bidirectional overrides and zero-width characters are removed, not escaped. Their only use here is to make a line render as something other than what it says — to the reviewer of the input first, then to the reader of the report that quotes it.                                                                                                                                                                                                                                                                                           |
| Injection impact ceiling              | Nothing executes agent output. The worst outcome is a wrong label and a misleading comment.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Markdown/HTML injection in the report | Agent output is escaped before rendering, so injected content cannot forge report structure or embed hidden markers.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Data leaving the repository           | Source files and diff hunks are sent to the Anthropic API whenever the agent runs live. This repository's CI sends something only when a maintainer asks, with the `triage: live` label or the `live_triage` input. What has been sent from a maintainer's machine is the golden dataset, the demo, three failures of #255, seven of #344 and seven of `main` on 2026-12-15, all of them public. This is stated in the README and is the one genuine data-egress path. Private forks should not enable the agent job without understanding it. |
| Secret leakage into prompts           | A secret-pattern scrub runs over every untrusted field before it enters a prompt, and before the length cap is applied so a credential cannot be sliced past its own pattern. One pattern list, shared with the cassette writer. Best-effort, not a guarantee. A source file is opened only where its path says it is: no path that leaves the checkout, and no symbolic link, so a pull request cannot point a file at the job's own environment.                                                                                             |
| Untrusted text in spans               | `otel-spans.json` holds identifiers, counts, enums and numbers only. Run id, commit and branch must look like identifiers and pass the secret scrub, or are recorded as `[withheld]`. Failures are recorded by class, never by message. Tested against a hostile title.                                                                                                                                                                                                                                                                        |
| Token scope                           | Least privilege on the triage job: `pull-requests: write`, `contents: read`. No `actions: write`, no `packages`, no org scope. The one `contents: write` in any workflow is the wiki publish, on `main` only.                                                                                                                                                                                                                                                                                                                                  |

## Operational limitations

- **Cache write contention.** Concurrent runs can lose a history update. Mitigation: only the
  `main` job writes history; PR jobs read. Documented in ADR-0004.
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
- **Non-determinism in the eval gate.** Asked again, the model would not answer every fixture the same way,
  so the classifier's own eval is mildly flaky. That is why the gate uses a confidence lower bound
  and five samples per fixture. In CI it replays recorded answers, so it is stable there and says
  nothing about what the model would answer today. Acknowledged irony.
- **Rate limits.** A run with many failures serialises behind API rate limits. Concurrency is
  capped at 4, and the budget stops dispatch on a long tail, listing what it never reached.
- **A model fallback is only partly accounted for.** On the PR-comment path a refused call can be
  answered by a second model inside the same request. The call's span carries both the requested
  and the answering model, and its tokens and cost are the answering attempt's. A declined attempt
  before it is not counted, though it may be billed: the API reports it only inside
  `usage.iterations`, which the transport does not read, so the usage ledger never sees it. The
  token budget is checked against one attempt, not two. The comment's footer names the first
  call's model even when a later call fell back. No such answer has been recorded from a live run; the
  evaluation path does not fall back at all.
- **A request that timed out is costed at zero.** The usage ledger records every request, but a
  request with no response carries no usage, so it is recorded at zero tokens. That is right for a
  rate limit or a 4xx, which the API does not bill. It can be wrong for a connection that dropped
  after the server had done the work, and nothing on this side can tell the two apart.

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
