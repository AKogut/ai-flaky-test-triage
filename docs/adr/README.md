# Architecture Decision Records

Decisions that were not obvious, that cost something to reverse, or that a reader would otherwise
have to reconstruct from the code. Format: [MADR](https://adr.github.io/madr/).

The decision in an accepted ADR does not change. A changed decision means a new ADR that supersedes the
old one and links back to it. A correction of fact is added in place and marked as one.

| #                                                               | Title                                                    | Status                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [0001](0001-single-repo-no-persistent-services.md)              | Single repository, no persistent services                | Accepted                                                                     |
| [0002](0002-two-axis-classification-taxonomy.md)                | Two-axis classification taxonomy                         | Accepted                                                                     |
| [0003](0003-dataset-first-milestone-ordering.md)                | Dataset-first milestone ordering                         | Superseded by [0011](0011-a-milestone-that-measures-ends-with-the-number.md) |
| [0004](0004-history-persistence-via-ci-cache.md)                | History persistence via CI cache, main-only writes       | Accepted                                                                     |
| [0005](0005-replay-cassettes-for-credential-free-demo.md)       | Replay cassettes for a credential-free demo              | Accepted                                                                     |
| [0006](0006-single-shot-agents-no-loop.md)                      | Single-shot agents, no agentic loop                      | Accepted                                                                     |
| [0007](0007-no-github-app-no-pull-request-target.md)            | No GitHub App, no `pull_request_target`                  | Accepted                                                                     |
| [0008](0008-run-level-context-is-the-worker-sequence.md)        | Run-level context is the worker sequence                 | Accepted                                                                     |
| [0009](0009-the-rubric-names-a-stale-test.md)                   | The rubric names a stale test                            | Accepted                                                                     |
| [0010](0010-the-model-runs-in-ci-only-when-asked.md)            | The model runs in CI only when a maintainer asks         | Accepted                                                                     |
| [0011](0011-a-milestone-that-measures-ends-with-the-number.md)  | A milestone that measures is finished by the number      | Accepted                                                                     |
| [0012](0012-triage-runs-on-the-smaller-model.md)                | Triage runs on the smaller model                         | Accepted                                                                     |
| [0013](0013-triage-is-not-shown-the-page.md)                    | Triage is not shown the page at the failure              | Accepted                                                                     |
| [0014](0014-root-cause-is-given-the-steps.md)                   | Root cause is given the steps of the test                | Accepted                                                                     |
| [0015](0015-fix-suggestion-reads-names-from-the-page.md)        | Fix suggestion reads the names of controls from the page | Accepted                                                                     |
| [0016](0016-other-repositories-use-it-as-an-action.md)          | Other repositories use it as an action                   | Accepted                                                                     |
| [0017](0017-one-verdict-for-a-failure-in-several-projects.md)   | One verdict for a failure in several projects            | Accepted                                                                     |
| [0018](0018-the-interactive-report-is-a-reporter-of-its-own.md) | The interactive report is a reporter of its own          | Accepted                                                                     |

## When an ADR is required

- Changing the agent architecture (call count, loop structure, tool surface)
- Changing the classification schema or the labelling rules
- Changing how state persists between runs
- Removing, weakening, or adding a guardrail
- An experiment (`type: experiment` issues) whose result changes a decision. One that confirms a decision is
  recorded where the result is published

## Template

Copy [`0000-template.md`](0000-template.md).
