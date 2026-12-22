# ADR-0016: Other repositories use it as an action

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** @AKogut
- **Related:** #454, #453, [ADR-0001](0001-single-repo-no-persistent-services.md), [ADR-0004](0004-history-persistence-via-ci-cache.md), [ADR-0007](0007-no-github-app-no-pull-request-target.md), [ADR-0010](0010-the-model-runs-in-ci-only-when-asked.md)

## Context

[ADR-0001](0001-single-repo-no-persistent-services.md) chose scripts over a service, and wrote down as a cost that other repositories "would be a rewrite, not
an extension". It expected a second repository to need the service.

That was tried on a small project with the usual settings. It did not need a rewrite. The reporters, the history, the diff and the agents take what they are
given. Three things were in the way: the tool looked for its own prompts in the directory of the code under test, the reports were read as this repository
writes them (#453), and the wiring was in one workflow file.

## Decision

`action.yml` is a composite action, and any repository can use a release of it. It installs the pipeline from the lockfile, runs the same two commands as CI
here, and keeps the state where ADR-0004 put it, in that repository's own cache. ADR-0001 stands: there is no service, queue or database.

Three rules of this repository hold in every other one, because the action holds them and not the workflow: only the default branch writes the history, only an
explicit input leads to a paid run, and `pull_request_target` is refused.

**It does not claim to be as accurate there.** The report says that the figure was measured on this repository's dataset and nowhere else.

## Options considered

### Option A — A composite action in this repository (chosen)

- **Pros:** one file over the commands that exist. A release is a version of the tool, its prompts and its measured accuracy together.
- **Cons:** it installs some 35 packages on every run, three or four seconds, and Node 26 into the job.

### Option B — A bundled JavaScript action

- **Pros:** nothing to install.
- **Cons:** a generated file in the repository that no reviewer reads, in an action that is given source and a key. It would run on the Node that GitHub ships.

### Option C — A package on npm

- **Pros:** works outside GitHub.
- **Cons:** the history and the comment are most of the work, and every user would wire them again. It is one more thing to publish and to protect.

### Option D — Leave it as it is, a project to read

- **Pros:** nothing to support.
- **Cons:** the README calls it a step at the end of a CI run, and it could be one in a single repository.

## Consequences

### Positive

- The pipeline meets reports that it did not write. The first such projects showed a dozen faults in how they were read (#453).
- `.github/workflows/action.yml` uses the action on a project that is not this one, on every pull request.

### Negative / accepted costs

- What a workflow of somebody else relies on cannot change without a word: the inputs, the outputs, the names of the artifact and of the cache key, the marker of the comment.
- The accuracy elsewhere is unknown, and nothing reports back.
- The history of this repository stays under its own cache key. `ci.yml` runs the two commands as separate jobs, and only the script that comments is shared.

### What would make us revisit this

- A repository that measured it on failures of its own. Its numbers belong beside ours.
- A run too large for one job, or a history that has to outlive the cache. That is when ADR-0001's service starts to pay.
