# ADR-0015: Fix suggestion reads the names of controls from the page

- **Status:** Accepted
- **Date:** 2026-12-21
- **Deciders:** @AKogut
- **Related:** #449, #447, [ADR-0014](0014-root-cause-is-given-the-steps.md), [ADR-0013](0013-triage-is-not-shown-the-page.md)

## Context

Since [ADR-0014](0014-root-cause-is-given-the-steps.md) a hypothesis can say that a step of the test acted on the wrong element. Fix suggestion then has to
write a locator for the right one, and nothing it was given said what that element is called. #447 tried its patches: 9 of 30 do not work, and all nine
look for a button by a name that the agent guessed from the title of the test. Its prompt asked for no patch in that case, and it wrote one.

## Decision

Fix suggestion runs on `fix-suggestion.v4`. It is given the steps of the test and the page, each with the note other versions have above it, and its
prompt has a paragraph about names. A name in a patch has to stand in the evidence where the thing is. Words that fit and stand there can be used
without proof that they are the label. Where there are none, there is no patch, and the text says which name is missing.

[The rule](../eval-methodology.md#the-rule-for-the-names) was committed before any answer was bought, and all five of its conditions hold
([what the names did](../eval-methodology.md#what-the-names-did)). No patch fails, 25 work where 20 did, and a fault of the application is still
fixed in the application.

## Options considered

### Option A — The page, the steps, and a paragraph that allows words found in the right place (chosen)

- **Pros:** no guessed names, and no patch lost.
- **Cons:** "words that fit" is a judgement. A row can have a word in it that is not the label of anything.

### Option B — The same evidence, and a paragraph that asks for proof (`fix-suggestion.v3`)

- **Pros:** nothing in a patch is inferred.
- **Cons:** measured, and it left out 11 patches of 25 that would have worked. The agent saw "Title Description" in the form and would not use it.

### Option C — Only forbid the guess, and add no evidence

- **Pros:** the smallest change.
- **Cons:** not measured. On `finished-only` the name is on the page and nowhere else, so there could be no patch.

### Option D — Leave the prompt, and tell the reader to check names

- **Pros:** free. It is what the limitations said after #447.
- **Cons:** a patch that cannot work costs the reader more than no patch.

## Consequences

### Positive

- A patch for a test names controls that exist, or is not there.
- The page shows what the application did after the last step, and the suggestions for the application use it.

### Negative / accepted costs

- **Some suggestions have no patch now.** When an assertion fails on an element that it found, Playwright records only that element. The name of the button
  beside it is then nowhere, as on `finish`.
- A request is longer by the page and the steps. In the study an answer costs $0.027 as part of a batch, and $0.023 before.
- More text from a pull request reaches a prompt. It passes the same guards as every other field: redacted, fenced, cut to a cap.

### What would make us revisit this

- A patch in a live report with a name that is not on the page.
- A record of the whole page at the failure, which would give `finish` its name.
- Suggestions for unit tests that lose patches they used to have. The study has none.
