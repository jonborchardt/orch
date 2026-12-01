# Code decides when an agent's ticket may run

Ticket 0284. A ticket filed with `--from-job` was ready at once and sorted by the priority the
agent picked; nothing limited how many tickets a job filed or how deep agent filings chained, and
a blocker of an in-progress ticket did not take that ticket's place in the order.

**Decision.** `addTicket` applies `agentFiling` (pure, `src/core/tickets.ts`) to every `agent`
filing and to nothing else. A `bug` or `chore` keeps its type, its priority capped at the
originating ticket's and at P2. A `feature`, a job's sixth and later filings, and a filing whose
chain of agent origins (`filingDepth`) is three deep are stored as a `question`: the existing
type `blockReasons` already blocks, so no status, column, or migration is added. The reason is
`filing` in the add output and on `ticket.created`. `orderTickets` takes a ticket's effective
rank and priority from its open or in-progress dependents, so a blocker sorts where its waiter
would; stored fields are untouched.

**Narrowing.** The request says a blocker is eligible at once. A blocker is known only from the
dependency graph, after `orch job wait --on`, which runs after the ticket is filed. A blocker filed
as `feature`, or held by a limit, therefore stays a `question` and its waiting job stays parked
until a person changes the type. Making a waited-on held ticket eligible at `orch job wait` was
rejected: it would be a second write path deciding a ticket's type. The hold message tells the
agent to file a ticket its job must wait on as `bug` or `chore`.

**Why.** Holding instead of refusing keeps the record an agent found something; a person decides
whether it is work. Priority inheritance applies to any dependency, including a person's ticket a
P1 depends on, because "dependencies before dependents" already says it should run first.
`ORCH_JOB` set by hand still counts as an agent: origin is evidence, not authorization.
