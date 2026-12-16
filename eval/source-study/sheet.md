# The answers of the source study, without their arms

Mark each one in `scores.json` by the rules in `docs/eval-methodology.md`, before opening `arms.json`.

`[file]` stands for a path. `[evidence]` stands for what the answer says it was or was not shown, in both arms.

## a late answer undoes a move

- **cause:** Two moves are in flight. The answer to the first arrives after the answer to the second, and the client applies it, so the list goes back to the older order. The server is right.
- **place:** `move` in `useTasks`
- **from:** `reorder-quick-succession.spec.ts` in `tests/e2e/README.md`

### list-order-reverts-after-two-quick-moves

#### 24d32ca6

> After both clicks the UI briefly showed TASK at nth(2), and the DB ends with TASK at index 2. Then the UI reverts to the one-move order, with 'Renew the staging certificate' back at nth(2) and TASK presumably at nth(3). Likely cause: the client replaces its list with each /api/tasks/reorder response, and the first move's response lands after the second optimistic update and overwrites it. The client reorder code [evidence], so this is inferred from the symptom alone.

- mechanism: race
- symbols: moveUp, reorderResponses
- alternative: The overwrite comes not from the first response but from a follow-up refetch of the task list. The client refetches after the first reorder, and the server answers it before the second reorder commits. That pre-second-move snapshot replaces the correct optimistic state. A server-side ordering or transaction issue, such as the list endpoint sorting by a stale position field, would look the same. [evidence] the client reorder/store code and the list endpoint, [evidence] of [evidence].

#### 27f81c44

> Likely race in useTasks.move. Each call paints optimistically, then replaces the whole list with whatever its reorderTask response returns, with no guard against stale replies. Two quick moves put two requests in flight. If the first reply (TASK still at index 3) lands after the second, it overwrites the correct order. The DB ends right but the UI keeps the one-move order, with the old index-2 task at nth(2). [evidence] in [evidence] but not proven: the server reorder handler and api.reorderTask [evidence] and could also return a stale list.

- mechanism: race
- symbols: useTasks, move, reposition, api.reorderTask, TaskRow.swapWith
- alternative: The server's /api/tasks/reorder handler ([evidence]) may answer the second request with a list read before its write committed, or may process concurrent reorders out of order while the DB still ends correct. The client would then apply that stale reply last. The fault would then be server-side, in a file [evidence].

#### 3756cdaf

> The UI showed TASK at index 2 after both moves and both reorder responses arrived, and the DB holds TASK at index 2. Then the list reverted and showed another task at nth(2) for the full 10s. The likely cause is that the client replaces its list with the body of each /api/tasks/reorder response. The first request's response (or a refetch it triggers) reflects only one move, and it lands or is applied after the second one, overwriting the correct state. [evidence]; the reorder handler and the client task-list store [evidence].

- mechanism: race
- symbols: moveUp, reorderResponses, /api/tasks/reorder
- alternative: The responses are applied in order, but a refetch after each mutation is served stale data from a client cache, putting the list back to the one-move order. Another possibility is that the client sends the second move computed from a stale base. The server copes, but the client then reconciles to its own wrong local order. Or `stored(db)` reads a different store from the one the UI renders, so the DB check is not proof that the server state is correct.

#### a98fb21c

> Most likely a client-side race in reorder handling. Both optimistic moves rendered (TASK at nth(3), then nth(2)), both /api/tasks/reorder responses arrived, and the DB holds TASK at index 2. The UI then sat on the post-first-move order for 10s, with 'Renew the staging certificate' back at nth(2). That fits the client applying each reorder response's list as it arrives, so a late first response overwrites the newer state. [evidence]. The reorder store/handler [evidence].

- mechanism: race
- symbols: moveUp, reorderResponses
- alternative: After a reorder completes, the client refetches or invalidates the task list, and the refetch is served a stale or cached snapshot taken between the two writes. The UI then settles on the intermediate order while the DB is correct. It could also be a non-race bug where the second response's payload or reconciliation logic drops the second move client-side, but the FPF history makes a fixed logic error less likely.

#### cf67c2cf

> In useTasks.move, every reorder paints optimistically and then replaces the whole list with whatever the server returns. Nothing orders or discards stale responses. With two moves in flight, if the first request's response (only one move applied) arrives after the second's, it overwrites the UI. TASK falls back to index 3 and the task it passed shows at nth(2). The DB ends at index 2, which suggests the server applied both moves in order, so only the client view is stale. [file] and the server reorder handler [evidence], and the [evidence].

- mechanism: race
- symbols: useTasks, move, reposition, api.reorderTask, swapWith
- alternative: The server's /api/tasks/reorder handler ([evidence]) may return a list read before or concurrently with its own write. The second response would then show the order after only the first move, even if responses arrive in order. If so, the fault is server-side, possibly still racy, and the client's replace-on-response only exposes it. [evidence] [file] and the server reorder route.

#### ff9d97f2

> Likely a response-ordering race in useTasks.move ([evidence]). Each click paints optimistically, then replaces the whole list with whatever reorderTask returns. Two moves send two requests, and nothing discards a superseded response. If the first response (TASK at index 3) is applied after the second, it overwrites the correct order and the UI stays wrong while the DB has TASK at 2. The server route and [file] [evidence] and could also explain it.

- mechanism: race
- symbols: useTasks, move, reposition, swapWith, TaskRow
- alternative: The reorder endpoint, [evidence], handles the two concurrent requests in an unsafe order. The second response may carry a list read before the second move committed. The client then faithfully renders that stale list, even though the database ends up correct. The fix would then be server-side, and [file] plus the /api/tasks/reorder handler [evidence].

### two-moved-rows-and-one-of-them-goes-back

#### 0346e6aa

> Likely a client-side race between two in-flight reorder requests. Both moves applied optimistically (line 150 passed), and the server persisted both (line 154 passed). After that, the UI reverted the first slot to a different title. That fits the client overwriting its list with a stale server snapshot, probably the first move's response or refetch, which reflects only move 1 and lands after move 2. [evidence], so the reconciliation code is unconfirmed; the task-list store and reorder handler would need checking.

- mechanism: race
- symbols: moveUp, reorderResponses
- alternative: The overwrite may come from a list refetch or query-cache invalidation rather than the reorder response itself. A GET issued after move 1 could resolve after the move-2 state and replace it. A third possibility is that the server returns or broadcasts a stale ordering even though the stored order is correct, for example from a read-before-write in the reorder handler. A test-side cause seems unlikely, since the test waits for both responses and the DB, but stored(db) could be reading a different view than the one the page renders.

#### 5eb1c39f

> Race in useTasks.move, reached from the Move up button via TaskRow.swapWith. Each move paints optimistically, then replaces the whole list with the server's reply and has no guard against stale replies. The two reorder requests overlap: the test clicks again as soon as the first optimistic paint shows. If reply 1, which reflects only the first move, lands after reply 2, it overwrites the list. The UI then keeps the old first title, while the DB correctly has OTHER first. [evidence], so I cannot say whether this commit introduced it.

- mechanism: race
- symbols: useTasks, move, reposition, TaskRow, swapWith
- alternative: The replies arrive in order, but the server's /api/tasks/reorder handler returns a list read before the first reorder committed, or otherwise not the post-commit order. The DB ends correct but the last reply the client applies is stale. The server route [evidence], and it [evidence].

#### 5f4397f0

> Likely a client-side ordering race in the reorder flow. Both moves showed optimistically (lines 150 and 152 passed), both /api/tasks/reorder responses arrived, and the DB has OTHER first. Yet the list then held the original first item for 10s. That fits the client overwriting its list with a stale server response or refetch, e.g. the first move's reply, a snapshot from before the second move, applied last. [evidence]; the client reorder/list-state code and the reorder handler's response body [evidence].

- mechanism: race
- symbols: /api/tasks/reorder, moveUp
- alternative: The server's reorder handler returns or caches a list read before the second write committed, and a later refetch or cache invalidation serves that stale list to the UI. In that case the client applies responses correctly but receives stale data. [evidence] the reorder handler source and the client mutation and cache code, [evidence] of [evidence].

#### 60cced0f

> Likely a stale-response race in useTasks.move. Each move paints optimistically, then replaces the whole list with whatever reorderTask returns. Nothing orders the responses. The test's second click comes only after the first move's optimistic paint, so both requests are in flight together. If the first response is applied last, its server order (only TASK's move) overwrites the newer list. The DB shows OTHER first, but the UI stays on the older order. [file] and the server reorder handler [evidence], so a stale list returned by the server is not ruled out.

- mechanism: race
- symbols: useTasks, move, reposition, swapWith, api.reorderTask
- alternative: The server's /api/tasks/reorder handler, [evidence], may build its response from a list read before the concurrent move committed. The second reply would then carry an order without OTHER first, even though the DB ends up correct, and the client would correctly render a wrong server answer. [evidence] [file] and the server reorder route.

#### 6ec4d93f

> Likely a client-side last-response-wins race in useTasks.move, [evidence] for this test. Each move paints optimistically, then replaces the whole list with whatever its own reorderTask response returns. Both moves are in flight together, since the test only waits for the optimistic paint. If the first move's response (TASK moved, OTHER not) lands after the second's, it overwrites the list and the old first title stays. The DB has OTHER first, so the server state is right and the UI is stale. [evidence] [file] or the server reorder handler, so the arrival order is not confirmed.

- mechanism: race
- symbols: useTasks, move, reposition, api.reorderTask, swapWith
- alternative: The server's reorder handler ([evidence]) may return a list read before the second move commits, or the two requests are applied out of order. Then the last response can lack OTHER's move even when responses arrive in order, while the DB still ends correct. The server reorder route and [file] [evidence] this and the client-side race.

#### d3fe0b5d

> Likely a client-side race in applying reorder responses. Line 152 passed, so the optimistic UI showed OTHER first. Both reorder responses arrived, and the DB holds OTHER first. The UI then reverted to the old first task for 10s. That fits the client replacing its list with a stale response, e.g. the first move's reply (taken before move two) landing after the second's, with no sequencing or ignore-stale guard. [evidence]. The reorder client/store code [evidence] this.

- mechanism: race
- symbols: moveUp, reorderResponses
- alternative: The client refetches the task list after a reorder, and the GET is served from a cache or read before the second write is visible. Or the server's reorder handler returns an ordering computed from a snapshot taken before the concurrent first move committed. The UI then renders that stale order even though the DB is correct. This is still an app fault, but in the API/caching layer rather than in client response ordering.

## a late answer undoes a reopening

- **cause:** Completing and reopening are both in flight. The answer to the completion arrives last, and the client applies it over the newer state. The server is right.
- **place:** `toggle` in `useTasks`
- **from:** `complete-and-reopen.spec.ts` in `tests/e2e/README.md`

### reopened-task-flips-back-to-done

#### 0d1a1048

> The client likely writes each PATCH response's returned status into the row as it arrives, with no sequencing or ignoring of superseded requests. The test saw 'To do' optimistically and waited for both PATCHes. The DB holds 'active', so the server applied Complete then Reopen correctly. Then the row reverted to 'Done' and stayed there, so a stale Complete result was applied after Reopen. [evidence]. The task mutation/store code that [evidence] is unknown, and so is whether a recent change caused it. Intermittent, matching PFPPF.

- mechanism: race
- symbols: action, row, statusWrites
- alternative: The overwrite may come not from the Complete PATCH response but from a list refetch or cache invalidation triggered by the Complete mutation. A GET that read the server before Reopen committed would resolve late and replace the store with 'done'. A websocket or polling push of the intermediate 'done' state arriving after the Reopen response would look the same. All of these are client-side ordering races in app code. [evidence] the client task store and mutation code, [evidence].

#### 3d711b4d

> In useTasks.toggle, each click paints optimistically and then overwrites the row with whatever its own request returns, with no check that a newer toggle has since been issued. Complete and Reopen are both in flight at once. If the Complete response resolves last, its 'completed' row replaces the Reopen result, so the UI shows Done while the DB holds 'active', as the test's poll confirms. [evidence], so what changed is unknown. Server ordering and [file] (completeTask, updateTask) [evidence].

- mechanism: race
- symbols: useTasks, toggle, api.completeTask, api.updateTask, TaskRow
- alternative: The server's complete endpoint, or completeTask in [file] ([evidence]), may be the fault. It could reply slowly, or return a status read after a delayed write, so the client receives a 'completed' body after the reopen has been committed. The fix would then belong in the server or the API layer rather than in toggle's response handling. [evidence] cannot separate these two cases.

#### a989352c

> The UI showed 'To do' after Reopen, both PATCHes were answered and the DB settled on 'active', yet the row later flipped back to 'Done'. So the client most likely reconciles task state from each PATCH response, or from a refetch triggered by Complete, without discarding stale results. When the Complete response or refetch resolves after the Reopen's optimistic update, it overwrites it. This fits PFPPF. [evidence], so the task store or mutation handler that applies PATCH responses could not be checked.

- mechanism: race
- symbols: none
- alternative: The server's response to the Reopen PATCH (or a later realtime/poll event) carries a stale 'done' snapshot, for example one read before the write commits. The client faithfully applies it. The fault would then be server-side response construction or the push/poll path rather than client ordering. [evidence] the task API handler and the client mutation and store code, [evidence] of [evidence].

#### ae4fb7d7

> Following the test's Complete/Reopen clicks into TaskRow leads to useTasks.toggle. Each click paints optimistically, then replaces the row with whatever its request returns, with no check that a later toggle has since been issued. When the Complete response is applied after the Reopen response, its 'completed' row overwrites the reopened one. The UI then stays 'Done' while the DB holds 'active'. Which order the responses land in varies, which fits PFPPF. [evidence], so this may predate the commit; [file] (completeTask/updateTask) [evidence].

- mechanism: race
- symbols: useTasks, toggle, TaskRow, api.completeTask, api.updateTask
- alternative: The responses arrive in order, but the server's reply is wrong. The Reopen PATCH (updateTask with status 'active') may return the task still marked 'completed', for example a stale read or a serializer bug, while the write itself lands. toggle then applies that payload and the UI shows 'Done'. [evidence] [file] and the server task handlers, [evidence].

#### ba62067d

> Race in `toggle` ([file], reached from the Complete/Reopen button in [file]'s `TaskRow`). Each click paints optimistically, then overwrites the row with whatever its own request returns. Nothing orders the two in-flight PATCHes. If Complete's response lands after Reopen's, the stale 'completed' row overwrites 'active'. The UI shows Done while the DB says active, which matches the failure. Responses can arrive out of order, so it is intermittent. [evidence]: [file] and the server handlers, and [evidence] nothing ties this to the change.

- mechanism: race
- symbols: useTasks, toggle, TaskRow, api.completeTask, api.updateTask
- alternative: The server's handler for the status PATCH sometimes returns the task's previous state rather than the updated one, and `toggle` paints that row. If so, the client's ordering is not to blame and the fault is in server code [evidence]; [file] or the server route file [evidence].

#### d007355a

> Likely the client applies PATCH responses in arrival order without discarding stale ones. Complete and Reopen go out back to back. The UI shows 'To do', both PATCHes answer, and the DB settles on 'active'. Then the row flips back to 'Done' and stays there for 10s. That fits the Complete response (or a refetch it triggered) landing after Reopen's and overwriting the newer state. [evidence], so [evidence]. [evidence] the task-status mutation/update handler and any cache invalidation or refetch after a PATCH.

- mechanism: race
- symbols: task-status, PATCH /api/tasks/:id
- alternative: The two PATCH responses are applied in the right order, but the Complete mutation's success handler triggers a list refetch or invalidation. If that GET read the DB before Reopen committed and resolved after Reopen's update, its 'Done' snapshot overwrites the UI. A server-push or polling update carrying the earlier state would do the same. [evidence] the client's task store and mutation code, [evidence].

## a created row is added twice

- **cause:** The refreshed list already holds the new row when the answer to the create arrives, and the client appends the row without checking that it is there. The server holds it once.
- **place:** `create` in `useTasks`
- **from:** `board-refresh.spec.ts` in `tests/e2e/README.md`

### added-task-listed-twice-after-a-refresh

#### 1534f8dd

> Likely a client-side race between the add request and the Refresh reload. When the refreshed list, already holding the persisted task, lands before or alongside the add's own state update, the client appends the task on top of the reloaded list without deduplicating by id. The DB holds one row, yet two rows stay on screen for the full 10s. Order varies run to run, hence PFPPFPFF. Unconfirmed: [evidence]. The board's list-state, add and refresh handlers [evidence].

- mechanism: race
- symbols: add, row, stored
- alternative: State leak or fixture mismatch. The server the page reads from may not be the store that stored(db) inspects, or may keep a same-titled task from an earlier test in the worker. The refreshed list would then genuinely contain two rows, depending on test order. That would make this test_code or environment, not app_code. Separately, add() may return before the create settles, so Refresh races it; that weakens the test's sync, but would not on its own explain a duplicate that persists.

#### 19e54216

> Likely a race in useTasks ([evidence]). create() appends the POST response to whatever is in state, with no check for an existing id. If Refresh is clicked while the create is in flight, reload() can fetch a list that already holds the new task. The later create update then appends it again: two rows with one id, while the DB holds one row. The loading state ends and the input clears, so the test's waits pass. Whether add() waits for the row before Refresh is unconfirmed, because [evidence].

- mechanism: race
- symbols: useTasks, create, write, reload, CreateForm
- alternative: The duplicate comes from somewhere [evidence]. [file] listTasks, or the server's list endpoint, could return the task twice, for example through a join or an ordering query. Or the e2e add() helper could submit twice in a way that collapses in the db fixture but not in what the server serves. If add() already waits for the created row to render before Refresh, the create/reload interleaving is impossible and the cause lies in those [evidence] files.

#### 5de61e7c

> Likely a race in useTasks ([evidence]). The create write appends the server's task to whatever list is current, with no check by id. If Refresh's listTasks response lands after the POST commits but before the create response is applied, reload puts the new task in, then create appends it again. The DB keeps one row, the UI shows two, and nothing re-fetches, so it lasts the full 10s. This needs the test's add() helper ([evidence]) to return before create settles. [evidence], so nothing ties this to the change.

- mechanism: race
- symbols: useTasks, create, write, reload, CreateForm, submit
- alternative: The duplicate may come from the server or API layer: listTasks may return the new row twice (a join or ordering bug) while the DB holds one, or createTask may be sent twice. That code is in [file] and the server handlers, [evidence]. Separately, if add() waits for the row before Refresh is clicked, the create/reload overlap cannot happen and the race above does not explain the failure.

#### 69138516

> Likely a product race between the add flow and the refresh. The DB holds one row, yet the UI keeps two copies for the full 10s, so the duplicate is client state, not stored data. Probably add() inserts a pending item and the refresh writes in the server list. When the refresh response arrives before the create response, the pending item is never matched to its server copy and both stay. That fits the intermittent PFPPFPFF history. [evidence]; the board list state and the refresh/add handlers [evidence].

- mechanism: race
- symbols: add, row, stored
- alternative: Refresh may append the fetched list to existing state instead of replacing it, or fail to dedupe by id. That would be a plain logic_error, failing whenever refresh runs after the add has rendered. Or the test helper add() may return before the create request settles, so Refresh races the test's own action. In that case the race sits in the test's sync rather than the product, which would point to test_code. Neither can be told apart without add()'s source and the app's list/refresh code.

#### 98a8ea26

> Likely a race in useTasks between create and reload; the test helper add() and the api module [evidence], so this is inferred. CreateForm clears the input only after onCreate resolves, so Refresh can fire while createTask is in flight. If listTasks returns a list that already holds the new task and setState applies it first, write() then runs create's update, which appends `created` with no check that its id is present. The DB holds one row, but the UI keeps two, and nothing re-reads to correct it. That fits the alternating PFPPFPFF history.

- mechanism: race
- symbols: useTasks, create, write, reload, CreateForm
- alternative: If add() ([evidence]) already waits for the created row before Refresh, the create cannot overlap the reload. The duplicate would then come from code [evidence]: [file] listTasks returning a row twice, or the server list endpoint duplicating it in its response while the DB holds one row. If instead add() fires and returns immediately, the overlap is driven by the test, but it is still a user-reachable product race.

#### f6ea214f

> Likely a client-side race between the add request and the Refresh refetch. The store holds one row, yet the UI shows two copies for the full 10s, so the duplicate is in client list state, not persistence. Probably the optimistic or locally appended task (temp id) and the refetched server copy (real id) both stay in the list when the refetch lands before the add response reconciles. [evidence], so this is unverified; the board's list state, add mutation and refresh handler [evidence].

- mechanism: race
- symbols: none
- alternative: Two other causes are possible. The list may be rendered with unstable or duplicate keys, such as an index or title, so the framework keeps a stale DOM node after the refresh. Or the test is not a valid detector: the `add` helper may not await the create request before Refresh is clicked, or the `stored(db)` fixture may read a different store than the app serves. Either of these would move ownership to test_code. [evidence], so neither can be ruled out.

## midpoints run out

- **cause:** A moved row is stored at the midpoint of its neighbours. Each move into the same gap halves it, until a floating point number has no value left between them and the positions tie.
- **place:** `reorder` in the server’s database module
- **from:** `back-and-forth.spec.ts` in `tests/e2e/README.md`

### fifty-fifth-swap-does-not-take

#### 566037cd

> Move 55 is the first failure, after 54 correct swaps, and the poll waited 10s after the reorder response, so the move was answered but never stored. Fits the order store running out of room for positions: if each move puts the task midway between two neighbours, repeated halving exhausts a double's ~53-bit mantissa near this point, the midpoint equals a neighbour and the order stops changing. A guess: [evidence] reorder handler or schema [evidence]; the /api/tasks/reorder handler and the rank/position column definition [evidence].

- mechanism: logic_error
- symbols: /api/tasks/reorder
- alternative: The reorder endpoint drops or misapplies a swap by another route. It may compute the new index from stale or cached order, or answer before the write commits and then lose it. Or the UI's local order drifts so the click on 'Move up' sends the wrong task or index. Server and client source [evidence] from precision exhaustion.

#### 5ddac04c

> Likely float exhaustion in [file] reorder. Each Move up gives the moved row the midpoint of its new neighbours and never renumbers. Here the pair keeps trading places beside the same first row, so the gap halves on every move. After about 52–55 halvings a double cannot hold a value strictly between the two, so the midpoint equals a neighbour. The row ties, list() breaks the tie by id, and the move is silently lost, so the 10 s poll never sees the change. Unconfirmed: the client code that builds the index [evidence], and the diff is absent.

- mechanism: logic_error
- symbols: reorder, list, ReorderSchema
- alternative: The client, [evidence] (whichever component sends PATCH /api/tasks/reorder), computes the wrong target index or id after many moves. The server would then apply a different move than intended. This is less likely, because a client bug would not plausibly appear first at move 55, while float precision limits do appear near 52 halvings.

#### 72242523

> The reorder endpoint apparently stops recording moves after enough alternating swaps. Moves 1–54 persist; move 55 gets a response but the stored order never changes in 10s. That suggests a position key that degrades with repeated swaps, e.g. midpoint or fractional ranks on doubles: each swap halves the gap, and after ~53 halvings the midpoint equals a neighbour, ranks tie and the order falls back to a tiebreak. This is unverified: the reorder handler and its rank computation [evidence], and the history does not say whether earlier runs also broke at move 55.

- mechanism: logic_error
- symbols: moveUp, answered, stored
- alternative: The reorder handler may respond before persisting, or apply writes non-atomically (read-modify-write of positions). A delayed write from move 54 could then land after move 55's, so last-write-wins leaves Review at row 2. That would be a race rather than precision exhaustion, and the failing move index would vary between runs. Another possibility is a cap or counter overflow on a per-task position or version field. [evidence] the /api/tasks/reorder handler and the schema of its position column, [evidence] of [evidence].

#### 86fa491b

> Followed from the test's route, [evidence]: PATCH /api/tasks/reorder calls reorder() in [file], which gives the moved row the midpoint of its new neighbours and never renumbers. Swapping the same pair halves the gap to the row above on every move, so double precision runs out after about 52–55 moves. The midpoint then equals a neighbour's position, list() breaks the tie by id, and the moved task stays below. The move is lost on every run, matching FFFFFFF. Seed positions and [evidence], so the exact move number is not confirmed.

- mechanism: logic_error
- symbols: reorder, list, createApp
- alternative: The commit, whose diff is absent, may have changed something else on the reorder path: index clamping, the tie-break in list(), or how the route computes the target. The lost move would then come from that change and not from the float precision limit. Precision exhaustion would still be latent in this code. The diff and the test's seed and fixture files [evidence].

#### b3de337b

> Likely float exhaustion in reorder() in [file]. Each Move up gives the moved row the midpoint of its new neighbours, and here one neighbour is always the same fixed row, so the gap halves every move. After about 52 halvings a double can't hold the midpoint, which rounds onto a neighbour's position. Ties sort by id, so the move stops changing order, the 200 still comes back, and the stored order is stale near move 55. Nothing renumbers. Needs seed positions ([evidence]) to confirm the exact move; diff absent, so cannot say this commit caused it.

- mechanism: logic_error
- symbols: reorder, list, Task.position
- alternative: The client sends a stale or wrong index for Move up after many moves, so the server places the row incorrectly. The client component that computes the index [evidence]. Chaos delay on reorder is not a cause, since the test waits for each response and the handler runs requests in arrival order.

#### eb9772a5

> Likely the reorder handler stores order as a fractional or midpoint position. Two tasks swapping under the same upper neighbour halve the gap each move, and a double runs out of precision after about 52–55 halvings. Then the midpoint equals a neighbour and the tie sorts the wrong way, so the move is silently dropped. Failing exactly at move 55, every run, fits that. Unconfirmed: the /api/tasks/reorder handler and the position column type [evidence], and those [evidence].

- mechanism: logic_error
- symbols: /api/tasks/reorder, moveUp, stored
- alternative: A different capacity limit is hit around the 55th move: a length cap on a LexoRank-style rank string, or a rebalance or renormalise path that misorders the two rows when it triggers. A race is less likely: the test waits for the reorder response and polls for 10 s, and the failure is at the same move every run.

## an old copy of a field is saved

- **cause:** The edit form copies both fields when it opens and sends both when it saves, so saving the title also sends the description as it was before the other person changed it.
- **place:** `EditForm`, or its submit handler
- **from:** `editing-together.spec.ts` in `tests/e2e/README.md`

### second-save-puts-the-old-description-back

#### 0703d3f1

> Lost update, probably. The colleague opened the edit form before the first save, so their form held the original description. Their Title save then appears to send the whole record, stale description included, and the server stores it wholesale. That reverts 'Five times now.' while the new title persists. [evidence] the save handler nor the update endpoint [evidence], so I cannot tell whether the client sends every field or the server replaces the full row. Either would give this result.

- mechanism: logic_error
- symbols: save, edit, stored
- alternative: The description save may never have persisted. If the form hides optimistically before the request completes, or 'Description' resolves to the wrong control, the first write never lands, and the title passes only because it was the one write that did. That would make it a timing problem in the save flow, or a test sync issue, not a full-record overwrite. History gives no help: all 8 runs failed (FFFFFFFF) and their commits are not recorded.

#### 1f417865

> EditForm ([file]) seeds its title and description from the task when Edit is clicked, and its submit always sends both: onSave({ title, description }). The colleague's form opened before the page saved, so it still holds the old description. Saving only the title sends that stale description through tasks.edit → api.updateTask, overwriting 'Five times now.' This is a lost update: the client sends unchanged fields instead of only the edited one. [file] and the server's update handler [evidence], so whether the server could merge the fields is unconfirmed.

- mechanism: logic_error
- symbols: EditForm, TaskRow, useTasks.edit, api.updateTask
- alternative: The client patch may be only half the problem, or not the cause: the server's update handler ([evidence]) may replace the whole record rather than merge fields. Separately, the product may never have supported merging concurrent edits, with the test added ahead of the feature. [evidence] to tell a regression from an unimplemented behaviour.

#### 59a80182

> Likely a lost update: each edit form seems to snapshot the whole task when opened, and Save writes every field back rather than only the changed one. The colleague's Title save then rewrites Description with its stale value, undoing the first page's save. Title passing while Description shows what is probably the original text fits this. [evidence], so this is unconfirmed. To check, read the edit-form submit handler and the task update endpoint (full-record PUT vs field-level PATCH).

- mechanism: logic_error
- symbols: save, edit, stored
- alternative: The Description save never persisted at all, independent of the colleague's save. For example, the 'Description' label targets the wrong input, or the save closes the form without writing that field. Then the stored value was never changed and the colleague did not overwrite it. Testing the Description save alone, or checking the store between the two saves, would tell these apart.

#### 9156d5c6

> Lost update: the colleague's edit form opened before the first save, so it holds a stale copy of the task. Saving it appears to write the whole record (old description plus new title) rather than only the changed field, which overwrites 'Five times now.' with the original text. The saves run in a fixed order and each waits for its form to hide, so this is last-write-wins, not a race. [evidence]. [evidence] the client save handler and the server task-update endpoint (full replace vs per-field patch).

- mechanism: logic_error
- symbols: save, edit
- alternative: The first save (Description on page) never persisted at all. For example, the form closes even though the request failed or was dropped, so the description stays at its original value whatever the colleague does. The evidence cannot tell this apart from an overwrite without server logs or the save implementation. Rerunning with only the first edit would separate the two.

#### ddf7ce0b

> EditForm seeds title and description from the task when Edit is clicked, and its onSubmit always sends both fields. The colleague opened the form before the first save, so their Title save also sends the stale description and overwrites 'Five times now.' This is a lost update: the client sends unchanged fields instead of only the edited one, and the server takes the last full write. The server handler and api.updateTask [evidence], so I cannot tell whether the server should merge or reject the write. [evidence].

- mechanism: logic_error
- symbols: EditForm, TaskRow, useTasks.edit, api.updateTask
- alternative: The client sending a full snapshot may be long-standing and intended, and the regression may be on the server. Its update handler may have dropped a per-field merge or a version/conflict check, so stale fields now overwrite newer ones. [evidence] the server route and [file], [evidence].

#### e3610a7b

> EditForm ([file]) keeps a snapshot of title and description from when it opened, and on submit always sends both: onSave({ title, description }). The colleague opened Edit before the first save, so its snapshot holds the old description. Saving only Title through useTasks.edit → api.updateTask still sends that stale description, which overwrites 'Five times now.' This is a lost update, and it happens on every run. [evidence], so I cannot say whether this is a regression. The server's update handler and [file] [evidence]; they could also merge or check versions.

- mechanism: logic_error
- symbols: EditForm, TaskRow, useTasks, edit, api.updateTask
- alternative: The client may be meant to send full snapshots, with conflict handling on the server (a version check or per-field merge). In that case the fault is in the server's update handler, [evidence] and which replaces the record wholesale. The client [evidence] would then be correct by design, and the fix goes in the server route behind api.updateTask.

## a 413 is answered as a 500

- **cause:** The body parser refuses the body for its size with a 413, and the error handler turns every status except 400 into a 500.
- **place:** the error handler of the server’s app
- **from:** `large-descriptions.spec.ts` in `tests/e2e/README.md`

### oversized-body-answered-with-a-500

#### 26874eda

> The PATCH to /api/tasks/1 with a 70,000-char description is refused (stored row unchanged, line 25 passes), but as an unhandled server error (500) instead of a 4xx. Most likely there is no length validation, so the oversized value reaches a lower layer that throws, and a generic error handler maps it to 500. One fit: a 65,535-byte column limit such as MySQL TEXT. The handler, validation and error-middleware source and [evidence], so this is inferred from the status alone. The test has failed in all 8 recorded runs, so it may never have passed.

- mechanism: logic_error
- symbols: PATCH /api/tasks/:id
- alternative: The request body exceeds a body-parser or proxy size limit, which raises a 413-style error. The app's catch-all error handler ignores that error's status and returns 500. The fix then belongs in the error middleware rather than in task validation. Less likely but not excluded: the API never promised a 4xx for this input, and the test asserts a contract that was never implemented. Its unbroken FFFFFFFF history is consistent with that.

#### 37b7982d

> PATCH /api/tasks/1 with a 70,000-character description returns 500, so the server lacks a length check that rejects it as a 4xx. Nothing was written, since the stored-state assertion passed. A likely path: the value passes the API layer and fails at storage, e.g. 70,000 exceeds a 65,535-byte TEXT/varchar limit, and that error surfaces as 500. The JSON body is about 70KB, under common 100KB parser limits. [evidence] route handler, validation code or diff [evidence], so this is unverified; the task PATCH handler and its validation/schema files [evidence].

- mechanism: logic_error
- symbols: none
- alternative: Validation may exist, but the error middleware maps a validation, payload-too-large or DB error to 500 instead of 400/413/422. An intentional contract change is also possible, but [evidence], so this cannot be ruled out. The test only reaches the status assertion, so the app's internal error path is invisible here.

#### 4a8233b5

> The 70,000-character description makes the JSON body about 70 KB, which is over the `express.json({ limit: '64kb' })` cap in createApp. body-parser therefore throws a 413 payload-too-large error before the PATCH handler or PatchSchema runs, so the database is untouched and the first assertions pass. The final error-handling middleware reads `thrown.status` (413) but then calls `.status(status === 400 ? 400 : 500)`, which turns every non-400 client error into 500 'internal'. [evidence], it is unknown whether this commit introduced the fault.

- mechanism: logic_error
- symbols: createApp, express.json, error-handling middleware in createApp, PatchSchema
- alternative: Something else in the request path throws a non-HTTP error that the same handler maps to 500, for example a different body-parser failure or a test fixture or proxy in front of the app. The 64kb limit [evidence] explains the 500 fully, but the [evidence], and the server wiring used by the e2e run (the `client` deps and the process setup) [evidence].

#### 5e03c4d6

> The 70,000-character description makes the JSON body larger than the `express.json({ limit: '64kb' })` cap. The body parser rejects it before the PATCH handler runs, which is why the database is unchanged and the first two assertions pass. Its error carries status 413. The four-argument error handler in createApp reads that status and then calls `response.status(status === 400 ? 400 : 500)`, so every non-400 error, 413 included, becomes 500. [evidence], so I cannot tell whether this is a regression or long-standing.

- mechanism: logic_error
- symbols: createApp, express.json, error handler middleware (thrown, _request, response, _next), PatchSchema
- alternative: The file was [evidence] by matching the test's strings, [evidence]. The server the e2e worker actually runs could be built differently, for example by an entry file [evidence] that adds its own middleware or error handler, or by a proxy in front of it. In that case the 500 would come from that code, not from this handler's status mapping. The fixed failure history fits either explanation.

#### 887c7ecf

> PATCH /api/tasks/1 with a 70,000-char description returns 500 and leaves the row unchanged. The likely cause is that the handler does not check description length, so the oversized value reaches the storage layer, which rejects it (for example a ~65,535-byte column limit). That error is not mapped to a 4xx. [evidence], so this is unverified. The task PATCH route handler and its error middleware [evidence].

- mechanism: logic_error
- symbols: PATCH /api/tasks/:id
- alternative: The length check may exist but throw a generic Error, or the body-size limit may be caught by a catch-all handler that turns everything into 500 (missing 413/400 mapping). Or the app may have deliberately changed this path's error contract, which would make the test stale. History is all failures with commits unrecorded, and [evidence], so neither can be excluded.

#### f7308c0f

> The 70,000-character description makes the JSON body larger than the 64kb limit set by express.json in createApp. Express's body parser then rejects it with a 413 before PatchSchema runs, and the database stays unchanged, which is why line 25 passed. The final error-handling middleware collapses every error status that is not 400 into 500 (`status === 400 ? 400 : 500`), so the client sees 500 instead of 413. The mechanism follows end to end through [evidence]. [evidence], so when this started is unknown.

- mechanism: logic_error
- symbols: createApp, express.json, PatchSchema
- alternative: The handler may be fine and the 500 may come from elsewhere. The e2e server could be built with a different body limit or middleware than the [file] [evidence]. Or a server-side throw that has no status, such as from update/SQLite, could have produced the 500 even though the stored data is unchanged. Confirming the error type in the server log (PayloadTooLargeError, status 413) would rule this out.

## a refused title is cleared

- **cause:** The create form clears the field when the create is over, whether or not it worked. The failure is caught before it reaches the form, so a refusal looks like a success.
- **place:** `CreateForm`, or its `submit`
- **from:** `long-titles.spec.ts` in `tests/e2e/README.md`

### refused-title-is-gone-from-the-field

#### 358c58a9

> CreateForm.submit in [file] awaits onCreate, then always runs setTitle(''). useTasks.create goes through write(), which catches the API rejection, stores it as writeError and resolves normally. So submit cannot tell a refused create from a successful one, and clears the field either way. That matches the run: the error banner appears, nothing is stored, and the input is empty. The diff is absent, so it is unknown whether this is a regression or behaviour that was never built. The FFFFFFFF history suggests the latter.

- mechanism: logic_error
- symbols: CreateForm, submit, useTasks, write, create
- alternative: The test helper `add` ([evidence]) may clear the field itself or reload the page after submitting. That would leave the input empty whatever CreateForm does. The test file's helpers would need checking to rule this out.

#### 4ce5725a

> The app clears the new-task input on every submit, not only after a successful save. The server's refusal and the write error both arrive, the title is correctly not stored, and the field stays empty for the whole 10s wait. That fits clearing the field before or regardless of the response, e.g. an unconditional reset in the submit handler. FFFFFFFF suggests a steady cause. [evidence], so [evidence]; the submit handler and the `add` helper [evidence].

- mechanism: logic_error
- symbols: add, writeError
- alternative: The test helper `add` ([evidence]) may clear the input itself, or reload or re-open the page after submitting. The field would then be empty whatever the app does. That would make it a test_code problem, contradicting the verdict. Another possibility is that the app never claimed to keep refused input, so the test asserts behaviour the product does not have.

#### 5a1a3822

> CreateForm.submit in [file] awaits onCreate(title.trim()) and then calls setTitle('') unconditionally. onCreate is useTasks.create, which goes through write(); write catches the API rejection, stores it as writeError and resolves normally without rethrowing. CreateForm cannot tell a refused create from a successful one, so it clears the input either way. That matches what the test saw: the write-error banner appears, nothing is stored, and the field is empty. [evidence], so it is unknown whether a change introduced this or the code always behaved so.

- mechanism: logic_error
- symbols: CreateForm, submit, useTasks, create, write
- alternative: The 'add' test helper, [evidence], could clear or retype the field itself. Alternatively, the test may describe behaviour that was never implemented. The fault would still lie in CreateForm/write not reporting failure, but it would be a missing feature rather than a regression. The diff, [evidence] of these it is.

#### e9843ada

> The server rejected the over-long title: the error showed and nothing was stored. The input then stayed empty for the full 10 s, and 8 straight failures fit a fixed cause. The likely cause is the new-task form's submit handler clearing #new-task-title on submit (optimistic reset) or on any response, with no restore on a rejected write. [evidence], so the form component and the add() helper source [evidence].

- mechanism: logic_error
- symbols: add, writeError, stored
- alternative: The add() test helper ([evidence]) may clear the field itself or reload the page after submitting, making this a test_code issue. Or the test asserts behaviour (keeping input after a refusal) that the product never had, so it fails from the moment it was added rather than from a regression.

#### ea11c96c

> In CreateForm ([file]), submit awaits onCreate(title.trim()) and then unconditionally calls setTitle(''). onCreate is useTasks.create, which goes through write(); write catches the API rejection, stores it as writeError and resolves normally. The form cannot tell a refused create from a successful one, so it clears the field either way. The banner appears and nothing is stored, but the input ends up empty. [evidence], so whether this is a regression or behaviour that was never built cannot be told.

- mechanism: api_contract
- symbols: CreateForm, submit, useTasks, write, create
- alternative: The add() test helper, [evidence], may clear the field or reload the page after submitting. Then the empty value would come from the test, not CreateForm. Without the helper source and the diff, this cannot be ruled out, nor can it be confirmed which side changed.

#### eb1e2fc8

> The server's refusal is shown and nothing is stored, but the new-task input is empty. The likely cause is that the add-task UI clears the title on every submit, either before the request settles or whatever the response, rather than only on success. This fits 8 straight failures. [evidence], so this is unconfirmed. The add-task form/submit handler and the `add` helper are what to read. Checks 1–2 passing means the request ran.

- mechanism: logic_error
- symbols: add, writeError, stored
- alternative: The `add` test helper may clear the field itself or reload the page after submitting. Or the error path may remount the form component and reset its local state. Either would empty the input with no bug in success/failure handling. If `add` clears the field, the test is invalid and the owner is test_code, contradicting the verdict. The source of `add` [evidence].

## the next title is cleared

- **cause:** The create form clears the field when the answer arrives, and by then the field holds the next title. The field stays open for typing while the create is on its way.
- **place:** `CreateForm`, or its `submit`
- **from:** `next-task.spec.ts` in `tests/e2e/README.md`

### typed-title-wiped-when-the-first-one-lands

#### 121f8403

> Likely a race in CreateForm.submit ([file]). It awaits onCreate(title) and then calls setTitle('') without checking whether the field changed in the meantime. The input is not disabled while busy, so NEXT typed during the FIRST save is wiped when the save resolves: the row appears, then the field reads "". Whether the POST resolves before or after fill(NEXT) varies per run, hence FPFPF. [evidence], so I cannot confirm it returns before the save completes, as this explanation requires.

- mechanism: race
- symbols: CreateForm, submit, setTitle, useTasks.create, write
- alternative: The add() helper in the test ([evidence]) may itself be the problem. If it does not wait for the create to finish, the test's timing, not the product, decides the outcome. That would make it an unsafe-wait test issue. Alternatively, add() waits only sometimes, or something [evidence], such as a reload that remounts CreateForm, resets the field. If so, [evidence] does not explain the failure, and [file] helpers or the server create latency would need inspecting.

#### 2d4a8cf9

> Likely a race in the app's add-task flow: the save of FIRST is still pending when NEXT is typed, and the completion handler then clears the shared title input, wiping NEXT. The 10s poll shows the input stayed empty, so this is not a slow update. Unverified: [evidence]. The form/add-task component's save handler [evidence]. FPFPF fits an ordering race (save resolving before or after fill), not a deterministic regression.

- mechanism: race
- symbols: add, titles, open
- alternative: Switching filters (Completed, then All) re-renders or remounts the new-task input asynchronously. If the All view settles after field.fill, the remount resets the input's state to "". The cause would be the filter or view code, not the save handler. A test-side variant is also possible: if the [evidence] add() helper returns before the add round-trip settles, the test may be asserting on an unsafe ordering, which would make it test_code.

#### 49efcb04

> Most likely a race: saving FIRST is still pending when the test types NEXT, and when that save resolves the app clears the new-task input, wiping NEXT. The field stayed empty across all 24 polls over 10s, so this was a lasting reset rather than slow rendering. FPFPF fits outcomes that depend on whether the save resolves before or after fill(). [evidence], and add() [evidence]. [evidence] the new-task form component and its submit or save handler, which this evidence does not name.

- mechanism: race
- symbols: add, titles
- alternative: Two other readings fit. (1) Switching the Completed/All filter remounts or refetches the view and resets the form's local state after fill(). That would still be app_code, but a lifecycle problem rather than a save race. (2) add() returns before the save settles, and clearing the field on save is intended behaviour. The test would then be asserting against an async effect it never waited for, which makes it test_code. That would contradict the app_code verdict.

#### 5979e003

> Likely race in CreateForm.submit ([file]). It awaits onCreate(title), then unconditionally calls setTitle(''). If add() returns before the create request resolves, the test fills NEXT while FIRST is still saving. When the save then resolves, setTitle('') wipes NEXT, and the field stays "" for the whole 10s poll. The fix is to clear the field at submit time, or only if it still holds the submitted title. Whether it fails depends on fill vs. response order, matching FPFPF. add() [evidence], so I cannot confirm it skips waiting for the save.

- mechanism: race
- symbols: CreateForm, submit, setTitle, useTasks.create, write
- alternative: The add() helper in the spec ([evidence]) may submit FIRST and return without waiting for the create to finish. The test would then be racing its own save: an unsafe assumption that would make this test_code under rule 2. Separately, a slow create response (timing) rather than an ordering race could be what decides each run. Nothing in [evidence] resets the field other than submit's setTitle(''), so if add() does wait for the save, [evidence] do not explain the empty field.

#### a1e08026

> CreateForm.submit in [file] awaits onCreate(title) and then calls setTitle('') unconditionally. Anything typed into the field while the create request is in flight is wiped when it resolves. The test types NEXT after add(FIRST) and two filter clicks, which are client-side only. If the POST is still pending then, its completion clears NEXT, and the field stays "" for the full 10s. This holds only if add() returns before the create resolves; its source and [evidence], so that step is inferred.

- mechanism: race
- symbols: CreateForm, submit, setTitle, useTasks.create, write
- alternative: The add() helper ([evidence]) may wait for the new row before returning. Then the clear runs before fill(NEXT) and the race above cannot occur. In that case [evidence] do not explain why the input ends up empty. The test may also be an unsafe detector whose outcome depends on server latency (test_code). The add() helper source and the commit diff [evidence].

#### d72f351a

> The typed NEXT title is wiped after fill(): the input stays "" for the full 10s poll, so something reset it rather than it being slow. Most likely the app clears the new-task field when the save of FIRST resolves, not when it is submitted, so a late save response wipes text typed in the meantime. The alternating FPFPF history fits a race between that response and fill(). [evidence]. The form/save-handler file [evidence] whether the reset sits in the save callback.

- mechanism: race
- symbols: add, field.fill, toHaveValue
- alternative: The Completed→All filter switch re-renders or remounts the new-task input, and fill() sometimes lands on the old element before the swap, so the fresh input is empty. That would be an app state-preservation bug or an unsynchronised test. It is also possible the [evidence] add() helper returns before the save settles, making the test encode an unsafe assumption (test_code rather than app_code). The helper source and the app's input/save code [evidence].
