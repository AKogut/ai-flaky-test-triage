# Sentra

**An AI triage layer for CI test failures — packaged as a pipeline step, not a service.**

<!-- status:start -->

> **Released, and in maintenance.** All 11 milestones are complete, and the
> [Definition of Done](https://github.com/AKogut/ai-flaky-test-triage#definition-of-done) holds end to end on a clean clone. See
> [`eval/report.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md) for how well the classifier actually performs.

<!-- status:end -->

Flaky-test detectors tell you _which_ tests are unstable. They do not tell you what to do about it.
After every red CI run somebody still has to open the trace, read the stack, look at the diff, and
decide: is this a real bug, a badly written test, or the runner having a bad day? Sentra automates
that decision and posts the result as a single pull-request comment.

Everything runs inside one CI workflow or one terminal command. There is deliberately no box that
stays on.

---

## Where to start

**If you have five minutes** — read [Getting Started](Getting-Started), run `npm run demo`, and look
at the generated `report.md`, or open `triage-report.html` in a browser
([the same one, online](https://akogut.github.io/ai-flaky-test-triage/triage-report.html)). No API key is required. The demo replays the agent's
recorded answers and says so.

**If you want to know whether it works** — go straight to
[Evaluation Methodology](Evaluation-Methodology) and then to
[`eval/report.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/eval/report.md).
That is where the honest numbers live, including the ones that are unflattering. The
[retrospective](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/retrospective.md) puts what the
project assumed next to what was measured.

**If you are evaluating the engineering** — [Architecture Overview](Architecture-Overview) and the
[Decision Records](Decision-Records). The ADRs explain the choices that are not obvious from the
code, including several where the easy answer was rejected.

**If you are going to contribute** — [Contributing](Contributing) and
[Branching and Release](Branching-and-Release).

---

## How this documentation is organised

Two surfaces, one rule.

|                                                                                                | Holds                                                                                      | Why                                                                                                                       |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| **[`docs/`](https://github.com/AKogut/ai-flaky-test-triage/tree/main/docs)** in the repository | Normative specifications: schemas, contracts, labelling rules, ADRs                        | Versioned with the code, so it must match the code exactly. A PR that changes behaviour changes these in the same commit. |
| **This wiki**                                                                                  | Orientation and narrative: how the pieces fit, why decisions were made, what to read first | Free to be discursive; nothing here is a contract                                                                         |

The wiki links into `docs/` rather than copying specifications, because two copies of a
specification means one of them is wrong. A summary still restates some facts — a guardrail's
status, a milestone's — and where a wiki page disagrees with `docs/` or the code, the wiki page is
the one to fix. The full measurements live in `eval/report.md`, and where a figure here differs, that file is right.

---

## The idea in one table

Every test failure is classified on two orthogonal axes rather than a single flat label:

|                   | `deterministic`            | `intermittent`                             |
| ----------------- | -------------------------- | ------------------------------------------ |
| **`app_code`**    | Regression. Ship-blocking. | **Product race — the dangerous quadrant.** |
| **`test_code`**   | Stale test.                | Unsynchronised test.                       |
| **`environment`** | Broken setup.              | Infrastructure noise.                      |

The first axis answers _is this mine?_ The second answers _will rerunning help?_ Neither is
derivable from the other, and that ambiguity is precisely where triage effort goes.

Why not a single flat label: [Classification Taxonomy](Classification-Taxonomy).

---

## What makes this different from an LLM wrapper

Three things, all of which are measured rather than claimed:

1. **A non-LLM baseline.** A heuristic of about ninety lines classifies the same dataset. Every
   reported number is the agent _relative to that_. The commitment to publish the result if the
   heuristic won was made before the run, not after. The agent won, and the README says where it
   still loses.
2. **An adversarial dataset.** The fixtures deliberately over-weight cases designed to defeat the
   obvious shortcuts — real races that look like flakes, environment noise inside a suspicious
   diff, tests that have been flaky for months and today fail for a new reason.
3. **Reported uncertainty.** The dataset is 55 fixtures, heading for 60, and even at 60 the lower
   bound of a 95% interval around 90% accuracy sits ten points below it. Model output is
   non-deterministic, with no sampling controls to pretend otherwise. Every accuracy figure ships with its confidence interval, and
   the CI gate fires on the lower bound.

There is a pleasing irony in a flaky-test triage tool whose own evaluation turns mildly flaky the
moment a model is in it. It is documented rather than hidden.

---

## Project status

Tracked as eleven milestones, ordered **dataset-first** — the evaluation harness was built before the
demo app. What that order did and did not buy is on the [Roadmap](Roadmap).

- [Milestones](https://github.com/AKogut/ai-flaky-test-triage/milestones)
- [Open issues](https://github.com/AKogut/ai-flaky-test-triage/issues)
- [Roadmap](Roadmap)

## Quick links

[Repository](https://github.com/AKogut/ai-flaky-test-triage) ·
[README](https://github.com/AKogut/ai-flaky-test-triage/blob/main/README.md) ·
[Glossary](Glossary) ·
[FAQ](FAQ)
