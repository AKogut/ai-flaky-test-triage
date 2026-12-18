# Golden dataset

Hand-labelled fixtures. Every metric this project publishes is computed against these files.

Each fixture is two documents:

| File                | Holds                                                                          |
| ------------------- | ------------------------------------------------------------------------------ |
| `<name>.run.json`   | What a classifier sees. Contains nothing about the answer.                     |
| `<name>.labels.json` | Ground truth, the ordered rule that decided it, and the argument for the label. |

They are separate files, loaded by separate functions returning separate types, so feeding the
answer to a classifier requires deciding to do it rather than forgetting not to.

## Authoring

**Label first, then write the payload.** Writing the payload first invites shaping the evidence to
fit a label already in mind.

1. Apply the ordered rules in [`docs/taxonomy.md`](../../docs/taxonomy.md); the first that fires
   decides. Record which one in `ruleApplied`.
2. Write a `justification` that addresses the tempting alternative, not just the verdict. The
   80-character floor exists because a one-line justification almost always means the label was not
   really reasoned about.
3. Keep ground-truth vocabulary out of the payload — `scenario`, test titles, error text, filenames.
   The schema catches structural leakage; only the hygiene lint catches it in prose.
4. Mark genuinely arguable cases `lowConfidenceGroundTruth: true`. They are excluded from headline
   metrics and reported separately rather than quietly resolved in the project's favour.

Use the [dataset fixture issue template](https://github.com/AKogut/ai-flaky-test-triage/issues/new/choose).

## Capturing from a real run

```sh
# Everything that failed, from a directory of reports collected over several runs.
npm run capture -- --history <dir> --all

# One test, from a single report.
npm run capture -- --report results.json --test "part of the title"

# Into a scratch directory instead of this one, to look before anything joins the dataset.
npm run capture -- --report results.json --all --dir scratch
```

A flag the command does not know, or one with no value after it, stops it before it reads or writes
anything.

It writes **payloads only**, and the four steps it prints afterwards are the work: replace the
scenario, trim the source, apply the ordered rules by hand, and record the agent's answers so the reports
can be regenerated. A tool that guessed a
label would turn the dataset into a record of what the pipeline already believes.

CI keeps every run's report as an artifact for fourteen days, so the input is a download:

```sh
gh run download <run-id> -n test-results -D downloads/<n>
cp downloads/<n>/results.json runs/<n>.json
```

A run that was re-run keeps one `test-results` for each attempt, and `gh run download -n` returns one of
them without saying which. Two copies of one report would put runs into the history that never happened. So
download each attempt by its artifact id, from `gh api repos/{owner}/{repo}/actions/runs/<run-id>/artifacts`,
and check that no two reports have the same `stats.startTime`.

Number the files in run order — the command reads the number in the filename — and point `--history` at
`runs`. It reads the JSON files in that directory and does not look inside subdirectories. The signal comes out of what those runs actually did, and it
stops at the run being captured: a history that continued past the failure would describe a future
the classifier could not have seen.

## Captured fixtures

A fixture is `captured` when its `subject.result` came out of a real run rather than out of
somebody's imagination. The rules below apply to them, and each exists because of something that went
wrong the first time one was made.

**Paths are relative to the checkout, everywhere — including inside the error.** Playwright
relativises `file` and nothing else; the stack, the snippet and the message keep the absolute path
of the machine that ran the suite. That path reaches a prompt, then a public pull-request comment,
and it makes a fixture specific to whoever captured it. `normalisePlaywrightReport` strips it when
given a `repositoryRoot`, and `npm run test:e2e` gives it one.

**Test sources are captured without their comments, and the lines around an assertion carry none.**
A comment in a spec is the author's argument about the failure, and the author knew the answer.
Keeping them in `testSource` would hand a classifier the label in prose that no word list can catch
— and the same applies to `error.snippet`, which quotes the few lines around the failure. That one
cannot be stripped: in production the agent really does see whatever comments are there, and a
fixture cleaned of them would be easier than the input the pipeline gets. So the fix is at the
source. A deliberately flaky spec is explained in [`tests/e2e/README.md`](../../tests/e2e/README.md),
which nothing captures, and its own comments say only what it covers.

**A spec is named after the behaviour it covers, never after the defect it demonstrates.** The file
path is part of what a classifier sees. A spec called `reorder-race.spec.ts` gives the answer away,
and a model that gets it right from the filename has learned nothing that generalises.

**Every derived field is one production could have produced.** `flakinessScore` and
`consecutiveFailures` are computed from the fixture's own `statusHistory` by the same functions
`flakemetry-lib` uses, and `eval:lint` fails if a committed fixture disagrees with them.

That check exists because the alternative had already happened. Before the scoring function existed
(#58), synthetic fixtures carried hand-picked scores: two fixtures with the identical history
`PPPPPPPFFF` carried `0.03` and `0.29`, which no definition produces both of. A dataset scored by a
rule production does not use measures the fixtures rather than the classifier.

**And a run the reporters could have produced.** `eval:lint` also fails when a fixture's
`statusHistory` does not end with the run being triaged, or when it claims the run passed on a later
attempt while recording the run as failed.

The second of those had happened four times, all in the hard quadrant. `flakyWithinRun` is derived
from the final attempt having succeeded, so `failed` beside "passed on a later attempt: yes" is not
a rare combination but an impossible one — and the context bundle renders both facts a line apart,
so the classifier was being handed a contradiction on the cases the dataset is hardest on. Their
justifications had said "which is why the retry passed" all along; the status was what disagreed.

**A fixture whose run ended green is still a fixture.** A test that only got there on a retry is
selected for triage by its own clause in `selectForTriage`, and it is the clearest intermittency
evidence a single run can carry — the alternation happened where the pass/fail sequence cannot show
it.

**The tests that ran before it are captured with it.** `runContext` holds what ran earlier in the same
worker, written by the function the pipeline uses, so a fixture asks the question the agent gets in a real
run ([ADR-0008](../../docs/adr/0008-run-level-context-is-the-worker-sequence.md)). It is absent when the
report does not say which worker ran the test or when it started, and in every fixture captured before #396.
The titles and paths in it are read by `eval:lint` like the rest of the payload.

**The page is captured with it.** `error.page` is what the browser showed when the test failed, out of Playwright's
`error-context.md` ([ADR-0013](../../docs/adr/0013-triage-is-not-shown-the-page.md)). The fixtures are older than the
field, so on 2026-12-18 the suite was run again and the pages were added to them. A page was taken only from a failure of the same
test with the same error message, the port, the day and the wording of Playwright's own call log aside. Every such failure of a test gave the
same page, in up to five runs. Nothing else in a fixture changed. 16 of the 22 end-to-end fixtures have one. The other six:

- `board-host-name-does-not-resolve`, `oversized-body-answered-with-a-500`, `second-server-finds-its-port-taken` and
  `saved-browser-profile-already-in-use` failed again, and Playwright saved no page: the browser was not on one.
- `requested-browser-was-never-installed` had no browser at all.
- `stored-status-read-before-the-write-answered` would have one. Its spec has been corrected since and does not fail, so there
  is nothing to take it from.

A synthetic fixture has none, and none is written by hand: a page that somebody composed would say what its author knew.

**So are the steps of the test.** `error.steps` is what the test did, in order, with the element each step acted on, out of
Playwright's trace (#431). They were added on 2026-12-18 by the same rule as the page, and from a failure that also gave the same page,
to the byte. Where several runs fit, the steps are those of the first. All 16 fixtures with a page have them, and two without one:
`board-host-name-does-not-resolve` and `oversized-body-answered-with-a-500`. The test of `second-server-finds-its-port-taken` and
that of `saved-browser-profile-already-in-use` failed before their first step.

## Target composition

Shares are specified in [`docs/eval-methodology.md`](../../docs/eval-methodology.md). The dataset is
deliberately weighted towards cases that defeat the obvious shortcuts, so a high headline number
cannot be produced purely by easy fixtures.
