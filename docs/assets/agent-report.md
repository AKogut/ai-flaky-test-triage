<!-- sentra:report -->
## Flaky-test triage

3 failing or newly-unstable tests on `255/merge` at `16aced3`.

**app_code+intermittent** 1 · **test_code+intermittent** 2


| Test | Quadrant | Confidence | Reason |
| --- | --- | --- | --- |
 | tests/e2e/board-updates.spec.ts›shows an added task promptly | test_code+intermittent | 0.75 | The diff only touches agents/report*, not the board app, so the product is unchanged. Under chaos the test waits only 120ms, while a sibling waits the default … | 
 | tests/e2e/reorder-quick-succession.spec.ts›keeps both moves when a task is moved twice in quick succession | app_code+intermittent | 0.72 | The test waits for both reorder responses and for the DB to hold TASK at index 2, then the UI shows another title for 10s. The product UI disagrees with its ow… | 
 | tests/e2e/find-by-name.spec.ts›finds a newly added task in the active list | test_code+intermittent | 0.75 | Strict mode violation: the test adds 'Review the incident timeline', then asserts on the bare prefix, which matches two rows. That is the test's own ambiguous … | 

### keeps both moves when a task is moved twice in quick succession

`tests/e2e/reorder-quick-succession.spec.ts` — **app_code+intermittent**, confidence 0.72

The test waits for both reorder responses and for the DB to hold TASK at index 2, then the UI shows another title for 10s. The product UI disagrees with its own stored state under chaos timing. The diff only touches agents/ report tooling, not the app. History alternates with passes in the last 5. Implementation source is not given.

<details>
<summary>shows an added task promptly</summary>


`tests/e2e/board-updates.spec.ts` — **test_code+intermittent**, confidence 0.75

The diff only touches agents/report*, not the board app, so the product is unchanged. Under chaos the test waits only 120ms, while a sibling waits the default deadline: a badly synchronised test. The cause is timing, so passes count, and the last 5 runs include passes (PPPPF). There was one attempt and no retry. The 'promptly' title leaves some doubt that the budget is the product contract.

</details>

<details>
<summary>finds a newly added task in the active list</summary>


`tests/e2e/find-by-name.spec.ts` — **test_code+intermittent**, confidence 0.75

Strict mode violation: the test adds 'Review the incident timeline', then asserts on the bare prefix, which matches two rows. That is the test's own ambiguous locator. The diff touches only agents/ files, so nothing in the change introduced it. History has passes in the last 5 (…PPFFF), and the unchanged test under chaos varies, so those passes count.

</details>

---

Model `claude-opus-5-5` · triage `triage.v2` · 33386 tokens · $0.1737

**Measured accuracy of this classifier: 81% joint** on the golden dataset (prompt triage.v2, dev slice, n=31). It is wrong about 19% of failures — read the verdicts above with that in mind. [Methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md)
