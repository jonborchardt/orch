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
and `how.tsx`), and Boundaries and use its four (ticket 0395, `boundaries.tsx`). Until the
Landscape group's slides are added (`landscape.tsx`), one slide carried over from ticket 0348
stands in under a provisional id: `differs`.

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
  `records`, `gates`, `day-to-day`, `results`, `non-goals`, `next`) simply opens the first slide.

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
