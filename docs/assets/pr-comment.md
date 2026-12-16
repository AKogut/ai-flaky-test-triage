<!-- sentra:report -->
## Flaky-test triage

6 failing or newly-unstable tests on `353/merge` at `e445b1b`.

**app_code+deterministic** 1 · **app_code+intermittent** 1 · **test_code+deterministic** 1 · **test_code+intermittent** 1 · **environment+deterministic** 1 · **environment+intermittent** 1

**6 of 6** failed before this run too, in the history restored for it.


| Test | Quadrant | Confidence | Reason |
| --- | --- | --- | --- |
 | tests/e2e/after-a-restart.spec.ts›keeps a completed task completed after the server restarts | environment+intermittent | 0.80 | Port bind failed (EADDRINUSE) in 13 ms, so no assertion was reached; rule 1 makes it environment. Tension: the spec gives every test one fixed PORT under paral… | 
 | tests/e2e/find-by-name.spec.ts›finds a newly added task in the active list | test_code+intermittent | 0.74 | The test adds 'Review the incident timeline' and then asserts on the bare prefix 'Review the'. That locator is ambiguous by the test's own doing, causing a str… | 
 | tests/e2e/reorder-quick-succession.spec.ts›keeps both moves when two different tasks are moved | app_code+intermittent | 0.60 | The DB poll on line 55 passed with OTHER at index 0, and line 53 had already shown OTHER first. The UI later reverted to another title, which suggests a produc… | 
 | tests/e2e/back-and-forth.spec.ts›keeps every move when two tasks trade places sixty times | app_code+deterministic | 0.72 | The assertion was reached. The spec waits for the reorder response and then polls the DB for 10s, so it is synchronised. The diff only swaps a test helper; 54 … | 
 | tests/e2e/board-in-webkit.spec.ts›adds a task from the keyboard in WebKit | environment+deterministic | 0.92 | WebKit failed to launch because its executable is missing, so the test never reached its assertion (rule 1). The diff only touches two other specs. The only at… | 
 | tests/e2e/board-on-open.spec.ts›opens on the seeded tasks, in order | test_code+deterministic | 0.60 | Board shows an extra 'Review the release checklist' row that the hardcoded five-title list omits, failing on an unchanged product (diff touches neither test no… | 

### keeps both moves when two different tasks are moved

`tests/e2e/reorder-quick-succession.spec.ts` — **app_code+intermittent**, confidence 0.60

The DB poll on line 55 passed with OTHER at index 0, and line 53 had already shown OTHER first. The UI later reverted to another title, which suggests a product stale-response race under chaos. The diff only swaps a test helper for action(), with no contract change. Passes in the last 5 runs count because the cause is timing. Implementation source is absent, so the owner call is unconfirmed.

**Hypothesis** (race, confidence 0.55): Likely a client stale-response race under chaos. Line 53 saw OTHER first and the DB poll saw OTHER at index 0, so the server kept both moves. The UI then reverted to the original first row. This fits the client replacing its list with the delayed answer to the first reorder (TASK's move), which arrives after OTHER's optimistic move and carries the pre-second-move order. The client reorder/response handler was not shown, so this is inferred, not traced. The helper swap in the diff is unlikely to matter: the test was flaky long before it.

**Alternative:** The UI may re-fetch the list after each write and render a server snapshot taken before the second write committed. That is a read-after-write ordering problem on the server or fetch side, not stale response handling. It is also possible that action() in tests/e2e/board.js (not shown) resolves a different control than the old row-scoped button. Confirming either needs the client reorder handler and board.js.

**Files:** `tests/e2e/reorder-quick-succession.spec.ts`

**Suggested fix:** In the client reorder handler, drop responses to superseded reorder requests so a late reply to an earlier move cannot overwrite the list after a later move.

No client code or board.js was shown, so no patch. The likely mechanism is an older reorder response replacing newer optimistic state. Tag each reorder request with an increasing sequence number and apply a response only if it belongs to the latest request. Older replies should still trigger rollback on error. This beats widening timeouts or serialising clicks in the test, which hide the race. Verify first. If the UI re-fetches after each write and renders a snapshot taken before the second commit, the fix belongs in fetch ordering instead. Also check that action() resolves the same row-scoped button the removed moveUp used.

**Risks:** If the client relies on the reorder response to reconcile server-assigned positions or ids, ignoring stale replies could leave local order diverged from the server unless the latest reply carries the full list.; A rollback path keyed to a failed earlier request could be skipped if the error check sits behind the new staleness guard, leaving an optimistic move shown that the server rejected.; If the real cause is a re-fetch after write rather than applying the write response, this change does nothing and the flake persists under chaos.

**Test gap:** No deterministic test covers out-of-order reorder responses; this one depends on chaos timing. Use page.route to hold the first /api/tasks/reorder response until the second has completed, then assert the UI order still matches stored(db). A reducer-level unit test applying responses out of order would pin the client rule directly.

### keeps every move when two tasks trade places sixty times

`tests/e2e/back-and-forth.spec.ts` — **app_code+deterministic**, confidence 0.72

The assertion was reached. The spec waits for the reorder response and then polls the DB for 10s, so it is synchronised. The diff only swaps a test helper; 54 moves succeed with it, so it is not stale. The product loses a stored move at move 55. All 46 recorded runs failed, so it is deterministic. Implementation source is unavailable, so the product cause is unconfirmed.

**Hypothesis** (logic_error, confidence 0.45): 54 moves persist, then move 55 is answered but the DB row never changes, even after 10s of polling. The diff only swaps a test helper. A likely cause is a reorder that stores positions as float midpoints: each swap halves the gap below the first row, and after about 53 halvings a double cannot hold a new midpoint, so the write is a no-op. This is unconfirmed, because the reorder handler and the position code were not shown. The failure also predates this diff: all 46 recorded runs failed.

**Alternative:** The reorder endpoint fails at move 55 for a reason other than precision: it rejects or drops the request, hits a rate limit or a retry cap, or computes neighbours from stale state, while still returning a response. The test's waitForResponse accepts any response, including an error status. The status of the 55th /api/tasks/reorder response and the server's reorder source would decide between this and the precision hypothesis.

**Files:** `tests/e2e/back-and-forth.spec.ts`

**Suggested fix:** Fix the server reorder so repeated adjacent swaps keep changing stored order, e.g. by rebalancing positions when the gap runs out; first make the test check the reorder response status.

The reorder handler and position code were not shown, so I can't write a real app patch. Start by confirming the mechanism: the test's &#96;answered&#96; accepts any response, so have it assert a 2xx status. A non-2xx at move 55 points to rejection or a rate limit. A 2xx with no DB change points to the no-op write. If positions are float midpoints, the fix is to rebalance when the midpoint equals a neighbour (rewrite positions as evenly spaced integers in one transaction), or to swap the two rows' position values for an adjacent move. Do not raise the poll timeout: the row never changes, so waiting longer cannot help.

_Illustrative only — nothing applies this._

```diff
--- a/tests/e2e/back-and-forth.spec.ts
+++ b/tests/e2e/back-and-forth.spec.ts
@@
-const answered = (page: Page): Promise<unknown> =>
-  page.waitForResponse((response) => response.url().endsWith('/api/tasks/reorder'))
+const answered = async (page: Page): Promise<void> => {
+  const response = await page.waitForResponse((r) => r.url().endsWith('/api/tasks/reorder'))
+  expect(response.ok(), `reorder answered ${String(response.status())}`).toBe(true)
+}
```

**Risks:** Rebalancing rewrites every row's position, so a concurrent reorder computed against the old values can land in the wrong slot unless both run in one transaction or take a lock.; Rows already stored with exhausted float gaps will stay stuck until a rebalance touches them, which may need a one-off migration.; The status assertion changes this test's failure message and point of failure; a server that returns 200 for a no-op write still passes the check, so it narrows the cause but does not settle it.; Swapping position values instead of using midpoints changes behaviour for any caller that moves a task across several rows, which was not shown.

**Test gap:** A unit test on the position/reorder function that alternates an adjacent swap 100+ times and asserts the order flips every time would catch this without a browser. The e2e test already caught it: it failed in all 46 recorded runs, so the gap is that a persistent failure went unaddressed, not missing coverage.

<details>
<summary>keeps a completed task completed after the server restarts</summary>


`tests/e2e/after-a-restart.spec.ts` — **environment+intermittent**, confidence 0.80

Port bind failed (EADDRINUSE) in 13 ms, so no assertion was reached; rule 1 makes it environment. Tension: the spec gives every test one fixed PORT under parallel mode, which looks like a test defect, but rule 1 wins. The last 5 runs include passes, and a port collision comes and goes, so those passes count: intermittent.

</details>

<details>
<summary>finds a newly added task in the active list</summary>


`tests/e2e/find-by-name.spec.ts` — **test_code+intermittent**, confidence 0.74

The test adds 'Review the incident timeline' and then asserts on the bare prefix 'Review the'. That locator is ambiguous by the test's own doing, causing a strict mode violation; the product looks fine. The diff touches neither this spec nor product code. The last 5 history entries include passes (…FFPPF), likely when chaos drops the add, so the failure is intermittent.

</details>

<details>
<summary>adds a task from the keyboard in WebKit</summary>


`tests/e2e/board-in-webkit.spec.ts` — **environment+deterministic**, confidence 0.92

WebKit failed to launch because its executable is missing, so the test never reached its assertion (rule 1). The diff only touches two other specs. The only attempt failed and history is an unbroken 46-run failure streak. A missing binary is a cause present on every run, so no pass would count anyway.

</details>

<details>
<summary>opens on the seeded tasks, in order</summary>


`tests/e2e/board-on-open.spec.ts` — **test_code+deterministic**, confidence 0.60

Board shows an extra 'Review the release checklist' row that the hardcoded five-title list omits, failing on an unchanged product (diff touches neither test nor code). Seed source not given: either the list is out of date or another test's added task leaked in; both are test faults. Sole attempt failed, 46/46 history F.

</details>

<details>
<summary>Flaky debt (6)</summary>

Each of these failed, timed out or was flaky in an earlier run of the history restored for this run. On a pull request that history comes from the default branch’s cache, and it keeps at most 50 runs per test by default, so a date is the earliest it holds. Nothing here says a failure has nothing to do with this change.

| Test | Unstable since | Runs on record | Recent history |
| --- | --- | --- | --- |
| tests/e2e/find-by-name.spec.ts›finds a newly added task in the active list | 2026-11-27 | 99 | FFFFPFFFFFFPPPFFFPFFFFFFFPFFFFFPFFPPFFFFFFFFPFFPPF |
| tests/e2e/reorder-quick-succession.spec.ts›keeps both moves when two different tasks are moved | 2026-11-27 | 99 | FFPFFFFFPFPFFPPFPPPPPPPPFPPPFPPPPPPPFPFPPPFPPPPFFF |
| tests/e2e/after-a-restart.spec.ts›keeps a completed task completed after the server restarts | 2026-11-27 | 46 | FFFFPPPFFFFFFFFPPFFPFFPFFPPFPPPFPPFFPFFFPPFPFF |
| tests/e2e/back-and-forth.spec.ts›keeps every move when two tasks trade places sixty times | 2026-11-27 | 46 | FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF |
| tests/e2e/board-in-webkit.spec.ts›adds a task from the keyboard in WebKit | 2026-11-27 | 46 | FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF |
| tests/e2e/board-on-open.spec.ts›opens on the seeded tasks, in order | 2026-11-27 | 46 | FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF |

</details>

---

Model `claude-opus-5-5` · triage `triage.v2`, root-cause `root-cause.v1`, fix-suggestion `fix-suggestion.v1` · 90342 tokens · $0.5232, $0.0530 of it on responses the run could not use

**Measured accuracy of this classifier: 81% joint** on the golden dataset (prompt triage.v2, dev slice, n=31). It is wrong about 19% of failures — read the verdicts above with that in mind. Root causes and suggested fixes are not scored at all. [Methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md)

