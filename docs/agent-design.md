# Agent design

Three agents, each a **single model call with a forced output schema**. No loops, no scratchpads,
no self-critique passes, no tool use beyond structured output. That is a decision, not an
omission — see [Why no agent loop](#why-there-is-no-agent-loop).

## Shared infrastructure

Every agent call goes through the same path. `agents/model-client.ts` owns the call itself;
`agents/context.ts` and `agents/sanitise.ts` own what goes into it; `agents/cassettes.ts` decorates
the transport. Between them:

- **Structured output** from the Zod schema. The response format is derived from the same schema
  that validates the reply, so the model cannot return prose where an enum is expected. A schema
  violation triggers a retry with the validation errors appended — the model is shown its own
  failure, because a bare "try again" re-runs the same misunderstanding at the same price.
- **Input sanitisation.** Test names, error messages, and diff hunks are untrusted text. They are
  length-capped, fenced inside explicit delimiters, and prefixed with a standing instruction that
  content inside the delimiters is data, never instruction. `agents/sanitise.ts`; see
  [Prompt-injection considerations](#prompt-injection-considerations).
- **Replay/record.** A decorator around the transport, so replay has no opinion about the SDK and
  the SDK adapter has none about replay. `SENTRA_REPLAY=1` serves from
  `agents/replay/cassettes/`; `SENTRA_RECORD=1` writes there; with no credentials replay is the
  default. The golden dataset is recorded for triage and the demo run for all three agents, so the demo,
  the evaluation gate and the pipeline's integration test replay them with no key. `agents:analyze` without credentials runs the baseline instead, because a
  real failure is a question nobody recorded. **A replay miss
  throws** — in replay the inner transport is unreachable, not
  merely unused, and a test proves it by wrapping one that fails on any call. A silent fallthrough
  would turn a free deterministic run into a surprise bill and an intermittent test, and would take
  months to notice.
- **Telemetry.** Every successful call reports a `CallTelemetry` record — model, prompt version,
  attempts, schema violations, transient failures, token counts, duration — to a callback the
  caller supplies. Every call, however it ends, also reports a `CallRecord` to an `onCall`
  observer, and that is what the OpenTelemetry spans are built from — see [Spans](#spans).
  Neither record keeps a token count of its own: see [Cost](#cost).
- **Budget.** A per-run token ceiling, checked **before** dispatch against a real
  `count_tokens` call rather than a character estimate, and re-checked before each schema retry
  because a corrected prompt is longer. A budget that only reports what was spent is an invoice.
  The count admits a request; what the budget is then charged is what the API billed for it,
  read from the same ledger as every other cost figure, so the budget and the bill agree. A
  request still in flight holds its count against the budget, so two calls admitted at once each
  see the other.
  One budget is shared across a whole run — a per-call ceiling is not a ceiling on anything, since
  every fixture would stay inside it. In the pipeline, once it refuses a call the
  orchestrator stops dispatching, and every test it never reached is reported as `not-dispatched`
  rather than left out. So it does when four calls in a row get no reply, and when the run has taken 15 minutes. In the evaluation harness a refusal ends the run, because a partly scored
  dataset is not a result.

### One transport, enforced

`agents/transport.ts` is the only module allowed to construct an SDK client, and
`eslint.config.js` fails the build on an `@anthropic-ai/sdk` import anywhere else under `agents/`.
Every property above is a property of going through that seam; without the rule each one holds
until the first call site that forgets, and then stops holding silently.

### Retries are classified, not counted

| Failure                                            | Retried                       | Why                                                                                                  |
| -------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| Schema violation                                   | yes, with the errors appended | The model can correct itself once it sees what was wrong                                             |
| Rate limit (429)                                   | yes, after backing off        | The request is fine; the timing is not                                                               |
| Server fault (5xx, 408, 409) or connection failure | yes, after backing off        | Nothing about the request caused it                                                                  |
| Malformed request (any other 4xx)                  | **no**                        | Sending it again produces the same 4xx                                                               |
| Refusal                                            | **no**                        | A decision, not a fault — asking again buys the same answer                                          |
| A reply with no text, or not JSON                  | yes, after backing off        | Classed as a server fault. The same prompt is sent and billed again. One cut at `max_tokens` says so |
| Anything unclassified                              | **no**                        | Retrying what nobody has categorised is how a bug becomes a bill                                     |

Backoff is exponential with **full jitter**. A fleet that backs off on an identical curve
re-collides at every step, which is how one rate limit becomes a synchronised herd.

When the API says how long to wait, that is the least the pipeline waits, up to a minute.

**There is one retry layer.** The SDK has a loop of its own, and it is off for these calls: under this table
it made one call twelve requests, and eight of them were in no ledger entry. Each retry also asks the token
budget again, because the try before it may have been billed. A
request has four minutes, which is more than the longest reply takes. When four calls have failed and none
was answered, the run stops asking and the baseline classifies.

### The model is pinned, and refusals are not papered over

Each agent has a model of its own. The three IDs live in `MODEL_CONFIG` and nowhere else in the pipeline, so "which
model produced this number" has one answer per agent and commit:

| Agent          | Model              | Why                                                                                                              |
| -------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Triage         | `claude-haiku-5-5` | It did as well as the larger one, at 1/27 of the cost ([ADR-0012](adr/0012-triage-runs-on-the-smaller-model.md)) |
| Root cause     | `claude-opus-5-5`  | Nothing scores a hypothesis, so nothing says that a smaller model would do                                       |
| Fix suggestion | `claude-opus-5-5`  | The same                                                                                                         |

A study names the models it compared in its own code, so it goes on saying the same after a change here.
`.github/dependabot.yml` ignores the SDK for the same reason: a model change moves every figure in `eval/report.md` and
belongs in a reviewable commit with an eval run attached.

Server-side model fallback on a refusal is **off by default** and on for the PR-comment path
only. There, `agents/run.ts` builds the transport with `allowModelFallback: true`, which sends the
request to the beta endpoint with `fallbacks: "default"`: when the pinned model declines, the API
re-runs the request inside the same call on the model it routes that refusal category to. The
response names the model that answered, so that call's telemetry and span name it too, and it is priced as
that model. The report's footer names every model that answered, in the order it first did. What is left uncounted is
under [operational limitations](limitations-and-guardrails.md#operational-limitations). On a pull
request, an answer from a second model beats no answer. `npm run eval` never asks for it: a silent
substitution part-way through an evaluation would make the headline a blend of two models while
the report still names one. With fallback off the request is the plain `messages.create` call,
byte for byte, and a test pins that. A refusal that survives the fallback, or any refusal on the
evaluation path, surfaces as a typed error and is recorded. Live runs of `agents:analyze` send the
request with fallback on. In the run behind [`docs/assets/pr-comment.md`](assets/pr-comment.md) the
pinned model answered all ten calls, so an answer from a second model is covered only by tests, which
drive a stubbed SDK client with the response shapes the pinned SDK declares.

### Spans

`npm run agents:analyze` writes `otel-spans.json` beside `report.md`: one `sentra.run` span per
run and, under it, one `chat <model>` span of kind `CLIENT` per model call. Attribute names follow
the OpenTelemetry GenAI semantic conventions where those have one (`gen_ai.*`, `error.type`), and
`sentra.*` where they do not. The schema, every attribute and a few `jq` starting points are in the
JSDoc at the top of `agents/spans.ts`; this page does not repeat them.

Spans are built from `CallRecord`, not `CallTelemetry`. `CallTelemetry` is success-only: it
describes an answer. A span needs the opposite: the calls worth reading are the ones that were
refused, ran out of budget or never matched the schema. So `callModel` reports a second record on
every exit, with an outcome of `ok`, `refused`, `schema-invalid`, `budget` or `error`. An observer
that throws is ignored — instrumentation that can turn a classification into a failed row changes
what it measures.

- **A file, not a collector.** Per [ADR-0001](adr/0001-single-repo-no-persistent-services.md),
  nothing stays running. The `TracerProvider` belongs to the run and is not registered globally,
  and `agents/spans.ts` is the only module that imports the OpenTelemetry SDK. A collector can be
  added beside the file, never instead of it — see
  [Optional: view spans in Jaeger](#optional-view-spans-in-jaeger).
- **Exporting never fails the run.** Spans open only once there is work and close in a `finally`.
  The file is written once, at the end, through a temp file and a rename, so a killed run leaves
  the previous file or none. A failed write is logged and the exit code is unchanged. A run that
  crashes before its report still gets a root span, status `ERROR`, message `incomplete`.
- **The degraded path writes one too.** With no key the root span says
  `sentra.run.classifier: baseline`, so a fork's `triage-report` artifact carries the file. A run
  with nothing to triage writes nothing at all, spans included.
- **No untrusted text.** Spans carry identifiers, counts, enums and numbers — never a test title,
  error message, diff, prompt or model output. Run id, commit and branch must look like identifiers
  or they are recorded as `[withheld]`, and then go through `redactSecrets`, which leaves `[redacted]` in
  place of a credential. A failure is recorded by
  class in `error.type`, never through `recordException`: that would copy the message, and a
  schema violation's message names the test.

The OpenTelemetry SDK is on the 3.x line, with the `@opentelemetry/api` 1.10 that every 3.x
package requires. Most of what 3.0 changed does not reach this code: the removed packages and
exports are ones it never used, and it imports five packages by name, so the new `dist/` build
behind an `exports` map is invisible to it. Its spans are the same as under 2.x apart from
`telemetry.sdk.version`. One change does reach it. The API now types every attribute value as
`unknown`, and SDK 3 records an object or a mixed array where 2.x dropped it, so neither the
compiler nor the SDK would stop a structure that carries a test title. `agents/spans.ts` builds
every attribute against a type of its own that admits strings, numbers and booleans only.

### Cost

Every token count a report shows is read from one list, the usage ledger in `agents/ledger.ts`.
`callModel` writes one entry per request it sends — every `Transport.send`, its own retries included — at
the moment its outcome is known, and everything else is a view of that list. (A paid evaluation keeps a
second one beside it, in `eval/paid-run.ts`, which only its dollar ceiling reads.)

| Reads it                           | As                                                                      |
| ---------------------------------- | ----------------------------------------------------------------------- |
| `TokenBudget`                      | the billed input tokens it is charged                                   |
| A call's span                      | the sum of that call's own entries, priced per answering model          |
| The run's span                     | the sum over its calls; `sentra.budget.used` is the billed input        |
| The report footer                  | the run's total, and the part of it that bought nothing                 |
| The console after `agents:analyze` | the same total, on one line                                             |
| `eval/report.md` and the gate      | the total, per fixture, per classification and projected to 50 failures |

**What a reader is shown is what was billed.** That is every response that arrived with usage on
it, whatever happened next: the ones the schema accepted, the ones it rejected and the call
retried, a refusal, and a reply with nothing in it to parse. A refusal is an HTTP 200 the API bills
like an answer, and before the ledger no figure anywhere counted one. The part of the total that
bought nothing the run could use is printed beside it — `$0.0300, $0.0200 of it on responses the
run could not use` — rather than taken out of it, because a footer that leaves out the retries
makes an unstable prompt look cheap.

A request that got no response (a rate limit, a server fault) is recorded with zero tokens, because
nothing was billed; it still counts as a request. A call that already failed at `count_tokens` never
reaches the ledger, because nothing was sent. A malformed request and a cassette miss usually end there.
Neither does a call the budget refused; its span says `budget`. Prices come from the dated table in `agents/pricing.ts`, at the price of the model that
answered each response. A model with no price there is named wherever the cost is printed, and
its share is missing from the figure rather than counted as zero.

Each entry also records how it was billed. A response from a Message Batch carries `tier: 'batch'`,
taken from the API's own `usage.service_tier`, and is priced at the batch column of the same table,
which is half the standard price for every model listed. A cassette does not record the tier. It
records what the model said, so a replay is priced at the standard rate however the answers were
paid for, and a batched report gives both figures.

**A ceiling in dollars**, for the evaluation's paid runs (`--max-usd`, in `agents/spend-cap.ts`),
sits beside the token budget rather than replacing it. It admits a request on its worst case, which
is the counted input plus `max_tokens` of output, against what the ledger says was billed. It is a
decorator on the live transport and nowhere else, because that is the only layer where a request is
about to be paid for. In a batched run, the requests answered from the batch were capped as one
batch when it was submitted, and pricing them a second time would refuse corrections on money
already spent. A request the cap refuses is never sent, so like a budget refusal it never reaches
the ledger, and its call record says `budget`. An evaluation writes no spans.

The input count that the budget, the cap and the estimate all use comes from `count_tokens`, run on
the body that is sent minus `max_tokens`. That includes the `output_config` response format, which
the count used to leave out.

### What a failure costs

About **$0.002** when it stops at triage, and about **$0.13** when all three agents handle it. Almost all of the
second figure is root cause and the fix, which run on the larger model.

| Agent          | Model              | Answers | Input tokens | Output tokens | Cost per answer |
| -------------- | ------------------ | ------: | ------------ | ------------- | --------------- |
| Triage         | `claude-haiku-5-5` |      17 | 7,336–16,457 | 520–4,433     | $0.001–$0.004   |
| Root cause     | `claude-opus-5-5`  |       4 | 8,247–8,802  | 792–1,176     | $0.049–$0.059   |
| Fix suggestion | `claude-opus-5-5`  |       1 | 8,403        | 1,015         | $0.054          |

All of it was measured on 2026-12-17, live, in
[CI run 50027974970](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/50027974970) on #410, the first run with
the models in use. Seventeen tests failed and each got a verdict, $0.0018 on average. Two of those verdicts took a second
request, and their rows count both. The whole run took 66 seconds and cost $0.29.

In that run all three agents together cost about $0.11 for a failure. The $0.13 is from the seven failures of
[CI run 49568877670](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/49568877670), which came with a larger
diff: $0.064 for the root cause on 11,309 input tokens, and $0.069 for the fix on 11,039. Triage was on `claude-opus-5-5`
then and cost $0.060 a request.

**Seventeen failures were too many for the budget of that run.** Triage took 150,077 of the 200,000 input tokens. Eight verdicts
asked for an explanation, four got a root cause and one of those a fix. The comment says so for each of the others.
The budget counts tokens and not dollars, so triage fills it as fast as it did on the larger model, at a small part of the price.

**The average failure got cheaper by less than triage did.** Triage costs 1/27, and the share of failures that get a root
cause went up, because [the threshold](eval-methodology.md#4-confidence-calibration) is now 0.40. With the mix of verdicts
of the development slice, 108 of 195 would be explained, and 97 of 195 were before. That makes about $0.08 a failure
and was about $0.13. It is rough: it takes
the dearer of the two runs above, and each of them has few requests.

The default `--budget` is 500,000 input tokens since then, about 45 to 55 requests of this size. It is set by the
failures this repository plants: with 20 of them and 11 explained, a run makes 42 requests, which is 475,000 tokens
at the 11,309 of the larger diff. Verdicts are paid for first, so a run with more than 45 to 55 failures spends all of it on
triage, about $0.10, and explains none. The most expensive way to spend it is fifteen failures that are all explained,
about $2. `--budget` sets another.

**The first live run with it did not need it.** It was made on 2026-12-18, in
[CI run 50275557248](https://github.com/AKogut/ai-flaky-test-triage/actions/runs/50275557248) on #419. Fifteen tests failed,
each got a verdict, and all seven verdicts that blame the product got a root cause and a fix. Nothing was refused for the
budget. The run read 182,849 input tokens, so 200,000 would have held it too: the diff was two paragraphs of documentation,
and there were two failures fewer than on #410. That a larger run fits is shown by a test with a stubbed model
(`agents/pipeline.test.ts`), and not by a live run.

It cost $0.72: $0.02 for the fifteen verdicts, $0.32 for seven root causes and $0.38 for seven fixes. That is about $0.10 for a
failure that all three agents handle. $0.055 of it went on two answers that had to be asked
for again, a verdict and a fix.

`eval/report.md` gives a lower figure per classification, because the fixtures of the golden dataset are
smaller than a real failure with its whole diff.

### Costs that are not counted

Two costs are still invisible, and
[operational limitations](limitations-and-guardrails.md#operational-limitations) lists them: the
declined hop of a server-side fallback, and a request that timed out after the server had
processed it.

The evaluation's cost threshold is enforced whenever a model ran. It compares cost per fixture
with the figure recorded on `main` and fails a rise of more than half; it fails outright when a
model in the run has no price, because a cost with a missing share is a floor, not a figure. With
the baseline, which calls nothing, every one of these figures says no model call and $0.

### Optional: view spans in Jaeger

> **Optional.** Nothing in the pipeline, the demo, the tests or CI needs this. `otel-spans.json` is
> written on every run whether or not a collector exists, and it is the record CI uploads.

For reading spans in a UI rather than with `jq`, `observability/docker-compose.yml` runs Jaeger's
all-in-one image locally, with an OTLP receiver and in-memory storage, both bound to loopback.
`SENTRA_OTLP_ENDPOINT` sends a run's spans there as well:

```bash
docker compose -f observability/docker-compose.yml up -d
SENTRA_OTLP_ENDPOINT=http://localhost:4318 npm run agents:analyze
open http://localhost:16686        # service: sentra
docker compose -f observability/docker-compose.yml down
```

The run logs `sent 1 span(s) to http://localhost:4318/v1/traces` after the line for the file (two
spans, or more, once a model is called). The spans are the ones in the file, ids included, so a
trace in the UI and the file it came from share a `traceId`. Jaeger 2.x serves its HTTP API under
`/api/v3`; the older `/api/traces` answers 404:

```bash
curl -s http://localhost:16686/api/v3/services        # {"services":["jaeger","sentra"]}
curl -s "http://localhost:16686/api/v3/traces/$(jq -r '.spans[0].traceId' otel-spans.json)" \
  | jq '.result.resourceSpans[].scopeSpans[].spans[].name'
```

It is held to the file's rule, and to two of its own:

- **Off unless asked for.** With `SENTRA_OTLP_ENDPOINT` unset (the default, and every CI run) the
  OTLP exporter is not even loaded. The variable is this project's own, not
  `OTEL_EXPORTER_OTLP_ENDPOINT`, so a shell that exports the standard one for something else does
  not opt this project in. `tests/unit/optional-jaeger.test.ts` fails if a workflow sets either,
  starts a service container, or mentions the compose file.
- **After the file, never instead of it.** The file is written first. The collector then gets the
  same spans, even when the file could not be written.
- **Never fails the run, never holds it up.** A collector that is missing, refuses, or takes the
  connection and never answers costs one line —
  `could not send spans to http://localhost:4318/v1/traces: ECONNREFUSED — the run is unaffected`
  — and at most two seconds (`COLLECTOR_TIMEOUT_MS`), covering the exporter's own retries and its
  shutdown. The exit code is the pipeline's, as it is for a failed file write.

Exported as OTLP over HTTP/JSON with `@opentelemetry/exporter-trace-otlp-http`, which joins the
`otel` Dependabot group with the rest of the SDK. Jaeger's image is pinned by version and digest.

## 1. Triage agent

**Runs for:** every failing or newly-flaky test in the run.

**Input:** the context bundle from [architecture.md](architecture.md#3-analysisjson--agent-inputs)
— error, stack, snippet, flakiness signal, status history, the pull request's diff, whether the
diff touches the file under test, the test's own source, and the tests that ran before it in the
same worker ([ADR-0008](adr/0008-run-level-context-is-the-worker-sequence.md)).

**Output:** the `Classification` object from [taxonomy.md](taxonomy.md#output-schema).

**Prompt structure.** Every instruction is in the system message and every untrusted string is in
the user message, with nothing interpolated across the line. That split is the reason
`prompts/registry.ts` offers exactly one substitution — the rubric — and refuses a template with
any other placeholder: a prompt file that could interpolate evidence would be a prompt file that
can put attacker text inside an instruction.

System (`prompts/triage.v2.md`, and `prompts/triage.v7.md` [where a repository says it holds no
product](eval-methodology.md#what-the-second-try-did)):

1. Role, and what the output is for.
2. The rubric — the two-axis definition and the ordered labelling rules, substituted verbatim from
   the file [taxonomy.md](taxonomy.md#the-rubric) is generated from, so the model and the labeller read
   the same rules.
3. What absence and truncation in the evidence mean, so a capped field is not read as a complete
   one.
4. The output contract, including what `confidence` is measured against and a requirement to quote
   the evidence relied on rather than summarise it.

User (`renderContext` in `agents/context.ts`):

5. The measured signals: what the pipeline computed itself, stated plainly and outside any fence.
6. The standing "this is data" preamble, then the evidence in delimited blocks (`agents/sanitise.ts`).

The other two agents get the same message with the verdict, and then the hypothesis, added at the end.
Those were written by the model on an earlier call, and they are not fenced.

**Design notes:**

- **A version of the rubric has one copy.** `prompts/rubric.v2.md` is substituted into the prompt at load time and
  generated into [taxonomy.md](taxonomy.md#the-rubric), which is what the human labeller applies.
  A prompt whose definition of `intermittent` has drifted from the dataset's would make the
  evaluation measure agreement with a rule nobody is following, and the figure would look exactly
  like the one that meant something. `npm run prompts:sync` writes the copy, a unit test fails when
  it is stale, and a test asserts no prompt file contains a pasted duplicate — the invariant is
  "there is no second copy", not "the copies currently agree".
- **There is no temperature to set.** This model rejects `temperature`, `top_p` and `top_k` with a
  400, so the usual "pin it to 0 and call it deterministic" move is not available — and the loss is
  smaller than it looks, because it was never determinism in the first place. Variance is measured
  rather than suppressed: the eval harness samples N times per fixture and reports
  self-consistency as a first-class metric. A test asserts the client sends no sampling parameter,
  so this cannot drift back in.
- **Quoted evidence is verified against the input.** `evidence` is required by the schema, but a
  schema cannot tell a quotation from an invention — and an invented one reads exactly like a real
  one, which is what makes it the most damaging output this agent can produce. Every classification
  is checked: each quoted fragment must appear in the text the model was shown, with whitespace
  normalised and elisions honoured, so the count means "invented" rather than "reformatted".
  Reported, not rejected — throwing away an otherwise usable classification would hide the rate, and
  the rate is the thing worth knowing. Over the development slice it is 0 of 923
  (`eval/evidence.test.ts`).
- **Prompts are versioned and published versions are immutable.** `prompts/triage.v2.md`;
  `eval/report.md` and `eval/metrics.json` record which version produced which numbers, so a
  regression is attributable. Editing a version in place keeps the record and destroys the link —
  the report still names `triage.v2`, and `triage.v2` is now different text — so
  `npm run prompts:freeze` fails the build on any change to a prompt the committed metrics name,
  and to the rubric that prompt names, since it is a section of the prompt rather than a document
  about it. The next version is the way forward, not an edit.

### Running it

`eval/classifier.ts` is the seam: one signature, one input type, one place that decides whether a
run uses the heuristic or the model. The agent and the control have to be scored the same way over
the same input or the headline number compares their inputs rather than themselves, so nothing
about the two paths differs after this function returns.

The seam is async for both. That costs the baseline nothing and keeps every caller identical.

One token budget is shared across the whole run rather than one per call — a per-call ceiling is
not a ceiling on anything, since each of the 40 development fixtures would stay inside it and the run
would spend forty times what was authorised. Fixtures are scored sequentially: concurrency would
buy wall-clock and cost a deterministic order for the budget to run out in.

In replay mode the transport handed to the decorator is one that throws on any call. Constructing a
real client there would work — the SDK does not check a key until it sends — and would turn a
cassette miss into a live request from a run that was supposed to be free.

**A paid run can be estimated, capped and batched** (`eval/paid-run.ts`; the flags are described in
[the methodology](eval-methodology.md#paying-for-an-agent-run)). All three start from one plan:
the requests `evaluate` would send, built with `triageOptions` and `buildRequest`, which are the
functions `triage` and `callModel` use. A test runs `evaluate` and checks that it asks for exactly
those requests, in that order.

A batched run does not go around the seam. The batch is submitted through `BatchTransport`, a second
port that `AnthropicTransport` implements with the same request body as `send`. It is the plain
endpoint with fallback off, because the Batches API rejects `fallbacks`, and the transport refuses to
batch if it was built to fall back. The results come back as `BatchResultsTransport`
(`agents/batch.ts`): a `Transport` that answers each request from its `custom_id`, and sends anything no
batch could carry to the live transport behind it. `agents/transport.ts` has already read each
`succeeded` message the way `send` reads a synchronous reply, refusal check first. The cassette decorator wraps it the way it wraps the
network, so the loop, the schema check, the ledger and the recordings are the synchronous run's own.

## 2. Root-cause agent

**Runs for:** classifications of `owner: app_code` at or above the confidence threshold. The
threshold is read off the calibration curve, not picked by hand — see
[eval-methodology.md](eval-methodology.md#4-confidence-calibration).

**The evaluation switches it on, and nothing else does.** `npm run eval` writes the threshold it derived
to `eval/metrics.json`, as `rootCauseThreshold`, and `agents:analyze` reads it from there, or from
`eval/elsewhere-metrics.json` where the repository holds no product. There is no flag and no default. A threshold says that verdicts this confident were shown to be right often enough,
and that was shown about one prompt. So when the metrics belong to another triage prompt, or the
evaluation supported no threshold, the agent does not run, and the log says why. A new triage prompt
switches it off until that prompt is scored, and the run that scores it switches it on again.

**Input:** the triage verdict, the same evidence bundle, and the source of the product code the failure
ran through. `agents/assembly.ts` chooses the files without asking a model: the product files the stack
names, nearest frame first, then the file the test is named after, three at most. These are the two
sources behind the "diff touches the code under test" signal, so the prompt cannot call a file
implicated in one place and leave it out in another.

A stack trace is text that the pull request's own code printed. A frame is therefore matched to a file by
the longest tail of its path that exists in the checkout, and nothing outside the checkout is opened. A
symbolic link is never followed (`agents/checkout.ts`): its path stays inside while the file can be
anywhere, the job's environment included. The source is redacted, fenced and capped like every other field.

Often there is no source to send. An end-to-end test fails in the browser, and its stack names the spec
and the runner: none of the seven failures [measured above](#what-a-failure-costs) named an application
file. The prompt then says the source is unavailable, and the agent works from the diff, the test and
the error.

**The steps of a failed end-to-end test** come with the evidence: what the test did, and which element each step acted on, out of
Playwright's trace. A note above them says what they are. They are there because the verdict can be wrong in a way only they show: the
test clicked something its author did not mean, and nothing is wrong with the application. With them the agent names that in 30 answers of
30, and without them in 4 ([measured](eval-methodology.md#what-the-steps-did-for-root-cause), [ADR-0014](adr/0014-root-cause-is-given-the-steps.md)).
A failure without steps is asked what it was asked before. Triage is not given them. Fix suggestion is, with the page
([below](#3-fix-suggestion-agent)).

### When the stack names no application file

**This is written and not in force.** The current prompts are `root-cause.v3` and `fix-suggestion.v4`, and both have the words of the first versions about source.
They call every file they are shown code the failure ran through. Under them an end-to-end failure still
gets no source. The second versions can say that a file was chosen. Whether they do better was
[not measured](eval-methodology.md#source-for-an-end-to-end-failure) (#355): the answers that compare the two were
bought, and nobody marked them. So the words of the first versions stay.

The rule is in `agents/application-source.ts`. No model takes part in it.

1. **What it goes by.** The strings the test uses to reach the application: the labels, test ids and names
   in its locators, and the routes it calls. The application holds the same strings.
2. **Where it starts.** If the error names a locator, the file that holds the most of the locator strings.
   Otherwise the file that holds the most of the routes. Each falls back to the other. On a tie, the file that
   leads to the most other files, then the first by path.
3. **What it adds.** The files that one imports, then the files those import, three in all. A type-only import
   is not followed. A later file that would not fit whole is passed over.
4. **When nothing matches,** it sends nothing, and the prompt says that the source is not available.

Only JavaScript and TypeScript under `app/` can be chosen, and no test, declaration,
configuration or build output. It is an allow-list because this repository holds the answers to its own failures, in
`tests/e2e/README.md` and in `eval/`. The files are read through the same checkout as the traced ones: nothing
outside it, no link followed, redacted, fenced and capped. The comments in `app/` used to explain the defects.
They are in `tests/e2e/README.md` now, and a test holds `app/` to a word list.

**The agent is told that a chosen file was chosen.** The measured signals say `traced` or `chosen, not traced`,
outside the fence, where no file can write. Beside each path is the reason: `holds "Move up" from the test`,
or `imported by app/client/App.tsx`. Both prompts say that nothing shows the failure ran through a chosen file.

On the nine captured application failures of the development slice, the three files include the one with the
defect every time. The rule was written with those nine in view, so this says that it works here and not that it
works elsewhere. It adds about 7,700 input tokens to a request, or $0.03, for each of the two agents.

**Output:**

```ts
type RootCause = {
  hypothesis: string // <= 600 chars, plain prose
  implicatedFiles: string[]
  implicatedSymbols: string[]
  mechanism:
    'race' | 'null_handling' | 'state_leak' | 'logic_error' | 'api_contract' | 'timing' | 'other'
  confidence: number
  alternativeHypothesis?: string
}
```

`alternativeHypothesis` is required whenever confidence is below 0.7. A single confident-sounding
explanation is the most dangerous output this system can produce; forcing a stated alternative
makes uncertainty visible in the report rather than buried in a number.

**When it contradicts the verdict.** The agent does not decide again who owns the failure. The prompt tells it to say in the
hypothesis when what it finds contradicts the verdict, and `contradictsVerdict` looks for those words. The report then puts a ⚠️ beside the
quadrant in the table, and a line under the table says what it means. The verdict, the counts and the measured accuracy stay the
classifier's. The words are read, and there is no field for it, because a field would change every request: that takes a new prompt version and a
paid study. What the words can be trusted with is [counted](eval-methodology.md#what-the-steps-did-for-root-cause).

## 3. Fix-suggestion agent

**Runs for:** every root-cause output. It has no threshold of its own, so it runs exactly when the
root-cause agent does.

**Input:** the triage verdict, the hypothesis, the same evidence bundle and the same source, described in the
same words. It is never told more about where a file came from than the root-cause agent was.

**The steps of a failed end-to-end test and the page it ended on** come with the evidence. The agent writes locators, and they are where it can read
what a control is called. Its prompt forbids a name that is not in the evidence: then there is no patch, and the text says which name is missing. The
version before had neither, and 9 of its 30 patches looked for a button by a name it had guessed. None of 25 does now
([measured](eval-methodology.md#what-the-names-did), [ADR-0015](adr/0015-fix-suggestion-reads-names-from-the-page.md)).

**Output:**

```ts
type FixSuggestion = {
  summary: string // one sentence
  approach: string // prose, <= 800 chars
  patch?: string // unified-diff-style snippet, illustrative only
  risks: string[] // what this fix could break
  testGap?: string // what test would have caught this earlier
}
```

**Hard guardrail:** this agent has no filesystem-write capability and the orchestrator never
applies its output. `patch` is a fenced code block in markdown. The only file its output reaches is the
report, and a cassette when the run is recording. Lint keeps `fs` out of the module, and
`tests/unit/guardrails.test.ts` pins its export list, which holds nothing that could apply a patch.

`risks` is required and must be non-empty: a fix suggestion without stated risks reads as more
authoritative than it deserves to be. `testGap` is optional in the schema but prompted for, because
the most valuable output for a flaky-test system is often "the real problem is that nothing tests
this path".

## Orchestration

```
analysis.json
  → filter to failing, or flaky within this run
  → sort most ambiguous first (passed on retry, flakiness score, a long streak counting against)
    so budget goes to ambiguous cases first
  → the same failure of a test in several browser projects is one finding
  → concurrency-limited fan-out (default 4)
  → triage each finding
  → then, for each app_code verdict at or above the threshold: root cause → fix suggestion
  → assemble report.md
```

**One verdict for a failure in several projects.** A test that fails in three browsers with the same error is asked about once, on the
project with the longest history. The two are the same failure only when the ending, the attempts, the error, its line and the earlier
runs agree ([ADR-0017](adr/0017-one-verdict-for-a-failure-in-several-projects.md)).

**Every verdict comes before any hypothesis.** In a single pass a small budget would go on explaining
the first failures while the last ones went unclassified, and a verdict on every test is worth more than
an essay on half of them.

Failures of individual agent calls are isolated: one test's API error produces an
`unclassified` row, not a dead pipeline. A root cause or a fix that fails costs its finding that part and
nothing else. The verdict stands, and the finding says what is missing and why.

**Report structure** (`report.md`):

1. Header: run summary, counts per quadrant, how many failures were already failing before the
   run, whether the run was degraded (no credentials, budget hit, missing history, a diff that could
   not be read or was too long).
2. A table of every finding, one row each: test, with the number of its projects when it failed the same way in several, quadrant, confidence, one-line reason. A ⚠️ beside the quadrant says that the root cause
   contradicts the verdict.
3. A section for each finding the table could not hold: a reason or a test name that was cut to fit its
   row, what was cut or redacted from the evidence, the hypothesis, alternative, fix suggestion and
   risks, or why a finding that should have them does not. `app_code` sections are open.
4. The other sections are collapsed, in `<details>`. A finding in several projects always has a section, because its row does not name them. A failed end-to-end test has one even when its row says
   the rest: it holds the steps of the test, as Playwright recorded them, with the element each one acted on.
   Triage is not given the steps and root cause is, and the section says which of them saw
   them. In an open section they are folded.
5. A collapsed flaky-debt section, when there is any: each failure that predates the run, with the
   date it became unstable. When the report is too long for a comment, the steps go first, then this section,
   then findings from the end.
6. Footer: model, the prompt version of each agent that took part, token count, cost, the measured accuracy of whichever
   classifier produced the report, the agent's on a live run and the baseline's on every other, and a link to the methodology. **The
   report states the classifier's own measured accuracy inline**, so nobody reads it as ground
   truth.

**The interactive report** (`agents/report-html.ts`) is the same input as one HTML file that opens from disk. It says what the
Markdown one says and leaves nothing out, because nothing limits its length. The two axes are the overview and the filter at once. Beside them a reader can
search, sort, go through the findings one at a time and link to one. It is written as a document and works as one:
without its script every finding is there in full. How it is kept safe is in
[ADR-0018](adr/0018-the-interactive-report-is-a-reporter-of-its-own.md).

## Why there is no agent loop

Triage is a single decision over a fixed, bounded input. Every piece of evidence that exists is
available before the first token. There is nothing to explore, no external state to query, no
sub-goal to decompose. A ReAct-style loop would add latency, cost, and non-determinism in exchange
for the model re-reading text it already has.

This is a claim, not an axiom, and it has not been tested. A multi-step variant (#80) was planned and
not built: triage already gets 14 of the 15 hard-quadrant fixtures, so this dataset could not show that
a loop does better ([ADR-0006](adr/0006-single-shot-agents-no-loop.md)). It would take harder fixtures
first. Until then, the simple thing stays.

## Prompt-injection considerations

Hostile content can enter through test titles, assertion messages, source comments, and diff
hunks — all attacker-controllable in a fork PR. The honest framing is that none of this prevents
the model from being persuaded; what it does is make persuasion structurally cheap to survive.

`agents/sanitise.ts` prepares every untrusted field in a fixed order — **normalise, redact,
escape, cap** — and the order is the design:

1. **Normalise.** ANSI sequences are stripped as whole sequences rather than by their escape byte,
   which would leave `[31m` sitting in an assertion message looking like something the test
   printed. Bidirectional overrides and zero-width characters are removed outright: they are the
   Trojan Source family, and their only use here is to make a rendered line say something other
   than what it contains — first to whoever reviews the input, then to whoever reads the report
   that quotes it back.
2. **Redact.** A secret-pattern scrub, shared with the cassette writer so there is one list rather
   than two. Before the cap, never after: truncating first can slice a credential past its own
   pattern, leaving a partial key in the prompt and a redaction count of zero to say all was well.
   One cut does come earlier: `agents/diff.ts` shortens a diff to 20,000 characters before this step sees
   it. That cut is made at a line boundary and never inside a secret. If one lies across it, the diff ends
   on the line before. Recorded answers of a model are never in it (`agents/recordings.ts`).
3. **Escape.** The three markers the harness owns — the two fences and the truncation notice — are
   replaced wherever they occur in content, case-insensitively. No input can close its own block
   and continue as though it were the harness talking, and no input can fake a notice that
   evidence was withheld.
4. **Cap.** Per-field, configurable, and a hard bound on rendered length rather than an intention:
   the truncation notice is budgeted _inside_ the cap. Truncation keeps both ends, because a stack
   names its origin at the top and an assertion puts expected-versus-actual at the bottom.

**What one agent writes, the next one reads.** The root-cause agent gets the verdict's reasoning, and the
fix-suggestion agent gets the hypothesis. Both come after the fences, labelled as what they are. A
contributor did not write them, but the model that did has read what a contributor wrote and can repeat it.
So they go through the first three steps and are put on one line, and cannot close a block or open one. They
are not inside a fence of their own. That would change both prompts, and the recorded answers with them.

Then the guarantees that hold whatever the model does with the text:

5. **The model is told what was cut.** `[... truncated N characters ...]` appears in the prompt, so the
   model does not mistake partial evidence for complete evidence. The reader is told too: the finding's
   section in the report gives the same number for each field that was cut, and says how many values
   were redacted.
6. **The total is bounded by construction.** A test sums the caps against the budget, so no
   combination of adversarial inputs can produce an oversized prompt — the runtime check exists
   for the caller who overrides a cap later, not for the defaults.
7. **Output is schema-constrained.** A fully persuaded model still has to answer in the
   `Classification` shape; anything else is an error and an `unclassified` row, not a result. A test
   asserts exactly that, because it is what caps the blast radius.
8. The report escapes agent output before writing markdown, so injected HTML/markdown cannot
   forge report structure. Before that, both reports do the first two steps to every string of the run,
   whoever wrote it: a title or an answer that repeats a key is as public in a comment as an error is.
9. Nothing downstream _executes_ agent output. The worst achievable outcome is a wrong label and
   a misleading comment — bad, but not an escalation.
10. Fork PRs have no API key at all, which removes most of the surface by construction.

The test suite carries a corpus of injection attempts — forged terminators in three casings, a
nested block, a terminator flood, an override hidden behind ANSI, another hidden behind a
right-to-left mark, a fake conversation turn, a fake tool result. Each one is asserted against a
property rather than a snapshot: the model sees exactly one opening and one closing marker per
field, whatever the content tried to add.
