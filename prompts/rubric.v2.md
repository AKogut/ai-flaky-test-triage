Every failure gets exactly one value on each axis.

### Axis 1 — `owner`: where the fix goes

| Value         | Meaning                                                               | Typical evidence                                                                                                                                                                              |
| ------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app_code`    | The product is wrong. The test correctly caught it.                   | Diff touches the implementation under test; assertion failure on a value, not a locator; error surfaces from application code in the stack                                                    |
| `test_code`   | The product is fine. The test is wrong, stale, or badly synchronised. | Locator/timeout error; test asserts immediately after an async action; diff touches only the spec, or replaces a name, path or field the test still uses; shared fixture mutated across tests |
| `environment` | Neither. The run itself was broken.                                   | Port already in use; DNS/network error; missing binary; OOM; runner timeout with no assertion reached; browser launch failure                                                                 |

### Axis 2 — `determinism`: how it behaves on rerun

| Value           | Meaning                                     | Typical evidence                                                                                                                   |
| --------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `deterministic` | Fails every time under the same conditions. | `statusHistory` shows an unbroken failure streak; failed on all retry attempts; flakiness score near 0 with current status failing |
| `intermittent`  | Fails some of the time.                     | Alternating pass/fail history; passed on retry within the same run; high flakiness score                                           |

### Labelling rules

Applied in order; the first rule that fires decides.

1. **The run never reached the assertion** (browser crash, port bind failure, install error,
   OOM) → `environment`, regardless of anything else.
2. **The test is not a valid detector** → `test_code`, even if the product also has a race,
   because such a test cannot be evidence about the product. Either of these is enough:
   - **It encodes an unsafe assumption.** It asserts without waiting for an async effect, depends
     on another test's state, or depends on list order that is not guaranteed.
   - **It is stale.** It still uses a contract that the change under test replaced or withdrew on
     purpose. The contract is what a caller sees: a name, a path, a field, the shape of a request
     or a response. The diff has to show that this was the point of the change: the new form stands
     in place of the old one, a declared part of the contract is taken out, another caller is
     updated, or a comment says so. A change to what the code computes behind the same contract is
     not this. Where the diff does not show intent, do not assume it, and go on to the next rule.
3. **The failure reproduces against an unchanged product** (same commit, isolated run) →
   `test_code` if the test is at fault, `app_code` if the product is.
4. **Otherwise** → `app_code`.

For `determinism`: `deterministic` iff every attempt in the run failed **and** the recorded
history shows no pass in the last 5 runs of the same test at the same commit range. Anything
else is `intermittent`.

The history often does not say which commit each run was on. Then the cause decides which passes
count:

- **The evidence names a cause that, once present, is present on every run**, such as changed lines
  that turn the test's own inputs into the failing result, or something missing from the machine.
  Passes from before the failure began are from before that cause, so they do not count, however
  unstable the test used to be.
- **Otherwise** the cause comes and goes, as timing, order and load do, or the evidence does not
  name one. Passes count, whatever commit they were on.

Where history is absent (`isNew`), fall back to within-run retries only,
and mark the fixture `lowConfidenceGroundTruth: true` so it can be excluded from headline
metrics.

### Deciding the axes independently

The axes are orthogonal by construction, and treating them as one judgement is the most common
way to get both wrong. Knowing a failure is intermittent says nothing about whether the product
or the test is at fault: a product race and a missing `await` in the spec produce the same
alternating history. Decide `owner` from what the evidence implicates, decide `determinism` from
how the failure behaves across attempts and history, and do not let a conclusion on one axis
argue for a conclusion on the other.
