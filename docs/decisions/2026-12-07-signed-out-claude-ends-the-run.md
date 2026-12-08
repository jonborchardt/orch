# A signed-out Claude ends the run

**Decision.** When a controller's Claude child exits on a signed-out, revoked, or expired
credential (`claudeSignedOut` in `src/core/claude-limit.ts`, read like `claudeLimit`: the stderr
tail always, `result.result` only when the result is an error, never the transcript), `launchOnce`
in `src/ops/run.ts` ends the ticket `blocked` with the stop code `claude-signed-out` at once,
before the limit and outage check and before the exit is counted as idle. The code is in
`RUN_ENDING_CODES` (decision 2026-11-30-narrowed-run-ending-outcomes) and in `RESUMABLE_CODES`:
the session stays unfinished with the ticket in flight, and after `claude /login` an
`orch resume` continues the same job. Its cause is `claude-login` in `core/intervention.ts`,
class `external`, with no corrective-ticket template.

**Why.** A lapsed login fails every launch on every ticket the same way, so it is the machine's
failure, not the ticket's. Before this, the exit looked like an idle one: after
`MAX_IDLE_LAUNCHES` the ticket ended `no-progress`, and a queue run walked every ticket to the
same end. It ends the run rather than waiting like a limit or an outage, because nothing clears
it until a person signs in; a wait would only spend the bound. It is its own cause, apart from
`claude-service`, because the step is a person's sign-in, not the service recovering, and it is
not routable: orch cannot build a fix for it, so it never files a corrective ticket.

**Limits.** The forms are the ones Claude Code is known to print ("Failed to authenticate",
"OAuth token ... revoked|expired", `authentication_error`, "Invalid API key", "Please run
/login", "401" near "unauthorized"); "401" alone never matches. A form missed here falls back to
an ordinary idle exit, as before.
