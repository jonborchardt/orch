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
once, at **2026-12-07 04:11 UTC**, against the author's own orch installation with the installed
`orch` and the `gh` CLI. Both commands are read-only.

```sh
orch metrics --json
gh pr list --repo jonborchardt/orch --state merged --search "merged:>=2026-11-23" --limit 1000 --json headRefName --jq '[.[] | select(.headRefName | startswith("factory/job-"))] | length'
```

| Figure                            | Value            | Population                                                                  | Window                      | Definition                                                                                                                                                                             | From                                         |
| --------------------------------- | ---------------- | --------------------------------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Verified tickets delivered        | 290              | Tickets of every repository in the author's record                          | Whole record, to 2026-12-07 | Distinct tickets of completed jobs with a `pr.merged` event with `ok`, a merge commit, `verified: true`, and a ticket ([metrics.md](metrics.md), Delivered tickets)                    | `delivered.tickets` of `orch metrics --json` |
| Unattended completion             | 235 of 279 (84%) | Finished controller-run jobs, every repository in the author's record       | Whole record, to 2026-12-07 | Finished controller-run jobs with a `pr.merged` event (`ok`, a merge commit) by the controller and no intervention, out of all finished controller-run jobs ([metrics.md](metrics.md)) | `unattended.n` of `unattended.of`            |
| orch PRs merged from factory jobs | 191              | Merged pull requests of the orch repository whose branch a factory job made | 2026-11-23 to 2026-12-07    | Pull requests of `github.com/jonborchardt/orch` merged on or after 2026-11-23 whose head branch starts with `factory/job-`, as GitHub lists them                                       | the `gh pr list` command above               |

Not in the snapshot, because no read-only command reports them as an aggregate:

- **Exact-head merges** (merges of the exact commit orch verified, counted as merges). `orch
metrics` reports delivered tickets (verified ticket merges, above), not a count of merges at the
  verified head; each job's merge evidence holds it (`orch job events <job>`).
- **Merged-tree matches since tree comparison began.** The tree match (`treeMatches` in
  `src/ops/receipt.ts`) is recorded per merge, in the job's merge evidence; no command aggregates
  it.

Neither is estimated, and neither is copied from `docs/completion.md`. A later ticket may add
them once a read-only command reports them.

## Updating the Tour

- **Re-date the snapshot.** Rerun every command above at one moment, then replace the figures and
  `takenAt` in `web/src/tour/reference.ts` and this section together. Never mix figures from two
  moments under one date. A later ticket adds its own dated block beside this one rather than
  editing these figures.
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
