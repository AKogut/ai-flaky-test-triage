# Replay cassettes

Recorded model responses, committed so the pipeline runs with no API key and no network — the
claim [ADR-0005](../../../docs/adr/0005-replay-cassettes-for-credential-free-demo.md) exists to
make true, and what makes the integration tests free and deterministic.

They answer the golden dataset, five samples per fixture, for the triage agent, the same again from the larger
model it is compared with in the [model tier](../../../docs/eval-methodology.md#the-model-tier) study, its development slice again
for every variant of the [ablation study](../../../docs/eval-methodology.md#ablation-study), and the bundled
demo run for all three agents, each under its prompt in use. Nothing else: a real failure is a question nobody recorded, which is why
`npm run agents:analyze` with no key runs the baseline rather than replaying. The machinery that
reads and writes these files is `agents/cassettes.ts`.

## Recording

```bash
npm run cassettes:record
```

One command, two passes — the golden dataset and the bundled demo run. They ask for different
things, and re-recording only one leaves the other replaying answers to questions nobody asks any
more. Commit whatever it writes.

Recording needs credentials and costs money, which is why it refuses to start without them rather than
producing a confident-looking run that recorded nothing.

Price it first, and record the dataset as one Message Batch at half the price, under a ceiling:

```bash
npm run eval -- --classifier=agent --estimate               # counts every request; sends none
npm run cassettes:record -- --batch --max-usd=<worst case>
```

A batch records the same files a synchronous run would, so nothing that reads them can tell the
difference. If the batch outlives its wait, its id is saved in `.sentra/`, and running the same
command again collects it instead of paying for it twice. `--max-usd` caps the dataset pass. The
demo pass is a handful of synchronous requests and has no cap.

When only the demo is missing answers, record only those:

```bash
npm run cassettes:record -- --demo --max-usd=1
```

This is the one to use after a change to the root-cause or fix-suggestion prompt, or to what those two
agents are shown. It keeps every answer already on disk, the demo's verdicts included, and asks only for
the rest. Recording everything would pay for the dataset again and replace the answers its published
numbers rest on.

The demo is recorded with the confidence threshold at zero, so every `app_code` verdict in it has a root
cause and a fix on disk. The threshold in use moves when the dataset is scored again, and replay then
still has every answer.

The ablation is recorded by its own command, which buys only what is not on disk, whether that is the
whole study or the answers for one new fixture:

```bash
npm run eval:ablation -- --estimate                                        # free, and shows the split
SENTRA_RECORD=1 npm run eval:ablation -- --batch --max-usd=<worst case>
```

So is each other model of the [model tier study](../../../docs/eval-methodology.md#the-model-tier), one
model at a time:

```bash
npm run eval:model-tier -- --estimate                                      # free, the smaller models
SENTRA_RECORD=1 npm run eval:model-tier -- --model=<id> --batch --max-usd=<worst case>
```

The larger model, `claude-opus-5-5`, is one of the ids: a new fixture needs its answer too. With `--slice=holdout` the
same command buys the held-out answers of either of the two models compared there. It scores them too,
and that is logged: [read the rule first](../../../docs/eval-methodology.md#confirming-the-choice-on-held-out-fixtures).

## Checking

```bash
npm run cassettes:check
```

Offline, free, and run in CI on every push. It assembles the requests the dataset and the demo *would*
send and compares their keys against these files. The demo's are found by running it on the recordings,
because a root-cause request quotes the verdict before it, and a fix request quotes the hypothesis. It
reports three things separately:

- **missing** — a request with nothing recorded for it. Replay fails here.
- **stale** — recorded under a prompt version or model no longer in use. Expected after a bump.
- **orphaned** — recorded under the *current* version and model, and still unrequested. The
  alarming one: same version, same model, different content means the prompt or the assembled
  context moved without the version being bumped, so any published number attributed to that
  version describes text that no longer exists.

The ablation's requests are expected as soon as one of them is recorded. Before that the check passes
and says the study is not recorded. The model tier study follows the same rule, model by model:
`claude-opus-5-5` is recorded and `claude-sonnet-5-5` is not. The answers of `claude-haiku-5-5` are the dataset's own,
because triage runs on it. Each failure ends with the command that records what is missing and
nothing else. When nothing is missing, what is left is to delete the files nobody asks for.

## Reading a diff

Each file is one request and one response. `system` and `prompt` are stored as arrays of lines
rather than as strings, so a reworded prompt reviews line by line instead of as a single altered
line thousands of characters long.

`schemaDigest` stands in for the response schema. The schema is derived from a Zod type, runs to
hundreds of lines, and would bury the prompt in every review — but it still belongs in the
cassette's identity, because a reshaped output is a different question even when the prose is
identical. Hashing it keeps it in the key without putting it on the page.

## Rules

**A replay miss is an error, never a live call.** A silent fallthrough turns a free deterministic
run into a surprise bill and an intermittent test, and takes months to notice. The error names the
missing key and the command above.

**Do not hand-edit a cassette.** The point of a recording is that it is what the model actually
said. An edited one is a fixture pretending to be evidence, and every number derived from it
inherits the pretence. Re-record instead.

**Secrets are scrubbed on write** — Anthropic keys, bearer tokens, GitHub and AWS and Slack
credentials. That scrub is the last point at which a leaked credential can be caught before it is
in public git history forever, so it is deliberately broad.
