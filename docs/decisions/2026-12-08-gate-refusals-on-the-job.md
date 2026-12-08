# A refused gate is recorded on the job

Ticket 0041.

**Decision.** When `addArtifact`, `recordVerdict`, or `transitionGuarded(..., 'complete')` in
`src/ops/gates.ts` refuses with an exit-1 error (`ValidationError` or `WorkflowError`), the one
wrapper `recordingRefusal` there writes a `gate.refused` event on the job with `command`
(`artifact add`, `review record`, `transition complete`), `stage` (the job's stage when the
command was authorized), and `message` (the error's text, verbatim), then rethrows the error
unchanged. The event is written through `recordEvent` with the caller's own auth, in its own
transaction after the refusal, because the refused mutation's transaction rolled back. A refusal
of ownership (`OwnershipError`, `NotFoundError`) means the caller holds no lease, so nothing is
written; usage and tool errors are not refusals and are not recorded. If the event cannot be
written, the original refusal is still what the command reports. `orch job events` and the
dashboard's Events tab show it; nothing else names it.

**Why.** A session that was refused could still claim it registered the artifact, and the job's
history had nothing to contradict it. What a session tried and was refused is part of the job's
record, not only of a transcript.

**Limits.** Evidence only, like `runner.session`: no rule, metric, attribution, retake, mail, or
board blocker reads it. Recording it bumps the revision and renews the lease like any event, so a
dashboard action posted with the older revision must re-read. The message is orch's own gate text
and is not scrubbed; a session looping on one refusal writes one event per attempt. `orch gh ci`,
`orch job artifact resync`, and the non-`complete` transition actions are not covered; adding one
is one more call to the same wrapper.
