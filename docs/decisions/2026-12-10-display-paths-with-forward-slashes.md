# Paths a person may copy are printed with forward slashes on Windows

Ticket 0449.

**Decision.** `displayPath` in `src/core/paths.ts` is the one way to show a filesystem path: on
Windows every `\` becomes `/` (Windows accepts both, Git Bash eats `\` as an escape); on other
platforms the path is unchanged, since `\` is a file-name character there. `displayPaths` applies
it to each string of output data that is, as a whole, an absolute Windows path (drive or UNC), and
leaves every other string alone, including text that merely contains a path. It runs once at each
output boundary: `print` in `src/cli/output.ts` (text and `--json`), the controller commands' own
JSON write in `src/cli/run.ts`, and `send` in `src/server/http.ts` (every `/api` response, so the
dashboard and the commands it composes get the display form too).

Prose orch composes for a person (a suggested command, a labelled line, a reason, a `next` text,
an error message) calls `displayPath` where it interpolates a path, because a path inside a
sentence is never a whole value the boundary could recognise. That prose is in display form from
the moment it is composed, also when it is afterwards recorded: the controller's `reason` and
`next` on `runner.stopped` events, the session results of the runner-state files, and the mail
report. Events and session files written before the change keep their native text; nothing
rewrites them.

Path-valued data stays native: database columns and event payload fields whose value is a path
(`repoPath`, `worktreePath`, `artifactDir`, `commonDir`), slot scope keys and path fields of the
runner-state files, `canonicalPath` and `localRepoKey` inputs, and every argument handed to Git,
`gh`, Node, or a child process. Text orch did not compose (ticket bodies, notes, artifacts, check
logs, quoted Git or `gh` stderr) is never rewritten.

**Why.** Every suggested command is meant to be copied, and on Windows each one had to be fixed by
hand before Git Bash would run it. Converting only for display keeps storage, comparison, and
hashing unchanged (a slot key hashed from a converted scope would move controller slots), and a
forward-slashed path given back to orch (`--repo`, `--path`, a dashboard filter) resolves to the
same place. Leaving `--json` and `/api` native was rejected: the request names them, and the
`/factory` skill only hands those values back to `orch`, Git, or Node, which accept `/`. One
consequence is accepted: a job stopped before the upgrade with a native-path reason may record one
more `runner.stopped` for the same cause, since `sameStop` compares the text; nothing decides from
reason text.
