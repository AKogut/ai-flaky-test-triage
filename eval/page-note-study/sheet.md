# The answers of the page note study, without their versions

One mark each in `marks.json`, by the rule in `docs/eval-methodology.md`.

## top-row-missing-after-it-is-completed

**Cause:** The click went to the "Completed" filter above the list and not to the Complete button of the row, so the board shows finished tasks only and the task was never completed.

### 2c18e741

> The run reached the expect, which timed out with 'element(s) not found' for the row keyed by SEED[0] title. That locator/timeout pattern points to test_code. History is FFFFFFFF with no pass, so deterministic. No diff or app source was given, so app-side removal of the completed row is not ruled out.

### 3c49f12b

> All 8 runs failed with no passes in history, so deterministic. Owner test_code: the locator targets SEED[0] 'Write the incident postmortem', which is absent from the snapshot. The list shows two Done items under a Completed filter the test never selects, so the order and state assumption is unsafe. Product drop not ruled out.

### 4af3c5a4

> The snapshot shows the Completed filter button [pressed] with no Complete action visible. The test's getByRole name 'Complete' substring-matches it and .first() picks it, so the click filtered the list and the seed row vanished. Locator fault; the run reached the assertion. Implementation not provided, so this is inferred. All 8 runs failed with no passes.

### 54c5b3b2

> Run reached the assertion and failed with 'element(s) not found' on the row for SEED[0]. History is an unbroken 8-run failure streak. The diff is unavailable, so whether the seed or app changed is unknown; the test couples to SEED order and fixed data, so test_code is the lean call.

### 6f57fd15

> The assertion was reached and timed out on a locator, not a wrong value: element(s) not found for the seeded row. That fits a stale or mismatched test locator, though the app could have removed the row. No diff was available to settle it. Failed 8 of 8 with no pass in history, so deterministic.

### 71cdff0a

> The row for SEED[0] is absent. The snapshot shows the Completed filter [pressed] listing only two done items, so the test's unscoped .first() Complete click and SEED[0] order assumption likely did not hit the intended row. The test never sets a filter, so leftover state is plausible. Diff and app source are unavailable. 8/8 failures, so deterministic.

### 7f8a22c3

> Locator timeout: row for SEED[0] title never found after 10s, not a wrong status value. Spec keys the row on SEED[0] and asserts Done without a diff or app source to confirm the seed or row rendering. History FFFFFFFF with no pass gives deterministic. Owner is uncertain without app source.

### a5213f11

> The step getByRole('button', { name: 'Complete' }).first() matches the 'Completed' filter button by substring, and that filter precedes the list. The click switched the filter, hiding the task. The product behaved as designed. All 8 runs failed with no passes.

### a6ebe17c

> Every attempt failed and history is an unbroken FFFFFFFF streak, so deterministic. The row for SEED[0] is absent, and the snapshot shows the Completed filter pressed, which the test never sets. The test relies on SEED[0] being first and on the list state left by earlier steps. Diff and implementation are unavailable, so an app persistence bug is not ruled out.

### f83d58bb

> Failure is a locator timeout: the row for SEED[0] is never found after 10s, and no value assertion was reached. The test depends on SEED[0] and on .first() ordering. History is FFFFFFFF with no pass, so deterministic. The diff and source are unavailable, so app removal of the row cannot be ruled out.

## rename-renames-a-task

**Cause:** The test edited another row. The fourth Edit button belongs to "Review the release checklist", so that task got the new title, and "Draft the release notes" was never touched.

### 33111e2d

> The assertion is auto-retrying, not a sync race: the exact old title stayed present for the full 10s timeout (24 polls, 'unexpected value "1"'). Five consecutive failures, status history FFFFF, no pass. Diff unavailable and the Edit button nth(3) could target the wrong task, so test_code remains plausible.

### 4739a338

> The assertion's exact-text locator 'Draft the release notes' also matches an untouched seeded task ("Wait for the eval numbers first."), so it can never reach 0 regardless of the rename. Fails all 5 runs with no pass. The snapshot also shows the Edit target unchanged, which is unresolved.

### 6b1fb87a

> The snapshot still holds a separate To do task titled exactly 'Draft the release notes' (Wait for the eval numbers first.), so the exact-match count of 0 cannot hold regardless of the rename. The test relies on nth(3) and on fixture list contents, an unsafe assumption. Five straight failures, no passes: deterministic.

### 9de33cdc

> Every run failed (FFFFF, 5 consecutive, no pass). The test clicks Edit nth(3) without checking that this row is TASK, so it assumes list order. If the wrong row was renamed, TASK remains and the count stays at 1. The diff is unavailable, so an app rename bug cannot be ruled out.

### cb6753c3

> Assertion reached and failed on a stable value (24 polls, count 1), so not environment. The test clicks Edit via nth(3) and assumes that row is TASK; list order is unverified, so the test may be renaming a different task. Diff and source under test absent, so an app save bug cannot be excluded.

### d10b455e

> Assertion ran and failed on a value, so not environment. The spec picks the task with nth(3) on an unordered list and checks only that the exact old title is gone, never that the new one appears. Failure fits an order-dependent selector. Diff not provided, so app rename bug can't be ruled out. History FFFFF with no passes gives deterministic.

### d34bede2

> Failed on the only attempt, and the 5-run history is unbroken FFFFF, so deterministic. Owner is close: the test clicks Edit via nth(3), relying on list order, and the exact TASK text still shows. That could be a wrong row edited (test) or a rename that did not persist (app). No diff or implementation was provided to decide.

### dbeb0dc1

> Assertion expects exact text 'Draft the release notes' to be gone, but the snapshot shows a separate untouched task with that exact title. The edit targets nth(3), a different item, so the test's selection and global text assumption are wrong. Five consecutive failures.

### df3abefc

> The assertion expects zero elements with exact text 'Draft the release notes', but the snapshot shows a separate 'To do' task with that exact paragraph still present, so the check cannot pass even if the rename works. The locator is not unique for this fixture. The test fails 5 of 5 runs with no pass in history. The snapshot also shows the renamed item unchanged, which is unexplained.

### fc45d042

> The test clicks Edit with nth(3), which in the snapshot is the 'Draft the release notes for 2.0' Done item, not the exact 'Draft the release notes' item it asserts on. Five straight failures with no pass, so deterministic. Snapshot shows the edited item unchanged, so app cause is not ruled out.

## remove-removes-a-task-from-the-board

**Cause:** The deletion was never confirmed. Delete only asks, and the row is waiting for a click on "Confirm delete".

### 1089d030

> Assertion failure on a value, not a locator: the row resolved to 1 element for the full 10s auto-retry window, which rules out a simple timing race. The click helper, fixtures and diff are absent, so a wrong click target in the spec cannot be excluded. History FFFFF with no passes gives deterministic.

### 3243521e

> Run reached the assertion. The test clicks Delete then waits 10s with auto-retrying toHaveCount(0), which polled 24 times and still found 1 row. History is FFFFF with no pass. The diff and implementation are unavailable, so product vs. shared-state or duplicate-row test fixture cannot be ruled out.

### 3d4e5d9f

> Five consecutive failures with no pass in history, so deterministic. Snapshot shows a Confirm delete/Cancel step the test never clicks, which suggests the delete flow changed. Diff is unavailable, so I cannot tell whether that was intended (test_code) or a regression (app_code). Falling back to the default rule gives app_code. Close call.

### 470f0ff4

> The assertion fails on a value (expected 0, received 1) after Delete is clicked. The snapshot shows a Confirm delete/Cancel prompt the test never clicks. No diff is provided, so the spec could be stale, but intent is not shown and rule 4 applies. History FFFFF with no pass makes it deterministic. Tension: test_code is plausible.

### 9bbf109b

> Assertion uses auto-retrying toHaveCount and still sees the row for 10s after Delete click, so the test waits properly and the product appears not to remove the task. Diff and implementation are unavailable, so the product cause is unverified. History FFFFF with no pass gives deterministic.

### a79c8cc6

> The test clicks Delete and asserts the row is gone, but the snapshot shows a Confirm delete/Cancel step the test never takes. The diff is unavailable, so I cannot confirm the change added confirmation on purpose (stale-contract rule not shown), so the default falls to app_code. Close call with test_code. History is 5 straight failures with no pass.

### e3cd6b08

> Test waits correctly via auto-retrying toHaveCount, yet the row stayed at 1 for 10s across 24 polls after clicking Delete. Status history FFFFF with no pass. The diff and implementation are unavailable, so the click handler could be at fault; confidence is moderate.

### f4a23fd6

> The Delete click opened an inline confirmation: the row shows button "Confirm delete" and "Cancel", and the test never confirms, so the task remains (Received: 1). No diff was given to show the confirm step is new, so the stale-test rule cannot fire; rule 4 gives app_code. Unchanged-product repro is unknown. All five runs failed with no pass in history, so deterministic.

### f5312e6b

> Failure is a missing confirmation step, not timing: the 24 polls all resolved to 1 element, and the snapshot shows a Confirm delete/Cancel dialog after the test's Delete click. The diff is unavailable, so I cannot confirm the confirm step was an intended change; rule 4 gives app_code. History FFFFF with no pass is deterministic.

### ffedb402

> The click is awaited and toHaveCount auto-retries for 10s, with the locator resolving to 1 element across 24 polls, so the spec has no async race and the delete did not take effect. Diff and implementation were unavailable, so a wrong action helper is not ruled out. Deterministic: 5/5 failures with no passes in history.

## finished-work-shows-a-finished-task-when-the-board-opens

**Cause:** The board opened with the "Active" filter on, which hides finished tasks. No step of the test chose it: the application did.

### 1eaebade

> Run reached the assertion: toBeVisible waited the full 10000ms and the element was never found. No diff or implementation was provided, so whether the finished task is missing from the app or from seeded data cannot be decided. Default rule gives app_code at low confidence. History FFFFF with no pass means deterministic.

### 68f8a10a

> Five straight failures, no pass in history: deterministic. Snapshot shows the Active filter pressed with no completed items, so the finished task is hidden. The test never sets a filter and the diff is unavailable, so intent to change the default cannot be checked. Lean app_code; open() in board.js unseen.

### 72bbdb6c

> The snapshot shows the Active filter pressed and no completed task in the list, so the finished task is hidden by a filter the test never sets. The test assumes it is visible on open. The app's default filter and board.js are not shown, so an app defect is possible. Streak FFFFF is unbroken.

### 72c04821

> The snapshot shows the 'Active' filter pressed and the finished task absent, while the test's own steps click nothing. The filter came from open() or the app default, neither of which is shown. No diff is available, so the stale-test rule cannot fire and the default applies. History is FFFFF with no pass, so deterministic.

### 852550ee

> Failed all 5 recorded runs with no pass, so deterministic. Locator timeout suggests test_code, but no diff or implementation is available, so no stale-contract or unsafe-assumption evidence shows. Default by rule 4 is app_code, with low confidence.

### 9d84feeb

> Snapshot shows the default filter is Active [pressed], which hides completed tasks, and the test never selects All or Completed. No diff is provided to show a stale contract, so product behaviour is the default. History FFFFF has no pass, so deterministic. Commit not recorded; test_code is a close alternative.

### bd347abf

> Every run in the history failed (FFFFF, 5 consecutive) and no pass is recorded, so deterministic. The snapshot shows the Active filter pressed with no completed task listed, and the test takes no filter step. The diff and board.js are not provided, so I cannot tell whether the default filter is a regression or a stale assumption.

### bdcffc72

> All five recorded runs failed with no pass, so deterministic. The error is a consistent element-not-found after a 10s wait, which points at missing product behaviour rather than a race. The diff is unavailable and the implementation was not provided, so test-side causes such as a stale locator or fixture can't be ruled out.

### eee94eed

> Fails 5 of 5 runs with no pass on record, so deterministic. The run reached the assertion and the locator for the finished task times out after 10000ms with element(s) not found, a locator/timeout pattern. No diff or implementation was provided, so the app hiding finished tasks or a fixture lacking the row cannot be ruled out. Low confidence.

### f52df4de

> Run reached the assertion and waited the full 10000ms timeout for a finished task, so not environment. Diff and fixture seeding are unavailable, so stale-test or missing-data causes can't be ruled out. Default to app_code. History FFFFF with no pass means deterministic.

## descriptive-title-gives-a-task-a-more-descriptive-title

**Cause:** The server refused the new title, so it was never saved. That the title is too long may be said or not.

### 18d678e1

> Run reached the assertion and history is FFFFF with no pass, so deterministic. Owner is unclear: the test fills a ~280-char title and expects exact row text, element not found after 10s. No diff or implementation was provided, so a product length cap (app_code) cannot be ruled out against invalid test input (test_code). Defaulting to app_code at low confidence.

### 345b913e

> Run reached the assertion and timed out waiting for the row (element(s) not found). History is FFFFF with 5 consecutive failures and no pass, and the cause (a very long title) is present on every run. Owner is uncertain: the diff and implementation are absent, so I cannot tell whether the app truncates or rejects long titles (product) or the test uses unrealistic input (test).

### 63696efb

> Save was rejected: the page shows an alert with the request body error, and the task still has its old title. The title is about 280 characters, so a server length or schema limit is plausible, which would make the app the cause. No diff or implementation was provided, so this is unconfirmed. Five straight failures with no pass recorded give deterministic.

### 65025507

> Streak FFFFF with no pass in the last 5 runs, so deterministic. The page shows an alert 'the request body is not valid' after Save, so the product rejected the save and the row never appeared. No diff or server validation rules were provided, so I cannot tell whether a deliberate length limit makes the test stale or whether the product is wrong. Defaulting to app_code with low confidence.

### 816f2983

> Run never reached a non-assertion failure; the assertion timed out. Snapshot shows alert 'the request body is not valid' and the task still titled 'Review the migration plan', so the app rejected the save. No diff is given, so I cannot tell if a title length limit is intentional (test_code) or a product bug (app_code). History FFFFF with 5 consecutive failures supports deterministic.

### 899f3bbe

> Save was clicked, then the row for a title of roughly 300 characters was not found after 10s. The diff and sourceUnderTest are unavailable, so I cannot tell whether the product truncates or rejects long titles (app_code) or the test's expectation is stale (test_code). History FFFFF has no pass, and the title length is a constant cause, so deterministic. Owner is a close call.

### a68f922b

> The save was rejected: the snapshot shows an alert saying the request body is not valid and the original title still listed, so the assertion failed on a rejected save. The diff is unavailable, so I cannot tell whether a title length limit is intended (test_code) or the app wrongly rejects a valid title. History is FFFFF with 5 consecutive failures.

### c168182e

> Run reached the assertion and toBeVisible auto-waited 10s, so no unsafe sync. The test saves a long title and expects it shown exactly; nothing shows it is stale. Diff and implementation are unavailable, so an app title limit or truncation is unverified. History FFFFF with the same input each run: deterministic.

### c921c5b9

> Five consecutive failures with no pass in history, and one attempt, so deterministic. Locator waits the full 10s, so no async race. The title is about 285 chars; the row is never found, which suggests the app truncates, rejects, or alters long titles. No diff or implementation was given, so this is unconfirmed.

### f7ca4c46

> Save was rejected: the snapshot alert reads 'the request body is not valid' and the row still shows the old title. History is FFFFF with no passes and the test input is fixed, so it fails every time. No diff was provided, so a stale-contract or length-limit change cannot be ruled in or out. Defaulting to app_code, with low confidence.

## starting-tasks-lists-the-tasks-the-board-starts-with

**Cause:** The application could not reach its server, so it had no tasks to show.

### 16dba462

> Snapshot shows an alert 'the server could not be reached' with no task list, so the seeded items never loaded and the count of 0 follows from that. History FFFFF has no pass and this is the only attempt. Diff and server source are absent, so an app-side server bug can't be ruled out.

### 30b33f32

> Page snapshot shows an alert 'the server could not be reached' and zero task-item elements, so the list never loaded from the backend. That points to a broken run, not a product value bug. Not confirmed: no server logs, no commit info, and the server could be app code. History FFFFF with no pass, single attempt failing.

### 7304eedb

> The snapshot shows an alert 'the server could not be reached' with zero task items, so the data never loaded and the run likely lacked a working server. History is FFFFF with no pass, so the failure is deterministic. Server startup is not in the evidence, so this is inferred.

### 73e2861b

> Run reached the assertion and waited 10s with 24 polls, getting 0 task-item elements where 6 were expected. The test waits properly, so the failure is not a missing await. History FFFFF with no pass, so deterministic. Owner is a lean toward app_code: the board never renders seed data. The diff and implementation are unavailable, so test helper or server seeding is not ruled out.

### 7fb801a3

> The page snapshot shows an alert 'the server could not be reached', so the board never loaded its tasks and the count stayed 0. History is FFFFF with no pass and no recorded commit, so the failure reads as persistent. Whether the server is missing or the app points at the wrong address is not visible from the input.

### 8bddfc3d

> The page snapshot shows the app's alert 'the server could not be reached', and the locator resolved to 0 items for all 24 polls. That points to the backend being unreachable in the run, not a wrong count. History is FFFFF with no pass, and commits are not recorded, so determinism is deterministic. The diff is unavailable, so app-side server handling is unverified.

### e4b68d1d

> Run reached the assertion and timed out with 0 task-item elements against an expected 6 after 24 polls. History FFFFF has no pass and attempts=1, so deterministic. Diff and source under test are unavailable, so app vs environment (unseeded server) is unresolved.

### e8b9795b

> The assertion ran and failed on a value: toHaveCount auto-waits 10s, so the test is not badly synchronised. History is FFFFF with no pass. No diff or implementation was provided, so it cannot be confirmed whether the board or the seed setup is at fault.

### fb69cbf7

> The run reached a web-first toHaveCount assertion that auto-waited 10s and never saw any task-item, so the board rendered nothing. Assertion reached rules out environment. No diff or implementation was supplied, so app vs seeding/env cannot be confirmed. History FFFFF with no passes gives deterministic.

### fed6076f

> Run reached the assertion, so not environment. No diff or implementation source was provided, so the cause is unclear. Locator is 0 elements across 24 polls, which could be unseeded app state or a stale locator. Default rule gives app_code. History FFFFF with no pass means deterministic.
