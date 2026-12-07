# The Tour's Boundaries and use slides: no results slide, the snapshot's commands on delivery-data, two links out

Ticket 0395.

The four slides of the Boundaries and use group (`guarantees-end`, `using-orch`, `delivery-data`,
`what-changes`) replace the last four slides carried over from ticket 0348 (`day-to-day`,
`results`, `non-goals`, `next`). Three things change against
[2026-12-06-tour-opening-reads-and-links](2026-12-06-tour-opening-reads-and-links.md); the rest of
that record and of [2026-12-06-tour-shows-real-evidence](2026-12-06-tour-shows-real-evidence.md)
stands.

1. **The results slide is retired, and with it two reads.** "Results so far" (`web/src/Results.tsx`)
   drew five live charts from `/api/metrics` (whole record and eight weekly windows), `/api/runs`
   and `/api/agents`, and the reference snapshot's tiles with their definitions. None of the four
   new slides shows a live chart: the owner-approved preview shows none, `delivery-data` compares
   models on the reference installation's record only, and `already-operating` (ticket 0392) is
   already the Tour's one live region, with `MIN_SAMPLE` and its own empty states. The same live
   figures stay in the dashboard's Runs and Agents sections, which `what-changes` links to. The
   Tour now reads only through `web/src/tourReads.tsx`: `/api/metrics` for `already-operating` and
   `/api/jobs/job-16793858` for the "example" links, which `using-orch` reuses for its own.
2. **Where the snapshot's date and commands are shown.** They were on the results slide, under the
   Reference installation heading. The `delivery-data` slide now carries the one Reference
   installation region: the model comparison's figures, the snapshot's date, and its commands as an
   evidence excerpt sourced to `docs/tour.md`. The full commands, what they printed, and each
   figure's population, window and definition stay in `docs/tour.md`. The model comparison is
   taken in the same sitting as `REFERENCE` and has the same `takenAt`, so every reference figure
   on the Tour comes from one moment.
3. **Two more links out.** `what-changes` links to the repository
   (`https://github.com/jonborchardt/orch`) and to the landscape analysis
   (`https://github.com/jonborchardt/orch/blob/main/docs/landscape.md`) on GitHub. Each opens in a
   new tab with `rel="noopener"` and is shown on every installation: both are public, and an
   executive reading the closing slide has no other way to the code or to the comparison it rests
   on. When the Landscape group's slides exist (ticket 0394), the landscape link may point at them
   instead. With pull request 281 of `what-it-records`, these are the Tour's three links out.

Unchanged: the Tour operates nothing, every read is a GET of an existing route, nothing is polled,
no business rule is computed in the browser, nothing expands or hides content, and every colour,
size and spacing comes from `web/src/theme.ts`. A further read or external link needs its own
decision record.
