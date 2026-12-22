# Security policy

## Scope

This repository contains a CI-only analysis pipeline and a deliberately minimal demo application.
It hosts no service, stores no user data, and exposes no network endpoint outside a local dev
server. The security surface is correspondingly narrow, but not empty.

## Reporting

Please report suspected vulnerabilities privately via
[GitHub Security Advisories](https://github.com/AKogut/ai-flaky-test-triage/security/advisories/new)
rather than a public issue. Expect an initial response within 7 days.

## What is in scope

- Anything allowing a pull request to obtain repository secrets or a write-scoped token.
- Prompt injection that escalates beyond a wrong label — i.e. causes the pipeline to _do_
  something, rather than _say_ something wrong.
- Paths by which an agent could write to the filesystem, push to git, or approve/merge a PR.
- Leakage of secrets into prompts, logs, spans, or the posted PR comment.
- Dependency vulnerabilities reachable from the pipeline's execution path.

## What is out of scope

- **The classifier being wrong.** Measured, published in `eval/report.md`, expected.
- **Prompt injection that only produces a misleading comment.** Documented as the accepted impact
  ceiling in [`docs/limitations-and-guardrails.md`](docs/limitations-and-guardrails.md). Nothing
  downstream executes agent output.
- **The TaskFlow demo app.** It exists to fail tests. It has no auth, no authorisation, and is not
  intended to be deployed. Findings against it are not vulnerabilities in this project.
- Vulnerabilities requiring push access to the repository.

## Design decisions that are security decisions

- **`pull_request_target` is not used.** It would run untrusted code with secrets and a
  write-scoped token. See [ADR-0007](docs/adr/0007-no-github-app-no-pull-request-target.md).
- **Fork PRs degrade rather than escalate.** No secrets means baseline-heuristic output, stated in
  the report. A fork's `GITHUB_TOKEN` is read-only, so the report is uploaded as a workflow
  artifact rather than posted as a comment.
- **Least-privilege token.** The triage job's is `pull-requests: write`, `contents: read`. No
  `actions: write`, no `packages`, no org scope. The one job with `contents: write` is the wiki
  publish, which runs on `main` only. CodeQL and Scorecard hold `security-events: write` for their
  own results, and Scorecard `id-token: write` to publish them. The Pages deploy job holds
  `pages: write` and `id-token: write` to publish the project site, on `main` only.
- **Agents have no tools.** Structured output only. The write capabilities they are promised not
  to have are capabilities they were never given.
- **Untrusted text is data, not instruction.** Test titles, error messages, source, and diff hunks
  are delimited, length-capped, and introduced as data; output is schema-constrained and escaped
  before rendering.
- **Spans carry no text.** `otel-spans.json` holds identifiers, counts, enums and numbers only —
  no test title, error message, diff, prompt or model output. The three strings it takes from
  outside the code — run id, commit and branch — must look like identifiers and also pass the
  secret scrub, or they are recorded as `[withheld]`. A failure is recorded by class in
  `error.type`, never by message: `recordException` is not used, because it would copy the
  message, and a schema violation's message names the test.

## Data egress

One genuine egress path: source snippets and diff hunks from the checkout are sent to the
Anthropic API during the agent stage. A best-effort secret-pattern scrub runs over that content
first, but it is not a guarantee. This repository's CI sends nothing unless a maintainer asks: the
`Agent triage` step gets the API key only on a pull request labelled `triage: live`, or in a manual
run with the `live_triage` input. What has been sent from a maintainer's machine is the golden
dataset, the demo, three failures of #255 and seven of #344. CI has sent seven failures of #350 and six of
#353. All of them are public. Anyone enabling the agent job on a private fork should understand this before adding an
API key.

In another repository the [action](docs/use-it.md) sends nothing to the API unless its `anthropic-api-key` input is set. It does
not read the key or the token that the SDK would find in the job's environment. It refuses `pull_request_target`, installs from
the lockfile without running any package's install script, and pins the actions it uses to a commit. `ANTHROPIC_BASE_URL` still
holds if the job sets it, for whoever sends their requests through a gateway.
