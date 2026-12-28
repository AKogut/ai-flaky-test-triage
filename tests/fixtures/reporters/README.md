# Reporter fixtures

Real output from the pinned reporter versions, produced by running the tool — not hand-written to
match what its documentation says. Hand-written fixtures encode the author's belief about a format,
and that belief is exactly what breaks on an upgrade.

| File                     | Produced by                                    | Contains                                                                                                                                                    |
| ------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `playwright-1.66.0.json` | `@playwright/test` JSON reporter, `retries: 2` | nested suites, a pass, an assertion failure retried to exhaustion, a test that failed then passed on retry, a `test.skip` with an annotation, and a timeout |
| `vitest-5.1.2.json`      | Vitest JSON reporter                           | a nested `describe`, a pass, a failed assertion, a thrown `TypeError`, and an `it.skip`                                                                     |

Four more come from [`source/usual/`](source/usual/), a project with the settings most projects have and this repository does
not: specs in a directory of their own, two browser projects, and a Vitest suite beside them.

| File                                  | Produced by                                                          | Contains                                                                                                    |
| ------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `playwright-1.66.0.two-projects.json` | `npx playwright test`                                                | one spec that passes in `desktop` and fails in `mobile`                                                     |
| `playwright-1.66.0.no-server.json`    | `NO_SERVER=1 npx playwright test --output other`                     | no tests, and in `errors` why: the `webServer` did not start                                                |
| `vitest-5.1.2.outside-tests.json`     | `npx vitest run unit --reporter=json --outputFile=<name of file>`    | a file that does not load, and two whose hook threw: one with the reason and one, a `beforeAll`, without it |
| `vitest-5.1.2.retried.json`           | `npx vitest run retried --reporter=json --outputFile=<name of file>` | a test that passed when it was retried, one that never did, and an `it.fails`                               |

Two come from [`source/endings/`](source/endings/), a project whose runs do not end in a plain pass or failure. Its second
browser project has no name and a `testDir` of its own:

| File                             | Produced by                                      | Contains                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `playwright-1.66.0.endings.json` | `npx playwright test`                            | a hook that threw and the test that never ran after it, a `test.fail` that failed, one that passed, a test without a title, and a failure in the unnamed project |
| `playwright-1.66.0.stopped.json` | `npx playwright test --config stopped.config.ts` | a failure, and a test that `maxFailures` cut short                                                                                                               |

One comes from [`source/waiting/`](source/waiting/), where an attempt has more than one error:

| File                                    | Produced by           | Contains                                                                                                                             |
| --------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `playwright-1.66.0.several-errors.json` | `npx playwright test` | a test that ran out of time while a page object waited for a page, where only the second error says so, and one with two soft errors |

One comes from [`source/browsers/`](source/browsers/), one suite in Chromium, Firefox and WebKit, each test with one retry:

| File                                    | Produced by           | Contains                                                                                                                                                                                                |
| --------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `playwright-1.66.0.three-browsers.json` | `npx playwright test` | an assertion that fails the same way in all three, a click that runs out of time, a failure in WebKit alone, an address that each browser refuses in its own words, and an error that names the browser |

It needs all three browsers: `npx playwright install chromium firefox webkit`. The directory they are in is rewritten to
`/root/.cache`, and the temporary one to `/tmp`.

Two more are the `error-context.md` that Playwright writes for a failed test. They come from this
repository's own end-to-end suite, because the sample specs open no page:

| File                                                 | Failure                                         | Where the page is                                              |
| ---------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------- |
| `playwright-1.66.0.missing-element.error-context.md` | `complete-the-first.spec.ts`, element not found | in the error details, as the assertion saw it                  |
| `playwright-1.66.0.whole-page.error-context.md`      | `find-by-name.spec.ts`, two elements found      | under `# Page snapshot`, each element with a handle of its own |

`playwright-1.66.0.trace/` is the trace of that same failure of `complete-the-first.spec.ts`: the three text files of its `trace.zip`
that say what the test and the browser did. The rest of the archive is not kept.

Absolute paths from the machine that produced them are rewritten to `/repo`, and the node binary
path to `/usr/local/bin/node`. Nothing else is edited: the point is that the shape is genuine.

Regenerating these is deliberately manual — see the pinned versions asserted in
`tests/unit/reporter-contract.test.ts`. A version bump should be a conscious update with the new
output committed, not a silent refresh.

## Regenerating

The inputs are in [`source/`](source/). They sit outside every glob this repository's own runners
use, and ESLint ignores them: they are what the fixtures were made from, not tests of this project.

Run them in an empty directory, with nothing installed but the versions being pinned:

```bash
dir=$(mktemp -d) && cp -R tests/fixtures/reporters/source/. "$dir" && cd "$dir"
echo '{ "type": "module" }' > package.json
npm install -D @playwright/test@<version> vitest@<version> typescript
npx playwright test                                    # writes report.json; exits 1 by design
npx vitest run --reporter=json --outputFile=vitest-report.json
```

For the two `error-context.md` files, run `npm run test:e2e` and copy them from `test-results/`. Both
specs fail in most runs. For the trace, unpack the `trace.zip` beside the first of them and keep `test.trace` and the
files that end in `-trace.trace`.

Then rewrite `$dir` to `/repo` and the node binary to `/usr/local/bin/node`, save the two reports as
`playwright-<version>.json` and `vitest-<version>.json`, and run Prettier over them. Every error
location in the committed fixtures — `tasks.test.ts:10:31`, `sample.spec.ts:21:13` and the rest —
comes from these files, so they must not be reformatted or reflowed. A line that moves changes the
output.

The two files were rebuilt from the earlier fixtures when moving to 1.64.1 / 5.0.5. Run under
1.62.1 / 4.1.10, the Vitest input reproduces its earlier fixture field for field, timings aside.
The Playwright input reproduces its fixture except in two places:

- **The code frame around the flaky test's assertion.** The original counted attempts in a file on
  disk, so it had to be deleted before every run. This one reads `testInfo.retry`, which needs no
  cleanup.
- **The `column` of each `test()` call.** No normaliser reads it.

All of Playwright's were recorded again when moving to 1.66.0. Beside a run of 1.65.2 made the same way two things differ, and no
normaliser reads either:

- **`webServer` in each of `config.filteredProjects`,** which is new. A project can have a server of its own since 1.66.
- **`ok` of a spec that fails in one project and passes in another.** It was `true` and is `false`.

Which of the attempts at a click in `three-browsers` have a second error is different in every run (#471).

What 1.66 added to the configuration was tried by hand and has no fixture, because the reports have no new shape: a list of rules for
`retries`, `retryStrategy: 'deferred'`, and a project whose own server does not start.
