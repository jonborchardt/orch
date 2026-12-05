# A needs-human escalation carries a brief, and a person may decide the ticket from it

Extends 2026-11-23-needs-human-choices and 2026-12-05-duplicate-choice-closes-the-ticket; amends
2026-11-24-default-needs-human-choices and 2026-11-27-finish-a-merged-ticket.

**Decision.** Three additions, no schema change (ticket 0374).

1. _Brief._ `needsHuman` in `src/ops/actions.ts` returns a `brief`: the ticket's key and title
   (the job's title with no ticket), every box of the ticket with a status, the recorded reason,
   and the first choice as the recommended one. A session may say what it found of a box with
   `orch job transition <id> escalate --box "<n>:<met|not-met|cannot>=<evidence>"` (`parseBoxes`;
   `n` numbers the unticked boxes as `orch ticket split` does; `cannot` means the factory cannot
   do it). `transitionJob` resolves `n` against the ticket in the escalate's transaction and
   keeps the note by item text on `job.blocked` (`boxes`). `--box` is optional: a ticked box
   reads `met`, a box nobody assessed `not-assessed`. One renderer, `briefLines`, prints the
   brief on every text surface (status mail, `orch job show`, `orch status`, the controller's
   stop line and summary); the dashboard shows the same fields from the same view.
2. _Ticket dispositions._ Five more choice kinds, `close`, `split`, `split:hold`, `drop`, and
   `question` (`DISPOSITION_KINDS`), map to the existing Cancel action and decide the job's
   ticket in the cancel's transaction (`disposeTicketForCancel`), as `duplicate` does: `close`
   ticks the boxes recorded `met` and closes the ticket `done`; `split` and `split:hold` also
   move every other unticked box to a follow-up, as `splitTicket` does; `drop` drops it;
   `question` returns it to `open` typed `question`. They are derived on the view, not only
   recorded: `currentChoices` appends, after the recorded or default choices, each kind none of
   them has, whenever the job's ticket is `in-progress` (`dispositionChoices`), so an escalation
   orch wrote itself offers them too and no existing index moves. `orch job answer <job> <n>`
   answers one from a terminal through the same `answer`, claiming as `orch factory cancel`
   does.
3. _Post-merge step._ A not-delivered line `- [ ] <item> — post-merge step: <step>` under
   decision.md's `## Ticket checklist` or build.md's `## Known gaps` marks a box as something a
   person does after the merge (`postMergeItems`). When every remaining box of a merged
   in-progress ticket is marked, `finishOptions` in `src/ops/tickets.ts`, the one list every
   surface takes, leads with each step and "Done: tick box N and close" instead of the generic
   three.

**A disposition answer is a third way a ticket becomes `done`.** Until now nothing completed a
ticket except `orch ticket done` (and `split`) and a merge recorded by `recordMerge`. `close`,
`split`, and `split:hold` now do, from the cancel transaction. It is always a person's explicit
choice, on the dashboard or with `orch job answer`, and never a job finishing on its own: no
code path applies a disposition without an answer, the controller never answers, and `answer`
re-checks inside its lease that the job still offers the same choice. The ticket's
`ticket.completed` event carries `disposition` and `cancelledJob` (not `job`, which names the
job whose merge closed a ticket).

**Differences that are deliberate.**

- A disposition refuses where `duplicate` silently leaves the ticket alone: when the ticket is
  not `in-progress`, when `split` has no unticked box that is not met, and when `close` has
  unticked boxes and none met. A duplicate answer is a decision about the job that happens to
  close a ticket; a disposition is a decision about the ticket, so one that cannot apply must say
  so and leave the job waiting with its choices. Plain Cancel still ends the job.
- When a recorded list holds a disposition and no choice that continues the job, the default
  primary goes after the recorded choices, not in front (amending
  2026-11-24-default-needs-human-choices): the session's first choice is the recommended one,
  and a choice that continues the job is still offered.
- `orch job answer` takes only dispositions, which `orch ticket done | split | drop | edit`
  already allow from a terminal, and never reaches a gate. It uses lease mode `session`: a job
  another session holds with a live lease needs `--force`. The dashboard keeps its exemption for
  a needs-human job, whose session is idle; giving that to the CLI would let any session take a
  held job.
- `MAX_CHOICES` stays 5 and bounds only `--choice` values; derived dispositions do not count.
- The fast builder does not mark post-merge steps, and `ticketFinish` reads no marks for a fast
  job. A fast job has no approver and no checklist gate; its rule "a ticket box cannot be
  delivered: escalate" is unchanged, so such a job stops at needs-human before any merge, where
  the brief and the dispositions apply (typically `split`). Exempting marked boxes from that
  rule would be a gate in prose only, with no approver behind it.

**Why.** A job that stopped at needs-human gave a person one sentence and a few buttons; to
understand the stop they opened a Claude session, and to close a ticket that was not a code
change (0371, a manual exercise) or was already met they cancelled the job and then ran ticket
commands by hand, racing the controller that reopened it. A merged ticket whose only open box was
"run the installer" (0364) asked the generic three-way question. The brief makes the stop
readable where it is announced, and the dispositions make the common outcomes one answer in one
transaction. Whether a ticket is a code change, and whether a box is met, stay an agent's
judgement in prose; TypeScript enforces what the brief carries, which choices exist, and what an
answer does.
