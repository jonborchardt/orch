# The Tour

The Tour (`#/tour` in `orch ui`) is a technical product demonstration of orch. This file is its
source document: who it is for, which slides it is meant to have, where its reference figures come
from, and how to keep it true. The code is `web/src/Tour.tsx` (the shell) and `web/src/tour/`
(slides, components, and the reference snapshot); the decision behind it is
[2026-12-06-tour-shows-real-evidence](decisions/2026-12-06-tour-shows-real-evidence.md).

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
installation's snapshot.

## Slide registry

The target slides, in order, grouped as the navigator groups them. Each slide's address is
`#/tour/<id>`. Until a ticket of the redesign series adds a slide to its group's module
(`web/src/tour/why.tsx`, `how.tsx`, `landscape.tsx`, `boundaries.tsx`), the eleven slides carried
over from ticket 0348 stand in under provisional ids (`problem`, `orch-is`, `stage-flow`, `roles`,
`records`, `gates`, `differs`, `day-to-day`, `results`, `non-goals`, `next`); each later ticket
removes the carried-over slides its slides supersede.

| Group              | id                       | Primary question                                                       |
| ------------------ | ------------------------ | ---------------------------------------------------------------------- |
| Why                | `beyond-coding`          | What changes when we delegate delivery rather than code generation?    |
| Why                | `what-orch-is`           | What does orch actually do?                                            |
| Why                | `already-operating`      | Is this a prototype, or has it delivered software?                     |
| How                | `how-it-works`           | What happens after I give orch a ticket?                               |
| How                | `more-than-a-prompt`     | What happens if an agent tries to proceed without sufficient evidence? |
| Landscape          | `landscape`              | What category of system is orch?                                       |
| Landscape          | `alternatives`           | How does orch differ from orchestrators I already know?                |
| Landscape          | `assurance-alternatives` | How does it compare with coding agents and merge automation?           |
| Boundaries and use | `guarantees-end`         | What does orch not prove or provide?                                   |
| Boundaries and use | `using-orch`             | What does the developer actually do?                                   |
| Boundaries and use | `delivery-data`          | What can we learn when the engineering process is observable?          |
| Boundaries and use | `what-changes`           | Why should an engineering leader care?                                 |

## Reference snapshot

The **Reference installation** figures (`REFERENCE` in `web/src/tour/reference.ts`) were taken
in one sitting, from **2026-12-07 06:22 UTC** to 06:27 UTC, against the author's own orch
installation with the installed `orch` and the `gh` CLI. Every command is read-only.

```sh
orch metrics --json
gh pr list --repo jonborchardt/orch --state merged --search "merged:>=2026-11-23" --limit 1000 --json headRefName --jq '[.[] | select(.headRefName | startswith("factory/job-"))] | length'
```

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
`{"jobs":334,"merges":299,"exactHead":298,"treeCompared":74,"treeMatches":74,"firstCompared":"2026-12-01T01:27:21.176Z"}`.
The sitting is one moment only when the walk's `jobs` equals `jobs.completed` of the same sitting's
`orch metrics --json` (334 before and after the walk here); otherwise rerun every command.

| Figure                                          | Value            | Population                                                                  | Window                                                 | Definition                                                                                                                                                                                                | From                                                |
| ----------------------------------------------- | ---------------- | --------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Verified tickets delivered                      | 291              | Tickets of every repository in the author's record                          | Whole record, to 2026-12-07                            | Distinct tickets of completed jobs with a `pr.merged` event with `ok`, a merge commit, `verified: true`, and a ticket ([metrics.md](metrics.md), Delivered tickets)                                       | `delivered.tickets` of `orch metrics --json`        |
| Unattended completion                           | 235 of 278 (84%) | Finished controller-run jobs, every repository in the author's record       | Whole record, to 2026-12-07                            | Finished controller-run jobs with a `pr.merged` event (`ok`, a merge commit) by the controller and no intervention, out of all finished controller-run jobs ([metrics.md](metrics.md))                    | `unattended.n` of `unattended.of`                   |
| Exact-head merges                               | 298 of 299 (99%) | Recorded merges of the author's completed jobs, every repository            | Whole record, to 2026-12-07                            | Recorded merges (a `pr.merged` event with `ok` and a merge commit) whose `head` equals `verifiedHead`, the commit orch verified, out of all recorded merges                                               | `exactHead` of `merges` from the event walk         |
| Merged-tree matches since tree comparison began | 74 of 74 (100%)  | Recorded merges whose evidence has the `treeMatches` field                  | 2026-12-01 (first comparison, 01:27 UTC) to 2026-12-07 | Recorded merges with `treeMatches: true` (the merged tree equals the verified tree, `src/ops/receipt.ts`), out of recorded merges whose evidence has the field; the window starts at the first such merge | `treeMatches` of `treeCompared` from the event walk |
| orch PRs merged from factory jobs               | 192              | Merged pull requests of the orch repository whose branch a factory job made | 2026-11-23 to 2026-12-07                               | Pull requests of `github.com/jonborchardt/orch` merged on or after 2026-11-23 whose head branch starts with `factory/job-`, as GitHub lists them                                                          | the `gh pr list` command above                      |

No figure is estimated or copied from `docs/completion.md`. The slide shows each definition in one
shorter sentence; the wording above is the full one.

## Updating the Tour

- **No expandable content.** Nothing in the Tour opens, expands, or hides content: no disclosure,
  accordion, drawer, dialog, "show more", tooltip carrying content, or `title` attribute. What is
  worth saying is on the slide; the rest is cut (it may live in this file). A test walks every
  slide at a wide and a narrow width and while presenting, and fails on any such element.
- **One-line definitions.** A metric tile's definition is one sentence of at most 140 characters,
  shown on the tile as "Definition: ..."; the full definition is in the table above.
- **Re-date the snapshot.** Rerun every command above in one sitting (the metrics, the `gh` count,
  and the event walk), check that the walk's job count equals `jobs.completed`, then replace every
  figure and `takenAt` in `web/src/tour/reference.ts` and this section together. Never mix figures
  from two moments under one date. A later ticket adds its own dated block beside this one rather
  than editing these figures.
- **Never present a reference figure as local.** Reference figures appear only under the
  Reference installation heading, with their date and source. This installation's figures come
  only from `/api/metrics`, `/api/runs` and `/api/agents`, read once when the slide opens.
- **Keep the live rules.** A live figure keeps a meaningful empty state, the minimum sample
  (`MIN_SAMPLE`), its time window, and its own population; a missing field reads as no data; a
  completed job is never counted as a merge; nothing is computed in the browser that the server
  did not.
- **Keep slide addresses stable.** A slide's id is its address; a new slide takes a registry id
  above, and a removed carried-over slide's id simply opens the first slide.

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
