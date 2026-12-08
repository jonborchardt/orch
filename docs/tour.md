# The Tour

The Tour (`#/tour` in `orch ui`) is a technical product demonstration of orch. This file is its
source document: who it is for, which slides it is meant to have, where its reference figures come
from, and how to keep it true. The code is `web/src/Tour.tsx` (the shell) and `web/src/tour/`
(slides, components, and the reference snapshot); the decisions behind it are
[2026-12-06-tour-shows-real-evidence](decisions/2026-12-06-tour-shows-real-evidence.md),
[2026-12-06-tour-opening-reads-and-links](decisions/2026-12-06-tour-opening-reads-and-links.md) and
[2026-12-07-tour-boundaries-and-use](decisions/2026-12-07-tour-boundaries-and-use.md).

## Audience and narrative intent

The reader is a senior technical executive (a VP or Head of Engineering, a CTO): someone who knows
Git, pull requests, CI and AI coding agents, may know Beads, Gas Town or Claude Code, and has never
used orch. The Tour works both as a 15-minute walkthrough the author presents (presentation mode
hides the app bar) and as something a reader explores alone (every slide has its own address and a
navigator).

The narrative: **Delegate the work. Enforce the process. Preserve the evidence. Inspect the
outcome.** The tagline stays **Unattended, not unchecked.**

A slide shows real, named, dated examples labelled as the author's installation, links into the
dashboard's own sections, and keeps this installation's live results apart from the reference
installation's snapshot. One slide, `already-operating`, shows the snapshot's figures under the
author's first-person headline instead of the Reference installation heading, and one,
`what-it-records`, links each kind of record to one real change (ticket 0355, `job-16793858`, pull
request 281). `delivery-data` holds the Tour's one Reference installation region: the model
comparison below, with the snapshot's date and commands.

## Slide registry

The target slides, in order, grouped as the navigator groups them. Each slide's address is
`#/tour/<id>`. The Why and How groups hold their six slides (ticket 0392, `web/src/tour/why.tsx`
and `how.tsx`), the Landscape group its three (ticket 0394, `landscape.tsx`), and Boundaries and
use its four (ticket 0395, `boundaries.tsx`). No slide carried over from ticket 0348 is left.

| Group              | id                       | Primary question                                                       |
| ------------------ | ------------------------ | ---------------------------------------------------------------------- |
| Why                | `beyond-coding`          | What changes when we delegate delivery rather than code generation?    |
| Why                | `what-orch-is`           | What does orch actually do?                                            |
| Why                | `already-operating`      | Is this a prototype, or has it delivered software?                     |
| How                | `how-it-works`           | What happens after I give orch a ticket?                               |
| How                | `more-than-a-prompt`     | What happens if an agent tries to proceed without sufficient evidence? |
| How                | `what-it-records`        | If I want to know why something happened, what can I inspect?          |
| Landscape          | `landscape`              | What category of system is orch?                                       |
| Landscape          | `alternatives`           | How does orch differ from orchestrators I already know?                |
| Landscape          | `assurance-alternatives` | How does it compare with coding agents and merge automation?           |
| Boundaries and use | `guarantees-end`         | What does orch not prove or provide?                                   |
| Boundaries and use | `using-orch`             | What does the developer actually do?                                   |
| Boundaries and use | `delivery-data`          | What can we learn when the engineering process is observable?          |
| Boundaries and use | `what-changes`           | Why should an engineering leader care?                                 |

## Reference snapshot

The **Reference installation** figures (`REFERENCE` in `web/src/tour/reference.ts`) were taken
in one sitting, from **2026-12-07 11:46 UTC** to 11:59 UTC, against the author's own orch
installation with the installed `orch` and the `gh` CLI. Every command is read-only. In order: the metrics and the two `gh` counts, the event walk below,
the model walk and the builders read of "Model comparison", then the metrics and the two `gh`
counts again.

```sh
orch metrics --json
gh pr list --repo jonborchardt/orch --state merged --search "merged:>=2026-11-23" --limit 1000 --json headRefName --jq '[.[] | select(.headRefName | startswith("factory/job-"))] | length'
gh pr list --repo jonborchardt/orch --state merged --search "merged:>=2026-11-23" --limit 1000 --json headRefName --jq 'length'
```

The two `gh` counts are the pull-request figure and its denominator: the merged pull requests of
factory jobs, out of every pull request of the repository merged on or after 2026-11-23 (194 and
197 here, the same before and after the walks).

`orch metrics` has no aggregate for exact-head merges or tree matches, so those two figures come
from each merge's evidence (the `pr.merged` event), read with `orch job list --json`, then
`orch job events <id> --limit 100000 --json` for each completed job. The counting rule, as a Node
script (`node walk.mjs`; it spawns only those two commands and writes nothing):

```js
import { execSync } from 'node:child_process';

const run = (cmd) => JSON.parse(execSync(cmd, { encoding: 'utf8', maxBuffer: 1 << 30 }));
const jobs = run('orch job list --json').filter((j) => j.status === 'completed');
let merges = 0;
let exactHead = 0;
let treeCompared = 0;
let treeMatches = 0;
let firstCompared = null;
for (const job of jobs) {
  for (const e of run(`orch job events ${job.id} --limit 100000 --json`)) {
    const p = e.payload;
    // A recorded merge: a pr.merged event with ok and a merge commit.
    if (e.type !== 'pr.merged' || !p?.ok || !p.mergeCommit) continue;
    merges += 1;
    if (p.head && p.head === p.verifiedHead) exactHead += 1;
    if ('treeMatches' in p) {
      treeCompared += 1;
      if (p.treeMatches === true) treeMatches += 1;
      if (!firstCompared || e.createdAt < firstCompared) firstCompared = e.createdAt;
    }
  }
}
console.log(
  JSON.stringify({
    jobs: jobs.length,
    merges,
    exactHead,
    treeCompared,
    treeMatches,
    firstCompared,
  }),
);
```

At the snapshot it printed
`{"jobs":336,"merges":301,"exactHead":300,"treeCompared":76,"treeMatches":76,"firstCompared":"2026-12-01T01:27:21.176Z"}`.
The sitting is one moment only when the walk's `jobs` equals `jobs.completed` of the same sitting's
`orch metrics --json` (336 before and after the walks here: `orch metrics --json` printed `delivered.tickets` 293,
`unattended` 236 of 280, and `jobs.completed` 336 both times; the cross-check held); otherwise rerun every command.

| Figure                                          | Value            | Population                                                            | Window                                                 | Definition                                                                                                                                                                                                | From                                                |
| ----------------------------------------------- | ---------------- | --------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Verified tickets delivered                      | 293              | Tickets of every repository in the author's record                    | Whole record, to 2026-12-07                            | Distinct tickets of completed jobs with a `pr.merged` event with `ok`, a merge commit, `verified: true`, and a ticket ([metrics.md](metrics.md), Delivered tickets)                                       | `delivered.tickets` of `orch metrics --json`        |
| Unattended completion                           | 236 of 280 (84%) | Finished controller-run jobs, every repository in the author's record | Whole record, to 2026-12-07                            | Finished controller-run jobs with a `pr.merged` event (`ok`, a merge commit) by the controller and no intervention, out of all finished controller-run jobs ([metrics.md](metrics.md))                    | `unattended.n` of `unattended.of`                   |
| Exact-head merges                               | 300 of 301 (99%) | Recorded merges of the author's completed jobs, every repository      | Whole record, to 2026-12-07                            | Recorded merges (a `pr.merged` event with `ok` and a merge commit) whose `head` equals `verifiedHead`, the commit orch verified, out of all recorded merges                                               | `exactHead` of `merges` from the event walk         |
| Merged-tree matches since tree comparison began | 76 of 76 (100%)  | Recorded merges whose evidence has the `treeMatches` field            | 2026-12-01 (first comparison, 01:27 UTC) to 2026-12-07 | Recorded merges with `treeMatches: true` (the merged tree equals the verified tree, `src/ops/receipt.ts`), out of recorded merges whose evidence has the field; the window starts at the first such merge | `treeMatches` of `treeCompared` from the event walk |
| orch PRs merged from factory jobs               | 194 of 197 (98%) | Pull requests of the orch repository merged on or after 2026-11-23    | 2026-11-23 to 2026-12-07                               | Pull requests of `github.com/jonborchardt/orch` merged on or after 2026-11-23 whose head branch starts with `factory/job-`, out of all pull requests merged in that window, as GitHub lists them          | the two `gh pr list` commands above                 |

No figure is estimated or copied from `docs/completion.md`. `web/src/tour/reference.ts` keeps each
definition in one shorter sentence; the wording above is the full one. The `already-operating`
slide shows the same five figures as compact tiles (value, denominator, a short label, and the
start day where the number means nothing without it: 2026-12-01 for tree matches, 2026-11-23 for
pull requests), with no snapshot date: the date lives here. `what-changes` shows the first, verified tickets
delivered, in its "Where orch is today" list, labelled reference installation with the snapshot's
date. The preview's "in three weeks" is not shown: no figure of this sitting gives that span.

### Model comparison

The `delivery-data` figures (`MODELS` in `web/src/tour/reference.ts`, the same `takenAt`) come from
the same sitting. No read model counts reviews over a window, so the reviewer figures come from a
second walk (`node models.mjs`; it spawns only `orch job list --json`, `orch job show <id> --json`
and `orch job events <id> --limit 100000 --json`, and writes nothing). A review counts once it has
a verdict and an objection is a `changes` verdict, as `/api/agents` counts them. The window is the
span in which the four roles' reviews carry both models; the removal is bracketed by the last draw
of Sonnet for those roles (`models.drawn` events) and the next draw.

```js
import { execSync } from 'node:child_process';

const run = (cmd) => JSON.parse(execSync(cmd, { encoding: 'utf8', maxBuffer: 1 << 30 }));
const ROLES = ['code-quality', 'ui-design', 'ux', 'accessibility'];
const jobs = run('orch job list --json');
const reviews = [];
const draws = [];
for (const job of jobs) {
  // A review counts once it has a verdict; an objection is a `changes` verdict (as /api/agents).
  for (const r of run(`orch job show ${job.id} --json`).reviews) {
    if (ROLES.includes(r.reviewer) && r.verdict !== null) reviews.push(r);
  }
  for (const e of run(`orch job events ${job.id} --limit 100000 --json`)) {
    if (e.type !== 'models.drawn') continue;
    const models = ROLES.map((role) => e.payload?.roles?.[role]?.model);
    draws.push({ at: e.createdAt, sonnet: models.includes('sonnet') });
  }
}
const of = (model, from, to) => {
  const rs = reviews.filter((r) => r.model === model && r.createdAt >= from && r.createdAt <= to);
  return { objections: rs.filter((r) => r.verdict === 'changes').length, reviews: rs.length };
};
const times = (model) =>
  reviews
    .filter((r) => r.model === model)
    .map((r) => r.createdAt)
    .sort();
const [sonnet, haiku] = [times('sonnet'), times('haiku')];
// The window: the span in which these roles' reviews carry both models.
const from = [sonnet[0], haiku[0]].sort()[1];
const to = [sonnet.at(-1), haiku.at(-1)].sort()[0];
draws.sort((a, b) => (a.at < b.at ? -1 : 1));
const lastSonnetDraw = draws.filter((d) => d.sonnet).at(-1)?.at;
const firstDrawAfter = draws.find((d) => d.at > lastSonnetDraw)?.at;
console.log(
  JSON.stringify({
    jobs: jobs.length,
    window: { from, to },
    sonnet: of('sonnet', from, to),
    haiku: of('haiku', from, to),
    lastSonnetDraw,
    firstDrawAfter,
    haikuSince: of('haiku', lastSonnetDraw, '9999'),
  }),
);
```

It printed
`{"jobs":352,"window":{"from":"2026-11-26T10:06:01.442Z","to":"2026-11-28T23:14:14.819Z"},"sonnet":{"objections":3,"reviews":151},"haiku":{"objections":29,"reviews":162},"lastSonnetDraw":"2026-11-28T21:35:59.379Z","firstDrawAfter":"2026-11-28T22:58:39.537Z","haikuSince":{"objections":79,"reviews":459}}`.
The two figures overlap from the last Sonnet draw (21:36 UTC) to the window's end (23:14 UTC):
Haiku reviews of those 98 minutes are in both, since a job drawn before the removal could still
be reviewed by Sonnet after it.

The builders come from `GET /api/agents` of a dashboard started for the read on a free port
(`orch ui --port 4791`, then `curl -s http://127.0.0.1:4791/api/agents`, then the dashboard
stopped), its `byModel.builders` rows of role `builder`:

```text
{"role":"builder","model":"fable","sameAsAuthor":null,"fellBack":false,"jobs":104,"firstPassRate":0.8725490196078431}
{"role":"builder","model":null,"sameAsAuthor":null,"fellBack":false,"jobs":146,"firstPassRate":0.8308823529411765}
{"role":"builder","model":"opus","sameAsAuthor":null,"fellBack":false,"jobs":99,"firstPassRate":0.8673469387755102}
{"role":"builder","model":"opus","sameAsAuthor":null,"fellBack":true,"jobs":2,"firstPassRate":1}
```

The slide compares the two drawn models without a fallback; the 146 jobs with no recorded model
(before draws were recorded) and the 2 Opus jobs that fell back to it are left out. The read model
gives the rate and the jobs drawn, not the count of jobs with a finished verification run behind
the rate, so the slide shows the rate with the jobs drawn.

The case still holds in this sitting: both reviewer groups have at least 20 reviews (the
`MIN_SAMPLE` of `src/core/model-notes.ts`), and the two-proportion z of 3 of 151 against 29 of 162
is about -4.6, past 1.96. The preview's "79 real catches" is not shown: no windowed source for it
came out of this sitting.

| Figure                                 | Value                                        | Population                                                                     | Window                                       | Definition                                                                             | From                                     |
| -------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------- |
| Sonnet objection rate                  | 3 of 151 (2.0%)                              | Sonnet reviews with a verdict of code-quality, ui-design, ux and accessibility | 2026-11-26 10:06 UTC to 2026-11-28 23:14 UTC | Reviews with a `changes` verdict, out of reviews with a verdict                        | `sonnet` of the model walk               |
| Haiku objection rate                   | 29 of 162 (17.9%)                            | Haiku reviews with a verdict of the same four roles                            | 2026-11-26 10:06 UTC to 2026-11-28 23:14 UTC | As above                                                                               | `haiku` of the model walk                |
| Sonnet removed from the four pools     | 2026-11-28 21:36 UTC to 2026-11-28 22:59 UTC | `models.drawn` events of every job                                             | Whole record                                 | The last draw of Sonnet for any of the four roles, and the next draw                   | `lastSonnetDraw`, `firstDrawAfter`       |
| Haiku objection rate since the removal | 79 of 459 (17.2%)                            | Haiku reviews with a verdict of the four roles                                 | 2026-11-28 21:36 UTC to the sitting          | As above                                                                               | `haikuSince` of the model walk           |
| Builder first-pass verification, Opus  | 86.7% (99 jobs)                              | Jobs whose builder drew Opus, without a fallback                               | Whole record, to 2026-12-07                  | Jobs whose first finished verification run passed, over those jobs with a finished run | `firstPassRate`, `jobs` of `/api/agents` |
| Builder first-pass verification, Fable | 87.3% (104 jobs)                             | Jobs whose builder drew Fable                                                  | Whole record, to 2026-12-07                  | As above                                                                               | `firstPassRate`, `jobs` of `/api/agents` |

## Updating the Tour

- **No expandable content.** Nothing in the Tour opens, expands, or hides content: no disclosure,
  accordion, drawer, dialog, "show more", tooltip carrying content, or `title` attribute. What is
  worth saying is on the slide; the rest is cut (it may live in this file). A test walks every
  slide at a wide and a narrow width and while presenting, and fails on any such element.
- **One-line definitions.** A metric tile's definition is one sentence of at most 140 characters,
  shown on the tile as "Definition: ..."; the full definition is in the tables above. A compact
  tile has no definition line; a term it needs ("unattended") is defined in one visible line on
  its slide.
- **Re-date the snapshot.** Rerun every command above in one sitting (the metrics, the two `gh`
  counts, the event walk, the model walk and the builders read), check that the event walk's job
  count equals `jobs.completed`, then replace every figure and `takenAt` of `REFERENCE` and
  `MODELS` in `web/src/tour/reference.ts` and this section together. If a reviewer group falls
  under 20 reviews or the difference under |z| 1.96, the slide says so instead of the claim.
  Never mix figures from two moments under one date. A figure of another moment (a later ticket's
  model comparison, say) gets its own dated block beside this one.
- **Never present a reference figure as local.** Reference figures appear under the Reference
  installation heading, with their date and source, or, on `already-operating` only, under the
  author's first-person headline and outside the region labelled "This installation". This
  installation's figures come only from `/api/metrics`, read once when `already-operating` first
  opens, and always sit in a region with that label.
- **Two reads, three links out.** Besides `/api/metrics` the Tour makes one read,
  `GET /api/jobs/job-16793858`, once, when `what-it-records` or `using-orch` first opens, only to
  learn whether this installation has the example job: where it does not (a 404 on every
  installation but the author's), the dashboard "example" links are not shown. The links out of
  the dashboard are `what-it-records`' pull request and `what-changes`' repository and landscape
  analysis on GitHub, each in a new tab. Add neither a read nor an external link without a
  decision record.
- **Validate every claim.** A statement on a slide is checked against `src/`, `docs/`, or the
  record before it ships; a rework budget or any other number is shown only when the code or the
  snapshot gives it.
- **Keep the live rules.** A live figure keeps a meaningful empty state, the minimum sample
  (`MIN_SAMPLE`), its time window, and its own population; a missing field reads as no data; a
  completed job is never counted as a merge; nothing is computed in the browser that the server
  did not.
- **Keep slide addresses stable.** A slide's id is its address; a new slide takes a registry id
  above, and a removed carried-over slide's id (`problem`, `orch-is`, `stage-flow`, `roles`,
  `records`, `gates`, `differs`, `day-to-day`, `results`, `non-goals`, `next`) simply opens the
  first slide.

## Competitors and sources

The Tour's competitor slides present the named comparisons in
[landscape.md](landscape.md#named-comparisons): Beads, Gas Town, AO, and six other orchestration or
autonomous-delivery systems, then the adjacent task-to-PR agents and merge queues, each claim
labelled demonstrated, documented, claimed, unverified, or not applicable, with its source. A slide
states only what that section states, with its label, date, and qualifiers.

The rule for refreshing it:

- **When**: before the Tour's competitor content changes or ships in a release, when the section's
  date is more than a month old, or when a compared product announces a change to how it
  coordinates agents, verifies work, or merges.
- **How**: every claim is read again from a current primary source, the product's own repository
  cloned and pinned to a commit with `file:line`, or its official documentation, and gets a new
  read date and commit. Nothing is carried over from the previous reading, from the 2026-11-24
  survey, or from memory; a claim whose source cannot be reached becomes "unverified", never
  "cannot".
- **Then**: update the section's date, its sources list, and any statement in
  [overview.md](overview.md) or the README that the new reading contradicts, before the slides
  change.

## Final review

Ticket 0396 read the whole Tour as one presentation, as a senior technical executive with 15
minutes would, against the owner's content preview. The seven questions that reader must be able
to answer, the slides that answer each, what was weak, and what changed:

| Question                                               | Answered by                                                                                      | Weak before                                                                                                                                                  | Changed                                                                                                                                                                                                |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. What is orch?                                       | `what-orch-is`, set up by `beyond-coding`                                                        | The opening's "What this Tour will show" promised three things and left out the results and the limits, so slides 3 and 10 arrived unannounced               | The three lines now follow the preview: how orch delivers, what it enforces and has already delivered, how it differs and where its guarantees end                                                     |
| 2. Why is it different from systems I already know?    | `landscape`, `alternatives`, `assurance-alternatives`                                            | `alternatives` put a ten-row matrix first and nine paragraphs of up to 560 characters under it; `landscape` and `assurance-alternatives` restated a headline | Each system has one panel of at most two sentences (its strength, then how orch differs), Beads and Gas Town first, above the matrix; the two paragraphs that repeated their slide's headline are gone |
| 3. How does it deliver without continuous supervision? | `how-it-works`, `using-orch`                                                                     | Nothing: the lifecycle, its rework arrows and the failure diagram already answer it                                                                          | Unchanged                                                                                                                                                                                              |
| 4. What gives me confidence in its output?             | `more-than-a-prompt`, `how-it-works`, `assurance-alternatives` (the four merge assurances)       | Nothing on the slides; the step from the How group into the comparison was abrupt                                                                            | A one-line bridge ends `what-it-records`                                                                                                                                                               |
| 5. How far can I trace why and how a change was made?  | `what-it-records`, supported by `how-it-works`, `more-than-a-prompt`, `delivery-data`            | "Not captured" was one loose clause; it did not say what is kept of a rewritten artifact                                                                     | It names the model's private reasoning, superseded artifact text (only a fingerprint is kept), and which model actually ran; "Inferred" stays "not confirmed"                                          |
| 6. What actual evidence shows this works?              | `already-operating`, `delivery-data`, the "example" links of `what-it-records`                   | Nothing: the figures are dated, sourced and apart from this installation's                                                                                   | Unchanged; a test now fails if a reference figure is written into a slide instead of read from `reference.ts`                                                                                          |
| 7. Where do its guarantees end?                        | `guarantees-end`, the merge-queue line of `assurance-alternatives`, `what-it-records`' last line | The Landscape group ended on orch's trade and jumped to a new group                                                                                          | A one-line bridge ends `assurance-alternatives`                                                                                                                                                        |

**Transitions.** Two bridges were added, each one line that names what comes next without
restating it: "Next: where this sits among the systems you already know." (end of
`what-it-records`) and "Next: exactly where orch's own guarantees end." (end of
`assurance-alternatives`). No other bridge was added: within a group each headline already follows
from the one before.

**Repetition.** The tagline is on one slide (`what-orch-is`); a test allows at most two.
`landscape` lost the paragraph that restated its headline, and `assurance-alternatives` the one
that restated "auto-merge isn't the differentiator".

**Focus.** After every slide change, however it was made, the focus is on the new slide's
heading. Before, it stayed on Next or a navigator link when one of them was used. The heading's
ring is the browser's own, for the keyboard only, in the theme's primary colour.

**Density.** Five slides lost text that said something twice or that a room cannot read.

- `landscape` keeps one of ticket 0394's eight dimensions, the one its headline is about: what
  stops an inadequately verified change from merging, for nine operating models, each with its
  example. Every row is one line. The basis labels and read dates are in the source note. Who
  coordinates, what enforces progression and what counts as delivery are in "Detail kept off the
  slides" below; the other four dimensions were cut earlier and their statements are in
  [landscape.md](landscape.md).
- The `alternatives` matrix keeps one column of landscape.md's Matrix, "What enforces delivery",
  and each tool's basis label; the panels above it say the rest. Its source note is one line.
- `assurance-alternatives` says the coding agents' merge paths in one paragraph, with what orch
  combines and the others' real advantages beside it, then the conclusion and the four merge
  assurances, one line each with its basis label. What each agent does, the longer statements and
  the source tags are in "Detail kept off the slides" below; orch's trade is not repeated there,
  because the next slide's product boundaries say it.
- `how-it-works` is the lifecycle diagram, its legend and one line on the fast and
  CI-authoritative variants. The table of what orch requires at each step is in "Detail kept off
  the slides" below.
- `delivery-data` keeps the chart and the reference box and says the A/B rule in one line; the
  steps are in the Walkthrough below.

Every table is set in the slides' reading size, and a body paragraph or source note is at most
about 70 characters wide.

**Fit.** `how-it-works`, `landscape` and `assurance-alternatives` fit a 1280x720 window without
scrolling, beside the navigator and while presenting, and a 1440x900 and a 1920x1080 window while
presenting. Content was cut to get there; nothing is hidden or collapsed, and no type is smaller.
The opt-in `e2e/screenshots.spec.ts` measures it where the captures are taken, because the fit
depends on the machine's fonts: the slide ends inside the window, and while presenting the page is
no taller than the window. Beside the navigator at 1280x720 the page itself still scrolls, because
the navigator's thirteen titles are taller than the window. Five other slides still scroll at
1280x720 while presenting (`what-orch-is`, `what-it-records`, `alternatives`, `using-orch`,
`delivery-data`), and beside the navigator three more do (`beyond-coding`, `already-operating`,
`more-than-a-prompt`).

**Registry.** Unchanged: thirteen slides, the same ids and order. The owner's preview already has
this order, and no slide failed the review badly enough to merge or cut it.

**Factual check.** The discovery audit's twelve inaccurate claims, and where the Tour stands on
each. "Refused" means the phrase is in the list a test of `web/src/Tour.test.tsx` refuses anywhere
under `web/src`.

| Audit claim                                         | In the Tour                                                                                                                                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Every ticket follows the same seven stages          | Qualified on `how-it-works`: "Not every ticket takes this path", with the CI-authoritative and fast variants. Refused                                                                                              |
| Nothing is sent anywhere                            | Qualified on `what-orch-is`: the code goes to Anthropic through Claude Code and the PR to GitHub; the diagram draws the boundary. Refused                                                                          |
| Every proof is pinned to the same commit            | Absent from the slides. "What orch requires at each step" below names what each step's evidence is bound to (the spec's content hash, a commit and tree, a commit that only clean base merges may follow). Refused |
| Every state change or refusal is recorded           | Qualified on `what-it-records` (four classes, one of them "Not captured") and `guarantees-end` (actions outside orch are not prevented). Refused                                                                   |
| Code decides whether work is correct                | Denied on `more-than-a-prompt`: "Code doesn't decide whether the software is correct". Refused                                                                                                                     |
| Reviewers are guaranteed to run independently       | Absent. `guarantees-end` lists "every agent judgment or review being right" as not guaranteed; `what-it-records` says which model actually ran is not captured. Refused                                            |
| Branch protection requires approval                 | Absent. `guarantees-end` puts branch protection under "Depends on the environment". Refused                                                                                                                        |
| Others cannot auto-merge                            | Denied on `assurance-alternatives`: the headline, and the sentence naming three coding agents that merge through GitHub auto-merge with nobody acting. Refused                                                     |
| The record is immutable or tamper-proof             | Denied on `what-it-records` ("not signed or tamper-proof") and `guarantees-end` ("cryptographic audit integrity" is not guaranteed). Refused                                                                       |
| orch guarantees correctness                         | Denied on `guarantees-end`: its headline, and "absence of defects" under "Not guaranteed". Refused                                                                                                                 |
| Parallelism caused a quality decline                | Absent: no slide relates concurrency to quality. Refused                                                                                                                                                           |
| Every intervention is an intentional human decision | Denied on `using-orch`: "Not every stop is a real decision", with preventable operational stops and stops not yet attributed. Refused                                                                              |

**Accessibility.** `e2e/dashboard.spec.ts` runs axe (`@axe-core/playwright`, the WCAG 2.0, 2.1 and
2.2 A and AA rules) on every slide in the light and the dark theme, scoped to `main`, and expects
no violation. It also scans the presentation layout and the `landscape` slide at a phone's width.

Axe reported one violation while this test was written, once, and not again: `color-contrast` on
`what-orch-is`. The run did not keep the element. A probe reproduced the rule on that slide: with
transitions slowed, axe read the Previous button at 2.03:1 and then 4.4:1 while it left its
disabled grey. The test reaches `what-orch-is` the same way, by a change of address from the first
slide, which is the one step on which Previous becomes enabled. At normal speed the probe did not
reproduce it, so a scan taken during that transition is the most likely cause, not a proven one;
the settled colours pass, and no colour was changed. The scan now runs with motion removed (the
page asks for reduced motion, every transition and animation is switched off for the scan, and it
still waits for any animation left), and the test prints each violation's element and axe's
reason. Before that change, 39 of 40 repeated runs passed with only the wait; the other errored on
a Playwright trace file before its scan finished, which is not an axe result. After it, 20 of 20
passed.

Headings, the keyboard path (focus moves to the new heading, which matches `:focus-visible`; no
test measures the ring's colour), the progress bar under reduced motion, named diagrams and "never
colour alone" have their own tests.

## Detail kept off the slides

Three slides were cut so that each fits a 1280x720 window without scrolling (ticket 0396). What
they no longer show is here, for the presenter and for a reader who wants it.

### What orch requires at each step

`how-it-works` draws the steps. Before the work moves on from each, orch requires:

| Step           | orch requires before progress                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------- |
| Spec           | a passing challenge verdict bound to the spec's content hash                                              |
| Build          | a passing verification run orch executed itself, bound to the commit, its tree and the policy fingerprint |
| Simplify       | both reports registered against a clean commit with a valid verification run                              |
| Review         | every required verdict bound to one commit, which only clean base merges may follow; no blocking finding  |
| Approve        | an approval bound to that commit, which only clean base merges may follow; verification still valid       |
| PR             | only clean base merges since the approval; the verification policy unchanged                              |
| CI             | the checks passed for the delivered head                                                                  |
| Verified merge | the merged head is the verified commit; a second read confirms the merge                                  |

Not every ticket takes this path: CI-authoritative verification (orch's own repository) runs pr
and ci before review, a fast job runs only build, pr and ci, UI reviewers join by file pattern,
and acceptance items wait for a person.

### Operating models: three more dimensions

`landscape` shows what stops an inadequately verified change from merging. The same nine models on
three more dimensions, each through its example in [landscape.md](landscape.md); "not covered"
means that page states nothing, which says nothing about the tools.
The progression and delivery cells of four rows restate its "Operating-model cells, 2026-12-07"
section: cloud agents from GitHub Copilot coding agent, Devin and Cursor cloud agents (documented,
2026-12-07); worktree GUIs from Agent Orchestrator (AO), describing AO only (demonstrated,
2026-12-07); review bots from Claude Code Review and Claude Approvals, Cursor's approval agent,
Tessl Review and OpenHands' reviewer automation (documented, 2026-12-07); merge queues from GitHub
Merge Queue and Mergify (documented, 2026-12-07). No specification framework is named in
landscape.md, so none was read.

| Operating model                         | Example (basis)                                     | Who coordinates                                           | What enforces progression                                                                                 | What counts as delivery                                                            |
| --------------------------------------- | --------------------------------------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Interactive coding assistants           | Claude Code's own features (documented, 2026-12-06) | the agent and the person in the session, or a lead agent  | the agent and the person; hooks can block a tool call                                                     | usually a PR ready for review                                                      |
| Autonomous task-to-PR agents            | cloud agents (claimed, 2026-11-24)                  | the agent, from a task prompt                             | the agent inside the task; around it, the host's rulesets and branch protections                          | a PR; with auto-merge on, the merge                                                |
| Worktree and agent-session managers     | worktree GUIs (claimed, 2026-11-24)                 | the person, choosing what each session does               | AO: code routes CI and review feedback to sessions and checks the merge; a prompt steers the orchestrator | AO: a PR merged when asked, only at the exact head named; a ready PR only notifies |
| Dependency-aware work trackers          | Beads (demonstrated, 2026-12-06)                    | any number of agents claim ready work                     | the dependency graph decides readiness; the agent decides the rest                                        | an issue closed, at the agent's call                                               |
| Multi-agent factories and orchestrators | Gas Town (demonstrated, 2026-12-06)                 | agents, from written procedures                           | agents following procedures                                                                               | a merged branch proved by a post-merge check                                       |
| Specification frameworks                | spec frameworks (claimed, 2026-11-24)               | a written procedure the agent follows                     | not covered                                                                                               | not covered                                                                        |
| Review and attestation systems          | review bots (claimed, 2026-11-24)                   | not applicable: they comment on PRs others open           | nothing in the reviewer itself; the host, where its check is required                                     | a review on the PR (an approval where allowed), not a merge                        |
| Merge and integration automation        | merge queues (documented, 2026-12-06)               | not applicable: they order merges, they do not write code | the queue's own rules: order, required checks on the combined changes, removal on failure                 | the PR merged into the base after checks passed on the combined changes            |
| orch                                    | this repository (demonstrated)                      | code: the controller and TypeScript transitions           | TypeScript transitions and gates                                                                          | a verified merge that closes the ticket                                            |

The slide's last column is shortened in four rows. In full: cloud agents, "the host's branch rules
(required checks, reviews if configured); several merge on green through the host's auto-merge"
(documented, 2026-12-06); Gas Town, "the merging agent's judgement; it may merge past a failure it
judges pre-existing"; review bots, "nothing by themselves unless made a required check; some
approve low-risk PRs by policy" (the approvals documented, 2026-12-06; the attestation
projects could not be identified on 2026-12-07 and were not read); orch, "mergeDecision: exact-head merge, current base, verified
evidence; the merged tree compared after it".

### Coding agents and the four merge assurances

`assurance-alternatives` says the agents' merge paths in one paragraph and each assurance in one
line. In full, from [landscape.md](landscape.md), read 2026-12-06:

- **Claude Code**: cloud threads open PRs; auto-fix and PR Steward push fixes for failing checks
  and review comments. Zero setup, first party, parallel cloud execution. It does not merge
  itself; the host merges. With GitHub auto-merge and a Claude Approvals policy that does not ask
  for a person, a change can merge without anyone acting (documented, [CC6] [CC10]).
- **GitHub Copilot coding agent**: works in a session on GitHub Actions or a cloud sandbox and
  opens a PR. Native to GitHub, with team scale and governance. Agent Merge fixes failed workflows
  and conflicts; combined with GitHub auto-merge, GitHub merges the PR as soon as all requirements
  are met (documented, [GH2]).
- **Devin**: works in its own VM, runs tests and opens PRs, under the repository's branch rules
  like any engineer. Stacked PRs land bottom-up through a stack merge or GitHub auto-merge, with
  Devin watching CI on every layer (documented, [DV2]).
- **Cursor cloud agents**: run in VMs in parallel, produce merge-ready PRs and fix CI failures on
  the PRs they create; an approval agent can approve low-risk PRs within a risk threshold
  (documented, [CU1] [CU2] [CU3]). Automatic merging by the agent itself was not found in the
  documentation read (unverified); not found does not mean it cannot.

1. **Pinning a delivered head to successful verification.** orch merges only the commit its
   verification and GitHub's checks passed on (demonstrated). AO and the OpenHands watchdog also
   pin the head (demonstrated).
2. **Requiring an up-to-date branch.** GitHub's up-to-date rule, strict required checks
   (documented, [GH3]). On such a repository orch's receipt says prevented.
3. **Verifying an integration candidate before merging.** A merge queue (GitHub Merge Queue,
   Mergify) builds the PR merged with the latest base and the PRs ahead of it, and runs the checks
   on that candidate before landing (documented, [GH4]).
4. **Comparing the resulting tree after merging.** orch's detected: without the up-to-date rule,
   orch compares the merged tree with the verified tree and records a mismatch as an unverified
   merge (demonstrated).

Among the nine systems compared on 2026-12-06, the closest to orch's combination on parts are
OpenHands software factory, Gas City and AO (each demonstrated); none read combines all nine.

## Walkthrough

The 15-minute path, in registry order. Present from `#/tour` with **Present** on; the right arrow
moves one slide. Figures are the reference snapshot's (2026-12-07); say them as the slide shows
them.

1. **`beyond-coding`** (1 min). Say: "Everyone here has seen agents write code. The question is
   what it takes to let them deliver while nobody watches each change. Delegate the work. Enforce
   the process. Preserve the evidence. Inspect the outcome."
   - Follow-up, "Isn't this just an autonomous agent with auto-merge?": no. The middle column's
     assurance depends on whatever surrounds the agent; orch is that surrounding process, in code.
     Slide 9 compares the merge itself.
   - Live evidence: none on this slide; `#/tour/already-operating` is two slides on.
2. **`what-orch-is`** (1 min). Say: "The agents do the creative work. orch, a program they can't
   edit, decides whether each step counts."
   - Follow-up, "What leaves my machine?": the code goes to Anthropic through Claude Code and the
     PR to GitHub. The orchestration and the record stay local; there is no hosted service and no
     telemetry.
   - Follow-up, "Does it merge by itself?": only where the user enabled merging for that
     repository; otherwise it stops at a ready PR with CI passing.
   - Live evidence: Repos (`#/repos`) shows each repository and whether merging is enabled.
3. **`already-operating`** (1 min). Say: "This isn't a demo script. 293 tickets delivered, 84% of
   controller-run jobs with nobody touching them, and 300 of 301 merges were exactly the commit
   that was checked."
   - Follow-up, "What does unattended exclude?": any job with an escalation, a stop, or an action
     by anyone. Writing the tickets is not counted.
   - Follow-up, "What was the one merge that was not exact-head?": a merge a person made by hand,
     and it is recorded as such.
   - Live evidence: the "This installation" box on the slide, and Runs (`#/runs`).
4. **`how-it-works`** (1.5 min). Say: "Agents produce each artifact; orch won't let the job move
   until the artifact exists, is well-formed, and is bound to the right commit."
   - Follow-up, "What if review keeps failing?": each rework loop has a budget; when it is spent
     the ticket stops for a person (the dashed arrow).
   - Follow-up, "Does every change go through all of this?": no. A fast job runs build, pr and ci,
     and a CI-authoritative repository runs pr and ci before review. The line under the diagram
     says so. Also, UI reviewers join by file pattern, and acceptance items wait for a person.
   - Follow-up, "What exactly does orch check at a step?": the table "What orch requires at each
     step" above, for example a passing verification run orch executed itself, bound to the
     commit, its tree and the policy fingerprint, before Build counts.
   - Live evidence: any job's page under Jobs (`#/jobs`): its stage timeline and tabs.
5. **`more-than-a-prompt`** (1.5 min). Say: "The skill prose tells the agent what to do. The
   TypeScript decides whether it counts. A skipped step is a non-zero exit code."
   - Follow-up, "Can the agent edit the checks?": the policy is read from the merge base, so an
     edit on the branch changes nothing that runs, and approval is refused until a person accepts
     the change.
   - Follow-up, "Can it delete a failing test?": in a full job that is flagged for the reviewers,
     not refused. Code checks that the judgments exist, not that they are right.
   - Live evidence: a job's Verification tab: the command, exit code, commit and policy of each
     run.
6. **`what-it-records`** (1.5 min). Say: "If someone asks why a change was made or why it was
   allowed to merge, the answer is written down, and you can tell which parts were recorded, which
   were inferred, and which were never captured."
   - Follow-up, "Is it an audit log?": no. It is local, readable, and can be cross-checked against
     Git and GitHub; it is not signed or tamper-proof.
   - Follow-up, "Can I see why the model did something?": no. The model's private reasoning is
     not captured; its artifacts, verdicts and answers are.
   - Live evidence: the "example" link on each row that has one (on the author's installation),
     and the pull request link on every installation.
7. **`landscape`** (1 min). Say: "Every piece of orch exists somewhere else. What's unusual is
   that one program runs the whole lifecycle and the agent can't skip any of it."
   - Follow-up, "Who coordinates in each, and what counts as delivered?": the table "Operating
     models: three more dimensions" above. Where landscape.md states nothing it says "not
     covered" and does not guess.
   - Live evidence: `docs/landscape.md`, linked from the last slide.
8. **`alternatives`** (1.5 min). Say: "If you know Gas Town, it runs far more agents than orch.
   orch makes a different bet: fewer at once, and merge eligibility held in code. And orch's
   ticket model came from Beads, which tracks work and deliberately is not a factory."
   - Follow-up, "Which is closest to orch?": on the merge rule, the OpenHands software factory;
     on code-run gates, Gas City; on the exact-head check, AO. None of the nine read combines all
     of it.
   - Follow-up, "Did you run them?": no. Nothing was run or benchmarked; the Basis column gives
     each tool's label.
   - Live evidence: `docs/landscape.md`, "Named comparisons", with sources and read dates.
9. **`assurance-alternatives`** (1 min). Say: "Plenty of tools auto-merge, so that's not the
   point. And if you run a merge queue, it tests the integration result better than orch does.
   orch's difference is everything before the merge."
   - Follow-up, "How exactly does each agent merge?": the list under "Coding agents and the four
     merge assurances" above, with each statement's source tag.
   - Follow-up, "Why no merge queue support?": a decision; without GitHub's up-to-date rule orch
     compares the merged tree afterwards and records a mismatch (`detected`), and with it the
     receipt says `prevented`.
   - Follow-up, "What does orch give up for that?": one person, one machine, about one ticket at
     a time per repository, Claude Code and GitHub only, and assurance no stronger than the checks
     the repository commits. The next slide lists these boundaries.
   - Live evidence: a merged ticket's receipt (`#/tickets`, then a done ticket).
10. **`guarantees-end`** (1 min). Say: "Here's exactly where my claims stop. If your tests are
    weak, orch will faithfully deliver code that passes weak tests."
    - Follow-up, "Can someone bypass it?": yes, outside orch: a person can merge directly on
      GitHub. orch records what it did, not what it could not see.
    - Follow-up, "Is the agent sandboxed?": full filesystem confinement is not guaranteed.
    - Live evidence: none needed; this slide qualifies the others.
11. **`using-orch`** (1 min). Say: "My job moved from writing and reviewing code to writing
    tickets and answering the jobs that stop. 236 of the 280 controller-run jobs in the snapshot
    merged unattended, so 44 did not."
    - Follow-up, "Are those all real decisions?": no. Some are preventable operational stops, and
      most past stops have not been attributed to a cause yet. The slide says so.
    - Live evidence: Tickets (`#/tickets`) and Jobs (`#/jobs`), linked from the slide.
12. **`delivery-data`** (1 min). Say: "Haiku, the smaller model, objected nine times as often. Because the
    draw is random and recorded, I could see that and act on it."
    - Follow-up, "Does that prove Haiku is the better reviewer?": no. An objection rate does not
      show which reviewer is right, only that Sonnet passed nearly everything. A person decided.
    - Follow-up, "Why did a person remove Sonnet?": no ticket records the reason; the draws show
      the change, and the slide says so. The builders' first-pass verification by model is on the
      slide too.
    - Follow-up, "Does orch change its own models?": never. It draws and records; a person edits
      the pool.
    - Follow-up, "How would I try a new model?": as an A/B test on real work. Add it to a role's
      pool beside the current one; each job draws one at random and records the draw; both work
      the same queue on the same days; compare their outcomes on the Agents page; a person keeps
      the better one and drops the worse.
    - Live evidence: Agents (`#/agents`).
13. **`what-changes`** (1 min). Say: "I'm not claiming this replaces a team. I'm showing what the
    control and evidence layer for autonomous delivery could look like. Delegate the work, enforce
    the process, preserve the evidence, inspect the outcome."
    - Follow-up, "Who else uses it?": one person, on his own repositories. Broader adoption is
      still to be shown, and the slide says so.
    - Live evidence: the Explore links: Jobs, Runs, Agents, and on GitHub the repository and its
      landscape analysis.

Total: 15 minutes.
