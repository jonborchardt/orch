# A question orch asks a person makes sense on its own

Extends 2026-12-05-question-tickets-carry-a-brief and 2026-12-01-agent-filed-ticket-eligibility.
Ticket 0510.

**Decision.** A question must be answerable without opening the code, the job, or a review file.
Ticket 0508 was the counter-example: an agent filed it with an empty body, and its held brief said
`Asked: <title>` and `Needs: held as a question: ...`, which repeated the title and explained
orch's hold rule instead of what was wrong and what each answer does. No schema change.

1. _An agent's filing says what was seen._ `agentWhat` in `src/core/tickets.ts` refuses an
   `agent` filing (exit 1, nothing filed) whose body has no `## What`, an empty one, or one
   without an example, naming the missing part and showing the expected shape: what was seen with
   an example, the change proposed, and why it is needed. `fileTicket` runs it after the
   duplicate check, so an agent is told to note an existing ticket before being told to rewrite
   a body. A person's and orch's filings are unchanged.
2. _An example is the word `example`._ `hasExample` checks that "for example, ..." or an
   `Example:` line is there. Code cannot judge whether the example is good, or whether `## What`
   names a change and a reason; the agent prose asks for all three and a person reads the result.
   Any backticked value or digit was the alternative rule and is no harder to game.
3. _`--asks` carries an example._ `briefFields` refuses an `asks` without one, for
   `orch ticket brief` and `orch ticket add --type question` alike: the command has no provenance
   to tell a person from an agent, and the ticket asks it of every question. Briefs orch writes
   itself (a held filing, a split hold, the needs-human `question` answer) do not pass through
   `briefFields` and are not checked.
4. _A held filing asks its `## What`._ Its brief's `asks` is the `## What` on one line, `needs` is
   `Build this as a <type>, or drop it?`, and the new optional `why` field holds the hold's reason
   alone (`agentFiling` returns it as `hold`), shown as `Why you're asked:`. `why` lives in the
   `ticket.brief` payload and is absent on older briefs, which are not back-filled.
5. _Every option says what it leads to._ `FinishOption.outcome` is one display line on every
   option with a button, written by `questionOptions` (which takes the ticket's priority for the
   retype line) and `finishOptions`; `optionLine` prints it, so `orch ticket show`, `questionLines`,
   and `finishLines` carry it, and the ticket page shows it beside each button. The page's
   split-and-hold button, which is the split option with its hold box ticked, has its own line.
   Outcomes are text only: no option, route, or operation is added.
6. _The page links where a held agent ticket came from._ `TicketDetail.originArtifact` is the
   origin job's registered artifact for the ticket's role, the first registered at or after the
   ticket was created (a review lists what it filed), else the latest. It is a heuristic over
   artifact rows; the job link is always there when it misses.

**Why.** A person deciding a question from the dashboard or a mail had to reconstruct what the
agent saw. Asking for the observation and an example at filing time, where the agent has it,
costs one section; reconstructing it later costs a session.
