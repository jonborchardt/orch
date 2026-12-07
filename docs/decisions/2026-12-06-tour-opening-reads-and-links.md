# The Tour's opening slides: a fourth read, one link out, and reference figures in the first person

Ticket 0392.

[2026-12-06-tour-shows-real-evidence](2026-12-06-tour-shows-real-evidence.md) (ticket 0390) left
three things unchanged or forbidden that the opening slides of the Tour now do. Each is a narrow
exception, asked for by the owner in the ticket; the rest of that record stands.

1. **A fourth read.** The Tour read three aggregate read models only. The `what-it-records` slide
   also reads `GET /api/jobs/job-16793858`, once, when it is first shown, and uses nothing of the
   answer but whether there was one. Each row of that slide ends with an "example" link to one
   real change (ticket 0355, that job's tabs, the job where a person decided, ticket 0366), and
   those places exist only on the author's installation. Where the read is a 404 or fails, the
   dashboard links are not shown and no error is: a link that opens "not found" is worse than no
   link. The `already-operating` slide also reads `/api/metrics`, which was already one of the
   three; both reads go through `web/src/tourReads.tsx`, with GET, never polled, never repeated.
2. **One external link.** A slide linked only into the dashboard. The row "Was the merged code the
   checked code?" links to pull request 281 of `jonborchardt/orch` on GitHub, because the merge
   receipt lives on the pull request and the repository is public. It is the only link out, and it
   is shown on every installation.
3. **Reference figures under a first-person headline.** A reference figure appeared only under the
   "Reference installation" heading with its date and source. `already-operating` shows the same
   five figures as compact tiles with no caption and no date: its headline is the author saying
   "I've been using it", which already says whose results they are, and the question the slide
   answers (has this delivered software?) is lost under a block of provenance. What keeps the
   original rule's purpose: this installation's own values sit in a separate region labelled
   "This installation", no reference figure is inside it, the figures still come only from
   `REFERENCE` in `web/src/tour/reference.ts`, and the snapshot's date, commands and definitions
   stay in `docs/tour.md` and on the results slide.

Also settled here: the snapshot was re-dated as a whole in one sitting rather than given a second
dated block, since the tiles of both slides must agree; `docs/tour.md` now says a second block is
for a figure of another moment. The pull-request figure gained a denominator (all merged pull
requests of the repository since 2026-11-23) and the read-only `gh` command that printed it.

Unchanged: the Tour operates nothing, every read is a GET of an existing route, nothing is polled,
no business rule is computed in the browser, nothing expands or hides content, and every colour,
size and spacing comes from `web/src/theme.ts`. A further read or external link needs its own
decision record.
