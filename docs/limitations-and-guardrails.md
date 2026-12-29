# Limitations & guardrails

An honest account of what this system cannot do, what it is not allowed to do, and where it will
be wrong. This page is a deliverable, not a disclaimer.

## Capability guardrails

Each of these is either **enforced today** — by a lint rule, a token scope, or a test that fails
when it is broken — or **planned**, with the issue that lands it. The distinction is in the table
rather than in a reader's head, because a guardrail nobody has built yet reads exactly like one
that works, and a document that blurs the two is the wrong document to be publishing in a project
about honest reporting.

| Guardrail                                            | Status       | How                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Agents never modify the working tree                 | **enforced** | The pure agent modules cannot import `fs` or `child_process` at all — `eslint.config.js` fails the build on it, and `tests/unit/lint-guardrails.test.ts` feeds the config an actual violation, because a rule that silently does nothing passes as loudly as one that works.                                                                                        |
| The pipeline cannot fail the build on its own errors | **enforced** | The flakiness-analysis and agent jobs are `continue-on-error: true`. What turns CI red is the repository's own checks — hygiene, PR title, static analysis, the test jobs and the eval gate — never a triage stage.                                                                                                                                                 |
| The action keeps these rules in another repository   | **enforced** | `scripts/action.ts` refuses `pull_request_target`, writes the history on the default branch only and nothing into the checkout. `action.yml` takes the API key from its own input alone, and blanks what else would start a paid run. `tests/unit/action.test.ts` holds each, and `.github/workflows/action.yml` runs the action on a project that is not this one. |
| Agents never approve or merge                        | **enforced** | The workflow's token is scoped `contents: read, pull-requests: write` on that job and `contents: read` globally. It cannot approve its own pull requests or merge one.                                                                                                                                                                                              |
| Cost cannot run away                                 | **enforced** | `TokenBudget` is checked before dispatch against a real `count_tokens` call, one budget per run, and charged what the API billed, from the same usage ledger the footer prints. Once it refuses a call the orchestrator stops dispatching, and every test it never reached appears in the report as `not-dispatched` rather than as silence.                        |
| Agents never push, tag, or open PRs                  | **enforced** | `agents/git.ts` hands out one read, `diff`, and holds the client in a closure, so there is no field to reach through and no cast that recovers one. Lint makes it the only module allowed to import `simple-git`, and `tests/unit/lint-guardrails.test.ts` checks that by feeding the config a violation rather than by trusting the config's shape.                |
| Fix suggestions are never applied                    | **enforced** | `agents/fix-suggestion.ts` exports two functions, both of which return objects. There is no apply step to switch off, which is stronger than one that is — `tests/unit/guardrails.test.ts` asserts the module's whole export list, and that a run through triage writes nothing but its reports and `otel-spans.json`.                                              |

## The bug that is left in on purpose

TaskFlow's optimistic reorder applies responses in the order they **arrive** and never checks that
an arriving response is the newest one. Two drags in quick succession, with the first response
landing last, leave the list showing the server's order as of the _first_ drag — the second is
visibly undone, and a refresh brings it back because the server had it all along.

It is `app_code` + `intermittent`, the hard quadrant, and it is the failure this whole project is
built to classify. Documented in `tests/e2e/README.md` with the exact interleaving, pinned by a
test that fails if somebody fixes it, and reproducible on demand under `SENTRA_CHAOS` (#47) rather
than by a sleep in a spec. The point is that the classifier has to work it out from a trace, not
that the bug is a secret.

To see it, run `SENTRA_CHAOS=284549 npm run dev` and drag two tasks less than about 198ms apart.
`SENTRA_CHAOS=<seed>` delays API responses on a seeded schedule, and the same seed always gives the same
delays. The generator advances once for each delayed request, board loads included, so which delays a pair
of drags gets depends on how many requests came first. Under `npm run dev`, which loads the board twice,
this seed delays the first reorder by 199ms and the second by 1ms. A production build loads it once and
gets 397ms, then 199ms. The seed was measured in a browser, not chosen, and a test pins both sequences. It
is off by default, and a test asserts that too.

## What the system genuinely cannot do

- **It cannot reproduce a failure.** It reads a trace after the fact. It cannot rerun a test in
  isolation, bisect, or check whether a fix works. Every root cause is a hypothesis.
- **It cannot see runtime state.** No heap, no logs beyond what the reporter captured, no network
  timeline. If the evidence is not in the report, the diff, or the source, it does not exist.
- **The classifier is not shown the page.** Playwright saves what was on the screen when an end-to-end test failed, as text,
  in `error-context.md`. CI keeps the file, the analysis takes the page out of it, and of the prompts in use only fix suggestion is given it. For
  `complete-the-first.spec.ts` that text settles the verdict: the "Completed" filter is pressed, so the test
  clicked a filter and not a task. The agent is not told either that the next test in that file does the same
  through the task's own row and passes: it is given the tests that ran before, in the same worker. A prompt that
  is given the page was measured and is [not in force](eval-methodology.md#what-the-page-did) (#425): it lost a fixture, and
  all five answers about this test quoted the pressed filter without seeing that the test had pressed it. A second one,
  with the explanation beside the page, [lost nothing and is not in force either](eval-methodology.md#what-the-note-did) (#428): two answers of
  five saw it, and the rule asked for three. A third one was given the steps of the test as well, out of Playwright's trace, with the
  element each one acted on. All five answers named the cause, and it [is not in force](eval-methodology.md#what-the-steps-did) (#431)
  because it lost a fixture. A person does get the steps: they are in the report, in the section of each failed
  end-to-end test, and it says that the classifier was not shown them. The root-cause agent is given them (#438). What ran after a test is still not sent.
- **It takes right steps for a right test.** The root-cause agent sees which element each step of an end-to-end test acted on. It does not
  see a step that is missing. For a test that deletes a task and never confirms it, all five answers say that the
  application fails to delete ([what the steps did for root cause](eval-methodology.md#what-the-steps-did-for-root-cause)).
- **It often explains code it was not shown.** The root-cause agent is given the source of the files a
  stack trace names, and an end-to-end failure names none: its stack stops at the spec. The agent then
  works from the diff, the test and the error, and its prompt tells it that the source is missing. A rule
  that chooses application files for such a failure is written and is not in force. Whether it helps is not
  known: the answers that compare the two were bought on 2026-12-16, and nobody marked them
  ([agent-design.md](agent-design.md#when-the-stack-names-no-application-file), #355). Even then a chosen file is a
  guess, and the defect can be in a file that was not chosen.
- **It cannot see history it was not given.** History lives in a CI cache. A cache miss (first run
  on a branch, eviction, expiry) means every test looks new, and the `determinism` axis degrades
  to within-run retry evidence only. The context bundle says so in those words rather than leaving
  the absence to be inferred — "no history" alone invites absence to be read as stability, which
  turns every uncached run into a page of confident `deterministic`.
- **It cannot detect flakiness on a single run.** Flakiness is a property of a distribution.
  One run with one failure carries almost no intermittency signal.
- **How well it does in another repository is not known.** It [runs there as an action](use-it.md) since #454. The prompts and the
  dataset come from TaskFlow's failures and this test stack, and every figure on this page is of them. The report says so in its
  footer when it is about another repository. What is known is [two dozen failures](#in-a-repository-that-is-not-this-one) of one
  other suite. A small thing goes with it: the `.json` files under `agents/replay/cassettes/` and `eval/*/answers/`, and `eval/*/sheet.md`, where this
  repository keeps recorded answers, are left out of the diff everywhere.

## Where it will be wrong

The numbers are from the development slice, 39 fixtures with five samples each. They are published in
[`eval/report.md`](../eval/report.md) and [`eval/ablation.md`](../eval/ablation.md), and
[eval-methodology.md](eval-methodology.md#what-the-agent-scores) says how to read them. Triage runs on
`claude-haiku-5-5` since #397, and the figures are of that model unless the text names another.

| Measured                                                    | Triage agent         | Baseline heuristic |
| ----------------------------------------------------------- | -------------------- | ------------------ |
| Both axes right                                             | 92.3% [79.7–97.3]    | 35.9% [22.7–51.6]  |
| `owner` right                                               | 97.4% [86.8–99.5]    | 46.2% [31.6–61.4]  |
| `determinism` right                                         | 94.9% [83.1–98.6]    | 84.6% [70.3–92.8]  |
| Hard quadrant, `app_code` + `intermittent`                  | 11 of 11             | 2 of 11            |
| Fixtures that got more than one answer in five samples      | 4 of 39              | none, it is fixed  |
| Cost of one classification, at the standard rate            | $0.0012              | $0                 |
| Cost of a real failure, triage only / with all three agents | about $0.002 / $0.13 | $0                 |

So about one verdict in thirteen is wrong on one axis or both here. **Do not expect that rate of a failure the
prompt has not seen.** These are the fixtures the prompt was written against and the model was chosen on. On the 15
held-out ones this model gets 73.3% [48.0–89.1], about one in four wrong. The last row is
[from two live runs](agent-design.md#what-a-failure-costs), and is higher because a real failure comes with a
larger diff than a fixture.

**Known failure patterns**, the ones that cost most first:

- **`app_code + intermittent` is the most consequential quadrant, and the baseline is weak there.** A
  missed product race gets rerun until green and ships. The agent gets all 11 development fixtures right
  and the baseline 2. On the held-out ones it misses one of four. A fork PR only has the baseline, and so does every run here that nobody asked to be
  live, so that is where this bites.
- **Nothing scores a root cause or a suggested fix.** The golden dataset labels who owns a failure and how
  it behaves, not why it happened. Root causes were read once, 230 of them on 23 failures, to
  [decide on the steps](eval-methodology.md#what-the-steps-did-for-root-cause). That compares two prompts. It is not an accuracy. The accuracy in a report's footer covers the verdicts alone, and the
  footer says so. The verdict behind a hypothesis is usually right; the hypothesis can still be wrong. And the
  threshold holds almost nothing back now: at 0.40 every `app_code` verdict of the development slice is explained,
  4 of the 108 wrongly blamed on the application.
- **A suggested fix can have no patch, or a name nobody confirmed.** The agent may use a name only if it stands in the evidence. When an assertion fails on
  an element that it found, Playwright records that element and not the page, so the name of a button beside it is often missing. Then the
  suggestion says so and has no patch. A name that is read off the text of a row is used without proof that it is a label. All 25 such patches
  worked on [the failures it was measured on](eval-methodology.md#what-the-names-did), and the prompt was written with those in view.
- **A verdict without a ⚠️ is not a confirmed one.** The mark is there when the root cause says that it contradicts the verdict. Of 55
  recorded answers on failures that are not the application's, 27 say so, all of them where a step acted on the wrong element. The
  other 28 leave it open or explain a defect that is not there. Only `app_code` verdicts get a root cause, so no other verdict can have the mark.
- **A right verdict for a wrong reason.** The score compares labels and not reasons. The fixture made from
  `complete-the-first.spec.ts` has 20 recorded answers, from both models, and all 20 say `test_code`, which is
  right. None of them names the cause. They go by the locator that timed out, or by the order of the list, at a
  confidence of 0.40 to 0.60. Live, the same failure got `test_code` at 0.45 on #410 and `app_code` at 0.40 on #419, the
  least confident verdict of each run. The second was explained as well, 0.40 being the threshold, and the
  checks its fix proposes both pass when tried, which points at the product once more.
- **Intent that only the diff can show.** A stale test and a regression differ in whether the product
  changed on purpose. The rubric calls a test stale when the diff replaces or withdraws a contract it
  uses, and the agent gets all 7 such development fixtures right. Where the diff does not show the
  intent it guesses: it calls a regression in input validation a stale test in all five samples.
- **Infrastructure failures next to a suspicious diff.** On the three development fixtures of this kind it gets 2
  right. It finds the owner each time, and calls a port that the previous job still holds intermittent. The larger
  model got 1 of the 3, because it also blamed a commit for an expired certificate.
- **An answer that is too long.** 14 of 200 first replies on the development slice had a `reasoning` over the 400
  characters that fit, and were asked for again. The larger model did that once. After three tries the failure is
  listed as `unclassified`. That has not been seen, but in the ablation one correction out of 30 was too long as well.
- **Confidence is not automatically trustworthy.** See the calibration section of
  [eval-methodology.md](eval-methodology.md#4-confidence-calibration). Measured, it orders answers better
  than chance and is not the observed rate: AUROC is 0.739 and the calibration error 0.284. The larger model was
  better at this, 0.887 and 0.219. Treat the number as a sortable hint, not a probability.
- **It leans on two inputs, and either can be missing.** Without the diff the agent gets 64.1% right
  instead of 92.3%, and a first commit, a shallow clone or a failed `git` call leaves it without one.
  Without the history it gets 79.5%, and 6 of the 11 product races instead of all. With only the error message it
  is no better than the baseline, 38.5% against 35.9%. After a cache miss every
  verdict is made that way. The report says when either is missing, but nothing in the pipeline lowers the
  agent's stated confidence to match.
- **Misleading history is a known trap.** A test flaky for 200 runs that today fails for a new,
  deterministic reason invites `intermittent`. The history file stores no commit for a run, so the
  agent is told that and reasons from the cause instead. Of the 3 such development fixtures it gets
  `determinism` right on 2 and `owner` on 2, both on one. Without the history it gets `determinism` right on all 3.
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
  finding's section says how much was cut. The notice at the top of the report appears only past 20,000.
- **It is not shown recorded answers of a model.** The files that `agents/recordings.ts` lists are left out of the patch: a recording
  holds a whole old request, with a diff that is not this one. The model is told how many files that was, and so is the
  job log. They count as changed files in the measured signals. For a test that fails because a recording changed, that number is
  all it gets. A fixture of the golden dataset is not on the list, so a pull request that adds one still shows it, labels included.
- **A comment can give the answer away.** The agent reads the failing test's source, comments included. A
  comment that explains a known failure hands it the verdict, and the report then looks better than the
  classifier is. This repository's own specs did that until #340, and a test now keeps the labels out of them.

### In a repository that is not this one

Sentra runs in [playwright-ecommerce-framework](https://github.com/AKogut/playwright-ecommerce-framework/pull/182) since 2026-12-22:
a Playwright suite in three browsers for an application that is deployed somewhere else. Two dozen of its failures were triaged that
day, on `claude-haiku-5-5` under `triage.v2`. The right answers were known before, because every failure was made on purpose.

| Failures                                                                          | Answers | Both right | `owner` | `determinism` |
| --------------------------------------------------------------------------------- | ------- | ---------- | ------- | ------------- |
| 12 in CI, 4 problems in 3 browsers. [The diff][outside] has the cause of each     | 24      | 24         | 24      | 24            |
| 12 against a broken application. The diff has nothing to do with them, no history | 36      | 14         | 14      | 36            |
| The same 12, after three green runs                                               | 36      | 0          | 14      | 0             |

[outside]: https://github.com/AKogut/playwright-ecommerce-framework/pull/183
[elsewhere]: eval-methodology.md#what-the-second-try-did

- **The first row is the easy case.** The diff names the defects it stops expecting, and so do the titles of the tests.
- **A product that lives elsewhere breaks without a commit.** The rubric of `triage.v2` counts earlier passes unless the evidence names a cause that is
  there on every run, and here none does. So a new regression was `intermittent` on its first failing run, although every
  attempt of it failed. The baseline still says that. It is the mistake that gets a regression rerun.
- **`triage.v7` corrects it, where the repository says it holds no product** with `test-paths: .`. It has both answers right on 19 of the 21 known failures
  of this suite after green runs, where `triage.v2` has none, and on all 18 regressions of another ([the result][elsewhere]).
- **It has two prices.** A failure of the product that comes and goes is called a regression on its first run, because nothing in the evidence tells the two apart.
  And a test that was wrong from its first line is still mostly blamed on the product: 19 answers of 60 were right, as before.
- **A test that stops at a wait** never blamed the product, in none of the 30 answers about five such failures.
- **The confidence was low where it should be.** On the 12 without a cause in the diff it was between 0.35 and 0.55.
- **`test-paths` corrects a measurement and not a verdict.** The model had the 24 answers of the first row right with it and without it. The
  heuristic had 9 owners of 12 right because it took a changed selector for a change to the product, and 6 once it was told.

One application, one suite and faults of one kind are an example. They say what can go wrong and not how often. The answers cost $0.49 with
those of the tries before them, and are not kept here as those of the studies are.

## Security posture

**Threat model.** The realistic adversary is a contributor opening a PR from a fork with hostile
content in test names, assertion messages, source comments, or diff hunks — all of which flow
into a prompt.

| Concern                               | Position                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Secrets in fork PRs                   | GitHub does not expose secrets to fork-triggered workflows. That is correct and is not worked around. `pull_request_target` is **not** used — it would run untrusted code with a write-scoped token.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Degraded mode on forks                | With no API key the pipeline runs the baseline heuristic only and the report says so explicitly. A fork's token is read-only, so that report is uploaded as the `triage-report` artifact rather than posted as a comment. Not yet tried with a real fork.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Prompt injection                      | Untrusted text is delimited, capped, and introduced as data by `agents/sanitise.ts`; harness markers are escaped out of content so nothing can close its own block. Output is schema-constrained, so the model can emit enum values and bounded strings, not instructions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Hidden text in evidence               | Bidirectional overrides and zero-width characters are removed, not escaped. Their only use here is to make a line render as something other than what it says — to the reviewer of the input first, then to the reader of the report that quotes it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Injection impact ceiling              | Nothing executes agent output. The worst outcome is a wrong label and a misleading comment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Markdown/HTML injection in the report | Agent output is escaped before rendering, so injected content cannot forge report structure or embed hidden markers. The interactive report escapes every value in its template, and its policy allows only its own style and script.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Data leaving the repository           | Source files and diff hunks are sent to the Anthropic API whenever the agent runs live. This repository's CI sends something only when a maintainer asks, with the `triage: live` label or the `live_triage` input. What has been sent from a maintainer's machine is the golden dataset, the demo, failures of this repository's own CI (#255, #344, and `main` on 2026-12-15), nine failures of the dataset with files of `app/` for #355, a made-up project, 24 failures of [another suite](#in-a-repository-that-is-not-this-one), and the failures made for the studies, which are under `eval/*-study/failures`. CI has sent the failures of the runs a maintainer asked for: of #350, #353, #410, #419, #443, #451 and of `main` on 2026-12-21. All of it is public. This is stated in the README and is the one genuine data-egress path. Private forks should not enable the agent job without understanding it. |
| Secret leakage into prompts           | A secret-pattern scrub runs over every untrusted field before it enters a prompt, and before the field's length cap is applied so a credential cannot be sliced past its own pattern. A diff over 20,000 characters is cut once before that, and the cut never lands inside a secret. One pattern list, shared with the cassette writer. Best-effort, not a guarantee. A source file is opened only where its path says it is: no path that leaves the checkout, and no symbolic link, so a pull request cannot point a file at the job's own environment.                                                                                                                                                                                                                                                                                                                                                                |
| Secrets in the report                 | Both reports search every string of the run with the same patterns before they cut, split or escape any of it: titles, names of branches and projects, errors, steps, and what the models wrote. What is found reads `[redacted]`. Best-effort as well: a credential of a shape the list does not have is printed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Untrusted text in spans               | `otel-spans.json` holds identifiers, counts, enums and numbers only. Run id, commit and branch must look like identifiers, or are recorded as `[withheld]`, and go through the secret scrub, which leaves `[redacted]`. Failures are recorded by class, never by message. Tested against a hostile title.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Token scope                           | Least privilege on the triage job: `pull-requests: write`, `contents: read`. No `actions: write`, no `packages`, no org scope. The one `contents: write` in any workflow is the wiki publish, on `main` only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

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
- **One verdict may stand for several browsers.** The same failure of a test in several Playwright projects is triaged once, and a wrong verdict is
  then wrong for all of them. The report says which project it was reached on. The model is not told how the test did in the others.
- **A very long report is cut in the comment.** GitHub takes 65,536 characters in one. With 400 failures,
  354 kept their row. The steps of the tests go before any finding does. The whole report is `report-full.md` in the `triage-report` artifact, which is kept
  for 30 days.
- **Non-determinism in the eval gate.** Asked again, the model would not answer every fixture the same way,
  so the classifier's own eval is mildly flaky. That is why the gate uses a confidence lower bound
  and five samples per fixture. In CI it replays recorded answers, so it is stable there and says
  nothing about what the model would answer today. Acknowledged irony.
- **Rate limits.** A run with many failures serialises behind API rate limits. Concurrency is
  capped at 4, and the budget stops dispatch on a long tail, listing what it never reached.
- **An API that fails part of the way leaves gaps.** When no call of a run is answered, the baseline
  classifies. When some are, the others are listed as `unclassified` and the baseline is not asked, because
  a report that mixed two classifiers could quote the accuracy of neither.
- **An API that does not answer takes time to give up on.** A request has four minutes and a call has four
  tries, so a run against a silent API ends in about 17 minutes. One that answered and then stopped is given up on after four
  calls in a row without a reply. No run starts a call after 15 minutes. What was never reached is listed with the reason. This is
  arithmetic and a simulation, and has not been seen in CI.
- **A model fallback is only partly accounted for.** On the PR-comment path a refused call can be
  answered by a second model inside the same request. The call's span carries both the requested
  and the answering model, and its tokens and cost are the answering attempt's. A declined attempt
  before it is not counted, though it may be billed: the API reports it only inside
  `usage.iterations`, which the transport does not read, so the usage ledger never sees it. The
  token budget is checked against one attempt, not two. The comment's footer names every model that
  answered, and does not say which of them was a fallback. No such answer has been recorded from a live run; the
  evaluation path does not fall back at all.
- **A request that timed out is costed at zero.** The usage ledger records every request, but a
  request with no response carries no usage, so it is recorded at zero tokens. (A request that already
  failed at `count_tokens` was never sent, and is not recorded.) That is right for a
  rate limit or a 4xx, which the API does not bill. It can be wrong for a connection that dropped
  after the server had done the work, and nothing on this side can tell the two apart.

## What we got wrong

Beliefs this project held, and acted on or published, until something was measured. Each was corrected
where it stood. They are listed here because a corrected page does not show that it was ever wrong. The
[retrospective](retrospective.md) has the larger bets, the ones that held included.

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
  the first day. 26 of the 39 scored fixtures carry that source. Without it no label changed on the first model, and two
  did on the one in use, one of them a product race. The history is what moves that quadrant: 5 of 11.
- **That our own specs were a fair demonstration.** The header of each planted failure named its class, and
  the agent reads comments. Three live verdicts on them proved nothing. No published number came from those
  specs, and the headers were moved out before CI called the model (#340).
- **That the failure modes behaved as written.** The table in
  [architecture.md](architecture.md#failure-modes-and-degradation) was written before the pipeline and not
  checked by triggering it until #84. It promised less confidence without a history, which nothing does, and
  it left out the hanging request, the stale comment and the truncated artifact listed above.
- **That the diff holds the change under test and nothing else.** A commit that records answers has old requests in its patch, each with a diff
  of its own. In a live run on `main` three verdicts leaned on a change to the application, and the commit had none.
  That change was in a deleted recording, which was all of the patch that fitted (#441). No published number is
  affected: they come from fixtures, which bring their own diff.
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
