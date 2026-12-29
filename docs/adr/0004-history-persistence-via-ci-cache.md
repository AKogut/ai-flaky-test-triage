# ADR-0004: History persistence via CI cache, `main`-only writes

- **Status:** Accepted
- **Date:** 2026-07-28
- **Deciders:** @AKogut
- **Related:** [ADR-0001](0001-single-repo-no-persistent-services.md)

## Context

The `determinism` axis needs to know how a test behaved over previous runs. ADR-0001 rules out a
database. So history has to be a file that survives between ephemeral CI jobs.

The specification proposed GitHub Actions artifacts: download the previous run's history, update,
re-upload. Artifacts are the wrong primitive for this. They are addressed by run, not by key, so
"fetch the latest history" means listing runs through the API and picking one — and they expire on
a retention policy designed for build outputs.

There is also a correctness hazard independent of the storage choice: two jobs finishing at once
both read the same history and both write. One update is silently lost, and the lost update
degrades exactly the signal the system depends on.

## Decision

History lives in `.flakemetry/history.json`, persisted with `actions/cache`:

- Cache key: `history-${{ github.head_ref || github.ref_name }}-${{ github.run_id }}`
- Restore keys, in order: `history-${{ github.head_ref || github.ref_name }}-`, then `history-main-`

**`head_ref || ref_name`, not `ref_name` alone.** This ADR originally said `github.ref_name`, which
is the branch on a `push` event and the _merge ref_ — `183/merge` — on a `pull_request`. The
branch-scoped key was therefore a different string on every pull request and could match nothing.
It is harmless while this ADR's main-only rule holds, because no branch cache exists to match and
the lookup falls through to `history-main-` as intended; it becomes a silent trap the moment that
policy is revisited, which the last section of this document contemplates. Corrected in #60, found
by reading the job log the first time the job ever ran — which is the manual verification this ADR
asked for, doing the job it was asked to do.

**Only jobs running on `main` write the cache.** Pull-request jobs restore history read-only.
Writes are atomic (temp file + rename) and merge-based rather than overwrite, so a partial or
concurrent write cannot truncate the file.

## Options considered

### Option A — Actions artifacts (spec proposal)

- **Pros:** explicit, inspectable, downloadable from the UI.
- **Cons:** addressed by run rather than key; requires API listing to find the latest; retention is
  build-output-shaped; no restore-key fallback.

### Option B — `actions/cache` with restore-key fallback (chosen)

- **Pros:** keyed lookup with hierarchical fallback is exactly the semantics needed; branch
  history falls back to `main` automatically; zero external infrastructure.
- **Cons:** eviction after 7 days idle; 10 GB repository cap; caches are not readable across
  unrelated branches in all configurations; not durable storage.

### Option C — Commit history to an orphan `flakemetry-history` branch

- **Pros:** genuinely durable; auditable; diffable over time.
- **Cons:** requires write-scoped `contents` permission in CI, which weakens the guardrail posture;
  push contention needs retry-on-conflict; pollutes the commit graph with machine noise.

### Option D — Commit history to `main`

- Rejected. Every CI run mutating `main` makes the history unusable and the diff illegible.

## Consequences

### Positive

- No infrastructure, consistent with ADR-0001.
- Restore-key fallback gives new branches useful history from `main` immediately.
- `main`-only writes eliminate the lost-update race entirely rather than mitigating it.

### Negative / accepted costs

- History is not durable. Cache eviction resets it, and the pipeline must degrade gracefully —
  every test looks `isNew` and `determinism` falls back to within-run retry evidence.
- A PR that introduces a newly flaky test does not contribute to history until it merges. This is
  correct behaviour, but it means the first post-merge run carries the signal, not the PR itself.
- Cache scoping rules on GitHub are subtle enough to need a documented manual test at M6.

### What would make us revisit this

Repeated eviction making `determinism` unreliable in practice, or a need to reason over history
older than the cache retains — for example, a long-term flakiness dashboard. Option C becomes
attractive at that point, and the guardrail trade-off would need explicit re-argument.

**Updated after acceptance.** Three facts, checked in #84. The decision holds.

- "Eliminate the lost-update race entirely" is true of two jobs that write. A run on `main` that a newer push
  cancelled wrote nothing, and its results were lost: 24 of 134 runs between 2026-08-18 and 2026-12-16 were
  cancelled, and 21 of those never recorded a result. Since #375 a run in progress finishes.
  It is true of this repository, where one run on `main` waits for the other. In a repository that uses the
  action, two pushes in a row triage side by side, and the history of the one that ends last does not have the
  other. That costs one run of up to 50.
- `keep-history.yml` now reads the cache twice a week, so that a quiet week does not evict it (#359).
- Option C's cost was a write-scoped `contents` token. `wiki.yml` has one now, on `main` only. The CI workflow
  still has none.
