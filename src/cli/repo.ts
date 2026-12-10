/** `orch repo pause|resume`: hold or release a repository's open tickets (ops/tickets.ts). */
import { UsageError } from '../core/errors.ts';
import { resumeCommand } from '../core/tickets.ts';
import { loadConfig } from '../ops/factory.ts';
import { pauseMessage, pauseRepositoryAt, type RepoPause } from '../ops/tickets.ts';
import type { Store } from '../storage/client.ts';

export const REPO_HELP = `Usage: orch repo pause [<repo>] [--json]
       orch repo resume [<repo>] [--json]

  pause [<repo>]    Pause the repository: every open ticket of it is blocked with the reason
                    "repository paused", so no controller takes it and orch do and orch ticket
                    start refuse it. Tickets filed while it is paused are held too. Pause stops
                    only new work: jobs already in progress, and a controller's current ticket,
                    run to their outcome (PR, CI, merge). Nothing is stopped, cancelled, or
                    signalled; use orch stop to stop a controller.
  resume [<repo>]   Lift the pause: its open tickets can be started again.

<repo> is a path inside the repository (absolute, or with a separator or a leading dot), or a
repository identity in full, such as github.com/owner/name, that a ticket, a job, the merge
opt-in, or a pause already names; a last segment alone is not accepted. Without <repo> it is the
repository containing the current directory. Both commands may be repeated. An unknown
repository exits 3 and changes nothing.
`;

export function runRepo(store: Store, args: string[], cwd: string): RepoPause {
  const [sub, repo, ...extra] = args;
  if ((sub !== 'pause' && sub !== 'resume') || extra.length > 0) {
    throw new UsageError(`Unknown or missing repo command\n\n${REPO_HELP}`);
  }
  return pauseRepositoryAt(store, repo, sub === 'pause', cwd, () => loadConfig(store).mergeRepos);
}

/** The text output: what the state means, and for a pause the command that lifts it. */
export const formatRepoPause = (r: RepoPause): string =>
  pauseMessage(r) + (r.paused ? ` Resume with ${resumeCommand(r.repo)}.` : '');
