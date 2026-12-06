# A question ticket carries a brief and one-click resolutions, on the 0374 model

Extends 2026-12-05-escalation-brief-and-ticket-dispositions, 2026-11-27-finish-a-merged-ticket,
and 2026-12-01-agent-filed-ticket-eligibility.

**Decision.** A `question` ticket and a needs-human job are both "a person decides", so the
question brief reuses the 0374 brief and choice model instead of building a second one (ticket
0375). No schema change.

1. _One brief shape._ A question's brief is the `Brief` of `src/server/types.ts` with the box
   model of `src/core/workflow.ts` (`BoxNote`, `parseBoxes`, `briefBoxes`). It adds `asks`,
   `needs`, `waitsFor`, and `recordedBy` (and `type` and `of`, which the retype and duplicate
   confirms need), and two box statuses only a question accepts, `person` and `event`
   (`QUESTION_BOX_STATUSES`; `parseBoxes` takes the caller's allowed set, and an escalation still
   refuses them).
2. _Stored as an event._ The brief is the payload of the ticket's latest `ticket.brief` event, as
   an escalation's notes are the payload of `job.blocked`. `orch ticket brief <id>` writes or
   replaces it on an open question; `orch ticket add --type question` writes it with the ticket.
   A brief counts only while the ticket is a question.
3. _orch writes it when it holds a ticket_, in the same transaction: a follow-up filed as a
   question (`insertFollowUp`: `split --hold`, the `split:hold` answer, a split of a question),
   the needs-human `question` answer (`disposeTicketForCancel`), and an agent's filing held as a
   question (`agentFiling`, applied in `addTicket`). Escalation notes are carried by item text,
   `cannot` becoming `person`.
4. _Options share the finish model, in a list of their own._ `questionOptions` in
   `src/core/question.ts` is the one pure rule: five kinds in a fixed order (`retype`,
   `close-met`, `split-met`, `drop`, `duplicate`), new values of `FinishOption.finish` beside
   `split`, `close`, and `rework`, shown with the same line format (`optionLine`), the same
   `?finish=` confirm on the ticket page, and one command each. Every option is an existing
   ticket operation: `edit` (which gains `--note`), `done` and `split` (which gain
   `--tick-met`), `drop`, `duplicate`. Nothing new completes a ticket.

   The list is deliberately separate from `finishOptions` (`TicketView.questionOptions`, not a
   branch inside `finishOptions`), which departs from the ticket's spec ("extend
   `finishOptions`, do not add a parallel list"). `finishOptions` is derived in `ops/` from a
   merged job (`ticketFinish`: its remaining boxes and post-merge steps) and exists only on the
   ticket detail of an in-progress ticket; a question's options are derived from the ticket's
   body and brief alone, for an open ticket with no job, and every list row carries them
   (`orch status`, the reports, the queue view), where no `TicketFinish` is read. They also
   must be pure in `core/` so `questionState` decides the options and who the question waits
   on together. One function with a question branch would be two unrelated rules behind one
   name, each ignoring the other's input. What is shared is what a reader sees: the
   `FinishOption` type, the line format, and the confirm.

5. _Recommendation._ The brief's `recommend` when that option is offered; otherwise `close-met`
   when no unticked box is short of met, else `retype`. Closing is never recommended for a
   question with no brief or one that waits on an event, not even when the brief records it:
   then `retype` is. This departs from the spec's default ("(b) when every unticked box is
   recorded met, or there is none"), which made "Close as done" the recommended answer to a
   bare question and to one whose event had not happened, where nothing says it is answered.
   The option stays offered; only the recommendation moves.
6. _Who it waits on._ `questionState` decides: an event when the brief names one and no unticked
   box is `person`; otherwise the person, which includes a question with no brief. The
   `question` block reason says so, and `orch status`, the end-of-session report, the status
   mail, `orch ticket blocked`, and the Tickets view list the two groups apart.

**Differences that are deliberate.**

- The five kinds do not reuse `close` and `split`: those confirms tick every box, or move every
  unticked one, for a merged ticket. `close-met` and `split-met` tick only the boxes the brief
  records as met, so the same word would do two things.
- `close-met` is offered while other boxes are not met, and leaves them unticked on the closed
  ticket, moved nowhere. Its label says how many and its confirm names them, so it is not taken
  for `split-met`.
- `orch status` lists every open question of every repository, from the ticket store, whatever
  the controllers are doing; the end-of-session report lists those in the session's scope. A
  question has no job thread, so "status mail" is the mail of the job that left the question:
  its own ticket made a question, or a question naming the job or its ticket as origin. For
  that, a split's follow-up now records the ticket it came from as `originTicket` (never
  `originJob`, which counts an agent's filings and orch's unreliable-test tickets).
- A brief is not required: existing questions and ones filed without `--asks` are flagged
  (`briefMissing`, with the command that writes one) instead of refused or back-filled.
- The dashboard only reads a brief and posts the options. Writing one is the CLI's and orch's own
  holds.
- Nothing detects that an event happened. Whoever the brief names records the evidence by writing
  the brief again; whether a box is met stays a judgement recorded with evidence.
- On `orch ticket add`, `--type` and `--of` are the ticket's, so a brief written there has no
  retype type or duplicate target; `orch ticket brief` sets them. The retype option then reads
  `chore`, and its confirm lets the person pick.
- A brief written before a ticket was last retyped to `question` by hand is shown again. Writing
  a new one replaces it.

**Why.** A question said only "a question is a decision to make, not executable work". To learn
what was asked of them a person opened the ticket's history or a Claude session, and to resolve
it they composed ticket commands by hand. Held tickets (an agent's feature, a held follow-up, a
ticket a person made a question from an escalation) lost the reason they were held. The brief
puts the ask, the evidence, and the recommended resolution where the question is announced, and
each resolution is one click or one command through operations that already existed.
