# Architecture

## Design constraint that shapes everything

**Nothing runs persistently.** Every component is a function invoked by a CLI script that exits.
State between runs is a file — carried by the CI cache or a job artifact. There is no server, no
queue, no listener, no hosted database.

This is not a simplification for its own sake. A triage system that only ever runs once per CI
job has no reason to be a service, and making it one would add an availability problem, a
deployment problem, and a credentials problem to a system whose entire job takes seconds.
The constraint also produces the strongest property of the project: a reviewer can clone it and
run the whole thing.

## Component map

```mermaid
flowchart LR
    subgraph sut["System under test"]
        APP["TaskFlow<br/>React + Express + SQLite"]
        TESTS["Vitest + Playwright"]
    end

    subgraph pipeline["Analysis pipeline"]
        FM["flakemetry-lib"]
        TRIAGE["Triage agent"]
        RC["Root-cause agent"]
        FIX["Fix-suggestion agent"]
        REPORT["Report writer"]
    end

    subgraph harness["Quality harness"]
        DATASET["Golden dataset"]
        BASELINE["Baseline heuristic"]
        METRICS["Metrics + calibration"]
    end

    APP --> TESTS
    TESTS -->|results.json| FM
    FM -->|analysis.json| TRIAGE
    TRIAGE -->|"app_code + confident"| RC
    RC --> FIX
    TRIAGE --> REPORT
    RC --> REPORT
    FIX --> REPORT

    DATASET --> TRIAGE
    DATASET --> BASELINE
    TRIAGE --> METRICS
    BASELINE --> METRICS
```

## Data flow, stage by stage

### 1. Test execution → `results.json`

Playwright's JSON reporter and Vitest's JSON reporter emit different shapes. Both are normalised
into a single internal `TestRun` type at the boundary, defined in the `contracts/` workspace. In the pipeline the
normaliser is the only place that reads reporter-specific fields, beyond one check in `scripts/analyze.ts` of
which reporter wrote the file, so a Playwright major bump breaks one file, loudly, with a
Zod error — not silently, three stages downstream.

A report names files as the machine that ran the suite saw them: Playwright from its `testDir`, Vitest by an
absolute path. `contracts/reporters/suite-home.ts` turns both into paths of the repository, for the checkout that
reads the report and for another one, such as a container's. Where a Playwright run has several projects, a title
starts with its project, `[mobile] › cart › …`, because one test can fail on one of them alone. When it fails the same way on several,
the report has [one finding](agent-design.md#orchestration) for them.

A result is what the runner made of it. A `test.fail()` that failed has passed, and one that passed has failed. A test that
`maxFailures` cut short is a skipped one. A Vitest test that passed when it was retried still has the message it failed with,
and that is how it is known to be flaky: Vitest's report has no attempts.

```ts
type TestRun = {
  runId: string
  commitSha: string
  branch: string
  startedAt: string // ISO 8601
  durationMs: number
  source: 'playwright' | 'vitest' | 'synthetic' // diagnostic only — nothing branches on it
  results: TestResult[]
}

type TestResult = {
  testId: string // stable: file path + full title
  title: string
  file: string
  project?: string // Playwright only, and only in a run with several
  status: 'passed' | 'failed' | 'timedOut' | 'skipped'
  attempts: number
  flakyWithinRun: boolean // an earlier attempt failed and a later one passed
  durationMs: number
  workerIndex?: number // Playwright only — ADR-0008
  startedAt?: string // Playwright only — ADR-0008
  outsideTests?: true // not a test: a file that did not load, a hook that threw, a server that did not start
  error?: {
    message: string
    stack?: string
    snippet?: string
    expected?: string
    actual?: string
    page?: string // Playwright only: what the browser showed, as an accessibility tree
    steps?: string // Playwright only: what the trace says the test did
  }
  annotations: string[]
}
```

### 2. `results.json` + history → `analysis.json`

`flakemetry-lib` merges the current run against `.flakemetry/history.json` and emits per-test
signal:

```ts
type FlakySignal = {
  testId: string
  flakinessScore: number // 0..1, recency-weighted share of transitions that changed
  consecutiveFailures: number
  totalRuns: number // runs ever, not runs retained
  firstSeenAt: string
  lastPassedAt: string | null
  statusHistory: string // e.g. "PPPFPFPPF" — most recent last, capped
  isNew: boolean // first run in which this test exists
  unstableSince?: string // start of the oldest unstable run of the current stretch, before this run
}
```

`unstableSince` is read from the history as it stood before this run. A run is unstable when the
test failed, timed out or was flaky within it. Walking back from the newest earlier run, skips are
stepped over and the stretch ends after `halfLife` passes in a row, the number after which the score
forgets. The key is absent when the stretch holds no unstable run, so a new test or a cache miss
never carries it. The report lists the tests that carry it as flaky debt; the classifier is never
shown the field.

#### The score

A **transition** is a run with a run before it to differ from, and the score is the share of
transitions that changed the outcome, each weighing `0.5 ^ (age / halfLife)` with age counting back
from the newest. The half-life defaults to 10 runs — the question a report answers is whether a test
is unstable _now_, and a test that thrashed a month ago and has been solid since should not read as
flaky today.

Three consequences, and they are the reason it is defined this way rather than as a failure rate:

- `FFFFFFFF` scores **0**. Nothing changed, so nothing alternated. A test that fails every run is
  broken, not flaky, and scoring it high would put every genuine regression into the `intermittent`
  bucket — the one mistake the two-axis taxonomy exists to prevent. It falls out of the definition
  rather than needing a rule.
- `PFPFPFPF` scores **1**, at any length.
- As the half-life grows the weights flatten, and in the limit the score is exactly the plain
  alternation rate. That is deliberate: it is what the dataset fixtures were scored with before the
  real definition existed, so recency weighting was the only thing that moved when they were
  rescored.

What one half-life of quiet leaves depends on how much history came before it. A test with only ten runs on
record, all alternating, scores **0.37** after ten passes. The quiet runs are transitions too, so they enter
the denominator without entering the numerator, and there is little old weight to hold the score up. A test
that alternated for fifty runs scores **0.52**, which is the half the name suggests. After forty quiet runs both
are at 0.03.

The curve that makes the two axes worth having is a regression, not a flaky test. Ten passes then
twelve failures scores `0 … 0, 0.13, 0.12, 0.10, … 0.04`: it **spikes** when the test breaks and
then decays as it keeps failing, because a test that keeps failing has stopped alternating. Read on
the run it broke, that looks flaky. Read across twenty-two runs, it is plainly a regression — and
`consecutiveFailures` climbs to 12 while the score falls, which is the pair of numbers that says
so.

Skipped runs are dropped before scoring — a skip produced no evidence, and reading it as "did not
fail" invents an alternation on both sides of it, so a quarantined test would score as the flakiest
in the suite. A run that was flaky _within itself_ counts as a transition even in first position: it
failed and passed without needing a neighbour, and that is the only alternation the status string
cannot express.

`isNew` is read from the history as it stood **before** the run, never derived from the merged
history — the cap evicts a test's earliest entries, and with a small enough cap every test in the
suite would read as new.

#### The history file

`.flakemetry/history.json` is the only artifact here that is written by a machine, read by a later
version of the same machine, and never looked at by anyone. It stores what the scoring reads and
nothing else — errors, stacks and snippets belong to the run that produced them:

```ts
type History = {
  schemaVersion: number
  tests: Record<
    string, // deriveTestId(file, title)
    {
      firstSeenAt: string
      totalRuns: number // runs ever recorded, not entries retained
      entries: {
        runId: string
        at: string // the run's start time
        status: 'passed' | 'failed' | 'timedOut' | 'skipped'
        flakyWithinRun: boolean
      }[] // oldest first
    }
  >
}
```

**The merge rule**, in full:

1. Every result in the run becomes one entry against its `testId`.
2. An entry already carrying this `runId` is **replaced**, not duplicated. GitHub keeps `run_id`
   stable across "re-run all jobs", so appending would double a test's apparent stability every
   time somebody retried a build. Where several results of one run share a `testId`, the entry has the worst of them: nothing
   tells them apart, and a failure must not go on record as a pass.
3. Tests in the history and not in the run are untouched. Absence has too many innocent causes —
   sharding, a `--grep` filter, a suite that failed to start — and recording it as a status would
   inject invented alternations into the signal.
4. `firstSeenAt` only ever moves earlier, and `totalRuns` counts every run the test has been
   recorded in. Both are stored rather than derived from `entries`, because the cap evicts from the
   front: a test first seen in March would otherwise start reporting itself as new, and every test
   that has run more than the cap would report the cap for ever — telling a reader weighing a score
   that a year of history and a fortnight of it are equally evidenced.
5. Entries are ordered by run start time, not by arrival, so a job for an older commit finishing
   late cannot make its result the most recent one. `consecutiveFailures` reads the tail of that
   order.
6. The oldest entries beyond the cap are dropped. The cap defaults to 50 runs per test — several
   times the scoring half-life, so the cap does not shape the score. It does not bound the file by
   itself, because a deleted test is never dropped: on 2026-12-16 the file was 16 MB for 3,628 tests,
   and 0.1 MB once compressed in the cache.

`flakyWithinRun` is retained per entry because it cannot be recovered from `status`. A test that
fails on attempt 1 and passes on attempt 2 is recorded green; store only the status and a test that
does that on _every_ run reads back as `PPPPPP` — scored as the most stable test in the suite when
it is the least.

Writes are atomic (write temp, rename) so an interrupted job cannot leave a truncated file. A
missing file is an empty history, not an error; a file that exists and cannot be understood **is**
an error, because treating it as empty would hide the one symptom that says something is writing
the file wrongly.

#### The command

```
npm run flakemetry:analyze [-- --report <path>… --root <path> --history <path> --out <path> --cap <runs> --half-life <runs> --write-history]
```

Defaults to reading both `results.json` and `results-unit.json` when they exist — a default that is
absent is a suite that did not run in this job, while a path somebody typed and got wrong is a
mistake worth stopping for. The two are analysed separately against the same history and their
results concatenated rather than merged into a single `TestRun` first, because a merged run would
need one value for `source` and there is no honest one.

`--cap` is how many runs of history are kept for each test, and `--half-life` is how many runs it
takes an old result to count half as much. This command and `agents:analyze` accept `--flag value`
and `--flag=value`, and an unknown or malformed flag stops the command with exit 2 before it reads
anything.

**History is written only with `--write-history`.** ADR-0004 confines writes to `main`, and
read-only is the direction for a flag to be forgotten in: a default that persisted would have every
pull-request job contribute its own branch's failures to the history that judges the next one.

**It exits 0 when tests failed.** The command describes a run, and a run full of failures is the
case it exists for. A non-zero exit would stop the pipeline exactly where it should be producing its
most useful output, and CI already knows the suite went red from the suite.

**A history it cannot use does not stop it.** Cache eviction is an expected operating condition, and
so is the truncated file a killed job used to leave behind: the command continues with an empty
history, records `historySource: "unreadable"` on the document, and says in the log that every test
now reads as new and `determinism` rests on within-run retries alone. Only a problem with the file's
contents degrades — a permission error or a full disk still fails, because swallowing those would
hide a real fault behind a warning. A run allowed to write history replaces the unusable file.

`historyAvailable` says the signal is thin; `historySource` says whose problem that is. A cache that
missed is Tuesday. A cache that was there and unreadable means something is writing the file wrongly
— and the two produce identical output otherwise, right down to a pipeline that looks like it is
working.

When CI supplies no `GITHUB_RUN_ID`, the run's identity is a hash of the reports rather than
anything drawn from the clock or the process. `mergeRun` keys idempotency on `runId`, so a local id
that moved between invocations would append a second entry for every test and double the history —
the exact double-counting the id exists to prevent.

### 3. `analysis.json` → agent inputs

The orchestrator takes every test that failed, timed out or was flaky within this run, and never a skipped one
(`selectForTriage` in `contracts/analysis.ts`). For each it assembles a **context bundle**:

| Field                                        | Source                                   | Why the agent needs it                                                                          |
| -------------------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Error message + stack                        | test report                              | primary evidence                                                                                |
| Code snippet at failure                      | test report                              | distinguishes assertion from infrastructure failure                                             |
| Flakiness score + status history             | flakemetry-lib                           | separates deterministic from intermittent                                                       |
| `isNew`, `consecutiveFailures`               | flakemetry-lib                           | a brand-new always-failing test is a different story                                            |
| The pull request's `git diff`                | `agents/git.ts` (read-only `simple-git`) | separates app regression from test drift                                                        |
| Whether the diff touches the file under test | derived                                  | the single strongest heuristic signal                                                           |
| Test source                                  | filesystem                               | missing waits, shared state; in the [ablation](../eval/ablation.md) no label changed without it |
| Tests that ran before it in the same worker  | test report                              | a state leak's culprit usually passed — ADR-0008                                                |

`agents/context.ts` assembles it, and three things about how are load-bearing.

**It is pure** — no filesystem, no git, no network; callers read paths and pass the contents in —
which is what makes it unit-testable without a repository and what makes the ablation study cheap:
removing a context field is removing an option, not rewiring a pipeline. Enforced by lint, and the
lint is itself tested by feeding it a violation.

**It splits the bundle by trust rather than by convenience.** Numbers this pipeline computed —
flakiness, streaks, retries, and whether the diff touched the code under test — are stated plainly,
because a contributor cannot forge them. Every string that came out of the repository goes through
`agents/sanitise.ts` and is fenced as data. The prompt says which half is which, so the model has
somewhere to stand when the prose and the numbers disagree.

**Whether the diff touches the code under test** is derived from the stack trace first — the
application frames the failure passed through — and from the `Board.spec.ts` → `Board.ts` naming
convention second. Both are always used, and either can answer `yes`. The convention
earns its place by carrying the signal in the case the stack cannot, a locator timeout with no
application frame at all, which is exactly when the answer matters most. Path comparison is
suffix-on-a-segment-boundary: reporters emit absolute paths while diff headers are
repository-relative, so equality would make the strongest signal in the bundle silently always
false. The changed paths come from the diff's headers, or from git itself when the diff is not whole, because it had to be cut or
recorded answers were left out of it: the headers that are left would report every other file as untouched (#347, #441).

When the stack names no product code and the diff does change some, the signal says **not established** rather
than `no`. (A diff that changes no product file is a plain `no`.) An API test
that fails on an assertion is the usual case: its stack holds only the spec and the runner, so a diff
that rewrites the route it calls used to be reported as not touching the code under test (#335). The
history gets the same treatment. It stores no commit for a run, and the bundle says so, because a pass
from before the change is not evidence about the change.

Per [ADR-0006](adr/0006-single-shot-agents-no-loop.md) there is no loop in which a model can go
and find what it was not given, so the ceiling on classifier accuracy is set here rather than in
the prompt.

### 4. Agents → `report.md`

Up to three single-shot LLM calls for each test, described in [agent-design.md](agent-design.md). No loop, no
scratchpad, no tool use beyond the structured-output schema. The orchestrator handles fan-out,
concurrency limit, token budget and partial failure; retries are in `agents/model-client.ts`.

Triage runs on every test selected above. Root cause and fix suggestion run on the `app_code` verdicts at or above
the confidence threshold in `eval/metrics.json`, which counts only when it was derived for the triage
prompt in use; otherwise both stay off and the log says so. They are also given the source of the code
the failure ran through, which triage is not, and root cause the steps of a failed end-to-end test. `agents/assembly.ts` picks it, and `npm run demo` and
`cassettes:check` put their runs together with the same code.

Without credentials the triage call is replaced by the baseline heuristic, and the report says which
classifier produced it. The other two agents have no baseline, so they do not run. In this repository's
CI that is the usual case: a live run costs money, so the job gets the key only on a pull request
labelled `triage: live` or in a manual run with the `live_triage` input. `SENTRA_LIVE=1` says that
credentials exist where the environment cannot show them, which is the case after `ant auth login`.

[`docs/assets/pr-comment.md`](assets/pr-comment.md) is a report all three agents wrote, on six failures of
one CI run. [One real report](example-report.md) shows it as it was posted, and says how it was made.

Beside the report, `agents:analyze` writes `otel-spans.json`: one span for the run and one per
model call, described in [agent-design.md](agent-design.md#spans). `--spans <path>` moves it, as
`--out` moves the report. `--html <path>` writes the [interactive report](adr/0018-the-interactive-report-is-a-reporter-of-its-own.md) as
well, and a fault in that one is a line in the log and nothing more. CI uploads all of it in the `triage-report` artifact with `report.md` and
`analysis.json`. A run with nothing to triage writes neither file. Sending the same spans to a local
Jaeger as well is optional and off by default; see
[Optional: view spans in Jaeger](agent-design.md#optional-view-spans-in-jaeger).

```
npm run agents:analyze [-- --analysis <path> --root <path> --tests <glob>… --out <path> --html <path> --spans <path> --budget <tokens> --concurrency <calls>]
```

`--budget` is the input tokens the run may spend, and `--concurrency` is how many model calls are in
flight at once. Both are whole numbers of 1 or more.

### 5. `report.md` → PR comment

A workflow step reads the file and calls `actions/github-script`. Comments are **upserted**: the
step looks for a previous comment carrying a hidden marker (`<!-- sentra:report -->`) and edits
it in place instead of appending a new one on every push. When a later push has nothing to triage, the same
comment says so.

On a pull request from a fork this step cannot post: GitHub gives that run a read-only
`GITHUB_TOKEN`. The report is still written and uploaded as the `triage-report` artifact, and the
job's `continue-on-error` keeps the refusal out of the build's status. Not yet tried with a real
fork.

### In another repository

[`action.yml`](../action.yml) runs stages 2 to 5 for a repository that is not this one
([ADR-0016](adr/0016-other-repositories-use-it-as-an-action.md)). The tool stays in the directory GitHub unpacked it to, where its
prompts and its scores are, and `--root` tells both commands where the code under test is. `scripts/action.ts` turns the inputs
into their arguments, and everything they write goes into the runner's temporary directory.
[Use it in your repository](use-it.md) is for whoever sets it up.

## State between runs

| What                   | Where                                                                                              | Why                                                    |
| ---------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Test-run history       | `actions/cache`, written by `main` only and restored by every branch                               | Survives across runs; cache is keyed, unlike artifacts |
| Golden dataset         | Committed to the repo                                                                              | It is source, not state                                |
| Recorded LLM cassettes | Committed under `agents/replay/cassettes/`: the golden dataset, its ablation and the demo run      | Makes the demo reproducible                            |
| Eval scores            | Committed to `eval/report.md` and `eval/metrics.json`, the baseline's to `eval/baseline-report.md` | Regressions become visible in the diff                 |
| OTel spans             | `otel-spans.json`, in the `triage-report` job artifact                                             | Diagnostic only, disposable                            |

**Concurrency hazard:** two PR runs finishing at once both read the same history and both write.
The loser's update is lost. Mitigations, in order of preference: (a) only the `main` branch job
writes history, PR jobs read-only; (b) merge-on-write rather than overwrite; (c) accept it and
document it. Option (a) is what ships — see ADR-0004. It settles the race between two writers. A
`main` run that was replaced while it waited still leaves a
[gap](limitations-and-guardrails.md#operational-limitations).

## Failure modes and degradation

The pipeline never fails the build because of its own problems: both analysis jobs are
`continue-on-error`. Inside them it degrades, and stops only when there is nothing sound to report.

Every row below was triggered on 2026-12-16 (#84), through the real `agents:analyze` and
`flakemetry:analyze`. Where the model had to fail, the real SDK client talked to a local stub that returned
the error, so nothing was sent to the API. The last column names the test that keeps the row true, and
"none" means that only the manual run has shown it.

**The model**

| Failure                                     | What happens                                                                                                                                                                                              | Test                                                                                                                               |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| No credentials                              | Exit 0. The baseline classifies every failure, the report says so and quotes the baseline's accuracy. This is every CI run nobody asked to be live. On a fork PR the report is an artifact, not a comment | `run.test.ts`, "a run with no model"                                                                                               |
| Rate limit or server error, then an answer  | Retried with backoff, and the verdict is used                                                                                                                                                             | `model-client.test.ts`, "transient failures"                                                                                       |
| Rate limit or server error every time       | Four requests, then that test is `unclassified`, with the error as its reason. Exit 0                                                                                                                     | `pipeline.test.ts`, "when one call fails"                                                                                          |
| Key rejected (401), bad request (400)       | One request a call, no retry, `unclassified`                                                                                                                                                              | `model-client.test.ts`, "does not retry a malformed request"                                                                       |
| API accepts the request and never answers   | Each request is given up on after four minutes, and the call after four of them                                                                                                                           | none                                                                                                                               |
| No call of the run is answered              | After four failed calls the rest are not made. The baseline classifies every failure, and the report says so, gives the first error and quotes the baseline's accuracy. Exit 0                            | `pipeline.test.ts`, "when no call is answered"; `run.test.ts`, "has the baseline classify when no call was answered"               |
| The API answers, then stops                 | After four calls in a row without a reply no other is made. Verdicts already made are reported, and the rest are `not-dispatched` with the reason                                                         | `pipeline.test.ts`, "and it did answer before"                                                                                     |
| The run takes long                          | No call starts after 15 minutes. The rest are `not-dispatched` with the reason                                                                                                                            | `pipeline.test.ts`, "starts nothing once the run has taken fifteen minutes"                                                        |
| Answer breaks the schema                    | Asked again with the errors, twice at most. Then `unclassified`, and the cost line says what was spent on answers it could not use                                                                        | `model-client.test.ts`, "schema violations"                                                                                        |
| Answer is not JSON, or is cut short         | Treated as a server error: up to four requests with the same prompt, each one billed and each admitted by the budget, then `unclassified`. The error names `max_tokens` when that was the cause           | `transport.test.ts`, "quotes what it got when the response is not JSON"; `model-client.test.ts`, "holds when no reply can be read" |
| Model refuses, and so does its fallback     | One request, no retry, billed, `unclassified`                                                                                                                                                             | `model-client.test.ts`, "does not retry a refusal"                                                                                 |
| One call of many fails                      | One `unclassified` row and a notice. Every other verdict stands                                                                                                                                           | `pipeline-integration.test.ts`, "a run where a call fails part-way through"                                                        |
| Root cause or fix fails                     | The verdict stands, and the finding says which part is missing and why                                                                                                                                    | `pipeline.test.ts`, "when an explanation fails"                                                                                    |
| Token budget runs out                       | Dispatch stops. Verdicts already made are reported, and the rest are listed as `budget` or `not-dispatched`. Verdicts are paid for before any hypothesis                                                  | `pipeline.test.ts`, "the token budget"; `pipeline-integration.test.ts`, "a run that exhausts its budget"                           |
| No scores for the prompt in use             | Triage runs. Root cause and fix stay off, the log says why, and the footer says the classifier is not scored                                                                                              | `run.test.ts`, "the two agents after triage"                                                                                       |
| Replay, and the question was never recorded | Nothing is sent, and the baseline classifies, as when no call is answered                                                                                                                                 | the miss itself is in `cassettes.test.ts`                                                                                          |

**The evidence**

| Failure                                 | What happens                                                                                                                                                                                                                 | Test                                                                                |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| No history file                         | Every test is `isNew` and the report has a notice. `determinism` rests on this run's retries, and the prompt says so. Nothing lowers the agent's stated confidence. The baseline calls every failure `intermittent`, at 0.30 | `analyze.test.ts`, "running with no history at all"                                 |
| History file cut short or not valid     | The same, with `historySource: "unreadable"`, a warning in the log and a notice of its own. A run on `main` replaces the file                                                                                                | `analyze.test.ts`, "a history that cannot be used"                                  |
| History cannot be opened (permission)   | Exit 1 and no analysis                                                                                                                                                                                                       | `analyze.test.ts`, "fails on a history error that is not about the file’s contents" |
| Diff cannot be read                     | Exit 0. The report says the diff was not available, and the log gives git's error and, for a shallow clone, the fix                                                                                                          | `run.test.ts`, "when git cannot answer"                                             |
| Recorded answers of a model in the diff | Left out of the patch, with their number in their place and in the log. The list of changed files names their directory. The measured signals count them                                                                     | `run.test.ts`, "leaves recorded answers out of what the model reads"                |
| Diff over 12,000 characters             | The middle is cut for the model, and the finding's section says how much. The measured signals still count every changed file                                                                                                | `run.test.ts`, "says in the finding how much of the diff the model did not read"    |
| Diff over 20,000 characters             | Cut to 20,000 first, then as above. A notice at the top gives the original length and the 12,000 the model read at most                                                                                                      | `run.test.ts`, "when the evidence does not fit"                                     |

**The input and the output**

| Failure                                  | What happens                                                                                                                                                                                                                                             | Test                                                                                                                                |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Test report malformed                    | Exit 1 with a message: not JSON, not a report either reporter wrote, or a Zod error for a field that is wrong. This one _should_ be noisy                                                                                                                | `analyze.test.ts`, "fails on a report that is not JSON" and the one after it                                                        |
| No test report at all                    | Exit 1. There is no `analysis` artifact, so `Agent triage` fails as well, and there is no report and no comment. Seen in CI on [run 49784428349](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49784428349), where the suites were skipped | `analyze.test.ts`, "fails, and says what it looked for, when no report exists at all"                                               |
| `analysis.json` missing or not valid     | Exit 1 with a message                                                                                                                                                                                                                                    | `run.test.ts`, "when it cannot do its job"                                                                                          |
| Zero failures                            | Exit 0, no model call, no files and no new comment. A comment from an earlier push is replaced by a line that says nothing fails now                                                                                                                     | `run.test.ts`, "a run with nothing to triage"; `comment-upsert.test.ts`, "clears the comment of an earlier push once nothing fails" |
| Report over GitHub's 65,536 characters   | Cut to fit, with a notice. The steps of the tests go first, then the flaky debt, then findings from the end; the counts at the top and the footer stay. The whole report is `report-full.md` in the artifact, as the notice says                         | `report.test.ts`, "fitting under GitHub’s comment limit"; `run.test.ts`, "a run with more failures than a comment holds"            |
| Spans cannot be written, or no collector | One line in the log. The report and the exit code do not change                                                                                                                                                                                          | `run.test.ts`, "cannot fail the run when they cannot be written" and "… when it is missing"                                         |

Two of these differ from what a reader would expect, and are listed as
[operational limitations](limitations-and-guardrails.md#operational-limitations) rather than defended: an
API that fails part of the way leaves gaps, and one that never answers takes about 17 minutes to give up on. What this
table said before it was checked is in
[what we got wrong](limitations-and-guardrails.md#what-we-got-wrong).

### What the pipeline costs, in wall-clock

Measured on 2026-12-15 on run
[49547898107](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49547898107), a full
green pass on `main`:

| Job                   | Duration  |
| --------------------- | --------- |
| Repository hygiene    | 23 s      |
| Static analysis       | 53 s      |
| Unit & contract tests | 47 s      |
| E2E tests             | 102 s     |
| Evaluation gate       | 19 s      |
| Flakiness analysis    | 24 s      |
| Agent triage          | 22 s      |
| **Wall clock**        | **180 s** |

The two analysis stages add 46 seconds of machine time and nothing to the critical path — they run
after the suites, and nothing waits on them. That is the number to watch: the moment triage is on
the path to a merge, somebody will want it switched off.

**With the agents.** That run called no model. On
[#353](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49764393359), measured on 2026-12-16,
the agents made eleven requests about six failures in 55 seconds, all of them to the larger model that triage has
left since (#397). `Agent triage` took 76 seconds instead of
22, the comment was updated 3 min 57 s after the push, and the whole run ended at 4 min.

**What spans add.** Medians of interleaved runs with and without them, measured for #235: the bare
`agents:analyze` on the baseline path went from ~200 ms to ~234 ms, +17%. Most of that is loading
the OpenTelemetry SDK — ~24 ms measured on its own — which happens once per process whatever the
size of the run; the per-run work, second file write included, is a third of a millisecond.
Against the 22 s `Agent triage` job above it is +0.15%.

Recorded here rather than left to be re-derived, so a regression is a diff rather than a memory.

## Where things are

```
.
├── .github/
│   ├── workflows/ci.yml         # the entire pipeline, one workflow
│   ├── workflows/*.yml          # beside it: clean clone, the action, run history, wiki, Pages, CodeQL, Scorecard
│   ├── ISSUE_TEMPLATE/          # task / bug / experiment / dataset fixture / ADR forms
│   └── CODEOWNERS
├── .devcontainer/               # the Codespace: Node 26, npm ci before the first terminal
├── contracts/                   # Zod schemas + inferred types for every artifact
│                                #   the pipeline reads or writes
├── prompts/                     # versioned prompt files + the rubric they share
│                                #   with docs/taxonomy.md, and the loader
├── app/                         # TaskFlow — the system under test
│   ├── client/                  # React + TypeScript
│   └── server/                  # Express + SQLite, and the SENTRA_CHAOS layer
├── tests/
│   ├── unit/                    # Vitest — scripts, workflow and guardrails; package
│   │                            #   tests sit beside their code
│   ├── e2e/                     # Playwright, incl. genuinely flaky specs
│   └── fixtures/                # pipeline inputs and real reporter output
├── flakemetry-lib/              # flakemetry consumed as a library
│   ├── analyze.ts               # report + history → flakiness signal
│   └── history.ts               # history file I/O: merge, cap, atomic write
├── agents/                      # one flat package
│   ├── triage.ts                # two-axis classification
│   ├── root-cause.ts            # a hypothesis, for confident app_code verdicts
│   ├── fix-suggestion.ts        # a text-only suggestion for each hypothesis
│   ├── baseline.ts              # the non-LLM heuristic control
│   ├── context.ts               # the evidence bundle; sanitise.ts fences and caps it
│   ├── git.ts                   # read-only git access, the only simple-git import
│   ├── cassettes.ts             # record/replay for model calls
│   ├── replay/cassettes/        # recorded responses, for the eval and the demo
│   ├── assembly.ts              # which evidence and source each agent is given
│   ├── pipeline.ts              # fan-out, concurrency, budget, per-test isolation
│   ├── report.ts                # report.md, escaped and size-capped
│   ├── report-html.ts           # the interactive report: one file, html/ has its style and script
│   └── run.ts                   # npm run agents:analyze
├── eval/
│   ├── golden-dataset/          # hand-labelled fixtures + ground truth
│   ├── metrics.ts               # accuracy, intervals, per-class F1
│   ├── calibration.ts           # reliability curve, ECE, threshold derivation
│   ├── gate.ts                  # the CI thresholds
│   ├── run-eval.ts              # npm run eval
│   ├── ablation.ts              # npm run eval:ablation → ablation.md
│   ├── model-tier.ts            # npm run eval:model-tier → model-tier.md, and
│   │                            #   model-tier-holdout.md for the held-out slice
│   ├── report.md                # the committed result, with metrics.json
│   ├── baseline-report.md       # the control on its own
│   └── holdout-report.md        # the held-out slice
├── scripts/                     # CLI entry points — demo, dev, capture, cassettes,
│                                #   status banner, changelog, help
├── demo/                        # the bundled run `npm run demo` classifies
├── observability/               # optional: a local Jaeger for spans (docker-compose.yml)
├── docs/                        # architecture, taxonomy, methodology, ADRs
└── wiki/                        # source of the GitHub wiki, published by CI on merge
```

Run history, `.flakemetry/history.json`, is deliberately not in the tree: CI restores it from the
Actions cache and only `main` writes it back ([ADR-0004](adr/0004-history-persistence-via-ci-cache.md)).

## What is deliberately not here

- **No agent loop.** Classification is a single decision with a fixed input. An agentic loop
  would add latency, cost, and non-determinism for no measured gain. If ablation shows a
  multi-step agent beats a single call, that becomes an ADR and a milestone — not a default.
- **No vector store.** History is structured data read by key: a few thousand tests, at most fifty runs each.
  It is a JSON file.
- **No fine-tuning.** The eval harness exists partly to prove whether prompting is sufficient.
- **No cross-repo service.** Another repository runs the [action](use-it.md) in its own CI, with its own cache and its own key.
  Something that ran it for them would have to solve auth, multi-tenancy and data retention.
