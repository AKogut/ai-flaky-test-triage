import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Determinism, Owner } from '@sentra/contracts'
import { flakyDebt } from './debt.js'
import { idOf, projectsOf, testsOf, titleOf } from './findings.js'
import { formatSpend } from './ledger.js'
import { Markup, markup, shown, type Value } from './markup.js'
import type { TriagedTest } from './pipeline.js'
import {
  accuracyStatement,
  DEBT_CAVEAT,
  DEBT_NOTE,
  errorOf,
  failedIn,
  gapReasons,
  isContradicted,
  METHODOLOGY_URL,
  noticesOf,
  stepsCaption,
  stepsOf,
  whyUnexplained,
  type ReportInput,
} from './report.js'
import { sanitiseField } from './sanitise.js'

/**
 * The same report as `agents/report.ts`, as one HTML file to work through.
 *
 * The Markdown one is read in a comment, from top to bottom. This one is opened: filtered to
 * what the product has to answer for, sorted, and read one finding at a time. It has the same
 * input and takes its sentences about accuracy and degradation from the same functions, so
 * the two cannot say different things about one run (ADR-0018).
 *
 * **It is whole without its script.** Everything is in the page as HTML, the list of findings
 * is a list of links, and `html/report.js` only adds the controls. There is no data block for
 * a script to read, and so no second way out for a string somebody else wrote.
 *
 * **It asks no other host for anything**, and its policy allows its own style and its own
 * script by their hashes and nothing else. `markup` escapes every value: see there.
 */

const asset = (name: string): string =>
  readFileSync(new URL(`./html/${name}`, import.meta.url), 'utf8')

const hashOf = (text: string): string =>
  `'sha256-${createHash('sha256').update(text).digest('base64')}'`

/** `trusted-types` turns an `innerHTML` that somebody adds later into an error. */
const policy = (style: string, script: string): string =>
  [
    "default-src 'none'",
    `style-src ${hashOf(style)}`,
    `script-src ${hashOf(script)}`,
    "base-uri 'none'",
    "form-action 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ].join('; ')

const OWNERS: readonly { owner: Owner; name: string; means: string }[] = [
  { owner: 'app_code', name: 'Product', means: 'the fix goes into the application' },
  { owner: 'test_code', name: 'Test', means: 'the fix goes into the test' },
  { owner: 'environment', name: 'Environment', means: 'neither is wrong, the run was' },
]

const BEHAVIOURS: readonly { determinism: Determinism; name: string; means: string }[] = [
  { determinism: 'deterministic', name: 'Deterministic', means: 'a rerun fails again' },
  { determinism: 'intermittent', name: 'Intermittent', means: 'a rerun may pass' },
]

const ownerName = (owner: Owner): string => OWNERS.find((one) => one.owner === owner)?.name ?? owner

/** A finding and its address in the page. */
interface Placed {
  entry: TriagedTest
  id: string
}

/**
 * An address made from the id of the test, so that a link to a finding still leads to it in
 * the report of the next run. A test that failed in two different ways in two pairs of
 * projects is two findings with one id, and the second gets a number.
 */
function place(triaged: readonly TriagedTest[]): Placed[] {
  const seen = new Map<string, number>()
  return triaged.map((entry) => {
    const id = `f-${createHash('sha256').update(idOf(entry)).digest('hex').slice(0, 10)}`
    const nth = (seen.get(id) ?? 0) + 1
    seen.set(id, nth)
    return { entry, id: nth === 1 ? id : `${id}-${String(nth)}` }
  })
}

export function renderHtmlReport(input: ReportInput): string {
  const style = asset('report.css')
  const script = asset('report.js')
  const placed = place(input.triaged)
  const tests = testsOf(input.triaged).length
  const failing = `${String(tests)} failing or newly unstable test${tests === 1 ? '' : 's'}`
  const commit = input.commitSha.slice(0, 7)

  return markup`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${new Markup(policy(style, script))}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="color-scheme" content="light dark">
<title>${failing} on ${input.branch} at ${commit} · Sentra</title>
<style>${new Markup(style)}</style>
</head>
<body>
<a class="skip" href="#findings">Skip to the findings</a>
<header class="top">
<p class="brand">Sentra <span>flaky-test triage</span></p>
<div class="tools" data-needs-script hidden>
${placed.length > 1 && markup`<button type="button" id="keys-open">Keyboard</button>`}
<button type="button" id="theme">Theme: <span>system</span></button>
</div>
</header>
<main>
<div class="overview">
<div class="headline">
<h1>${failing}</h1>
<p class="run"><span>Branch <code>${input.branch}</code></span> <span>Commit <code>${commit}</code></span> <span>Run <code>${input.runId}</code></span></p>
${tests !== input.triaged.length && markup`<p class="quiet">${placed.length} finding${placed.length !== 1 && 's'}, because the same failure of a test in several projects is one.</p>`}
${trust(input)}
</div>
${placed.length > 0 && matrix(input.triaged)}
</div>
${notices(input)}
${placed.length > 0 ? findings(placed) : markup`<p class="empty" id="findings">Nothing to triage: no test of this run failed or was flaky.</p>`}
${debt(placed)}
</main>
${footer(input)}
${placed.length > 1 && shortcuts}
<p class="unseen" id="said" role="status"></p>
<script>${new Markup(script)}</script>
</body>
</html>
`.html
}

/** First on the page and not last: a page has room for it, and it says how to read the rest. */
function trust(input: ReportInput): Markup {
  const { claim, rest } = accuracyStatement(input, (text) => text)
  return markup`<p class="trust"><strong>${claim}</strong> ${rest.replace(' above', '')} <a href="${METHODOLOGY_URL}" rel="noreferrer">How it is measured</a></p>`
}

/**
 * The mark of a verdict, with both of its axes in it: the colour is the owner, and a square
 * that is only half filled comes and goes. The words are always beside it.
 */
const mark = (owner: Owner | 'none', determinism: Determinism | 'none'): Markup =>
  markup`<i class="mark ${owner} ${determinism}" aria-hidden="true"></i>`

/** Squares are counted at a glance up to about a dozen, and after that the number is read. */
const SQUARES = 12

/** The taxonomy as it is, two axes, and the filter as well: the script turns its cells into buttons. */
function matrix(triaged: readonly TriagedTest[]): Markup {
  const gaps = triaged.filter((entry) => entry.classification === undefined)
  const cell = (owner: Owner, determinism: Determinism): Markup => {
    const n = triaged.filter(
      ({ classification: c }) => c?.owner === owner && c.determinism === determinism,
    ).length
    return markup`<td data-owner="${owner}" data-determinism="${determinism}"><span class="cell${n === 0 && ' none'}"><b>${n}</b><span class="squares">${Array.from({ length: Math.min(n, SQUARES) }, () => mark(owner, determinism))}</span></span></td>`
  }
  return markup`<table class="matrix">
<caption>Who has to fix it, and whether a rerun would hide it</caption>
<thead><tr><td></td>${BEHAVIOURS.map(({ determinism, name, means }) => markup`<th scope="col" data-determinism="${determinism}"><span class="axis">${name}</span><small>${means}</small></th>`)}</tr></thead>
<tbody>
${OWNERS.map(({ owner, name, means }) => markup`<tr><th scope="row" data-owner="${owner}"><span class="axis">${name}</span><small>${means}</small></th>${BEHAVIOURS.map(({ determinism }) => cell(owner, determinism))}</tr>`)}
${gaps.length > 0 && markup`<tr><th scope="row"><span class="axis plain">Unclassified</span><small>no verdict was reached</small></th><td colspan="2" data-owner="none"><span class="cell"><b>${gaps.length}</b><span class="squares">${Array.from({ length: Math.min(gaps.length, SQUARES) }, () => mark('none', 'none'))}</span></span></td></tr>`}
</tbody>
</table>`
}

/** What a model wrote, with the names it put between backticks as code. Nothing else is markup. */
const prose = (text: string): Value =>
  shown(text)
    .split(/`([^`\n]+)`/)
    .map((part, i) => (i % 2 === 1 ? markup`<code>${part}</code>` : part))

/** The one place a notice has markup: `**` around the name of a classifier. */
const emphasised = (text: string): Value =>
  shown(text)
    .split('**')
    .map((part, i) => (i % 2 === 1 ? markup`<strong>${part}</strong>` : part))

function notices(input: ReportInput): Value {
  const gaps = input.triaged.filter((entry) => entry.unclassified !== undefined)
  const said: Value[] = noticesOf(input).map(emphasised)
  if (gaps.length > 0) {
    said.unshift([
      markup`<strong>${testsOf(gaps).length} unclassified.</strong> `,
      `${gapReasons(gaps)}. They are listed with the rest, because a missing one would read as "nothing was wrong with this test".`,
    ])
  }
  if (said.length === 0) return undefined
  return markup`<section class="notices" aria-labelledby="notices"><h2 id="notices">Before you rely on this run</h2><ul>${said.map((notice) => markup`<li>${notice}</li>`)}</ul></section>`
}

function findings(placed: readonly Placed[]): Markup {
  if (placed.length === 1) return markup`<div id="findings">${placed.map(finding)}</div>`

  const projects = [...new Set(placed.flatMap(({ entry }) => projectsOf(entry)))].sort()
  // By its place in the list and not by its name, which may be anything.
  const numbers = (entry: TriagedTest): string =>
    projectsOf(entry)
      .map((project) => projects.indexOf(project))
      .join(' ')

  return markup`<div class="desk" id="findings">
<div class="index">
<form class="controls" role="search" data-needs-script hidden>
<label for="search">Search titles, files and errors</label>
<input type="search" id="search" autocomplete="off" spellcheck="false">
${
  projects.length > 1 &&
  markup`<label for="project">Project</label>
<select id="project"><option value="">All projects</option>${projects.map((project, i) => markup`<option value="${i}">${project}</option>`)}</select>`
}
<label for="sort">Order</label>
<select id="sort"><option value="report">As triaged</option><option value="sure">Most confident first</option><option value="unsure">Least confident first</option><option value="old">Unstable longest first</option><option value="title">By title</option></select>
</form>
<p class="shown" role="status" data-needs-script hidden></p>
<div class="active" data-needs-script hidden></div>
<nav aria-label="Findings"><ol>
${placed.map((one) => item(one, numbers(one.entry)))}
</ol></nav>
</div>
<div class="reading">
<div class="bar" data-needs-script hidden>
<button type="button" id="back">All findings</button>
<button type="button" id="previous">Previous</button>
<button type="button" id="next">Next</button>
<button type="button" id="view" aria-pressed="false">Show all on one page</button>
<button type="button" id="fold">Unfold everything</button>
</div>
${placed.map(finding)}</div>
</div>`
}

/** Suites, and the test in them. The suites are often the same down the whole list. */
function titleParts(entry: TriagedTest): { suites: string; name: string } {
  const title = titleOf(entry)
  const at = title.lastIndexOf(' › ')
  return at < 0
    ? { suites: '', name: title }
    : { suites: title.slice(0, at), name: title.slice(at + 3) }
}

const DISPUTED = 'Root cause disagrees'

function item({ entry, id }: Placed, projects: string): Markup {
  const { suites, name } = titleParts(entry)
  const c = entry.classification
  const { unstableSince } = entry.test.signal
  return markup`<li data-owner="${c?.owner ?? 'none'}" data-determinism="${c?.determinism ?? 'none'}" data-confidence="${c?.confidence ?? -1}" data-projects="${projects}"${unstableSince !== undefined && markup` data-since="${unstableSince}"`}><a href="#${id}">${mark(c?.owner ?? 'none', c?.determinism ?? 'none')}<span class="what">${suites !== '' && markup`<small>${suites}</small> `}<span class="name">${name}</span> <span class="facts"><span>${c === undefined ? 'Unclassified' : `${ownerName(c.owner)}, ${c.determinism}`}</span>${c !== undefined && markup` <span>${c.confidence.toFixed(2)}</span>`}${isContradicted(entry) && markup` <span class="flag">${DISPUTED}</span>`}</span></span></a></li>
`
}

/** A block of a finding that can be folded away. */
const part = (name: string, open: boolean, body: Value, extra: Value = undefined): Markup =>
  markup`<details class="part"${open && new Markup(' open')}><summary><h3>${name}</h3>${extra}</summary><div class="body">${body}</div></details>`

/** The script puts a button in it that copies what the block has. */
const code = (text: string, name: string): Markup =>
  markup`<div class="code"><pre tabindex="0" role="group" aria-label="${name}"><code>${text}</code></pre></div>`

const percent = (share: number): string => String(Math.round(share * 100))

const confidence = (value: number): Markup =>
  markup`<span class="confidence">Confidence <b>${value.toFixed(2)}</b><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="track" width="100" height="6"/><rect class="fill" width="${percent(value)}" height="6"/></svg></span>`

function finding({ entry, id }: Placed): Markup {
  const { suites, name } = titleParts(entry)
  const { result } = entry.test
  const error = errorOf(entry)
  const steps = stepsOf(entry)
  const evidence = entry.classification?.evidence ?? []
  const unverified = entry.unverifiedEvidence ?? []

  return markup`<article class="finding" id="${id}" aria-labelledby="${id}-title">
<header>
${suites !== '' && markup`<p class="suites">${suites}</p>`}
<h2 id="${id}-title" tabindex="-1">${name}</h2>
<p class="file"><code>${result.file}</code></p>
</header>
${verdict(entry)}
${isContradicted(entry) && markup`<p class="note"><strong>${DISPUTED}.</strong> The hypothesis below contradicts this verdict, or says that it may. The verdict and the counts stay as the classifier gave them.</p>`}
${(entry.evidenceNotes ?? []).length > 0 && markup`<p class="note"><strong>Evidence changed before the model read it.</strong> ${(entry.evidenceNotes ?? []).join('; ')}.</p>`}
${unverified.length > 0 && markup`<div class="note"><strong>Quoted, but not in what the model was shown.</strong><ul>${unverified.map((quote) => markup`<li><q>${quote}</q></li>`)}</ul></div>`}
${history(entry)}
${error !== undefined && part('Error', true, code(sanitiseField('errorMessage', error).text.trim(), 'Error'), markup`<span class="aside">${failedIn(entry)}</span>`)}
${steps !== undefined && part('What the test did', false, [markup`<p class="quiet">${stepsCaption(entry)}</p>`, code(sanitiseField('testSteps', steps).text, 'Steps of the test')])}
${evidence.length > 0 && part('Quoted evidence', false, markup`<ul class="quotes">${evidence.map((quote) => markup`<li><q>${quote}</q></li>`)}</ul>`)}
${hypothesis(entry)}
${fix(entry)}
${entry.unexplained !== undefined && markup`<p class="note"><strong>${entry.rootCause === undefined ? 'No root cause.' : 'No suggested fix.'}</strong> Reason: ${whyUnexplained(entry.unexplained, (text) => text)}.</p>`}
<p class="ids">Test ID <code>${idOf(entry)}</code></p>
</article>
`
}

function verdict(entry: TriagedTest): Markup {
  const c = entry.classification
  const projects = projectsOf(entry)
  const together =
    projects.length > 1 &&
    markup`<p class="quiet">The same failure in ${projects.length} projects: ${projects.map((project, i) => [i > 0 && ', ', markup`<code>${project}</code>`])}.${c !== undefined && markup` The verdict was reached once, on <code>${entry.test.result.project}</code>.`}</p>`
  if (c === undefined) {
    return markup`<div class="verdict"><p class="ruling">${mark('none', 'none')}<b>Unclassified</b></p><p class="reason">${entry.unclassified?.detail}</p>${together}</div>`
  }
  return markup`<div class="verdict"><p class="ruling">${mark(c.owner, c.determinism)}<b>${ownerName(c.owner)}, ${c.determinism}</b> <code>${c.owner}+${c.determinism}</code> ${confidence(c.confidence)}</p><p class="reason">${prose(c.reasoning)}</p>${together}</div>`
}

const FAILED = /[FT]/

/** The recorded runs of the test, oldest first: a failure stands up, a pass lies low. */
function history({ test: { signal } }: TriagedTest): Markup {
  const runs = [...signal.statusHistory]
  if (runs.length < 2) {
    return markup`<p class="history">No earlier run of this test is on record.</p>`
  }
  const failed = runs.filter((run) => FAILED.test(run)).length
  const bars = runs.map((run, i) => {
    const height = FAILED.test(run) ? 20 : run === 'S' ? 2 : 6
    return markup`<rect class="${FAILED.test(run) ? 'failed' : 'passed'}" x="${i * 6}" y="${20 - height}" width="4" height="${height}"/>`
  })
  const since = signal.unstableSince?.slice(0, 10)
  return markup`<p class="history"><svg width="${runs.length * 6}" height="20" role="img" aria-label="Recorded runs, oldest first: ${signal.statusHistory}">${bars}</svg><span>Failed in ${failed} of the last ${runs.length} recorded runs${since !== undefined && `, unstable since ${since}`}. Flakiness ${signal.flakinessScore.toFixed(2)}.</span></p>`
}

function hypothesis({ rootCause: rc, droppedFiles = [] }: TriagedTest): Value {
  if (rc === undefined) return undefined
  return part(
    'Hypothesis',
    true,
    [
      markup`<p>${prose(rc.hypothesis)}</p>`,
      rc.alternativeHypothesis !== undefined &&
        markup`<h4>Alternative</h4><p>${prose(rc.alternativeHypothesis)}</p>`,
      rc.implicatedFiles.length > 0 &&
        markup`<h4>Files</h4><ul class="files">${rc.implicatedFiles.map((file) => markup`<li><code>${file}</code></li>`)}</ul>`,
      droppedFiles.length > 0 &&
        markup`<p class="quiet">${droppedFiles.length} named path(s) are not in the checkout and were dropped.</p>`,
    ],
    [markup`<span class="aside">${rc.mechanism}</span>`, confidence(rc.confidence)],
  )
}

/** Each line of a patch by what it does. The signs stay, so the colour says nothing alone. */
const patchLines = (patch: string): Markup[] =>
  shown(patch)
    .split('\n')
    .map((line) => {
      const kind = /^(?:\+\+\+|---|@@)/.test(line)
        ? 'at'
        : line.startsWith('+')
          ? 'added'
          : line.startsWith('-')
            ? 'removed'
            : 'same'
      return markup`<span class="${kind}">${line}
</span>`
    })

function fix({ fixSuggestion: suggested }: TriagedTest): Value {
  if (suggested === undefined) return undefined
  return part('Suggested fix', true, [
    markup`<p><strong>${prose(suggested.summary)}</strong></p><p>${prose(suggested.approach)}</p>`,
    suggested.patch !== undefined &&
      markup`<p class="quiet">Illustrative only. Nothing applies this.</p><div class="code"><pre class="patch" tabindex="0" role="group" aria-label="Patch"><code>${patchLines(suggested.patch)}</code></pre></div>`,
    markup`<h4>Risks</h4><ul>${suggested.risks.map((risk) => markup`<li>${prose(risk)}</li>`)}</ul>`,
    suggested.testGap !== undefined && markup`<h4>Test gap</h4><p>${prose(suggested.testGap)}</p>`,
  ])
}

function debt(placed: readonly Placed[]): Value {
  const { count, total, rows } = flakyDebt(placed.map(({ entry }) => entry))
  if (count === 0) return undefined
  const idOfTest = new Map(
    placed.flatMap(({ entry, id }) =>
      testsOf([entry]).map(({ result }) => [result.testId, id] as const),
    ),
  )
  return markup`<section class="debt" aria-labelledby="debt"><h2 id="debt">Flaky debt</h2>
<p><strong>${count} of ${total}</strong> ${DEBT_NOTE}</p>
<p class="quiet">${DEBT_CAVEAT}</p>
<div class="scroll" tabindex="0" role="group" aria-labelledby="debt"><table><thead><tr><th scope="col">Test</th><th scope="col">Unstable since</th><th scope="col">Runs on record</th><th scope="col">Recent history</th></tr></thead><tbody>
${rows.map((row) => markup`<tr><td><a href="#${idOfTest.get(row.testId)}">${row.testId}</a></td><td>${row.unstableSince.slice(0, 10)}</td><td>${row.totalRuns}</td><td><code>${row.statusHistory}</code></td></tr>`)}
</tbody></table></div></section>`
}

function footer({ models, promptVersions, spend }: ReportInput): Markup {
  return markup`<footer class="end"><dl>
<div><dt>Model${models.length > 1 && 's'}</dt> <dd>${models.join(', ')}</dd></div>
${Object.entries(promptVersions).map(([agent, version]) => markup`<div><dt>${agent}</dt> <dd>${version}</dd></div>`)}
<div><dt>Tokens</dt> <dd>${spend.inputTokens + spend.outputTokens}</dd></div>
<div><dt>Cost</dt> <dd>${formatSpend(spend)}</dd></div>
</dl></footer>`
}

const KEYS: readonly (readonly [string, string])[] = [
  ['j', 'Next finding'],
  ['k', 'Previous finding'],
  ['/', 'Search'],
  ['a', 'One finding, or all on one page'],
  ['Esc', 'Clear the search and the filters'],
]

const shortcuts = markup`<dialog id="keys" aria-labelledby="keys-title"><h2 id="keys-title">Keyboard</h2>
<dl>${KEYS.map(([key, does]) => markup`<div><dt><kbd>${key}</kbd></dt> <dd>${does}</dd></div>`)}</dl>
<p>In the list of findings the arrow keys, Home and End move as well.</p>
<p><label><input type="checkbox" id="keys-on" checked> Single-key shortcuts</label></p>
<form method="dialog"><button>Close</button></form></dialog>`
