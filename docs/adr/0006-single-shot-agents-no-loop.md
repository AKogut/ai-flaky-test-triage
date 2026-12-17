# ADR-0006: Single-shot agents, no agentic loop

- **Status:** Accepted
- **Date:** 2026-07-28
- **Deciders:** @AKogut
- **Related:** [`docs/agent-design.md`](../agent-design.md)

## Context

"Agent" in current usage usually implies a loop: the model plans, calls tools, observes results,
and iterates until it decides it is done. That shape exists to handle tasks where the necessary
information is not known in advance and must be discovered.

Triage is not that task. The input is fixed and fully available before the first token: an error,
a stack, a snippet, a flakiness history, a diff, and the test's source. There is nothing to
discover, no external state to query, no sub-goal to decompose.

The pull toward a loop is aesthetic — it looks more sophisticated. That is a bad reason to add
latency, cost, and a source of non-determinism to a step that gates a CI comment.

## Decision

Each agent is a single model call with a forced output schema. No loop, no scratchpad, no
self-critique pass, no tool use beyond structured output. The pipeline's control flow is ordinary
TypeScript: filter, sort, fan out with a concurrency cap, assemble.

The claim that this is sufficient is treated as testable, not assumed. The ablation harness
(`npm run eval:ablation`, #78) is to include a multi-step variant (#80), and the comparison will
be published. The harness exists; the multi-step variant does not yet.

## Options considered

### Option A — ReAct-style loop with tools (read file, run git, search)

- **Pros:** could pull in evidence the fixed bundle omits; adapts context depth to case difficulty.
- **Cons:** multiplies cost and latency by an unbounded factor; introduces non-determinism into a
  step whose eval is already fighting variance; needs a step cap, a loop-detection guard, and a
  per-tool sandbox — all of which are guardrail surface; the fixed bundle already contains the
  evidence, so the loop would mostly re-read it.

### Option B — Single call with a pre-assembled context bundle (chosen)

- **Pros:** one API call per decision, so cost and latency are predictable and budgetable; context
  assembly is a pure function and unit-testable without a network; the ablation study can measure
  each context field's contribution, which a loop makes almost impossible; far smaller guardrail
  surface — an agent with no tools cannot misuse one.
- **Cons:** context is fixed, so a case needing evidence outside the bundle cannot get it; adding a
  new evidence type means changing the assembler rather than letting the model ask.

### Option C — Two-pass: cheap classifier, expensive escalation for low confidence

- **Pros:** cost-efficient; concentrates capability where it is needed.
- **Cons:** depends on confidence being calibrated, which is itself unverified until M3.
  Premature.

## Consequences

### Positive

- Cost per run is bounded and predictable; the token budget is a simple multiplication.
- The ablation study is possible at all, because each context field is an independent variable.
- Guardrails are structural: an agent with no filesystem tool cannot write files, so the promise
  needs no runtime enforcement.

### Negative / accepted costs

- Failures whose explanation lies outside the assembled bundle are unreachable, and the ceiling on
  accuracy is set by the assembler rather than the model.
- Improving accuracy means improving context assembly — real engineering work rather than a prompt
  tweak. This is arguably a benefit.

### What would make us revisit this

The ablation showing the multi-step variant beating single-shot on the hard quadrant
(`app_code + intermittent`) by a margin that survives its confidence interval and justifies the
cost multiple. Option C also becomes worth revisiting once calibration data exists from M3.

**Updated after acceptance: the comparison will not be made.** #80 was closed on 2026-12-17 without building the
multi-step variant, so the claim above is still a claim and nobody has tested it. The dataset has no room left to
test it on. Triage on the model in use gets all 11 fixtures of the hard quadrant in the development slice, and 14 of
the 15 in both slices. #80 asked for a gain of 8 points before a loop is adopted. On the development slice no gain
is possible, and on both together it would rest on one held-out fixture. Harder fixtures have to come first, and
none are planned.

**Updated after acceptance.** Checked in #84. The decision holds, and two of its assumptions are now known
better.

- The calibration data Option C was waiting for exists. Confidence ranks answers well (AUROC 0.887) and is not
  the observed rate (calibration error 0.219). #81 then found nothing to escalate: a smaller model
  lost no fixture to the one in use, in the hard quadrant or outside it. On the 15 held-out fixtures it lost two,
  one of them in the hard quadrant, and gained one (#397). Option C still has no case on this dataset. Both figures are
  of `claude-opus-5-5`. Triage has moved to the smaller model since
  ([ADR-0012](0012-triage-runs-on-the-smaller-model.md)), which ranks less well: 0.739 and 0.284.
- "There is nothing to discover" is true of triage, where the ablation found no field that was missing. It is
  weaker for the root-cause agent: the stack of an end-to-end failure names no application file, so the agent
  explains code it was not shown (#355). The answer tried there keeps this decision. The assembler chooses the
  files by a fixed rule, and the agent is told that they were chosen. It still cannot ask for another. That rule
  is not in force, because nothing shows that it helps. The answers that could were bought on 2026-12-16 and never
  marked, and #355 was closed without a result.
