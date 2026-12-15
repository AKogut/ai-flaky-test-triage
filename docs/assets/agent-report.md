<!-- sentra:report -->
## Flaky-test triage

7 failing or newly-unstable tests on `344/merge` at `a65391b`.

**app_code+deterministic** 1 · **app_code+intermittent** 2 · **test_code+deterministic** 1 · **test_code+intermittent** 1 · **environment+deterministic** 1 · **environment+intermittent** 1

**7 of 7** failed before this run too, in the history restored for it.


| Test | Quadrant | Confidence | Reason |
| --- | --- | --- | --- |
 | tests/e2e/after-a-restart.spec.ts›keeps a completed task completed after the server restarts | environment+intermittent | 0.78 | Run died at the port bind (EADDRINUSE on 127.0.0.1:4314, 8 ms) before any assertion, so rule 1 makes it environment. The spec's fixed PORT under parallel mode … | 
 | tests/e2e/reorder-quick-succession.spec.ts›keeps both moves when two different tasks are moved | app_code+intermittent | 0.68 | The DB poll already confirmed OTHER at index 0, yet the UI showed another title for 10s. That points to the client applying a stale reorder response under chao… | 
 | tests/e2e/complete-and-reopen.spec.ts›keeps a task open when it is completed and reopened straight away | app_code+intermittent | 0.68 | Test waits for both PATCH replies and for the DB to read 'active', then sees 'Done' for 10s. The UI kept a stale state under chaos delays, a product race the t… | 
 | tests/e2e/find-by-name.spec.ts›finds a newly added task in the active list | test_code+intermittent | 0.72 | The test adds 'Review the incident timeline' and then asserts on getByText('Review the'), which now matches two rows, so strict mode fails by the test's own co… | 
 | tests/e2e/back-and-forth.spec.ts›keeps every move when two tasks trade places sixty times | app_code+deterministic | 0.75 | Unbroken 35-run failure streak, flakiness 0.00, single attempt failed. The test waits for the reorder response and then polls the DB, so it is synchronised. Th… | 
 | tests/e2e/board-in-webkit.spec.ts›adds a task from the keyboard in WebKit | environment+deterministic | 0.93 | Rule 1: the run never reached the assertion. WebKit failed to launch because its executable is missing from the runner cache (2 ms run). The diff only changes … | 
 | tests/e2e/board-on-open.spec.ts›opens on the seeded tasks, in order | test_code+deterministic | 0.60 | Fails 35/35 runs, so it predates this listen/host diff, which touches no seed or board code. The spec hardcodes five titles while its sibling derives them from… | 

### keeps both moves when two different tasks are moved

`tests/e2e/reorder-quick-succession.spec.ts` — **app_code+intermittent**, confidence 0.68

The DB poll already confirmed OTHER at index 0, yet the UI showed another title for 10s. That points to the client applying a stale reorder response under chaos, a product race. The test waits properly. The diff only changes server listen/host code, and failures predate it. A timing cause means the recent passes count. Client source was not available to confirm.

### keeps a task open when it is completed and reopened straight away

`tests/e2e/complete-and-reopen.spec.ts` — **app_code+intermittent**, confidence 0.68

Test waits for both PATCH replies and for the DB to read 'active', then sees 'Done' for 10s. The UI kept a stale state under chaos delays, a product race the test caught. No unsafe wait; the diff (listen host) has no visible UI link. Last 5 runs include passes and the cause is timing, so intermittent. UI source not given and diff is truncated.

### keeps every move when two tasks trade places sixty times

`tests/e2e/back-and-forth.spec.ts` — **app_code+deterministic**, confidence 0.75

Unbroken 35-run failure streak, flakiness 0.00, single attempt failed. The test waits for the reorder response and then polls the DB, so it is synchronised. The stored order is still wrong at move 55, which points at product reorder logic. The diff only changes listen host and port, and reorder source isn't provided, so rule 4 applies.

<details>
<summary>keeps a completed task completed after the server restarts</summary>


`tests/e2e/after-a-restart.spec.ts` — **environment+intermittent**, confidence 0.78

Run died at the port bind (EADDRINUSE on 127.0.0.1:4314, 8 ms) before any assertion, so rule 1 makes it environment. The spec's fixed PORT under parallel mode hints at a test cause, but rule 1 fires first. History ends ...PFPPF; port contention comes and goes, so those passes count: intermittent. Diff hunks truncated.

</details>

<details>
<summary>finds a newly added task in the active list</summary>


`tests/e2e/find-by-name.spec.ts` — **test_code+intermittent**, confidence 0.72

The test adds 'Review the incident timeline' and then asserts on getByText('Review the'), which now matches two rows, so strict mode fails by the test's own construction. The diff touches only server listen/host code, not the spec or the UI. The history alternates, with passes in the last 5 (…PPFFF), likely when the chaos-enabled add does not land. One attempt only.

</details>

<details>
<summary>adds a task from the keyboard in WebKit</summary>


`tests/e2e/board-in-webkit.spec.ts` — **environment+deterministic**, confidence 0.93

Rule 1: the run never reached the assertion. WebKit failed to launch because its executable is missing from the runner cache (2 ms run). The diff only changes server listen code. The single attempt failed and history is an unbroken 35-run failure streak, so there is no pass in the last 5. A missing binary is present on every run.

</details>

<details>
<summary>opens on the seeded tasks, in order</summary>


`tests/e2e/board-on-open.spec.ts` — **test_code+deterministic**, confidence 0.60

Fails 35/35 runs, so it predates this listen/host diff, which touches no seed or board code. The spec hardcodes five titles while its sibling derives them from SEED. The extra title sits mid-list, which looks like a seed task, not leaked state, so the hardcoded list is likely stale. Seed source is absent, so a wrong seed can't be ruled out.

</details>

<details>
<summary>Flaky debt (7)</summary>

Each of these failed, timed out or was flaky in an earlier run of the history restored for this run. On a pull request that history comes from the default branch’s cache, and it keeps at most 50 runs per test by default, so a date is the earliest it holds. Nothing here says a failure has nothing to do with this change.

| Test | Unstable since | Runs on record | Recent history |
| --- | --- | --- | --- |
| tests/e2e/find-by-name.spec.ts›finds a newly added task in the active list | 2026-11-23 | 88 | FPFFFFFFFPFFFFFPFFFFFFPPPFFFPFFFFFFFPFFFFFPFFPPFFF |
| tests/e2e/reorder-quick-succession.spec.ts›keeps both moves when two different tasks are moved | 2026-11-23 | 88 | PFFPPFPPFPPFFPFFFFFPFPFFPPFPPPPPPPPFPPPFPPPPPPPFPF |
| tests/e2e/after-a-restart.spec.ts›keeps a completed task completed after the server restarts | 2026-11-27 | 35 | FFFFPPPFFFFFFFFPPFFPFFPFFPPFPPPFPPF |
| tests/e2e/back-and-forth.spec.ts›keeps every move when two tasks trade places sixty times | 2026-11-27 | 35 | FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF |
| tests/e2e/board-in-webkit.spec.ts›adds a task from the keyboard in WebKit | 2026-11-27 | 35 | FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF |
| tests/e2e/board-on-open.spec.ts›opens on the seeded tasks, in order | 2026-11-27 | 35 | FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF |
| tests/e2e/complete-and-reopen.spec.ts›keeps a task open when it is completed and reopened straight away | 2026-11-27 | 35 | FFPPPFPFPPPFFFFFFFFFFPPPFPFFFPPPPFF |

</details>

---

Model `claude-opus-5-5` · triage `triage.v2` · 79788 tokens · $0.4127

**Measured accuracy of this classifier: 81% joint** on the golden dataset (prompt triage.v2, dev slice, n=31). It is wrong about 19% of failures — read the verdicts above with that in mind. [Methodology](https://github.com/AKogut/ai-flaky-test-triage/blob/main/docs/eval-methodology.md)
