# Scrub secrets from captured output and outgoing mail

Ticket 0038.

**Decision.** One pure `scrub(text)` in `src/core/scrub.ts` replaces credential-shaped text with
`[REDACTED]`, keeping the name and quotes of a `name=value` or `"name": "value"` pair so JSON
stays valid. Its patterns are written from the public token formats. It runs at four choke
points and nowhere else:

- `runCheck` in `src/ops/verify.ts`: each stream before the cap, then the assembled log (command
  line included) before it is written. This covers `orch verify` check logs, regression logs, and
  `orch init --check --run` baseline logs. `parseTestSummary` reads the scrubbed stdout.
- `collectDiagnostics` in `src/ops/github.ts`: a saved Actions job log, before the cap.
- The `runner.session` event in `src/ops/run.ts`: `stderrTail` and `result.result`, and the matched
  line in the `claude-signed-out` and `api-unreachable` stop reasons (and the outage-wait log
  line), scrubbed before it is cut. The signed-out, limit, and outage checks still read the raw exit.
- `sendReport` in `src/integrations/mail.ts`: subject and body, so every mail (job status,
  session, `orch mail report`) is covered by one call.

The dashboard serves the files from disk and needs no change.

**Why.** orch stores and serves what checks print and mails excerpts over SMTP; a credential a
check printed would otherwise sit in the data directory and leave the machine in a mail.

**Limits.** Best effort: an unknown token format, a bare `name: value`, or a short value is kept.
It labels nothing and blocks nothing; no gate, decision, or event reads its result. Not scrubbed:
artifacts and acceptance evidence files (their digests gate the merge; only their mail excerpt is
scrubbed), Claude Code transcripts (Claude writes them), other `gh` or Git error strings in event
reasons, and anything stored before this change (no backfill).
