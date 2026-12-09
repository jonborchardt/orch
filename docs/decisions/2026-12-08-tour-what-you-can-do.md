# The Tour's thirteenth slide: what you can do with orch

Ticket 0424.

The Tour gets a thirteenth slide, `what-you-can-do`: the commands and skills a person reaches for
most, each a literal command or skill with one line of what it gives, and how `/review-local`
relates to the reviews a factory job runs. This amends the "twelve slides" of
[2026-12-08-tour-revision](2026-12-08-tour-revision.md); the rest of that record stands.

1. **Position: first of Wrap-up, just before `what-changes`.** A reader reaches the list of things
   to try right before the closing question. Placing it after `using-orch` would renumber slides
   four to twelve for no gain, and placing it last would push the closing question and the
   repository link off the end.
2. **No read, no link out.** The slide is static text in `web/src/tour/boundaries.tsx`; it adds no
   API read and no link, so the Tour's one read and its links out are unchanged.
3. **Only what exists.** A test in `web/src/Tour.test.tsx` reads the CLI's help and the skills'
   `SKILL.md` files as raw text and fails when the slide names a skill, an `orch` verb, or a flag
   that is not there, or a dashboard button spelled other than the dashboard renders it. It catches
   a removed or renamed command, not changed behaviour.
4. **No overlap with `using-orch`.** That slide walks through delivering a ticket; this one lists
   commands in one line each and repeats no walk-through.
