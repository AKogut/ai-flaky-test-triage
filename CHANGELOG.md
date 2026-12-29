# Changelog

Generated from [Conventional Commits](https://www.conventionalcommits.org/) on `main` by
`npm run changelog`. Everything between the markers below is regenerated — edit the commit
messages, not this file.

Release notes on GitHub carry this changelog **plus the headline numbers from `eval/report.md`**.
The version number describes the software; the accuracy figure describes how much to trust it, and
publishing one without the other would be half a release note. See
[`docs/branching-strategy.md`](docs/branching-strategy.md).

Tooling churn (`build`, `ci`, `chore`) is deliberately omitted. Those types are required by
commitlint because a well-formed history needs them, but they are not release notes.

<!-- changelog:start -->

## Unreleased

_No user-facing changes since v1.10.1._

## v1.10.1 — 2026-12-29

### Fixes

- **agents:** a batch that was paid for is not lost or paid for again ([#515](https://github.com/AKogut/ai-flaky-test-triage/pull/515))
- **agents:** paths with brackets, groups, + and @ in a stack ([#510](https://github.com/AKogut/ai-flaky-test-triage/pull/510))
- **agents:** the buttons of the interactive report keep the focus ([#508](https://github.com/AKogut/ai-flaky-test-triage/pull/508))
- **agents:** what got past the redaction and the escapes ([#514](https://github.com/AKogut/ai-flaky-test-triage/pull/514))
- **ci:** capture, e2e and dev say what is there ([#513](https://github.com/AKogut/ai-flaky-test-triage/pull/513))
- **ci:** the action reads the change in a job that runs in a container ([#511](https://github.com/AKogut/ai-flaky-test-triage/pull/511))
- **ci:** the type check builds a project after those it imports ([#516](https://github.com/AKogut/ai-flaky-test-triage/pull/516))
- **flakemetry:** what a Playwright report says that was not read ([#512](https://github.com/AKogut/ai-flaky-test-triage/pull/512))

### Documentation

- an interactive report to open on the project site ([#506](https://github.com/AKogut/ai-flaky-test-triage/pull/506))
- what the pages say about a failing API, the prompts and what was sent ([#509](https://github.com/AKogut/ai-flaky-test-triage/pull/509))

## v1.10.0 — 2026-12-28

### Features

- **ci:** the comment links to the interactive report ([#501](https://github.com/AKogut/ai-flaky-test-triage/pull/501))

## v1.9.1 — 2026-12-28

### Fixes

- **agents:** both reports search all they print for secrets ([#497](https://github.com/AKogut/ai-flaky-test-triage/pull/497))

## v1.9.0 — 2026-12-28

### Features

- **agents:** an interactive HTML report beside the Markdown one ([#492](https://github.com/AKogut/ai-flaky-test-triage/pull/492))
- **ci:** the action and the command write the interactive report ([#493](https://github.com/AKogut/ai-flaky-test-triage/pull/493))

## v1.8.1 — 2026-12-28

### Fixes

- **agents:** the title of a test in several browsers fits its row ([#487](https://github.com/AKogut/ai-flaky-test-triage/pull/487))

## v1.8.0 — 2026-12-28

### Features

- **agents:** a rubric for a product that lives elsewhere, not in force yet ([#465](https://github.com/AKogut/ai-flaky-test-triage/pull/465))
- **agents:** one finding for a failure in several browsers ([#470](https://github.com/AKogut/ai-flaky-test-triage/pull/470))
- **agents:** rules for a product that lives elsewhere, in force ([#469](https://github.com/AKogut/ai-flaky-test-triage/pull/469))
- **eval:** the rule for a second try at a product elsewhere ([#468](https://github.com/AKogut/ai-flaky-test-triage/pull/468))

### Fixes

- **agents:** a run ends when the model stops answering part-way ([#480](https://github.com/AKogut/ai-flaky-test-triage/pull/480))
- **agents:** a thrown object keeps the report, and a branch name is text ([#482](https://github.com/AKogut/ai-flaky-test-triage/pull/482))
- **agents:** a timeout keeps the reason that an earlier attempt gave ([#478](https://github.com/AKogut/ai-flaky-test-triage/pull/478))
- **ci:** the run of an older commit leaves the comment alone ([#481](https://github.com/AKogut/ai-flaky-test-triage/pull/481))
- **flakemetry:** a test that passed is never reported as failing ([#479](https://github.com/AKogut/ai-flaky-test-triage/pull/479))

### Documentation

- **docs:** the wiki has every decision record ([#483](https://github.com/AKogut/ai-flaky-test-triage/pull/483))
- **eval:** the rubric for a product elsewhere, measured and not in force ([#467](https://github.com/AKogut/ai-flaky-test-triage/pull/467))

## v1.7.0 — 2026-12-22

### Features

- **ci:** the page, the error and test-paths for a suite of its own ([#462](https://github.com/AKogut/ai-flaky-test-triage/pull/462))

## v1.6.0 — 2026-12-22

### Features

- **ci:** a GitHub Action for other repositories ([#456](https://github.com/AKogut/ai-flaky-test-triage/pull/456))

### Fixes

- **flakemetry:** read the reports of a project with the usual settings ([#455](https://github.com/AKogut/ai-flaky-test-triage/pull/455))

## v1.5.0 — 2026-12-21

### Features

- **agents:** fix suggestion reads names from the page and guesses none ([#450](https://github.com/AKogut/ai-flaky-test-triage/pull/450))
- **agents:** the report marks a verdict that its root cause contradicts ([#446](https://github.com/AKogut/ai-flaky-test-triage/pull/446))
- **eval:** a fix changes the test when the hypothesis blames it ([#448](https://github.com/AKogut/ai-flaky-test-triage/pull/448))

## v1.4.0 — 2026-12-21

### Features

- **agents:** root cause is given the steps of the test ([#440](https://github.com/AKogut/ai-flaky-test-triage/pull/440))
- **agents:** the steps of the test for root cause, in a version that is not in force ([#439](https://github.com/AKogut/ai-flaky-test-triage/pull/439))

### Fixes

- **agents:** recorded answers are left out of the diff a model reads ([#442](https://github.com/AKogut/ai-flaky-test-triage/pull/442))

## v1.3.0 — 2026-12-21

### Features

- **agents:** the element each step acted on, for a version that is not in force ([#432](https://github.com/AKogut/ai-flaky-test-triage/pull/432))
- **agents:** the page at the failure, for a prompt that asks for it ([#426](https://github.com/AKogut/ai-flaky-test-triage/pull/426))
- **agents:** the page explained beside the page, for a version that is not in force ([#429](https://github.com/AKogut/ai-flaky-test-triage/pull/429))
- **agents:** the steps of a failed test in the report ([#435](https://github.com/AKogut/ai-flaky-test-triage/pull/435))

### Documentation

- **docs:** why one verdict of the live run went wrong ([#424](https://github.com/AKogut/ai-flaky-test-triage/pull/424))
- **eval:** the page did not earn its place in triage ([#427](https://github.com/AKogut/ai-flaky-test-triage/pull/427))
- **eval:** the page explained beside the page falls one answer short ([#430](https://github.com/AKogut/ai-flaky-test-triage/pull/430))
- **eval:** the steps name the cause and cost one fixture ([#433](https://github.com/AKogut/ai-flaky-test-triage/pull/433))

## v1.2.0 — 2026-12-18

### Features

- **agents:** a run may read 500,000 input tokens by default ([#417](https://github.com/AKogut/ai-flaky-test-triage/pull/417))

### Documentation

- **docs:** the first live run with the larger budget ([#420](https://github.com/AKogut/ai-flaky-test-triage/pull/420))
- **docs:** what a change to dependabot.yml sets off ([#419](https://github.com/AKogut/ai-flaky-test-triage/pull/419))

## v1.1.0 — 2026-12-17

### Features

- **dataset:** a captured fixture carries the run context ([#407](https://github.com/AKogut/ai-flaky-test-triage/pull/407))
- **eval:** the answers of the source study, waiting for their marks ([#404](https://github.com/AKogut/ai-flaky-test-triage/pull/404))
- **eval:** the held-out slice confirms the smaller model, just ([#403](https://github.com/AKogut/ai-flaky-test-triage/pull/403))
- **eval:** the rule that confirms the smaller model, before the run ([#401](https://github.com/AKogut/ai-flaky-test-triage/pull/401))
- **root-cause:** choose source for an end-to-end failure, not yet on ([#402](https://github.com/AKogut/ai-flaky-test-triage/pull/402))
- **triage:** triage runs on the smaller model ([#406](https://github.com/AKogut/ai-flaky-test-triage/pull/406))

### Refactoring

- **agents:** a model for each agent, all three still the same ([#405](https://github.com/AKogut/ai-flaky-test-triage/pull/405))

### Documentation

- **docs:** the issue form no longer links to Discussions ([#408](https://github.com/AKogut/ai-flaky-test-triage/pull/408))
- **docs:** the multi-step experiment will not be run, and why ([#409](https://github.com/AKogut/ai-flaky-test-triage/pull/409))
- **docs:** the source study ends without a result ([#410](https://github.com/AKogut/ai-flaky-test-triage/pull/410))
- **docs:** what a failure costs on the models in use, measured ([#411](https://github.com/AKogut/ai-flaky-test-triage/pull/411))

## v1.0.0 — 2026-12-16

### Features

- **agents:** root cause and fix suggestion run on confident verdicts ([#352](https://github.com/AKogut/ai-flaky-test-triage/pull/352))
- **eval:** a smaller model loses nothing, at 1/27 of the cost ([#398](https://github.com/AKogut/ai-flaky-test-triage/pull/398))
- **eval:** estimate, cap and batch the agent's ablation ([#350](https://github.com/AKogut/ai-flaky-test-triage/pull/350))
- **eval:** ready the agent's ablation to be recorded ([#357](https://github.com/AKogut/ai-flaky-test-triage/pull/357))
- **eval:** score a smaller model by a rule set before it answers ([#386](https://github.com/AKogut/ai-flaky-test-triage/pull/386))
- **eval:** score the triage agent against the baseline ([#338](https://github.com/AKogut/ai-flaky-test-triage/pull/338))
- **eval:** the ablation says what the agent's context is worth ([#367](https://github.com/AKogut/ai-flaky-test-triage/pull/367))
- **eval:** the agent clears the accuracy floor on 39 fixtures ([#365](https://github.com/AKogut/ai-flaky-test-triage/pull/365))
- **prompts:** triage.v2, with a rule for stale tests ([#339](https://github.com/AKogut/ai-flaky-test-triage/pull/339))

### Fixes

- **agents:** a cut diff no longer hides changed files ([#349](https://github.com/AKogut/ai-flaky-test-triage/pull/349))
- **agents:** a cut never leaves half a private key in the prompt ([#387](https://github.com/AKogut/ai-flaky-test-triage/pull/387))
- **agents:** a measured signal is right or it is an error ([#381](https://github.com/AKogut/ai-flaky-test-triage/pull/381))
- **agents:** a signed-in run triages with the agent ([#341](https://github.com/AKogut/ai-flaky-test-triage/pull/341))
- **agents:** a suggested fix lists its risks one per line ([#368](https://github.com/AKogut/ai-flaky-test-triage/pull/368))
- **agents:** nothing a model or a stranger writes shapes the report ([#379](https://github.com/AKogut/ai-flaky-test-triage/pull/379))
- **agents:** one agent's text cannot pass for a part of the next prompt ([#393](https://github.com/AKogut/ai-flaky-test-triage/pull/393))
- **agents:** send a response schema the API accepts ([#333](https://github.com/AKogut/ai-flaky-test-triage/pull/333))
- **agents:** the report says when evidence was cut ([#348](https://github.com/AKogut/ai-flaky-test-triage/pull/348))
- **agents:** the token budget is the ceiling it says it is ([#389](https://github.com/AKogut/ai-flaky-test-triage/pull/389))
- **agents:** when the API does not answer, the baseline does ([#390](https://github.com/AKogut/ai-flaky-test-triage/pull/390))
- **ci:** nothing is lost quietly while nobody is watching ([#380](https://github.com/AKogut/ai-flaky-test-triage/pull/380))
- **ci:** the comment describes the last push, and its notices are true ([#388](https://github.com/AKogut/ai-flaky-test-triage/pull/388))
- **ci:** the first run works in any folder and never costs money ([#378](https://github.com/AKogut/ai-flaky-test-triage/pull/378))
- **eval:** record cassettes for a sign-in profile ([#330](https://github.com/AKogut/ai-flaky-test-triage/pull/330))
- **flakemetry:** the run history is a third smaller ([#369](https://github.com/AKogut/ai-flaky-test-triage/pull/369))
- **server:** bind to 127.0.0.1, so no other program answers ([#344](https://github.com/AKogut/ai-flaky-test-triage/pull/344))
- **tests:** no unit test can reach the model ([#332](https://github.com/AKogut/ai-flaky-test-triage/pull/332))
- **tests:** specs no longer tell the agent their answer ([#342](https://github.com/AKogut/ai-flaky-test-triage/pull/342))

### Documentation

- a new example in the README, and docs that match the code ([#346](https://github.com/AKogut/ai-flaky-test-triage/pull/346))
- bring the docs in line with the Pages site and flaky debt ([#322](https://github.com/AKogut/ai-flaky-test-triage/pull/322))
- **docs:** the clean clone, measured after the review ([#395](https://github.com/AKogut/ai-flaky-test-triage/pull/395))
- **docs:** the docs say what the code was seen to do ([#382](https://github.com/AKogut/ai-flaky-test-triage/pull/382))
- **docs:** the README fits a thirty-second reader ([#392](https://github.com/AKogut/ai-flaky-test-triage/pull/392))
- **docs:** the README shows a comment CI posted with all three agents ([#356](https://github.com/AKogut/ai-flaky-test-triage/pull/356))
- **docs:** what the numbers showed about our own assumptions ([#394](https://github.com/AKogut/ai-flaky-test-triage/pull/394))

### Tests

- **e2e:** two specs press Move up through the shared helper ([#353](https://github.com/AKogut/ai-flaky-test-triage/pull/353))

## v0.5.0 — 2026-12-06

### Features

- list flakemetry:analyze and agents:analyze as available in help ([#312](https://github.com/AKogut/ai-flaky-test-triage/pull/312))
- make capture refuse flags it does not understand ([#318](https://github.com/AKogut/ai-flaky-test-triage/pull/318))
- refuse unknown and malformed flags in the two analyze commands ([#313](https://github.com/AKogut/ai-flaky-test-triage/pull/313))
- show the failures that are older than the run as flaky debt ([#309](https://github.com/AKogut/ai-flaky-test-triage/pull/309))
- write the demo's report with the pipeline's report writer ([#319](https://github.com/AKogut/ai-flaky-test-triage/pull/319))
- **eval:** batch, estimate and a spending cap for the agent run ([#298](https://github.com/AKogut/ai-flaky-test-triage/pull/298))

### Fixes

- **eval:** the help states the defaults the parser applies ([#295](https://github.com/AKogut/ai-flaky-test-triage/pull/295))

### Documentation

- say in the wiki that the report lists flaky debt ([#315](https://github.com/AKogut/ai-flaky-test-triage/pull/315))
- **docs:** bring the docs and wiki back in line with the code ([#296](https://github.com/AKogut/ai-flaky-test-triage/pull/296))

### Tests

- wait for the stored task before reading the database ([#311](https://github.com/AKogut/ai-flaky-test-triage/pull/311))

## v0.4.0 — 2026-11-27

### Features

- **dataset:** captured failures from the quadrants that had none ([#286](https://github.com/AKogut/ai-flaky-test-triage/pull/286))
- **eval:** add the context-ablation harness and its baseline control ([#285](https://github.com/AKogut/ai-flaky-test-triage/pull/285))
- **otel:** one usage ledger behind every token count ([#283](https://github.com/AKogut/ai-flaky-test-triage/pull/283))
- **otel:** optional local Jaeger, fed by an opt-in OTLP export ([#287](https://github.com/AKogut/ai-flaky-test-triage/pull/287))

### Fixes

- **deps:** a clean npm install leaves the lockfile as it found it ([#282](https://github.com/AKogut/ai-flaky-test-triage/pull/282))

## v0.3.0 — 2026-11-23

### Documentation

- **docs:** a 60-second tour, and the demo as a GIF ([#262](https://github.com/AKogut/ai-flaky-test-triage/pull/262))

## v0.2.0 — 2026-11-23

### Features

- **agents:** the first scored run uses claude-opus-5-5 ([#249](https://github.com/AKogut/ai-flaky-test-triage/pull/249))

### Fixes

- **agents:** a refusal on the PR-comment path really falls back ([#253](https://github.com/AKogut/ai-flaky-test-triage/pull/253))
- **agents:** the report says each finding once ([#255](https://github.com/AKogut/ai-flaky-test-triage/pull/255))
- **agents:** untrusted text is read in linear time, results unchanged ([#259](https://github.com/AKogut/ai-flaky-test-triage/pull/259))
- **tests:** a busy laptop no longer times out what CI passes ([#256](https://github.com/AKogut/ai-flaky-test-triage/pull/256))
- **tests:** the #49 budget is enforced where it was set, on CI ([#258](https://github.com/AKogut/ai-flaky-test-triage/pull/258))

### Documentation

- **docs:** the README screenshot shows the comment as it is posted now ([#257](https://github.com/AKogut/ai-flaky-test-triage/pull/257))
- **docs:** the README shows a comment the pipeline actually posted ([#250](https://github.com/AKogut/ai-flaky-test-triage/pull/250))

## v0.1.0 — 2026-11-23

### Features

- **agents:** a fix suggestion that cannot be applied ([#189](https://github.com/AKogut/ai-flaky-test-triage/pull/189))
- **agents:** a hypothesis, and two refusals that matter more ([#188](https://github.com/AKogut/ai-flaky-test-triage/pull/188))
- **agents:** add cassette record and replay for model calls ([#142](https://github.com/AKogut/ai-flaky-test-triage/pull/142))
- **agents:** add Classification, RootCause and FixSuggestion schemas ([#106](https://github.com/AKogut/ai-flaky-test-triage/pull/106))
- **agents:** add the model client every call goes through ([#140](https://github.com/AKogut/ai-flaky-test-triage/pull/140))
- **agents:** assemble the context bundle, and split it by trust ([#145](https://github.com/AKogut/ai-flaky-test-triage/pull/145))
- **agents:** every way the output got worse, said at the top ([#196](https://github.com/AKogut/ai-flaky-test-triage/pull/196))
- **agents:** fence, cap and scrub untrusted text before it reaches a prompt ([#143](https://github.com/AKogut/ai-flaky-test-triage/pull/143))
- **agents:** git access agents cannot write through ([#186](https://github.com/AKogut/ai-flaky-test-triage/pull/186))
- **agents:** give the classifier the sequence a state leak leaves behind ([#187](https://github.com/AKogut/ai-flaky-test-triage/pull/187))
- **agents:** npm run analyze runs both stages, as the README promised ([#236](https://github.com/AKogut/ai-flaky-test-triage/pull/236))
- **agents:** npm run demo, on a clean clone, with no key ([#149](https://github.com/AKogut/ai-flaky-test-triage/pull/149))
- **agents:** one file written, exit zero, and a report either way ([#192](https://github.com/AKogut/ai-flaky-test-triage/pull/192))
- **agents:** the order the budget is spent in ([#190](https://github.com/AKogut/ai-flaky-test-triage/pull/190))
- **agents:** the report, and the line that stops it being read as truth ([#191](https://github.com/AKogut/ai-flaky-test-triage/pull/191))
- **agents:** the triage agent, and the seam that scores it like the control ([#146](https://github.com/AKogut/ai-flaky-test-triage/pull/146))
- **app:** one dev command for the API and the client ([#161](https://github.com/AKogut/ai-flaky-test-triage/pull/161))
- **ci:** a fork pull request gets verdicts, not a page of gaps ([#199](https://github.com/AKogut/ai-flaky-test-triage/pull/199))
- **ci:** catch cassettes that answer questions nobody asks any more ([#151](https://github.com/AKogut/ai-flaky-test-triage/pull/151))
- **ci:** define the npm script contract ([#98](https://github.com/AKogut/ai-flaky-test-triage/pull/98))
- **client:** drag-to-reorder, and the race it is meant to have ([#159](https://github.com/AKogut/ai-flaky-test-triage/pull/159))
- **client:** filter by status, and the ambiguity it makes possible ([#158](https://github.com/AKogut/ai-flaky-test-triage/pull/158))
- **client:** the task lifecycle, with one optimistic path and no others ([#157](https://github.com/AKogut/ai-flaky-test-triage/pull/157))
- **client:** the task list, and a documented selector policy ([#155](https://github.com/AKogut/ai-flaky-test-triage/pull/155))
- **dataset:** add the golden-dataset fixture and label format ([#107](https://github.com/AKogut/ai-flaky-test-triage/pull/107))
- **dataset:** add the golden-dataset hygiene lint ([#115](https://github.com/AKogut/ai-flaky-test-triage/pull/115))
- **dataset:** author the 10 hard-quadrant fixtures ([#111](https://github.com/AKogut/ai-flaky-test-triage/pull/111))
- **dataset:** author the 15 baseline golden-dataset fixtures ([#109](https://github.com/AKogut/ai-flaky-test-triage/pull/109))
- **dataset:** author the 8 adversarial fixtures ([#114](https://github.com/AKogut/ai-flaky-test-triage/pull/114))
- **dataset:** fixtures captured from CI, and the gap stated in words ([#172](https://github.com/AKogut/ai-flaky-test-triage/pull/172))
- **eval:** add confusion matrices, quadrants and grouped breakdowns ([#131](https://github.com/AKogut/ai-flaky-test-triage/pull/131))
- **eval:** add TestRun domain types and Zod schemas ([#102](https://github.com/AKogut/ai-flaky-test-triage/pull/102))
- **eval:** add the non-LLM baseline classifier ([#110](https://github.com/AKogut/ai-flaky-test-triage/pull/110))
- **eval:** add the run-eval CLI and commit the first report ([#135](https://github.com/AKogut/ai-flaky-test-triage/pull/135))
- **eval:** ask whether the confidence number is worth anything ([#148](https://github.com/AKogut/ai-flaky-test-triage/pull/148))
- **eval:** gate merges on evaluation thresholds ([#138](https://github.com/AKogut/ai-flaky-test-triage/pull/138))
- **eval:** measure the variance instead of pretending it is not there ([#147](https://github.com/AKogut/ai-flaky-test-triage/pull/147))
- **eval:** normalise Playwright JSON reporter output ([#103](https://github.com/AKogut/ai-flaky-test-triage/pull/103))
- **eval:** normalise Vitest JSON reporter output ([#104](https://github.com/AKogut/ai-flaky-test-triage/pull/104))
- **eval:** score classifiers with joint accuracy and Wilson intervals ([#128](https://github.com/AKogut/ai-flaky-test-triage/pull/128))
- **eval:** split the dataset into development and held-out slices ([#137](https://github.com/AKogut/ai-flaky-test-triage/pull/137))
- **flakemetry:** a cache that failed is a warning, not a red pipeline ([#182](https://github.com/AKogut/ai-flaky-test-triage/pull/182))
- **flakemetry:** add FlakySignal and analysis.json schemas ([#105](https://github.com/AKogut/ai-flaky-test-triage/pull/105))
- **flakemetry:** one command from test reports to analysis.json ([#181](https://github.com/AKogut/ai-flaky-test-triage/pull/181))
- **flakemetry:** score how much a test alternates, not how often it fails ([#178](https://github.com/AKogut/ai-flaky-test-triage/pull/178))
- **flakemetry:** the file that carries determinism between two CI jobs ([#176](https://github.com/AKogut/ai-flaky-test-triage/pull/176))
- **otel:** a span per model call, written to otel-spans.json ([#235](https://github.com/AKogut/ai-flaky-test-triage/pull/235))
- **prompts:** give the rubric one copy and make published versions immutable ([#144](https://github.com/AKogut/ai-flaky-test-triage/pull/144))
- **release:** generate the changelog from Conventional Commits ([#100](https://github.com/AKogut/ai-flaky-test-triage/pull/100))
- **server:** reorder by target index, with the race written down ([#154](https://github.com/AKogut/ai-flaky-test-triage/pull/154))
- **server:** seeded latency injection, off unless asked for ([#160](https://github.com/AKogut/ai-flaky-test-triage/pull/160))
- **server:** TaskFlow's API — five routes, one table, no service layer ([#152](https://github.com/AKogut/ai-flaky-test-triage/pull/152))

### Fixes

- **agents:** cover the transport, and stop documenting a parameter that 400s ([#141](https://github.com/AKogut/ai-flaky-test-triage/pull/141))
- **agents:** read the diff in CI, so both classifiers see what changed ([#231](https://github.com/AKogut/ai-flaky-test-triage/pull/231))
- **agents:** the filesystem guardrail covers every agent that exists ([#234](https://github.com/AKogut/ai-flaky-test-triage/pull/234))
- **agents:** the footer said unscored while the baseline was scored ([#229](https://github.com/AKogut/ai-flaky-test-triage/pull/229))
- **agents:** the no-history notice reads as prose, not entity codes ([#237](https://github.com/AKogut/ai-flaky-test-triage/pull/237))
- **app:** npm run dev did not work, and 1378 tests did not notice ([#162](https://github.com/AKogut/ai-flaky-test-triage/pull/162))
- **app:** npm run dev never rendered the page, and the documented race never fired ([#174](https://github.com/AKogut/ai-flaky-test-triage/pull/174))
- **dataset:** four fixtures described a run no reporter can produce ([#179](https://github.com/AKogut/ai-flaky-test-triage/pull/179))
- **deps:** simple-git 4, for advisories 3.36.0 has no patch for ([#208](https://github.com/AKogut/ai-flaky-test-triage/pull/208))
- **docs:** make the repository's claims true again after M3 ([#150](https://github.com/AKogut/ai-flaky-test-triage/pull/150))
- **docs:** say which guardrails are enforced and which are still planned ([#156](https://github.com/AKogut/ai-flaky-test-triage/pull/156))
- **docs:** stop the wiki claiming unbuilt commands work ([#120](https://github.com/AKogut/ai-flaky-test-triage/pull/120))
- **eval:** stop the baseline reading documentation as product source ([#113](https://github.com/AKogut/ai-flaky-test-triage/pull/113))
- **eval:** test the guards nothing was watching, and set a coverage floor ([#139](https://github.com/AKogut/ai-flaky-test-triage/pull/139))
- **eval:** the report and the gate quote today's figures and issues ([#227](https://github.com/AKogut/ai-flaky-test-triage/pull/227))
- **release:** the first release tag no longer empties the changelog ([#246](https://github.com/AKogut/ai-flaky-test-triage/pull/246))
- **tests:** the nested vitest run answers to the hook timeout too ([#245](https://github.com/AKogut/ai-flaky-test-triage/pull/245))

### Documentation

- add architecture, taxonomy, evaluation methodology and ADRs ([cac77dc](https://github.com/AKogut/ai-flaky-test-triage/commit/cac77dcee2b2df2e4e6329e93df80dd2a066a5d7))
- add the social preview and its source ([#211](https://github.com/AKogut/ai-flaky-test-triage/pull/211))
- add wiki source pages and publish script ([98dccc8](https://github.com/AKogut/ai-flaky-test-triage/commit/98dccc82265c4dd5fbf128d6838126320082d63a))
- derive the README status banner from ROADMAP.md ([#101](https://github.com/AKogut/ai-flaky-test-triage/pull/101))
- **ci:** record Evaluation gate as a required check ([#136](https://github.com/AKogut/ai-flaky-test-triage/pull/136))
- **ci:** write down who can merge and gate CI for outside contributors ([#133](https://github.com/AKogut/ai-flaky-test-triage/pull/133))
- **docs:** correct what the wiki says about the flaky specs, before publishing it ([#175](https://github.com/AKogut/ai-flaky-test-triage/pull/175))
- **docs:** describe the system that ships, not the one planned ([#232](https://github.com/AKogut/ai-flaky-test-triage/pull/232))
- **docs:** M6 is done, and the criterion was read out of a job log ([#185](https://github.com/AKogut/ai-flaky-test-triage/pull/185))
- **docs:** M7's nine issues are closed and its criterion is not met ([#195](https://github.com/AKogut/ai-flaky-test-triage/pull/195))
- **docs:** the wiki catches up with what the code does ([#233](https://github.com/AKogut/ai-flaky-test-triage/pull/233))
- **otel:** the docs describe the spans that shipped ([#243](https://github.com/AKogut/ai-flaky-test-triage/pull/243))
- **release:** mark M4 and M5 done, and say where M5 fell short ([#173](https://github.com/AKogut/ai-flaky-test-triage/pull/173))

### Tests

- **agents:** the guardrail section, as tests that would fail ([#193](https://github.com/AKogut/ai-flaky-test-triage/pull/193))
- **agents:** the whole pipeline, end to end, with no network at all ([#194](https://github.com/AKogut/ai-flaky-test-triage/pull/194))
- **e2e:** a deadline that is a guess about a machine ([#170](https://github.com/AKogut/ai-flaky-test-triage/pull/170))
- **e2e:** a row nobody in the file created ([#169](https://github.com/AKogut/ai-flaky-test-triage/pull/169))
- **e2e:** a selector that names two things, and only sometimes ([#167](https://github.com/AKogut/ai-flaky-test-triage/pull/167))
- **e2e:** one TaskFlow per worker, and a report that is checked ([#164](https://github.com/AKogut/ai-flaky-test-triage/pull/164))
- **e2e:** the control group — five flows, written to be beyond reproach ([#165](https://github.com/AKogut/ai-flaky-test-triage/pull/165))
- **e2e:** the spec that is right and fails anyway ([#166](https://github.com/AKogut/ai-flaky-test-triage/pull/166))
- **eval:** pin the reporter contract to committed real output ([#108](https://github.com/AKogut/ai-flaky-test-triage/pull/108))
- **flakemetry:** assert the shape of the signal over twenty-five runs ([#184](https://github.com/AKogut/ai-flaky-test-triage/pull/184))
- **server:** a database per test, and a report the pipeline can read ([#163](https://github.com/AKogut/ai-flaky-test-triage/pull/163))

<!-- changelog:end -->

---

The public surface is the CLI script contract and the `analysis.json` and fixture schemas. Tags before 1.0
mark points worth pointing at, and the milestones between them are in [`ROADMAP.md`](ROADMAP.md).
