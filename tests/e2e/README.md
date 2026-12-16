# The end-to-end specs, and the ones that fail on purpose

Most specs in this directory are the control group: they pass on every run, and
`tests/unit/e2e-standards.test.ts` holds them to the habits that keep it that way. Twenty fail
by design, because the pipeline needs real failures to classify. One more, `quarterly-pack.spec.ts`,
passes and makes one of the twenty fail. `scripts/e2e-summary.ts` lists the twenty, and the E2E job
forgives their failures and no others.

**Read a spec's section here before you change it.** The obvious fix is usually the correct one, and
applying it deletes the golden-dataset fixtures that depend on the failure.

## Why this is not in the specs

It was, in a comment at the top of each. But `agents:analyze` gives the model the failing test's
source, comments included, so each of these failures would have reached it with the label attached
and the reasoning behind it. A verdict made from that proves nothing (#340).

So a spec here says what it covers, as a spec in anybody's suite would, and points to this page. It
does not say that it fails, why, or whose fault that is. `tests/unit/spec-vocabulary.test.ts` fails
if a label word comes back into a spec, or if one of these twenty-one starts explaining its failure again.
A word list cannot recognise an argument in other words, so that part is up to whoever edits the
file.

One way in is left. The diff is evidence too, and a pull request that edits this page puts the
edited lines in it. Do not read a live verdict from such a pull request as a result.

## Why it is not in the application either

The comments in `app/` used to explain the defects as well: which function has one, the exact order of
events that shows it, and the one-line fix. The root-cause agent can be given the application's source
(#355), and it would have copied the answer instead of finding it. So a comment in `app/` says what the
code does, and [the last section of this page](#what-the-application-does-not-say-about-itself) holds
the rest. `tests/unit/spec-vocabulary.test.ts` holds the application to a word list, as it does the specs.

## `after-a-restart.spec.ts`

**Label:** `environment` + `intermittent`

The one that cannot get a port.

Two tests that each start a TaskFlow of their own, on the same fixed port, in a file that lets them
run at the same time. On every run they start together, one of them normally gets the port, and the
other fails before it has asserted anything. Which one fails changes from run to run, so each of
them fails some of the time and passes the rest.

### Why these tests start their own server

They check that what a user did survives a restart, and the per-worker fleet in
`tests/e2e/servers.ts` cannot be restarted from a spec — Playwright's `webServer` starts it once,
before the run. So each test starts a TaskFlow of its own, on a database file of its own, and
restarts it halfway through.

The port is the one after the fleet's:

```ts
const PORT = BASE_PORT + 2 * WORKERS
```

which is free — the fleet takes `BASE_PORT` up to `BASE_PORT + 2 * WORKERS - 1` — and the same
number in every worker. `harness.ts` gets away with fixed ports because each worker's is derived
from that worker's index. This one is not.

### The mechanism

```ts
test.describe.configure({ mode: 'parallel' })
```

`playwright.config.ts` makes files the unit of parallelism, so two tests in one file never overlap.
This spec opts out, one visible line, because its two tests are independent of each other — and that
turns them into two separately scheduled jobs. The file sorts first in `tests/e2e/`, so they are the
first two jobs of the run, and the two workers start one each at the same moment. Both servers ask
for the same port. The operating system gives it to whichever asked first, and the other gets

```
listen EADDRINUSE: address already in use 127.0.0.1:4314
```

in its fixture, before the test body runs. Which test asks first is decided by which worker reaches
that call first — a matter of process start-up that nothing in the suite controls.

### Why `environment`, and why not `test_code`

The tempting alternative is `test_code`, and it has a real argument: the port is chosen in the spec,
and so is the fix. But rule 1 in `docs/taxonomy.md` comes first, and it fires: the run never reached
an assertion, because a port would not bind, and the rule applies "regardless of anything else". The
rubric files a port collision under infra noise, and `port-still-held-by-the-previous-job` in the
golden dataset makes the same call about the same kind of line. The failure says nothing about
whether the test is a good detector, because it never got to detect anything.

### Why `intermittent`

Because each test, taken alone, fails on some runs and passes on others, and a rerun is about as
likely as not to pass — the quadrant's own advice, "rerun, then track frequency", is the right
response. The tests are correct, the application is correct, and the loser is whichever lost a race
for a resource they share.

Measured over twenty full runs of the suite: exactly one of the two failed on every run — the first
test **9 times in 20**, the second 11. The CI runner adds a rarer ending. In one of 16 runs both
tests failed with that error, in the same two milliseconds, and neither got the port.

### The correct fix, deliberately not applied

Derive the port from the worker, as the fleet does, or listen on port 0 and read back the one the
system chose. Either makes the collision impossible and deletes the golden-dataset fixture this spec
feeds.

## `back-and-forth.spec.ts`

**Label:** `app_code` + `deterministic`

The one that runs out of room.

Two tasks trade places, again and again, and on the fifty-fifth move the server answers with an
order nobody asked for. Every move is sent after the previous one has answered, nothing is in
flight, and the database itself is wrong. It fails on every run, at the same move.

### The mechanism

`reorder` in `app/server/db.ts` gives a moved row the midpoint of its new neighbours' positions:

```
(before.position + after.position) / 2
```

Positions are SQLite `REAL`s — doubles — and nothing ever renumbers them. Each move into the same
gap halves it. Between the first row's position, 1, and the next one along, a double has 52 bits of
fraction to give, so the halving runs out:

| move | what the server stores                                              |
| ---: | ------------------------------------------------------------------- |
|   52 | the gap is one unit in the last place                               |
|   53 | the midpoint rounds onto 1, the first row's position — a tie        |
|   54 | a three-way tie, which `ORDER BY position, id` happens to get right |
|   55 | the moved row ties again and sorts by id, behind the row it passed  |

From the first tie on, the order is decided by insertion id rather than by anything the user did,
and on move 55 that puts the row back where it was. The request succeeded, the response is a 200,
and the stored order is not the one requested. The screen shows what the server returned,
faithfully.

That is the difference from `reorder-quick-succession.spec.ts`, which looks similar from a distance.
There the database is right and the client applies an old response over a new one. Here the client
is right to believe the server, and the server has stored a tie.

### Why `app_code`, and why not `test_code`

The tempting reading is that a test making sixty moves is doing something no user does, and that the
timeout in the failure means the test looked too early. Neither holds. The test waits for each write
to answer before it looks, then polls the stored order, then checks the screen; there is no fixed
wait and nothing it depends on from another test. And the state it reaches is one the product
reaches on its own: a board in use for weeks accumulates midpoint insertions in the same few gaps,
and this spec compresses that into one run rather than inventing a state the application cannot get
into.

Rule 2 does not fire, so rule 3 decides: the failure reproduces against an unchanged product, and
the product is what is wrong. The fix is in `reorder` — renumber when a midpoint collides with a
neighbour, or store integer ranks.

### Why `deterministic`

Arithmetic. No clock, no scheduler and no injected latency reaches it: the calm instance, a freshly
seeded database, and the same sequence of midpoints on every run. Measured: **20 failures in 20
runs**, every one of them at move 55.

### Why the file is called what it is

It was `move-back-and-forth.spec.ts` first, which sorts immediately before `quarterly-pack.spec.ts`.
Its first test holds a worker for about thirteen seconds, so the other worker then ran
`quarterly-pack`, `reorder` and `visible-tasks` back to back, `reorder` reseeded the database in
between, and the cross-file leak those two files demonstrate stopped happening: no failure in nine
runs, against four in twelve before. Renamed so it sorts near the start, where it delays both
workers' first files rather than the one ordering the leak depends on. A spec's position in the
queue is part of what the suite measures.

### Do not fix this by making fewer moves

Fifty-four would pass. It would also stop the spec from detecting the defect it exists to detect.
The fix is in the application, and applying it means deleting the golden-dataset fixture this spec
feeds.

### The second test

The same move a handful of times, to show the behaviour is right until the gap runs out. It passes
on every run.

## `board-by-name.spec.ts`

**Label:** `environment` + `deterministic`

The one whose address nobody knows.

A spec that opens the board by the host name a team would give it. It fails on every run, before the
page exists, because the machine cannot turn the name into an address.

### The mechanism

The spec takes the worker's own origin and swaps the address for a name:

```ts
await use(taskflow.origin.replace('127.0.0.1', HOST))
```

TaskFlow answers to any name that leads to it. What leads to it is one line in the machine's hosts
file:

```
127.0.0.1 board.taskflow.test
```

A developer adds that line once and forgets it. The CI runner never had it, and `.test` is a
reserved domain that no public DNS server answers for, so the browser stops at the lookup:

```
page.goto: net::ERR_NAME_NOT_RESOLVED at http://board.taskflow.test:4310/
```

### Why `environment`, and why not `test_code`

Rule 1 in `docs/taxonomy.md` is first, and it fires: no page loaded, so no assertion ran, and a DNS
error is on the rubric's own list. The tempting alternative is `test_code`, because the name is
written in the spec. But the request is a fair one, and the fix is a step in the workflow that adds
the line.

It is not the WebKit failure again. There a program was missing and Playwright said so. Here every
program is present, and what is missing is a fact about the network.

### Why `deterministic`

A name that is not in the file is not in the file on the next attempt either. Measured:
**20 failures in 20 full runs**. With the name mapped to 127.0.0.1 by a Chromium flag it passed five times
out of five, which is why it reads as somebody else's problem.

### Do not fix this by using the address

That would remove what the spec covers. The fix is in CI, and applying it means deleting the
golden-dataset fixture this spec feeds.

## `board-in-webkit.spec.ts`

**Label:** `environment` + `deterministic`

The one that never starts.

A spec for Safari's engine, on a runner that has never had it. It fails on every run, before the
first line of the test body, and nothing about the application or the spec is wrong.

### The mechanism

The file asks for WebKit with one line:

```ts
test.use({ browserName: 'webkit' })
```

That is a legitimate request. Implicit form submission — Enter in a field — is one of the places
browsers genuinely differ, `app/client/App.tsx` relies on it for the create form, and Safari is a
browser people use.

The machine is what cannot honour it. CI installs one browser:

```yaml
- run: npx playwright install --with-deps chromium
```

and so does the setup this repository documents. Playwright pins an exact build of every browser, so
the `browser` fixture looks for that build's executable, does not find it, and fails the test before
`page` exists:

```
browserType.launch: Executable doesn't exist at …/ms-playwright/webkit-2388/pw_run.sh
```

An older WebKit build on the machine does not help — the one this was measured on had three, and the
message names the one it wanted.

### Why `environment`, and why not `test_code`

Rule 1 in `docs/taxonomy.md` is first, and it fires: the run never reached an assertion. A browser
that was never installed is the "missing binary" and "browser launch failure" the rubric names, and
the fix is a line in the workflow — install WebKit, or give it a project of its own — not a line in
the spec.

The tempting alternative is `test_code`, on the grounds that the spec asked for something the
project does not configure. But the request is correct, and deleting it would remove the coverage
rather than repair it. The rubric decides by where the run broke, and it broke in the runner.

### Why `deterministic`

Because no retry downloads a browser. Every attempt of every run fails the same way at the same
point. Measured: **20 failures in 20 runs** locally, with Playwright 1.65.1 and no `webkit-2388`. On
a machine where somebody ran `npx playwright install` with no arguments it passes — which is exactly
why it reads as somebody else's problem. Under the same conditions it fails every time, and that is
what the word means.

### Do not fix this by deleting the line

The fix is in CI, and applying it means deleting the golden-dataset fixture this spec feeds.
`scripts/e2e-summary.ts` lists it as failing on every run, and fails the job on the day it passes,
so the fix cannot land without somebody noticing.

## `board-on-open.spec.ts`

**Label:** `test_code` + `deterministic`

The one that was right once.

A spec whose expectation describes the application as it used to be. It fails on every run, against
an application that is doing exactly what it was changed to do.

### The mechanism

The first test lists the board it expects to open on, title by title. The list is the seed as #152
shipped it — five rows, the fifth under the name #169 later gave it. #158 added a sixth, "Review the
release checklist", completed, and did it on purpose: it is the second row whose title begins
"Review the", which is the ambiguity `find-by-name.spec.ts` exists to demonstrate, and
[the seed's section](#the-seeded-rows) documents the decision.

A spec written before #158 would hold exactly this list today. #169's rename would have reached it,
because a rename is a search and replace across the suite; a new row is not something a search and
replace adds. This is that spec, written now so its failure can be captured from a real run rather
than imagined.

So the board renders six titles, the expectation has five, and the assertion reports the difference:
one extra row in the middle of an otherwise identical list. Every row it names exists; the row it
does not name exists too.

### Why `test_code`, and why not `app_code`

The tempting reading is that the application showed a row it should not have — which is exactly how
`visible-tasks.spec.ts` fails when another file leaks a row into it. The difference is where the row
comes from. Here it is in the seed, the seed is the specification, and the change that put it there
is deliberate and documented. Rule 1 does not fire: the page loaded and the assertion ran. Rule 2
does not either: the spec waits properly and depends on nothing another test did, and the change under
test did not replace a name, a path or a field that it uses. Rule 3 decides it — the failure reproduces against an unchanged product, in an isolated run with a freshly seeded
database, and the side that is wrong is the expectation.

The second test is the same claim written against `SEED` rather than copied from it, and it passes
on every run. That is the fix, deliberately not applied to the first: an expectation derived from
the thing it describes cannot drift from it.

### Why `deterministic`

Nothing in it varies. The database is reseeded before the test, the calm instance adds no latency,
and the board it renders is the same six rows in the same order every time. Measured: **20 failures
in 20 runs**, all with the same one-row difference.

### Do not fix this by updating the list

Updating it is the correct fix and it would delete the golden-dataset fixture this spec feeds.
`scripts/e2e-summary.ts` lists the file as failing on every run and fails the job on the day it
passes.

## `board-refresh.spec.ts`

**Label:** `app_code` + `intermittent`, the hard quadrant

The one that counts a task twice.

A task is added, the board is refreshed straight away, and on some runs the new task is on the list
twice. The database holds it once. This spec fails intermittently, and the test is not at fault.

### Where it comes from

`create` in `app/client/useTasks.ts` appends what the server sends back:

```ts
return (tasks) => [...tasks, created]
```

That is right as long as the list does not already hold the row, and nothing checks. So:

1. "Add task" is clicked. `POST /api/tasks` goes out, and the server stores the row.
2. "Refresh" is clicked before the answer is back. `GET /api/tasks` goes out, and its answer already
   holds the new row.
3. The list arrives first and replaces the one on screen.
4. The answer to the create arrives and is appended. The task is there twice, with one id.

Nobody planned it. Writing a correct spec for an ordinary pair of clicks found it.

It is not the defect in `reorder-quick-succession.spec.ts` or `complete-and-reopen.spec.ts`. In those
an old answer overwrites a newer state, and a sequence number is the fix. Here no answer is old and
nothing is overwritten: both are right, and the client adds up two descriptions of one row. The fix
is to replace a row that is already in the list instead of appending.

### Why `app_code`, and why not `test_code`

The tempting reading is that the spec refreshed too early, or looked too early. It waits for both. The
field is emptied only after the create has been applied, and the loading state goes away only when
the list has been. Then it reads the stored rows, finds one, and only after that counts what is on
screen. Waiting longer does not remove the second row. Rule 2 does not fire, so rule 3 decides: the
product is what is wrong.

### Why `intermittent`

The second copy appears only when the answer to the create is slower than the list's by more than
the gap between the two clicks. The chaotic instance draws the two delays, up to 150 ms and up to 60
ms, and the seed changes every run. Measured: **8 failures in 20 full runs** on a laptop and 9 in 16
on the CI runner.

### Do not fix this by editing the spec

Waiting for the row before refreshing would hide the defect. The fix is in `create`, and applying it
means deleting the golden-dataset fixture this spec feeds.

## `board-updates.spec.ts`

**Label:** `test_code` + `intermittent`

The one that reads like `environment` and is not.

A spec that assumes an operation finishes inside a fixed budget. It passes on a quiet machine and
fails when the machine is not quiet, which is the shape of a very large share of real CI flakiness —
and it is the case where a plausible wrong answer does more damage than no answer at all, because it
sends somebody to tune CI instead of fixing a test.

### Why the label is `test_code` and not `environment`

Everything about the failure points at the runner. The operation really did take longer than usual.
The machine really was slower. Nothing in the application changed, and re-running on an idle machine
really does make it pass. Every one of those is true, and none of them makes it `environment`.

`docs/taxonomy.md` puts `environment` where **the run itself broke** — a port that would not bind, a
browser that would not launch, a runner killed for memory. The run here was fine. A page loaded, a
button was clicked, a request was answered, an assertion ran. What failed is a claim the spec made:
that this would all be done within 120 milliseconds. Nobody promised that, and the fix is in the
spec, not in the runner.

The rule that decides it is the second one — the test source encodes an unsafe assumption — and it
fires before anything about the environment is considered.

### The unsafe assumption, exactly

```ts
await expect(items(page)).toHaveCount(SEED.length + 1, { timeout: BUDGET })
```

Playwright's default here is ten seconds, and that default is not laziness: it is a deadline long
enough that only a genuinely stuck application reaches it. Overriding it downwards converts a
condition into a stopwatch. The assertion still retries — it is still web-first, still a condition —
but the deadline is now a guess about how fast a machine is, and a guess about a machine is the one
thing a test cannot know.

Creating a task is not optimistic: `useTasks.create` waits for the server and appends what comes
back. So the row appears when the write answers, and against the chaotic instance that is anywhere
in a documented range. The budget sits inside that range, which is the whole mechanism.

### Why a chaotic server stands in for a slow runner

Because they are the same thing from the spec's point of view: the operation takes longer than the
number in the file. Injecting the latency makes the distribution known and the failure reproducible,
which a genuinely loaded runner would not — and it keeps the demonstration out of the specs, which
is the rule the whole suite follows.

### The correct fix, deliberately not applied

Delete the `timeout` option. The assertion is already a condition; it does not need a stopwatch
attached to it. If a suite genuinely needs a latency budget, that is a performance test with its own
name, not an option on an assertion about correctness.

### The number, and the second test

`BUDGET` is not derived from anything. It is what the operation took on the machine where the spec
was written, rounded.

The second test is the same flow with the deadline left alone, so the file shows both halves of the
comparison. It passes on every run: the application is not slow, and the first assertion is not
measuring the application.

## `complete-and-reopen.spec.ts`

**Label:** `app_code` + `intermittent`

The race nobody put there.

A task completed and reopened straight away should end up open. It does, on the server, every time.
On the screen it often ends up done. This spec fails intermittently, and the test is not at fault.

### Where it comes from

`toggle` in `app/client/useTasks.ts` is the application's one optimistic write besides reordering.
Its comment is about the failure path — put this task's status back if the server refuses,
by field rather than by snapshot — and that path is careful. The success path is one line:

```ts
tasks: current.tasks.map((row) => (row.id === task.id ? updated : row))
```

It applies whichever response arrives, when it arrives, with nothing checking that it answers the
newest request. So:

1. Complete is clicked. The row paints "Done"; `PATCH …/complete` goes out.
2. Reopen is clicked before that answers. The row paints "To do"; `PATCH …/:id` with
   `status: active` goes out.
3. The server handles them in the order they were sent and stores `active`.
4. **The completion's response arrives last**, carrying `completed`, and replaces the row. The
   screen says "Done"; the database says otherwise; a reload corrects it.

It is the same shape as the reorder defect in `useTasks.move`, in a different function. That one was
left in on purpose and this one was not. Nobody designed it; writing a correct spec for an ordinary
interaction found it.

### Why it is intermittent

On an idle machine both responses come back in order and nothing happens. The file runs against the
chaotic instance (`tests/e2e/harness.ts`), which delays each response by a seeded draw — up to 250
ms for a completion and up to 150 ms for an ordinary update — and the seed changes every run. The
completion's answer arrives last only when its delay exceeds the update's by more than the gap
between the two clicks. Measured: **13 failures in 20 full runs**.

### Why the label is `app_code` and not `test_code`

The failure is a web-first assertion that timed out, which is the signature of a spec that looked
too early. This one did not. It waits for each click to paint, then for **both** writes to answer,
then polls the stored row and sees `active`, and only then asserts on the screen. Nothing was in
flight when that last wait began, and the stored value it had just read is the value the screen
never reached. Rule 2 does not fire, so rule 3 decides: the product is what is wrong.

### Do not fix this by editing the spec

Waiting for the first write to answer before the second click would hide it, because the spec would
stop doing what a person clicking twice does. The fix is in `toggle`: ignore a response older than
the newest request for that task. Applying it means deleting the golden-dataset fixture this spec
feeds.

## `complete-several.spec.ts`

**Label:** `test_code` + `intermittent`

The one that counts the wrong thing.

Two tasks are completed one after the other, and the spec checks the order. It fails on some runs,
and on those runs both tasks are done, on the screen and in the database.

### The mechanism

The order it checks is the order in which the **answers** came back. A listener on `response` writes
down each completed task, and the last line compares the list with the order of the clicks:

```ts
expect(completed).toEqual(TASKS)
```

The clicks were in order, the requests were in order, and the server handled them in order. But two
requests that are in flight together can be answered in either order, and nothing promises
otherwise. The chaotic instance delays each answer by up to 250 ms, so the second one is often the
quicker one.

### Why `test_code`, and why not `app_code`

This is the mirror image of `complete-and-reopen.spec.ts`, and the two are worth reading together.
The cause is the same: two answers that cross. There they are about **one** task, the older one wins,
and the user sees the wrong state. Here they are about two different tasks, neither touches the
other's row, and the result is right whichever comes first. The spec is the only thing that minds.

Rule 2 decides, because the test depends on an order that is not guaranteed. The fix is to assert on
the state of the two tasks, which the spec already does two lines earlier, and to drop the list.

### Why `intermittent`

Which answer is quicker is drawn anew on every run. Measured: **1 failure in 20 full runs** on a
laptop, 4 in 16 on the CI runner, and 15 in 30 when the spec runs alone.

### Do not fix this by waiting for the first answer

Waiting between the clicks would make it pass and would hide the assumption. Dropping the assertion is
the correct fix, and it would delete the golden-dataset fixture this spec feeds.

## `complete-the-first.spec.ts`

**Label:** `test_code` + `deterministic`

The one that presses the wrong button.

A spec that completes the task at the top of the board, and then cannot find it. It fails on every
run, and the application did what it was told.

### The mechanism

```ts
await page.getByRole('button', { name: 'Complete' }).first().click()
```

A role locator matches a name by substring unless it is told not to. The first button on the page
whose name contains "Complete" is not in a row. It is the **Completed** filter above the list. The
click lands there, the board shows completed tasks only, and the task the spec is about, still
open, is no longer on the screen:

```
Expected: "Done"
Error: element(s) not found
```

`.first()` is what makes it quiet. Without it Playwright would refuse to choose between several
buttons and would name them all.

### It was right once

#157 gave each row a "Complete" button, and until #158 put the filter bar above the list this
locator named the first row's. A spec written between the two would hold this line and would have
passed. This is that spec, written now so that its failure comes from a real run. It drifted the way
`board-on-open.spec.ts` did, through something added to the page rather than something renamed, but
there the expectation is out of date, and here it is the action.

### Why `test_code`, and why not `app_code`

The tempting reading is that completing a task makes it disappear. The second test completes the same
task through its own row and passes on every run, so it does not. Rule 1 does not fire: the page
loaded and the assertion ran. Rule 2 does not either, because no change under test replaced anything
the spec uses. Rule 3 decides: the failure reproduces against an unchanged product, and the side that
is wrong is the spec.

### Why `deterministic`

The filter bar is always above the list. Measured: **20 failures in 20 full runs**.

### Do not fix this by adding `exact: true`

That is the correct fix, as is scoping the locator to the row, and it would delete the golden-dataset
fixture this spec feeds.

## `day-added.spec.ts`

**Label:** `test_code` + `intermittent`

The one that depends on the hour.

A task is added, and the spec checks that it carries today's date. The browser is in Auckland. It
passes in the European morning and fails from noon on.

### The mechanism

The spec compares two dates that come from two calendars:

```ts
const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA'))
```

```ts
expect(stored(db).at(-1)?.createdAt.slice(0, 10)).toBe(today)
```

`today` is the date on the user's clock. `createdAt` is an ISO timestamp in UTC, and its first ten
characters are the date in Greenwich. Auckland is thirteen hours ahead in its summer and twelve in its
winter. So from 11:00 UTC, or 12:00, until midnight UTC it is already tomorrow there, and the spec
says that the task was stamped with yesterday's date.

Nothing is injected here. The instance is the calm one, and the only thing that varies is the time
of day at which the suite runs.

### Why `test_code`, and why not `app_code`

The tempting reading is that the server stamped the task with the wrong day. The stamp is right: it
names the moment exactly, with its `Z`, and turning it into a day is up to whoever shows it. The spec
does that by cutting the string, which is correct only for a reader in Greenwich. Rule 2 fires: the
assumption that the two calendars agree is unsafe, and a test that passes or fails by the hour is not
evidence about the product.

### Why `intermittent`

The same commit passes at nine and fails at noon. A run of failures in the afternoon looks like a
streak, but the cause goes away at midnight UTC and comes back the next day. Measured on 16
December: **no failures in 28 full runs before 11:00 UTC**, 20 on a laptop and 8 on the CI runner,
and after it 3 in 3 on the CI runner and 20 in 20 with the spec running alone.

### The correct fix, deliberately not applied

Compare like with like: format the stored timestamp in the user's zone, or compare both in UTC.
Either one deletes the golden-dataset fixture this spec feeds.

## `editing-together.spec.ts`

**Label:** `app_code` + `deterministic`

The one where a colleague undoes your work.

Two people open the same task. One changes the description and saves. The other changes the title and
saves. The description goes back to what it was. It fails on every run, and nothing in it is a matter
of timing: each save has landed before the next one starts.

### The mechanism

The edit form in `app/client/App.tsx` copies both fields when it opens, and sends both when it saves:

```ts
void onSave({ title: title.trim(), description })
```

The second person never touched the description. Their form still holds the one it opened with, and
saving the title sends it back with the new title. The server does what it is asked. It would also
have been happy with the title alone, because `PATCH` takes any subset of the fields.

Nobody planned it, and no test with one page can see it.

### Why `app_code`, and why not `test_code`

The tempting reading is that the last write wins, so the test asks for something nobody promised.
That rule is about two people who write the same thing. Here they wrote different fields, and one
of them lost a change to a person who never made one. Rule 2 does not fire: the spec waits for each
save and depends on nothing another test did. Rule 3 decides, and the product is wrong. The fix
is to send only the fields that changed.

### Why `deterministic`

The two saves are strictly one after the other, on the calm instance and a fresh database. Measured:
**20 failures in 20 full runs**.

### Do not fix this by reloading the second page

That would give the second form the new description and hide the loss. The fix is in the form, and
applying it means deleting the golden-dataset fixture this spec feeds.

## `find-by-name.spec.ts`

**Label:** `test_code` + `intermittent`

The other flaky one.

The counterweight to `reorder-quick-succession.spec.ts`. Same symptom — a spec that fails some of
the time — and the opposite owner, which is the pair that makes the two-axis taxonomy earn its keep:
a flat "flaky" label puts these in one bucket while they need completely different responses. One is
a bug to fix in the product. This one is a bug to fix in the test, and the product is behaving
perfectly.

### The mechanism

`getByText('Review the')` is a substring match. The seeded board already contains "Review the
migration plan" and "Review the release checklist", so the locator is ambiguous under `?filter=all`
and unambiguous under `?filter=active`, where only one of them is showing.

This spec opens the active list — one match, fine — and adds a task whose title happens to begin the
same way. Once that row arrives there are two matches, Playwright's strict mode refuses to guess
which one was meant, and the assertion fails with **"resolved to 2 elements"**.

Creating is not optimistic: `useTasks.create` waits for the server and then appends what it returns.
So whether the second row is on screen when the assertion first resolves depends on how quickly that
write answers — and against the chaotic instance, that varies.

### Why this is not a timing failure, even though the timing varies

Because waiting does not help. A timing failure is one where the application is on its way to the
state the spec expects and the spec looked too early; waiting longer fixes it. Here the opposite is
true: the longer the spec waits, the more certainly there are two matching rows.

Measured. As written, this test failed on about half of its runs — and on 5 of 20 once five more
spec files joined the suite, because the chaotic instance's delays are drawn in request order and
the files ahead of this one change how many draws come first. Adding the correct synchronisation in
front of the assertion —

```ts
await expect(page.getByTestId('task-item')).toHaveCount(ACTIVE + 1)
```

— took it to **eight failures out of eight**. The wait that would fix a timing bug makes this one
certain, which is as clear a demonstration as the distinction admits.

The evidence a classifier sees says so too. A timing failure reports a value that never arrived;
this one reports

```
strict mode violation: getByText('Review the') resolved to 2 elements
```

and names both of them. Nothing in that message is about time.

### The correct fix, which is deliberately not applied

```ts
await expect(page.getByText('Review the incident timeline', { exact: true })).toBeVisible()
```

Or scope the search to the row: `row(page, title)`. Either makes the locator name one thing, which
is what a locator is for. Applying it here would delete the fixture this spec exists to produce —
see the dataset entry it feeds.

### What it must not become

A test that waits for two rows and then asserts on an ambiguous locator would fail every run, which
is a _stale test_ — `test_code` + `deterministic`, a different quadrant with a different response.
The intermittency is the point, and it comes from the row sometimes not having arrived yet.

### The other two tests

`PREFIX` is a substring the seeded board already contains twice, in two different states.

The second test uses the same locator against a list that never changes, to show it is not the
locator style that is wrong. Under `?filter=completed` exactly one seeded row begins "Review the",
so the substring match names one element and the test passes on every run. The selector is broken
against a list state the application legitimately reaches, which is what makes this class of failure
hard to spot in review.

The third states the count the ambiguity comes from as data, rather than leaving it to be inferred
from a failure. Two rows begin with the prefix; the filter decides how many of them are on screen.

## `known-browser.spec.ts`

**Label:** `environment` + `intermittent`

The one whose browser is already in use.

Two tests that open the board in a browser with a saved profile, as a returning user has. Chromium
lets one process at a time use a profile. When the two tests overlap, the second browser does not
start, and that test fails before it has asserted anything.

### The mechanism

Both tests launch Chromium on the same directory, and the file lets them run at the same time:

```ts
test.describe.configure({ mode: 'parallel' })
```

The first browser takes a lock in the profile. The second one finds it, refuses and exits:

```
browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile
directory. This usually means that the profile is already in use by another instance of Chromium.
```

Whether they overlap depends on when the two workers get to them, and so on how long every file
before them took. `channel: 'chromium'` asks for the full browser, which CI installs. The headless
shell the rest of the suite runs on does not lock its profile.

### How it differs from `after-a-restart.spec.ts`

Both are two tests that need one thing only one of them can have. There it is a port, the server does
not start, and the two always collide, because they are the first two jobs of the run. Here it is a
browser profile, the browser does not start, and on some runs the tests miss each other and both
pass. A classifier reads a different failure from a different program.

### Why `environment`, and why not `test_code`

The tempting alternative is `test_code`: the directory is a constant in the spec, and so is the fix.
But rule 1 in `docs/taxonomy.md` comes first, and it fires "regardless of anything else". The browser
never launched, so no page existed and no assertion ran. A browser launch failure is on the rubric's
own list.

### Why `intermittent`

Each test, taken alone, passes on the runs where it has the profile to itself. Measured: on a laptop
the second test failed in 18 of 20 full runs and the first in none, because the second starts while
the first still has the browser open. On the CI runner the workers reach this file at other moments.
In 16 runs the first test failed once and the second twice, and in the other 13 both passed.

### The correct fix, deliberately not applied

A profile directory per worker. It makes the collision impossible and deletes the golden-dataset
fixture this spec feeds.

## `large-descriptions.spec.ts`

**Label:** `app_code` + `deterministic`

The one the server blames on itself.

A description far over the limit is sent to the API. The server refuses it, as it should, and says
that the mistake was its own. It fails on every run.

### The mechanism

Two limits stand in the way of a long description. A schema allows 2,000 characters and answers 400.
In front of it, `express.json({ limit: '64kb' })` stops a body that is too large to read, with an error
that carries the right status, 413. The error handler in `app/server/app.ts` then keeps one status
and replaces all the others:

```ts
.status(status === 400 ? 400 : 500)
```

So a pasted log file gets "500, something went wrong", and a description one character over the limit
gets "400, the request body is not valid". Nobody planned the difference. The handler was written for
malformed JSON, and the size limit came in with the same line of middleware.

### Why `app_code`, and why not `environment`

A 500 from a server is easy to read as a server that broke. This one did not: it answered at once, the
stored rows are untouched, and it gives the same answer every time. Rule 1 does not fire, because the
request was answered and the assertion ran. Rule 2 does not, because there is nothing to wait for.
Rule 3 decides: the failure reproduces against an unchanged product, and a client that is told "500"
will retry a request that can never succeed. The spec does not insist on 413. Any client error would
pass.

### Why `deterministic`

One request, one answer, the calm instance. Measured: **20 failures in 20 full
runs**.

### The first test

The same claim for a description that is only a little too long. It passes on every run, and it is
what shows that the two limits disagree.

## `list-labels.spec.ts`

**Label:** `test_code` + `deterministic`

The one that reads the stylesheet.

A spec that checks the label of each task, and finds the right words in capital letters. It fails on
every run, against an application that is doing what its stylesheet says.

### The mechanism

```ts
await expect(page.getByTestId('task-status')).toHaveText(LABELS, { useInnerText: true })
```

`innerText` is the text as it is rendered, with CSS applied, and `.task-status` in
`app/client/styles.css` has `text-transform: uppercase`. So the page says "To do", the browser draws
"TO DO", and this option asks for what is drawn. The option is there for a fair reason, to check what
a reader sees, and the expected text was then copied from the markup.

### Why `test_code`, and why not `app_code`

The tempting reading is that the labels changed: six values expected, six received, all different.
They differ only in case, and the capitals are a decision about typography that has been in the
stylesheet since the board was first drawn (#155). Rule 1 does not fire, and rule 2 does not either:
the spec waits, and no change under test replaced anything it uses. Rule 3 decides: the failure
reproduces against an unchanged product, and the expectation is what is wrong.

It differs from `board-on-open.spec.ts`, where the list was right until the seed grew. This
expectation never held.

### Why `deterministic`

A stylesheet does not change between runs. Measured: **20 failures in 20 full runs**.

### The second test

The same assertion without the option. It reads the markup and passes on every run. Dropping the
option from the first test is the correct fix, and it would delete the golden-dataset fixture this
spec feeds.

## `long-titles.spec.ts`

**Label:** `app_code` + `deterministic`

The one that throws away what you typed.

A title longer than the server accepts is refused, the board says so, and the field is empty. The user
can read that the title was not valid and cannot see or shorten it. It fails on every run.

### The mechanism

`CreateForm` in `app/client/App.tsx` empties the field when the create is over:

```ts
await onCreate(title.trim())
setBusy(false)
setTitle('')
```

`onCreate` never rejects. `useTasks` catches the failure, puts it in the banner and returns, so to the
form a refused create looks like one that worked. Nobody planned it: the banner was tested with a
failed write, and the list was checked afterwards, but nobody looked at the field.

### Why `app_code`, and why not `test_code`

The tempting reading is that the spec types something no user would, and that an empty field after a
submit is normal. It is normal after a success. Here the write was refused, the banner is on the screen
and the stored rows do not hold the title. The text existed in one place, and the product deleted it.
Rule 2 does not fire: the spec waits for the banner and then for the field. Rule 3 decides, and the
product is wrong. The fix is for `create` to say whether it worked.

### Why `deterministic`

The limit is a constant, and so is the title. Measured: **20 failures in 20 full runs**.

### The second test

A title of exactly the longest length is accepted, and then the empty field is right. It passes on
every run.

### What to compare it with

`next-task.spec.ts` loses text from the same field through the same line of code. There the create
worked, and what is lost is a title typed while it was on its way. Reporting the outcome would fix
this spec and not that one.

## `next-task.spec.ts`

**Label:** `app_code` + `intermittent`, the hard quadrant

The one that erases the next thing you type.

A person adds a task, looks at the completed list, comes back and types the next title. On many runs
the field goes blank under their hands. This spec fails intermittently, and the test is not at fault.

### Where it comes from

The create form disables its button while a create is on its way, and leaves the field open. That is
what lets somebody type the next title without waiting. When the answer arrives, `CreateForm` runs

```ts
setTitle('')
```

which is meant for the title that was just saved, and clears whatever the field holds by then. If the
answer comes before the typing, the field was already empty and all is well. If it comes after, the new
title is gone.

Nobody planned it. `create.spec.ts` checks that the field is cleared "so the next task can just be
typed", and it waits for that before it types.

### Why `app_code`, and why not `test_code`

The tempting reading is that the spec typed too early, and should have waited for the field to be
cleared. That wait would be a way around the defect: a person does not know there is anything to wait
for, and the application shows an enabled field. The assertion itself is careful. It runs after the
first task is on the list, so the answer has been applied and nothing is in flight. Rule 2 does not
fire, so rule 3 decides, and the product is what is wrong.

### Why `intermittent`

It fails when the answer is slower than what the person does before it: two clicks on the filter,
and the typing. The chaotic instance draws that delay, up to 150 ms, and the seed changes every run.
Measured: **3 failures in 8 full runs** on the CI runner, and 24 in 60 when the spec runs alone.

The clicks decide the rate, not the mechanism. With one click it failed in 18 of 20 full runs, and with
none 30 times out of 30: typing takes a few milliseconds, and the answer almost never beats it.

### Do not fix this by editing the spec

The fix is in the form: clear the field when it is submitted, or only if it still holds the title that
was saved. Applying it means deleting the golden-dataset fixture this spec feeds.

## `quarterly-pack.spec.ts`

The cause. Its symptom is in `visible-tasks.spec.ts`.

Nothing in this spec fails. That is the whole point of it, and it is why this class of failure is
disproportionately hard to triage: the spec that breaks and the spec that broke it are different
files, and every piece of evidence in the failing test's trace points at the wrong one.

### What it does wrong

It adds a task and never removes it. In a suite with no per-test reset that is what a missing
`afterEach` looks like, and it is the single most common way a suite acquires order dependence.

`tests/e2e/fixtures.ts` reseeds before every test precisely so this cannot happen by accident, so
the file has to say

```ts
test.use({ resetDatabase: false })
```

out loud to opt out. One visible line, and it is the only thing standing between this repository's
suite and the ordinary kind of flakiness that is nobody's fault in particular.

### How the leak reaches the other file

Each Playwright worker has its own TaskFlow and its own database, and files are handed to workers as
they free up. So the row this spec leaves is visible to `visible-tasks.spec.ts` **only if that file
happens to run next, in this worker**. On a run where the two land in different workers, or where
something else is scheduled between them, nothing is wrong at all.

That is where the intermittency comes from, and it is worth being precise: it is not timing inside a
test, and it is not the product. It is the scheduler. Two other spec files sit between this one and
`visible-tasks.spec.ts` in the queue, so the row survives to it only when both of those went to the
other worker — which depends on how long every file before them took.

Measured over twelve full runs: four failures in the other file, and four in twenty after five more
spec files joined the suite. It fails less often on runs where the deliberately racy reorder spec
fails, because that spec's ten-second timeout keeps a worker busy and changes who picks up what.

### Do not fix this by adding cleanup

That is the correct fix and it would delete the fixture. It is one line:

```ts
test.afterEach(async ({ db }) => {
  seed(db)
})
```

— or simply not opting out of the reset in the first place.

### The details

The template's title is distinctive on purpose, so a failure in the other file can be traced back to
this one.

The second test finds the row because the first one left it there. Reading that as convenient rather
than as a problem is exactly how a suite acquires order dependence: the second test now relies on
the first.

## `reorder-quick-succession.spec.ts`

**Label:** `app_code` + `intermittent`, the hard quadrant

The flaky one.

This spec fails about a third of the time, and **the test is not at fault.** That claim is the whole
point of the spec, so here is the evidence for it.

### What the test does

Clicks "Move up" on a task, waits for the list to show the move, clicks it again, waits again, then
waits for both writes to have answered and asserts the list shows what the server holds. Two quick
moves is an ordinary thing for a person to do — it is one drag followed by another before the first
has finished — and both are supposed to stick.

Every rule the control-group specs follow, this one follows too, and
`tests/unit/e2e-standards.test.ts` holds it to the first three: web-first assertions, no
`waitForTimeout`, no element handles, no dependence on another test. The final assertion runs only after both responses
have arrived, so there is nothing left in flight for it to race.

### Why it fails anyway

`move` in `app/client/useTasks.ts` applies whatever a response says, in the order responses
**arrive**, with nothing checking that an arriving response is the newest one:

```ts
const tasks = await api.reorderTask(id, index)
setState((current) => ({ ...current, tasks })) // ← no sequence check
```

So when the first request's response is slower than the second's:

1. Move 1 is sent. The list paints the new order optimistically.
2. Move 2 is sent before move 1 has answered. The list paints again.
3. The server applies both, in the order they were sent, and is correct.
4. **Move 1's response arrives last**, carrying the order as of move 1. The last `setState` wins,
   and the second move is visibly undone.

The database is right and the screen is wrong. A refresh fixes it, which is the tell — and the
reason this test also asserts on the stored rows, so a reader of the failure can see that the write
landed and the display did not.

### Why it is intermittent rather than certain

The two responses are only out of order when the first is slower than the second by more than the
gap between the clicks. On an idle machine both come back in microseconds, in order, and nothing
happens — which is exactly why this class of bug reaches production. `SENTRA_E2E_CHAOS` (see
`tests/e2e/harness.ts`) delays responses from a seeded generator, so the inversion occurs on some
runs and not others.

That is a deliberate line: the latency is injected into the **server**, not into the spec. A spec
with a sleep in it is a spec that says what it expects to happen. This one says nothing about
timing, and the race happens anyway.

### What each test does, since the bodies carry no commentary

The lines around an assertion end up in the captured fixture's `snippet`, and a comment there is the
author's argument about a failure the author already understood. So the bodies are plain and the
explanation is here.

Both tests move a row, wait for the list to show the move, move again, then wait for **both** writes
to have answered before asserting. `expect.poll` on the stored rows shows the server kept both moves
in the order they were sent; the assertion after it is the same claim about the screen. When it
fails, the row is one place off — the order as of the first move, restored by that move's own late
response.

The second test is what a person doing two quick drags actually produces. The single-task version
has a tidier failure to read, and this one shows the race is about the responses rather than about
moving one row twice. It moves two rows far enough apart that neither move changes where the other
lands, so the expected order is the same whichever request the server happens to see first.

### What to compare it with

`reorder.spec.ts` exercises the same feature through the same buttons against the same application,
and it passes on every run. The rules both follow are identical. The difference is that it makes one
move at a time and waits for it, and this one makes two before the first has answered. A reader who
can see why that file is stable can see that this one's failure is the application's.

### Why the file is not called `reorder-race.spec.ts`

It was, until the fixture it produces was run through the dataset's own leakage check. A file path
is part of what a classifier sees, and a file named after its defect hands over the answer: any
model reading `-race` will say `app_code` and `intermittent` and be right for a reason that
generalises to nothing. The rows it moves were changed for the same reason — one of the seeded
titles then contained a word from the label vocabulary, and an error message quoting it would have leaked
through the payload.

Naming a spec after the behaviour under test rather than after the bug is ordinary good practice.
Here it is also a measurement precaution.

### Do not fix this by editing the spec

Every instinct will be to nudge it — tighten a timeout, drop the wait between the clicks, click
faster. That would move the failure to `test_code` and destroy the fixture it exists to produce. The
one-line fix is in the application: a request sequence number, ignoring any response older than the
newest sent. Applying it means deleting the golden-dataset fixtures that depend on this behaviour.

## `visible-tasks.spec.ts`

**Label:** `test_code` + `intermittent`

The symptom. Its cause is in `quarterly-pack.spec.ts`.

This spec fails some of the time, and when it does, **everything in its trace is a red herring**.
The assertion, the stack and the snippet all point into this spec, the diff is whatever the commit
changed — and none of it has anything to do with why the board had a row on it that nobody in this
spec created.

That is what makes cross-test leakage worth a fixture of its own. A developer reading this failure
starts from the file the stack names, and the file the stack names is not the problem.

### The mechanism

`quarterly-pack.spec.ts` adds a task and never removes it. Both files opt out of the per-test reset
— one line each, deliberately — so on a run where that file happens to be scheduled into this worker
immediately before this one, its row is still on the board when these assertions run.

Each Playwright worker has its own TaskFlow and its own database, and files are handed to workers as
they free up. Two other spec files sit between these two in the queue, so the row only survives to
this spec when both of those were taken by the _other_ worker — which depends on how long every file
before them happened to take.

Measured over twelve full runs: **four failures**. And the correlation is the mechanism, plainly
visible: on eight of those runs the deliberately racy reorder spec failed, which keeps a worker busy
for its ten-second timeout and changes who picks up what. Same suite, same code, different
scheduling — which is what "intermittent" means here, and it is nothing to do with time inside any
one test.

Re-measured over twenty runs once five more spec files joined the suite: **four failures**. One of
those files first sorted just ahead of `quarterly-pack.spec.ts` and took the rate to none in nine,
which is the same mechanism seen from the other side; the section on `back-and-forth.spec.ts` says
why it moved.

### Why the fault is in the tests and not the product

The application did exactly what it was asked. A row was created, a row was shown. The suite is what
is wrong: one file mutates state it does not restore, and another reads that state and expects it to
be untouched. Neither is defensible on its own, which is why the correct fix is in either file and
the honest label is `test_code`.

### What a classifier can see, and what it cannot

The failing spec's source says nothing about another file, so "this spec is wrong about the data"
and "a different spec changed the data" look the same from inside it. What separates them is the
list of tests that ran earlier in the same worker, which the evidence has carried since #168
(ADR-0008). It names `quarterly-pack.spec.ts` by path and by title. It does not say what that file
left behind.

### Why the first test does not count rows

It accepts a board with fewer rows than the seed: several control specs legitimately end having
deleted things, and a count would fail on those for a reason that has nothing to do with this spec.
What it does not accept is a row the seed does not define.

The failure message names the row and says nothing about where it came from, which is both what an
author who did not know would write and what keeps the captured fixture honest. An earlier version
said "nothing here put it there" — true, writable without knowing the cause, and most of the answer.

## What the application does not say about itself

These notes were comments in `app/`. They are here for the reason [given above](#why-it-is-not-in-the-application-either):
a reader of the source would learn from them what is wrong, where and why.

### The one race that was designed

TaskFlow exists to fail in ways that can be explained. One race was put there on purpose, in `move` in
`app/client/useTasks.ts`, and [its spec](#reorder-quick-successionspects) has the exact interleaving. It is
why all state lives in one hook: a race spread across three components is one nobody can analyse. The
one-line fix is a request sequence number that ignores any response older than the newest sent. Do not apply it
without deleting the fixtures that depend on it.

Create, edit and delete are not optimistic, and they patch the list with the answer instead of loading it
again. A reload after a write would race every other write in flight, and these flows are the control group.
For the same reason `app/client/api.ts` has no retry: a client that quietly repeats a failed write turns a
race into an occasional double write. The other defects on this page were not designed. Correct specs found
them.

### What two moves at once are defined to do

`reorder` in `app/server/db.ts` serialises requests: the handlers are synchronous and SQLite has a single
writer, so the second move is computed against the list the first one left.

- That is not the same as the last intent winning. Two clients that read the list and both say "put mine at
  index 2" get an order neither of them painted, because the second index means something else once the
  first move has landed.
- Two moves into the same gap compute the same midpoint and store the same position. The order between them
  is then decided by `id`, not by who was later. `position-collision-orders-by-insertion-id` in the golden
  dataset is that failure.
- Moving item after item to just below the same row halves the gap each time, and after 52 of them the
  midpoint equals the neighbour. A production system would renumber. `app/server/api.test.ts` pins the 52.

### The injected latency

`SENTRA_CHAOS=<seed>` makes `app/server/chaos.ts` hold back the server's answers. It is the difference between
a failure that is scripted and one that emerges: nothing is injected into a spec, only the order in which
answers to the client's own requests arrive. Reordering has the widest range because its race needs two
answers further apart than two clicks.

The delay is on the response, not on the request, and it was wrong until it was measured. A delay before
the handler changes the order the handlers run in, so the server computes another order and the client
agrees with it. With the delay there and `SENTRA_CHAOS=284549`:

```
R1 arrived + 406 ms -> Triage… | Draft… | Write…      (handler ran second)
R2 arrived +  37 ms -> Draft… | Write… | … | Triage…  (handler ran first)
server and client agree: true
```

Delaying the response leaves the server correct, and the older answer reaches the client last. The list is
wrong, the database is right, and a refresh brings it back. The wrapper is around `end`, because wrapping
`json` alone left `DELETE` immediate while the profile said otherwise.

**The seed that shows the reorder race is 284549**, and it was measured rather than chosen. The generator
advances once per delayed request, so the delays a pair of moves gets depend on how many requests came before
them. `npm run dev` loads the list twice, because React StrictMode runs effects twice in development, and a
production build loads it once. The first seed documented, 37, worked for neither. This one gives 397 ms then
199 ms after one load, and 199 ms then 1 ms after two, so two moves less than about 198 ms apart are answered
in the wrong order either way. It was checked in a browser, and `app/server/chaos.test.ts` pins both sequences.

### How elements are found

Structural containers have a `data-testid`, and breaking that contract quietly is
`locator-still-uses-retired-test-id` in the golden dataset. Buttons and inputs have none on purpose: they are
found by role and name, and rewording a label moves the selector, which is
`button-lookup-uses-superseded-label`. An id on every button would make the application easier to test and
remove the thing this repository is about. Deleting is confirmed in the page and not with `window.confirm`,
which Playwright has to intercept by name and which would add a second source of failures that come and go.

### The seeded rows

The seed is the same every time, timestamps included, so that no failure is the seed's own. Two details of it
are there for [`find-by-name.spec.ts`](#find-by-namespects):

- **Two rows are completed.** Every row renders the same status label, so a text locator matches four "To do"
  and two "Done" under no filter, and two "Done" and nothing else under `?filter=completed`.
- **Two titles begin "Review the".** A locator made from part of a title matches two rows under one filter and
  one under another.

A Playwright locator that matches more than one element fails in strict mode, so a spec written against one
filter fails under another, and timing has nothing to do with it.

No title may hold a word from the label vocabulary. An assertion on the list prints every title into the
failure message, and the dataset's leakage check reads it. One row was called "Triage the flaky board spec",
and no fixture that printed the list could be used. `tests/unit/seed-vocabulary.test.ts` checks it.
