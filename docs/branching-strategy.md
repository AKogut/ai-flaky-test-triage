# Branching, commits & release strategy

## Model: trunk-based with short-lived branches

`main` is always releasable. Everything else is a short-lived branch that exists for hours or
days, never weeks. There is no `develop`, no long-running release branch, no `staging`. For a
single-maintainer project with a CI pipeline that takes minutes, GitFlow's ceremony buys nothing.

```mermaid
gitGraph
    commit id: "main"
    branch feat/triage-agent
    commit id: "feat: schema"
    commit id: "test: schema"
    checkout main
    merge feat/triage-agent tag: "squash"
    branch fix/history-race
    commit id: "fix: atomic write"
    checkout main
    merge fix/history-race tag: "squash"
    commit id: "chore(release): v0.3.0" tag: "v0.3.0"
```

## Branch naming

```
<type>/<issue-number>-<short-kebab-summary>
```

Examples:

```
feat/42-triage-agent-schema
fix/57-history-atomic-write
docs/12-eval-methodology
chore/03-eslint-flat-config
exp/61-multistep-agent-ablation
```

Nothing checks the name. About half of the merged branches follow it, and those that do not are mostly CI,
build and dataset work under a prefix the table does not list.

| Prefix      | Use for                                        |
| ----------- | ---------------------------------------------- |
| `feat/`     | New capability                                 |
| `fix/`      | Bug fix                                        |
| `docs/`     | Documentation only                             |
| `test/`     | Tests only                                     |
| `chore/`    | Tooling, deps, CI config                       |
| `refactor/` | Behaviour-preserving change                    |
| `perf/`     | Performance                                    |
| `exp/`      | Experiments and ablations that may never merge |

Including the issue number makes the branch self-linking in the GitHub UI and makes stale
branches traceable to closed work.

### Protected and special branches

| Branch     | Rule                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main`     | Protected. No direct pushes, no force-push, no deletion. PR + green CI required, with one exception: the ruleset lets a repository admin bypass it on a pull request. |
| `gh-pages` | Not used. `pages.yml` deploys the project site from a build artifact.                                                                                                 |

There is no machine-written branch. Run history lives in the Actions cache, and ADR-0004 rejected
an orphan history branch because it would need a write-scoped token in CI.

## Commit convention

[Conventional Commits](https://www.conventionalcommits.org/), enforced by `commitlint` via a
Husky `commit-msg` hook.

```
<type>(<scope>)<!>: <subject>

[body]

[footer]
```

**Types:** `feat`, `fix`, `docs`, `test`, `chore`, `refactor`, `perf`, `build`, `ci`, `revert`.

**Scopes:** `app`, `client`, `server`, `tests`, `e2e`, `flakemetry`, `agents`, `triage`,
`root-cause`, `fix-suggestion`, `eval`, `dataset`, `prompts`, `ci`, `docs`, `otel`, `deps`,
`deps-dev`, `release`.

The list is enforced by `commitlint.config.js`, and the `PR title convention` job in
`.github/workflows/ci.yml` runs the same config against the pull-request title rather than keeping a
copy of it. This page and that file have to agree: a commit that passes the local hook and then
fails the CI check is worse than either gate on its own. `deps` and `deps-dev` exist because
Dependabot is configured to emit them.

```
feat(triage): classify on owner and determinism axes

Replaces the flat four-value enum with two orthogonal axes. The flat list
made race conditions unlabellable — a product race is both a real bug and
intermittent, so ground truth was not reproducible between labellers.

Closes #42
```

**Subjects stop at 72 characters**, headers at 100. The one exception is the title Dependabot
writes for a version bump. Its length is a package name, two versions and a group name, so it is
let off both limits and held to every other rule. #271 failed the check with this title:

```
chore(deps-dev): bump lint-staged from 17.6.0 to 17.6.1 in the dev-tooling group across 1 directory
```

**Breaking changes** use `!` after the scope and a `BREAKING CHANGE:` footer. Schema changes to
`analysis.json` or the fixture format are breaking; both are consumed by committed data.

**Prompt changes are never `chore`.** A prompt edit changes behaviour and must be `feat` or `fix`
with an eval delta in the PR body. Prompts are code.

## Pull requests

**Requirements before merge**

1. Green on the five required checks listed under [Who can merge](#who-can-merge) — the
   evaluation gate among them, on every PR.
2. PR description follows the template, links its issue, and states how the change was verified.
3. Prompt/agent changes include the before/after eval table in the description.
4. No unresolved review threads.

GitHub enforces 1 and 4. 2 and 3 are conventions, and they have slipped: about half of the merged pull requests
use the template's three main sections, and four of the six that changed prompt text have no eval table,
because they were merged before there was a scored run to compare with.

**Size.** Target under ~400 changed lines. Larger PRs get split unless the change is genuinely
atomic (a schema migration, a generated lockfile). It is a target and not a limit: about a third of the merged
pull requests are over it, recorded answers and generated files aside.

**Merge strategy: squash only.** Merge commits and rebase-merge are disabled. One branch → one
commit on `main`. The branch's messy history stays in the PR where it is useful and
out of `main` where it is not. The squash subject must itself be a valid Conventional Commit,
because release notes are generated from `main`'s history.

**Draft PRs** are for work that gains from CI before it is finished — the eval delta becomes visible while
the work is still cheap to change. Few have needed one.

### Who can merge

Write access, and nothing else. GitHub enforces it; there is no repository convention here that
could quietly drift. What GitHub does not enforce is the admin's own restraint: the bypass above would let the
maintainer merge on red.

|                                    |                                                                                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Accounts with write access         | one person, [@AKogut](https://github.com/AKogut), and one GitHub App, `kogut-agent`, which has merged 14 dependency updates |
| Direct pushes to `main`            | rejected; a pull request is required                                                                                        |
| Required status checks             | `Repository hygiene`, `PR title convention`, `Static analysis`, `Unit & contract tests`, `Evaluation gate`                  |
| Branch must be current with `main` | no — required checks are not strict, so a branch behind `main` merges once its own checks pass                              |
| Merge strategy                     | squash only                                                                                                                 |

Approval from anyone without write access does not make a pull request mergeable. This is worth
stating explicitly because the reverse — a repository where the rule is a norm rather than a
setting — looks identical from the outside.

`E2E tests`, `Flakiness analysis` and `Agent triage` run on every pull request and are
deliberately **not** required. The E2E suite carries specs that fail on purpose. Its job passes when only
those fail, and goes red when any other spec fails, a spec never ran, or the report is missing. The two analysis
jobs are `continue-on-error`, because a
triage tool that can block a merge is one people learn to switch off. `Evaluation gate` joined the
required set in #27, the change that made it run at all — a required check that never reports
leaves every pull request waiting for a status that will not arrive.

`Clean clone` ([`clean-clone.yml`](../.github/workflows/clean-clone.yml)) is not required for the
same reason. It runs the README's Definition of Done on a fresh Linux and macOS runner, weekly and on
pull requests that change a manifest, the lockfile, `.nvmrc`, `.npmrc` or `scripts/demo.ts`, so on
most pull requests it never reports.

### Outside pull requests

The repository is public and forking cannot be disabled for public repositories, so anyone can
open a pull request. That is fine, and [ADR-0007](adr/0007-no-github-app-no-pull-request-target.md)
treats it as a supported path rather than an accident.

Two things happen to such a pull request, and they answer different questions:

**Whether CI runs at all.** Workflows on a fork pull request require explicit maintainer approval,
every time — the Actions approval policy is `all_external_contributors`, not GitHub's default of
`first_time_contributors`. Under the default, a second pull request from the same account runs
without approval, including one that edits the workflow files themselves. Approving a run is a
deliberate act of reading the diff first.

**What it can reach once running.** Nothing secret. Fork pull requests receive no secrets and a
read-only `GITHUB_TOKEN`, so the model cannot run and the comment cannot be posted: the pipeline
still produces a baseline report that says why, and uploads it as the `triage-report` artifact. Not
yet tried with a real fork. `pull_request_target`, the usual workaround, is not used anywhere in
this repository — the reasoning is in ADR-0007.

## Review

Single maintainer, so `CODEOWNERS` self-assignment is a routing mechanism rather than a gate.
The self-review checklist in the PR template is the real control.

Reviews focus, in order, on: does the eval move; is the guardrail still enforced; is the change
covered by a test; is it the smallest change that works.

## Versioning & releases

[Semantic Versioning](https://semver.org/) on tags: `v0.3.0`, `v1.0.0`.

The public surface is the CLI script contract and the `analysis.json` / fixture schemas. Since 1.0.0 a breaking
change to either raises the major version. `v1.0.0` shipped when the Definition of Done in the README was met end
to end. A change of the classifier's accuracy is not part of the version: the release notes state it.

Releases are cut from `main` by tagging. `CHANGELOG.md` is generated from Conventional Commits by
`npm run changelog`: one section per release tag, newest first, each holding the commits since the
release before it, under an `Unreleased` section for what has landed since the newest. A tag
counts when it is a semver version — `v0.3.0`, `v1.0.0-rc.1` — and the checked-out commit contains
it; any other tag is ignored. A release is dated by the commit its tag points at, not by when the
tag was made. Its section appears once the tag exists, so regenerate after tagging.

**When it is regenerated: at every milestone close, and at every release.** Deliberately not on
every merge — that would make every open pull request conflict on `CHANGELOG.md`, and the cure
would be worse than a file a few commits behind. Deliberately not never, either: "not per merge"
without a stated alternative decays into "not at all", which is exactly what happened between M0
and M2 (#117).

`npm run changelog:check` fails when the committed file is behind `main`. It is run by hand at
those two moments rather than in per-PR CI, for the same conflict reason. GitHub Releases carry the changelog section plus the current
`eval/report.md` headline numbers — **the accuracy of the classifier is part of the release
notes.** `npm run --silent changelog -- --section v0.3.0` prints that one section and nothing else;
`--silent` keeps npm's own banner out of it.

## Issue workflow

```
Backlog → Ready → In progress → In review → Done
```

- A PR closes one issue via `Closes #N`, not several. That is the aim and not a check: dependency updates have
  no issue, and about half of the other merged pull requests close none either.
- Issues carry one `type:` label, one `area:` label, one `priority:` label, and a milestone.
- The state lives on the project board. The `status:` labels repeat it on open issues, and a closed
  issue has none.
- `blocked` issues state what they are blocked on in the body.
- Experiments (`type: experiment`) may close as "not adopted" with the finding recorded in the
  issue and, if it changed a decision, an ADR.

## Architecture decision records

Non-obvious or reversible-at-cost decisions are recorded in `docs/adr/` using the
[MADR](https://adr.github.io/madr/) format. An ADR is required when a change alters the agent
architecture, the classification schema, the labelling rules, the persistence approach, or a guardrail. The decision in an
accepted ADR is never edited — it is superseded by a new ADR that links back. A correction of fact is added
in place and marked as one.
