# Retrospective: what the numbers showed

The project began on 2026-07-28 with a design and a list of things it took for granted. The agent was first
scored on 2026-12-15. This page puts each bet next to what was measured. The figures are from
the reports at [`v1.0.0`](https://github.com/AKogut/ai-flaky-test-triage/tree/v1.0.0/eval), when every agent ran on
`claude-opus-5-5`, on 39 development fixtures unless it says otherwise, with 95% intervals.
[Triage has moved to a smaller model since](#after-v100-the-switch).

## Did the model beat the simple rules?

Yes. It gets both axes right on 84.6% [70.3–92.8], and about ninety lines of rules get 35.9% [22.7–51.6]. The
paired difference is +48.7pp [+26.2, +65.0], and on the 15 held-out fixtures +40.0pp [+5.0, +64.0]. Most
of it is in who owns the failure. On whether a failure comes back, the rules get 84.6%, the agent 97.4%,
and the interval of that difference still includes zero.

## The bets

| What we assumed                                                              | What the data showed                                                                                                                                                                                               | So         |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| A product race that looks like a flake would be the hardest quadrant         | The agent gets 10 of 11. Its weakest is a broken environment that fails every time, 2 of 4                                                                                                                         | **Wrong**  |
| The test's own source is the signal in a product race                        | Taking it away changed the label of none of the 26 fixtures that carry it                                                                                                                                          | **Wrong**  |
| Building the dataset first would test the premise first                      | The agent was ready in August and scored in December, after the application, the suite and the CI integration, because there was no key to call the model with                                                     | **Wrong**  |
| The rubric said everything a labeller needs                                  | It never said what a stale test is, and the first prompt got 1 of 6 right. A rule was added, and the second got 5                                                                                                  | **Wrong**  |
| Fixtures written by hand would flatter the agent                             | It does better on captured failures: 94.1% of 17 against 77.3% of 22. The difference, +16.8pp [−7.7, +38.1], includes zero                                                                                         | Not seen   |
| The run history earns the machinery that keeps it                            | Without it `determinism` falls by 12.8pp, past the 10 set in advance, and the hard quadrant from 10 right to 6. The paired interval just includes zero                                                             | Held       |
| Stated confidence might carry no information                                 | It ranks answers well (AUROC 0.887). As a probability it is wrong by 0.219 on average, mostly by saying too little: every answer above 0.60 was right                                                              | Half right |
| Two axes with ordered rules give labels that a second person would reproduce | Nobody else has labelled a fixture                                                                                                                                                                                 | Not tested |
| A smaller model would hold on easy failures and lose the ambiguous ones      | `claude-haiku-5-5` lost nothing to `claude-opus-5-5` on either, and gained three, at 1/27 of the cost. On 15 held-out fixtures it lost two and gained one, the most its test allowed (#397)                        | **Wrong**  |
| One call per failure is enough                                               | The multi-step agent it should be compared with was not built, and will not be: the dataset has no room left to show a gain (#80). The ablation says which fields a verdict can do without, and not which it lacks | Not tested |
| A hypothesis and a suggested fix are worth reading                           | Two were read against the known cause, and both named it. Nothing scores them                                                                                                                                      | Not tested |

## What surprised us

**The smaller model was enough.** The last experiment before v1.0 cost $0.13 and says that the task may never have
needed the larger model. It was planned in July and run last, after every other number here had been bought from the larger
one. The held-out slice then agreed, with nothing to spare: 73.3% [48.0–89.1] against 80.0% [54.8–93.0].

**Three more fixtures moved the held-out figure by twelve points.** It was 91.7% [64.6–98.5] over 12 and is 80.0%
[54.8–93.0] over 15, and nothing about the agent changed. The first interval had said that this could happen.

**The diff helps and misleads at once.** It is the field that matters most: without it 84.6% becomes 59.0%. And
of the three infrastructure failures that sit next to a suspicious change, the agent gets one right with the
diff and two without.

**The second prompt fixed our mistakes, not the model's.** Nine of the first prompt's ten development misses
came from three causes outside the model: the missing rule, a history that did not say which runs came
before the change, and a signal that said "no" where the pipeline did not know.

**The hand-written fixtures are the harder ones.** Both of the buckets where the agent is weakest have only
synthetic fixtures. No captured failure here comes with a misleading diff or a misleading history, so on those
two the agent has never been tried on the real thing.

**The page about failure modes was the least true.** It was written before the pipeline, and checked by
triggering each failure only before v1.0. Rejected keys, silent APIs and cut reports did not behave as it
said.

## After v1.0.0: the switch

Triage moved to `claude-haiku-5-5` on 2026-12-16 ([ADR-0012](adr/0012-triage-runs-on-the-smaller-model.md)), and the figures
that describe the agent were measured again. On the development slice it gets 92.3% [79.7–97.3]. Two of the bets above
read differently on it:

- **The history did not pass its test again.** Without it `determinism` falls by 7.7 points, short of the 10 set in advance,
  so the answer is "undecided". The hard quadrant still goes from 11 right to 6.
- **The test's own source is not useless.** Two fixtures are lost without it, one of them a product race. The interval
  includes zero.

So a finding about what a prompt needs is a finding about one model. Both of these had been written here as facts about
the failures.

## What we would do differently

1. **Score the model in the first week.** A scored run costs about $4 and answers the question the whole
   project rests on. It waited four months behind work that needed the answer to be yes.
2. **Have a second person label twenty fixtures before any prompt is written.** It is the cheapest test of the
   rubric, and the one assumption that everything else stands on and nobody tested.
3. **Keep the change with every captured failure.** The captures carry no diff, so they cannot test the field
   that matters most.
4. **Choose the statistical test before paying for the study.** The thresholds for the history were set in
   advance. The paired interval in the ablation was added after the result was read, and the report has to
   say so.
5. **Trigger each failure on the day its row is written.** A table of failure modes is a set of claims, and
   claims here are supposed to have tests.

## What this does not show

Fifty-five fixtures from one small application, written and labelled by one person, are not a benchmark. The
result is that on these failures, in this repository, the model is worth its cost over the rules. Whether that
holds in another codebase is for its own dataset to say.
