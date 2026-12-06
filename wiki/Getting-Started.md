# Getting Started

> The short version is the README's
> [Quickstart](https://github.com/AKogut/ai-flaky-test-triage/blob/main/README.md#quickstart).
> Repository: [AKogut/ai-flaky-test-triage](https://github.com/AKogut/ai-flaky-test-triage).

<!-- status:start -->

> **Project status: M3 — Triage agent & replay mode.**
> 6 of 11 milestones complete.
> Current exit criterion: the triage agent beats the baseline on joint accuracy by a margin that survives its confidence interval — or the finding that it does not is documented in the README. Either way, `npm run demo` runs the classifier end to end with no API key.
>
> Progress is tracked as [milestones](https://github.com/AKogut/ai-flaky-test-triage/milestones), not dates.
> Commands marked 🚧 below are not implemented yet. Running one names the milestone it
> arrives in rather than failing with a missing-script error.

<!-- status:end -->

## Requirements

Node ≥ 26.0, and for the e2e half of `npm test`, Playwright's Chromium — one command, below.
Nothing else. No Docker, no database, and no API key for anything that works today. A
[Codespace](https://codespaces.new/AKogut/ai-flaky-test-triage) arrives with Node and the
dependencies already in place.

## Clone and run

```bash
git clone https://github.com/AKogut/ai-flaky-test-triage.git
cd ai-flaky-test-triage
npm install
npm run help
```

`npm run help` prints every pipeline command, what it does, and — for the ones that do not exist
yet — which milestone it arrives in. It is the honest version of `npm run` on a project that is
still being built.

### What runs today

```bash
npm run demo          # classifies the bundled run in demo/, writes report.md
npm run test:unit     # the unit suite, including the dataset's own tests
npm run eval:lint     # golden-dataset composition and label-leakage check
npm run typecheck
```

`npm run demo` classifies the bundled CI run in `demo/` with no network call, no credentials and no
configuration, and writes `report.md`. Today it does that with the **baseline heuristic**, and both
its banner and the report say so: replay needs recorded model responses, and none are recorded
until the project has an API key to record them with (#38). CI runs it from a clean checkout on
every build, so a change that breaks it fails the build. The `report.md` it writes is the document
CI posts on a pull request, from the same report writer, with a notice saying the demo produced it.

That is the claim the Definition of Done rests on, which is why it was written down before it was
built rather than after.

#### What replay mode will and will not prove

Once cassettes are recorded, the same command replays the triage agent's responses instead of
running the baseline. That will prove the pipeline works end to end: context assembly, the fences
around untrusted text, schema validation, report assembly. It will **not** prove what the model
would say today, because the responses were recorded earlier. The demo says so in its own output
rather than implying a live classification just happened.

Rationale: [ADR-0005](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0005-replay-cassettes-for-credential-free-demo.md).

## Check the classifier's accuracy yourself

```bash
npm run eval        # scores the baseline, writes eval/report.md
cat eval/report.md
```

Today this scores the **non-LLM baseline heuristic** against the hand-labelled golden dataset,
with confidence intervals on every proportion. The agent column in the report is deliberately
present and empty: the result this project reports is the delta between the two. The agent itself
exists — `eval/classifier.ts` runs it with `--classifier=agent` — but scoring it needs an API key,
or cassettes recorded with one, and the project has neither yet (#38).

The report is committed to the repository, so you can also just
[read the current one](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md)
without running anything. If the numbers there are unimpressive, that is deliberate — see
[Evaluation Methodology](Evaluation-Methodology) for why a flattering number would be the
suspicious outcome.

## Running against live models

```bash
cp .env.example .env
# add ANTHROPIC_API_KEY
npx playwright install chromium   # once: the browser the e2e half of npm test drives
npm test                     # runs the suite, writes results.json and results-unit.json
npm run flakemetry:analyze   # test reports + history → analysis.json
npm run agents:analyze       # analysis.json → report.md
```

`npm run analyze` runs the last two in one step; CI runs them as separate jobs, so each can be
read and retried on its own. With a key, `agents:analyze` calls the triage agent live;
without one it runs the baseline heuristic and the report says so. Root cause and fix suggestion
stay off either way until a calibration threshold exists — see
[Architecture Overview](Architecture-Overview#stage-by-stage-and-why-each-exists).

`npm test` deliberately includes tests that fail intermittently. That is the point — they are the
input the pipeline exists to interpret. See [Architecture Overview](Architecture-Overview) for what
happens to their output.

**The end-to-end run does not retry.** The conventional setting is `retries: 2`, and it would erase
the intermittency this project consumes before anything downstream could see it. Retries are
available for a specific investigation — `SENTRA_E2E_RETRIES=3 npm run test:e2e` — and never in CI.

## Running the demo application

```bash
npm run dev        # API on :3001, client on :5173
```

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

| File                       | Written by                                           | Committed?                                         |
| -------------------------- | ---------------------------------------------------- | -------------------------------------------------- |
| `results.json`             | `npm run test:e2e`                                   | no                                                 |
| `results-unit.json`        | `npm run test:unit`                                  | no                                                 |
| `analysis.json`            | `flakemetry:analyze`                                 | no                                                 |
| `report.md`                | `agents:analyze`, or `npm run demo`                  | no                                                 |
| `otel-spans.json`          | `agents:analyze`; `--spans <path>` puts it elsewhere | no — CI uploads it in the `triage-report` artifact |
| `eval/report.md`           | `npm run eval`                                       | **yes** — a regression shows up as a diff          |
| `eval/ablation.md`         | `npm run eval:ablation -- --classifier=baseline`     | **yes** — CI fails when it is stale                |
| `.flakemetry/history.json` | CI, on `main` only                                   | no — lives in the CI cache                         |

## Common questions

**Why did nothing get posted on my pull request?** Either the run had no failures — the agent stage
short-circuits and writes no report — or the PR is from a fork. A fork's workflow gets no secrets
and a read-only token, so the baseline report is still produced and uploaded as the
`triage-report` artifact, but the comment cannot be posted. That path has not yet been exercised by
a real fork pull request.

**Why is the classification wrong?** Sometimes it will be. The error rate is measured and
published. See [Limitations and Guardrails](Limitations-and-Guardrails).

More: [FAQ](FAQ).
