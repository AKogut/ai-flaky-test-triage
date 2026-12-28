# ADR-0018: The interactive report is a reporter of its own

- **Status:** Accepted
- **Date:** 2026-12-28
- **Deciders:** @AKogut
- **Related:** #490, #491, [ADR-0001](0001-single-repo-no-persistent-services.md), [ADR-0007](0007-no-github-app-no-pull-request-target.md), [ADR-0016](0016-other-repositories-use-it-as-an-action.md)

## Context

The report is one Markdown comment. It is where people already look, and it can do what GitHub's page can: a table, folded sections, and 65,536
characters. It cannot be filtered or sorted, and nobody can link to one finding. With 20 failures that is what a reader wants first: which of
these are mine?

A page that can do it holds the same text as the comment: titles, errors, branch names and answers of a model, which whoever opens a pull request can
write or steer. GitHub's renderer stands between that text and the reader of the comment. Nothing stands before a page of our own, which the reader opens
on their machine.

And the comment, the artifact and the inputs are what other repositories rely on (ADR-0016), so nothing of them may change.

## Decision

`agents/report-html.ts` is a second renderer of the same `ReportInput`: one HTML file, with its style and its script inside. The Markdown report stays as it
is, byte for byte, and stays the one that is posted. The two take the accuracy statement, the notices and the captions from the same functions.

`agents:analyze` writes it when it is asked to, with `--html <path>`. The action asks always, and the file goes into the `triage-report` artifact that
exists. With the input `html-report: true` it is also uploaded as a file of its own and not in a zip, so that a browser can open it from the page of the run.

Since #500 the comment links to that file. `scripts/comment.mjs` adds the line after the upload, because the address does not exist before, so the
renderer still writes the same Markdown. Without the input the comment is what it was.

Three rules keep other people's text from being more than text:

- **The template escapes, not the caller.** `markup` escapes every value and passes on only what it made itself.
- **The page is HTML, not data and a program.** Every finding is in the document, readable without the script. There is no block of JSON for a script to
  read, and so no second place to escape for.
- **The page refuses the rest.** Its Content-Security-Policy allows one style and one script by their hashes, loads nothing from anywhere, and forbids `innerHTML`.

## Options considered

### Option A — A static file, rendered by the pipeline (chosen)

- **Pros:** nothing to host and nothing to build. It opens from disk in ten years. It is tested like any function from an input to a string.
- **Cons:** it has to be downloaded or opened from the run, where the comment is simply there.

### Option B — Data as JSON, and an application that shows it

- **Pros:** the usual way, with a framework for the interaction.
- **Cons:** a bundle that nobody reviews, in an action that is given a key, or a build step in every run. Nothing to read without the script. Text of a stranger inside a
  `<script>` block.

### Option C — A site: GitHub Pages, or a service

- **Pros:** one address for a report, and reports side by side.
- **Cons:** a service is what ADR-0001 decided against. Pages is public for a public repository and is usually taken already, and the errors of a private one
  would be a setting away from being public.

### Option D — More in the comment

- **Pros:** nobody has to open anything.
- **Cons:** GitHub removes scripts, styles and forms. The comment already leaves things out to fit.

### Where the action puts it

An artifact that is not a zip takes the name of its file, and a name can exist once in a run. In a repository that has one of the same name the upload would fail,
so it is asked for. The file in `triage-report` collides with nothing, so it is always there.

## Consequences

### Positive

- A reader can ask for the failures of the product and send a link to one.
- It has no limit on its length, so nothing is left out of it.
- The accuracy of the classifier is at the top, beside the counts, and not in a footer.

### Negative / accepted costs

- Two renderers. Whatever a finding gains has to be put in both, and a test only notices what it was told to look for.
- `trusted-types` is enforced by newer browsers only. In the others a test that reads the script is what forbids `innerHTML`.
- A link to a finding is a link into a file. It leads there for whoever has the file. Opened from the run, the page has an address that is signed and good for
  minutes, so the page copies only the anchor there, to put after the link of the artifact.

### What would make us revisit this

Readers who open this one and skip the comment. Then the comment can become shorter, and point here.
