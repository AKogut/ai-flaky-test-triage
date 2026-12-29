# Agent Design

> Normative version, with prompt structure and full schemas:
> [`docs/agent-design.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/agent-design.md).
> Repository: [AKogut/ai-flaky-test-triage](https://github.com/AKogut/ai-flaky-test-triage).

## Three agents, three single calls

| Agent              | Runs for                                  | Produces                                                                                     |
| ------------------ | ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Triage**         | every failing or newly-flaky test         | two-axis classification, confidence, quoted evidence                                         |
| **Root cause**     | `app_code` above the calibrated threshold | a hypothesis, implicated files and symbols, a mechanism, a mandatory alternative when unsure |
| **Fix suggestion** | every root cause, with no threshold       | prose approach, an illustrative patch, **risks**, and the missing test where there is one    |

No loops. No scratchpads. No self-critique passes. No tools beyond the structured-output schema.

Each agent has a model of its own. Triage runs on `claude-haiku-5-5`, which did as well as the larger model at 1/27 of the cost.
The other two run on `claude-opus-5-5`
([ADR-0012](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0012-triage-runs-on-the-smaller-model.md)).

The confidence threshold is read off a calibration curve by the evaluation, and the pipeline takes it from the
committed metrics. Today it is 0.40, the lowest confidence the model stated there, so in practice nearly every `app_code`
verdict is explained. It belongs to the triage prompt it was derived for: under any other prompt the last two
agents stay off. They also see what triage does not: the source of the files the stack trace names and the steps the test took. Fix suggestion sees the page as well.

Nothing scores a root cause or a suggested fix. The dataset labels verdicts, so the accuracy in a report's
footer covers the verdicts alone, and the footer says so.

## Why there is no agent loop

"Agent" usually implies a loop: plan, call a tool, observe, iterate. That shape exists for tasks
where the necessary information is not known in advance and must be discovered.

Triage is not that task. The input is fixed and complete before the first token — an error, a stack,
a snippet, a flakiness history, a diff, the test's source. There is nothing to discover, no external
state to query, no sub-goal to decompose. (That is less true of the root-cause agent on an end-to-end failure,
whose stack names no application file. A rule that chooses some is written and not in force, because whether it helps was not measured:
[#355](https://github.com/AKogut/ai-flaky-test-triage/issues/355).) A loop would mostly re-read text the model already has,
in exchange for latency, cost, and non-determinism in a step whose evaluation is already fighting
variance.

The honest part: this is a claim, not an axiom, and it has not been tested. A bounded multi-step variant
was planned (#80) and not built. Triage already gets 14 of the 15 hard-quadrant fixtures, so this dataset
could not show that a loop does better. It would take harder fixtures first.

[ADR-0006](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/adr/0006-single-shot-agents-no-loop.md) ·
[the experiment](https://github.com/AKogut/ai-flaky-test-triage/issues/80)

## One wrapper, five properties

Every model call in the project goes through a single wrapper. That is what makes these guarantees
structural rather than aspirational:

- **Structured output.** The response is validated against a Zod schema; a violation is retried with
  the validation error appended. The model cannot return prose where an enum is expected.
- **Sanitisation.** Test titles, error messages, source, and diff hunks are attacker-influenced on a
  fork PR. They are length-capped, delimited, escaped, and introduced as data.
- **Replay.** The model's answers to the golden dataset and the demo run are recorded, so the demo,
  the evaluation gate and the pipeline's integration test replay the agents with no key. A cassette miss is a loud error, never a silent
  fall-through to a live call.
- **Telemetry.** `agents:analyze` writes OpenTelemetry spans to `otel-spans.json` with a file
  exporter: one root span per run and one per model call, including calls that were refused, ran
  out of budget or never matched the schema. They carry identifiers, counts, tokens and cost —
  never the untrusted text itself; a run id, commit or branch that does not look like an
  identifier is recorded as `[withheld]`, and one that looks like a credential as `[redacted]`. The file is written once, at the end, and a failure to
  write it is logged rather than failing the run. CI uploads it in the `triage-report` artifact.
  The schema is in the JSDoc of
  [`agents/spans.ts`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/agents/spans.ts).
- **Budget.** A per-run token ceiling. When hit, the orchestrator stops dispatching and the report
  says how many failures went unclassified — rather than truncating silently.

If any agent could construct its own client, every one of those would be a convention instead of a
guarantee.

## Design details worth knowing

**The rubric has one source.** The classification rubric in the triage prompt and the labelling
rules used to build the dataset are the same file. If they drift, the evaluation measures agreement
with a rubric nobody is applying — and it would keep producing plausible numbers while doing so.

**Prompts are versioned files.** `prompts/triage.v2.md` is the one in use, and
`prompts/triage.v7.md` in a repository that holds a test suite and no product. `eval/report.md` records
which version produced which numbers, so a regression is attributable to a change. Editing a
version in place after its numbers are published breaks that link, and CI rejects it.

**`alternativeHypothesis` is mandatory below 0.7 confidence.** A single confident-sounding
explanation is the most dangerous output this system can produce, because it redirects a
developer's attention with more authority than it has earned. Forcing a stated alternative puts the
uncertainty in front of the reader.

**`risks` is required on every fix suggestion, and the missing test has a field of its own.** A
suggestion without stated risks reads as more authoritative than it deserves to. `testGap` is
optional, because not every failure has one — but for a flaky-test system, the most valuable
output is often "the real problem is that nothing tests this path".

## Orchestration

The orchestrator takes the failing tests, and those that were flaky within the run, from `analysis.json`, sorts them most
ambiguous first, triages all of them under a concurrency limit, then sends the `app_code` verdicts above
the threshold on to root cause and fix suggestion, and assembles `report.md`. The sequence, with its defaults, is in
[`docs/agent-design.md`](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/agent-design.md#orchestration).

The sort order is the non-obvious part. Work is ordered by ambiguity so that if the budget runs out,
the cases dropped are the ones a heuristic could have handled anyway. Processing in file order would
spend the budget alphabetically, which is the same as spending it at random.

Individual failures are isolated: one test's API error produces one `unclassified` row, not a dead
pipeline, and a root cause that fails leaves its verdict standing and says it is missing. A tool for analysing CI failures that becomes unavailable when CI is unhealthy would be a
poor joke.

## Prompt injection

Hostile content can arrive through test titles, assertion messages, source comments, and diff
hunks — all attacker-controllable on a fork pull request.

The defences are layered, but the one that actually matters is the last: **nothing downstream
executes agent output.** The impact ceiling of a successful injection is a wrong label and a
misleading comment. Bad, worth preventing, not an escalation.

Fork PRs also receive no API key at all, which removes most of the surface by construction rather
than by control.

Full threat model: [Limitations and Guardrails](Limitations-and-Guardrails).
