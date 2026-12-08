# The Tour's revision: twelve slides, the author's own figures, pages not items

The owner rewrote the Tour slide by slide, compared each revision with its original, then kept the
revisions. This supersedes parts of
[2026-12-06-tour-shows-real-evidence](2026-12-06-tour-shows-real-evidence.md),
[2026-12-06-tour-opening-reads-and-links](2026-12-06-tour-opening-reads-and-links.md) and
[2026-12-07-tour-boundaries-and-use](2026-12-07-tour-boundaries-and-use.md); the rest of them
stands.

1. **Order is set by the registry, not by module.** `REGISTRY` in `web/src/tour/slides.ts` sets
   the presentation order and the navigator's groups (a group is a run of consecutive slides: Why,
   How, In practice, Where it fits, Wrap-up). The slides stay in one module per topic. The order
   tells the story the way the owner presents it: what orch is, what a person does, how it works,
   then the evidence, the limits and the landscape.
2. **`already-operating` states the author's own figures in plain words.** No tiles, no snapshot,
   no date: the figures are typed on the slide, the author keeps them current, and no test checks
   them against a record. A room reads one sentence faster than five tiles whose populations
   differ, and the tiles invited comparisons their counts could not support.
3. **The tickets-and-merges snapshot is gone.** With no slide showing it, `REFERENCE` and its
   sitting record were removed; `MODELS` (the model comparison of `delivery-data`) is the only dated
   snapshot, with its own `takenAt` and the current model pools.
4. **`using-orch` links to pages, never to items.** Tickets, Jobs and Home: a deck shown from
   another installation must not link to one installation's ticket, job or pull request. The one
   read, `GET /api/jobs/job-16793858`, is now made only by `what-it-records`.
5. **Links out.** `what-it-records`' pull request, the landscape analysis under both Landscape
   slides, and `what-changes`' repository, each in a new tab.
6. **`assurance-alternatives` is removed.** Its point, that a merge queue checks integration
   before the merge and orch compares the tree after, is on `guarantees-end`.
7. **One type scheme, smaller controls.** Every slide uses the same theme variants for the same
   role: `h4` headline, `subtitle1` takeaway and lead, `h5` section heading, `h6` panel heading,
   `body1` body, `body2` footnote; a lead or a figure is never at a heading's size. Previous, Next
   and Present are medium buttons, so the controls do not outweigh the slide.
8. **The `alternatives` sparklines are judgments.** Each tool's line is a qualitative reading of
   its paragraph (itself a restatement of [landscape.md](../landscape.md)) against a fixed orch
   line, with one shared key saying so; they are not measurements.
