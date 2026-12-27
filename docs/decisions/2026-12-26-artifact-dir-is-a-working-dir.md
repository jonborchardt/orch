# A controller session gets its job's artifact directory as a working directory; a second miss is `artifact-write-denied`

Ticket 0693. Three factory jobs stopped at `needs-human` because a reviewer or the approver had
reached its verdict but did not write its result file; a person resumed the stage and the second
attempt wrote it.

Finding: the controller starts `claude -p` in the job's worktree with `--permission-mode auto`
and only `Bash(...)` rules. The artifact directory (`jobArtifactDir(id)`) is outside the worktree,
and no rule or working directory covers it, so every Write there was decided per call by auto
mode's classifier, which sometimes refused it. `orch install` writes no permission settings, and
orch passes no path rule, so neither the installer nor the Windows path form is the cause.

Decision:

- `runChild` in `src/ops/run.ts` appends `--add-dir <jobArtifactDir(job.id)>` (native path) after
  `runnerArgsFor`'s arguments, whatever `runnerClaudeArgs`, `extraAllowedTools`, and
  `repoAllowedTools` say, like the additions of decision 2026-11-28-scoped-agent-permissions.
  `launchClaude`'s `--name` closes the variadic list. It is one directory, that job's own, where
  the coordinator and builder already write; not a blanket `Write`/`Edit` rule, a path rule, or a
  permission bypass. The gates still validate every artifact, and `check-readonly` still guards
  the worktree. If a real run still shows a denial, the next step is an explicit
  `Edit(<dir>/**)` rule, where the Windows path form would matter; not built now.
- The factory skill launches a reviewer or the approver that finished without its file once more
  with the same prompt; after a second miss it escalates with `--cause artifact-write-denied`.
  The coordinator never writes another agent's file. Only these agents are retried, as the ticket
  names them. The retry is session behaviour orch cannot observe, so it is prose; the cause code
  is the enforced part.
- `artifact-write-denied` is `recoverable`, not `system-defect`: a resume with an unchanged head
  resolves it and nothing about the job needs a decision; the denial comes from Claude Code's
  classifier, not from orch recording something wrongly.
