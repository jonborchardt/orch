# The Tour shows real, dated evidence to a technical audience

Ticket 0390.

Ticket 0348 built the Tour (`#/tour`) for a senior, non-technical audience under three rules that
lived only in its ticket text and in `web/src/Tour.test.tsx`:

1. the Tour names no job, ticket, pull request, repository or person;
2. the Tour links nowhere;
3. the Tour reads the same on any database.

These rules are reversed on purpose. The audience is now technical: a VP or Head of Engineering or
a CTO who knows Git, pull requests, CI and AI coding agents and has never used orch. For that
reader an anonymous, unlinked walkthrough is a claim without its evidence, which is the thing orch
exists to refuse.

What replaces the rules:

- **Real, named examples.** A slide may name jobs, tickets, pull requests and competitors, each
  dated and labelled as the author's installation, with a public GitHub link where the audience
  may follow one. A link points only at a repository the audience is allowed to see.
- **Links into the dashboard.** A slide may link into the dashboard's own sections (`#/runs`, a
  job's tab through `jobHref`). The link is a plain hash link, and every slide has its own address
  (`#/tour/<slide-id>`), so Back returns to the same slide.
- **Live results kept apart from reference results.** Every results surface separates **This
  installation** (live, from the existing read models `/api/metrics`, `/api/runs`, `/api/agents`)
  from **Reference installation** (a dated snapshot of the author's figures in
  `web/src/tour/reference.ts`, with its commands in `docs/tour.md`). The two are labelled so neither
  can be read as the other, and a reference figure is never shown as local. Figures that used to be
  hard-coded as if they were every installation's (the completion review's merge counts, assurance
  split and scorecard) are removed; a figure still wanted enters the snapshot only when a read-only
  command printed it at the snapshot's moment.
- **No expandable content.** Nothing in the Tour opens, expands, or hides content (no disclosure,
  accordion, drawer, dialog, "show more", or tooltip carrying content): what is worth saying is on
  the slide, and the rest is cut.

Unchanged: the Tour operates nothing, reads only those three aggregate read models with GET, never
polls, computes no business rule in the browser, and takes every colour, size and spacing from
`web/src/theme.ts`. `docs/tour.md` is the Tour's source document: audience, slide registry,
snapshot, and the rules for updating it.

Ticket 0392 made three narrow exceptions to the paragraph above and to the rules on links and
reference figures: see
[2026-12-06-tour-opening-reads-and-links](2026-12-06-tour-opening-reads-and-links.md).
