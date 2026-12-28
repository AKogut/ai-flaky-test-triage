# Getting Started

> The short version is the README's
> [Quickstart](https://github.com/AKogut/ai-flaky-test-triage/blob/main/README.md#quickstart).
> Repository: [AKogut/ai-flaky-test-triage](https://github.com/AKogut/ai-flaky-test-triage).

<!-- status:start -->

> **Released, and in maintenance.** All 11 milestones are complete, and the
> [Definition of Done](https://github.com/AKogut/ai-flaky-test-triage#definition-of-done) holds end to end on a clean clone. See
> [`eval/report.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md) for how well the classifier actually performs.

<!-- status:end -->

## Requirements

Node ≥ 26.0, and for the e2e half of `npm test`, Playwright's Chromium — one command, below.
Nothing else. No Docker, no database, and no API key, except to ask the model about failures of your own. A
[Codespace](https://codespaces.new/AKogut/ai-flaky-test-triage) arrives with Node and the
dependencies already in place.

## Clone and run

```bash
git clone https://github.com/AKogut/ai-flaky-test-triage.git
cd ai-flaky-test-triage
npm install
npm run help
```

`npm run help` prints every pipeline command and what it does.

### What runs today

```bash
npm run demo          # classifies the bundled run in demo/, writes report.md
npm run test:unit     # the unit suite, including the dataset's own tests
npm run eval:lint     # golden-dataset composition and label-leakage check
npm run typecheck
```

`npm run demo` classifies the bundled CI run in `demo/` with no network call, no credentials and no
configuration, and writes `report.md`. The triage agent answers from recorded model responses, and
both its banner and the report say so. CI runs it from a clean checkout on every build, so a change that breaks it fails the build. The `report.md` it writes is the document
CI posts on a pull request, from the same report writer, with a notice saying the demo produced it.

That is the claim the Definition of Done rests on, which is why it was written down before it was
built rather than after.

#### What replay mode does and does not prove

It proves the pipeline works end to end: context assembly, the fences around untrusted text, schema
validation, report assembly. It does **not** prove what the model would say today, because the responses were recorded earlier. The demo says so in its own output
rather than implying a live classification just happened.

Rationale: [ADR-0005](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0005-replay-cassettes-for-credential-free-demo.md).

## Check the classifier's accuracy yourself

```bash
SENTRA_REPLAY=1 npm run eval -- --classifier=agent   # the agent and the baseline → eval/report.md
npm run eval                                         # the baseline alone → eval/baseline-report.md
```

The first command scores the triage agent beside the **non-LLM baseline heuristic** on the
hand-labelled golden dataset, with confidence intervals on every proportion. The result this project
reports is the delta between the two. The agent's answers are replayed from the recording, so the run
is free; `SENTRA_REPLAY=1` keeps it free when you have a key in your environment.

The report is committed to the repository, so you can also just
[read the current one](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md)
without running anything. If the numbers there are unimpressive, that is deliberate — see
[Evaluation Methodology](Evaluation-Methodology) for why a flattering number would be the
suspicious outcome.

## Running against live models

```bash
export ANTHROPIC_API_KEY=…        # in your shell: no script loads a dotenv file
npx playwright install chromium   # once: the browser the e2e half of npm test drives
npm test                     # runs the suite, writes results.json and results-unit.json
npm run flakemetry:analyze   # test reports + history → analysis.json
npm run agents:analyze       # analysis.json → report.md
```

`npm run analyze` runs the last two in one step; CI runs them as separate jobs, so each can be
read and retried on its own. With a key, or with `SENTRA_LIVE=1` after `ant auth login`,
`agents:analyze` calls the triage agent live, then root cause and fix suggestion on the `app_code` verdicts
that are confident enough; otherwise it runs the baseline heuristic and the report says so. Live calls are
paid: [what a failure costs](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/agent-design.md#what-a-failure-costs).

`npm test` deliberately includes tests that fail intermittently. That is the point — they are the
input the pipeline exists to interpret. See [Architecture Overview](Architecture-Overview) for what
happens to their output.

**The end-to-end run does not retry.** The conventional setting is `retries: 2`, and it would erase
the intermittency this project consumes before anything downstream could see it. Retries are
available for a specific investigation — `SENTRA_E2E_RETRIES=3 npm run test:e2e` — and never in CI.

## Running the demo application

```bash
npm run dev        # API on :3001, client on :5173, Ctrl-C stops both
```

The ports come from `PORT` and `VITE_PORT`. The client proxies `/api` to the API.

TaskFlow is a small task board: create, edit, delete, complete, filter, drag-to-reorder. It exists
only to be tested against and to produce realistic asynchronous-UI flakiness. It is not the
product, and it is deliberately not good software.

To reproduce a specific race:

```bash
SENTRA_CHAOS=284549 npm run dev       # reproduces the reorder race
```

Seeded latency injection makes a particular interleaving reproducible, which is how the
optimistic-update race is captured for the dataset rather than waited for.

## Where things end up

| File                         | Written by                                           | Committed?                                          |
| ---------------------------- | ---------------------------------------------------- | --------------------------------------------------- |
| `results.json`               | `npm run test:e2e`                                   | no                                                  |
| `results-unit.json`          | `npm run test:unit`                                  | no                                                  |
| `analysis.json`              | `flakemetry:analyze`                                 | no                                                  |
| `report.md`                  | `agents:analyze`, or `npm run demo`                  | no                                                  |
| `triage-report.html`         | `agents:analyze -- --html <path>`, or `npm run demo` | no                                                  |
| `otel-spans.json`            | `agents:analyze`; `--spans <path>` puts it elsewhere | no — CI uploads it in the `triage-report` artifact  |
| `eval/report.md`             | `npm run eval -- --classifier=agent`                 | **yes** — a regression shows up as a diff           |
| `eval/baseline-report.md`    | `npm run eval`                                       | **yes** — the same, for the baseline                |
| `eval/ablation.md`           | `npm run eval:ablation`                              | **yes** — CI fails when it is stale                 |
| `eval/model-tier.md`         | `npm run eval:model-tier`                            | **yes** — the same                                  |
| `eval/model-tier-holdout.md` | `npm run eval:model-tier -- --slice=holdout`         | **yes** — and every run is logged, so run it rarely |
| `.flakemetry/history.json`   | CI, on `main` only                                   | no — lives in the CI cache                          |

## Common questions

**Why did nothing get posted on my pull request?** Either the run had no failures — the agent stage
short-circuits and writes no report — or the PR is from a fork. A fork's workflow gets no secrets
and a read-only token, so the baseline report is still produced and uploaded as the
`triage-report` artifact, but the comment cannot be posted. That path has not yet been exercised by
a real fork pull request.

**Why is the classification wrong?** Sometimes it will be. The error rate is measured and
published. See [Limitations and Guardrails](Limitations-and-Guardrails).

More: [FAQ](FAQ).
