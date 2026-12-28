/** `orch repo list|pause|resume`: repository aliases, and holding a repository's open tickets. */
import { UsageError } from '../core/errors.ts';
import { displayPath } from '../core/paths.ts';
import { resumeCommand } from '../core/tickets.ts';
import { loadConfig } from '../ops/factory.ts';
import { listRepoAliases, type RepoAliasRow, resolveRepoArg } from '../ops/repo.ts';
import { pauseMessage, pauseRepositoryAt, type RepoPause } from '../ops/tickets.ts';
import type { Store } from '../storage/client.ts';
import { renderTable } from './output.ts';

export const REPO_HELP = `Usage: orch repo list [--json]
       orch repo pause [<repo>] [--json]
       orch repo resume [<repo>] [--json]

  list              Every repository orch knows (from its tickets, jobs, pauses, and the merge
                    and base-merge-ci opt-ins) with its alias, identity, and checkout.
  pause [<repo>]    Pause the repository: every open ticket of it is blocked with the reason
                    "repository paused", so no controller takes it and orch do and orch ticket
                    start refuse it. Tickets filed while it is paused are held too. Pause stops
                    only new work: jobs already in progress, and a controller's current ticket,
                    run to their outcome (PR, CI, merge). Nothing is stopped, cancelled, or
                    signalled; use orch stop to stop a controller.
  resume [<repo>]   Lift the pause: its open tickets can be started again.

Every repository orch knows gets a short alias by itself: the last segment of its identity
(github.com/owner/my-app is my-app), numbered (my-app2, my-app3) when an older repository has
it already. An alias never changes. Every --repo accepts it, in any case.

<repo> is an alias, a path inside the repository (absolute, or with a separator or a leading
dot), or a repository identity in full, such as github.com/owner/name, that a ticket, a job, the
merge opt-in, or a pause already names. Without <repo> it is the repository containing the
current directory. Both commands may be repeated. An unknown repository exits 3 and changes
nothing.
`;

export function runRepo(store: Store, args: string[], cwd: string): RepoPause | RepoAliasRow[] {
  const [sub, repo, ...extra] = args;
  if (sub === 'list' && repo === undefined) return listRepoAliases(store);
  if ((sub !== 'pause' && sub !== 'resume') || extra.length > 0) {
    throw new UsageError(`Unknown or missing repo command\n\n${REPO_HELP}`);
  }
  const value = repo === undefined ? undefined : resolveRepoArg(store, repo, cwd, 'identity');
  return pauseRepositoryAt(store, value, sub === 'pause', cwd, () => {
    const config = loadConfig(store);
    return [...config.mergeRepos, ...config.baseMergeCiRepos];
  });
}

/** The text output: what the state means, and for a pause the command that lifts it. */
export const formatRepoPause = (r: RepoPause): string =>
  pauseMessage(r) + (r.paused ? ` Resume with ${resumeCommand(r.repo)}.` : '');

/** `orch repo list` as aligned columns. */
export function formatRepoList(rows: readonly RepoAliasRow[]): string {
  if (rows.length === 0) return 'No repository is known yet.';
  return renderTable([
    ['ALIAS', 'IDENTITY', 'CHECKOUT'],
    ...rows.map((r) => [r.alias, r.repo, r.checkout === null ? '-' : displayPath(r.checkout)]),
  ]);
}
