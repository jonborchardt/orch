/** `orch gh ...` handlers: GitHub operations through the gh CLI. */
import { UsageError } from '../core/errors.ts';
import { describeRepo } from '../git/repo.ts';
import {
  ensureDraftPr,
  issue,
  prStatus,
  pushBranch,
  reconcileCi,
  refreshed,
  resolveRepo,
} from '../ops/github.ts';
import { refreshPr } from '../ops/merge.ts';
import type { Store } from '../storage/client.ts';
import { authFrom, need } from './args.ts';

export interface GhOptions {
  token?: string;
  revision?: string;
  repo?: string;
  title?: string;
  'body-file'?: string;
  record?: boolean;
  session?: string;
  force?: boolean;
}

export const GH_HELP = `Usage: orch gh <command> [options]

  repo [--repo <path>]                GitHub repository for a checkout (identity, default branch)
  issue <ref> [--repo <path>]         Show an issue (#N, N, or URL) of the checkout's repository
  push <job-id>                       Push the job branch to origin (sets upstream; never force).
                                      "skipped" in the output names the run that stands when the
                                      head is pushed without a local run of its own (base-merge-ci)
  pr create <job-id> --body-file <md> [--title <t>]
                                      Create a draft PR, or reuse the existing one (pr stage only)
  pr status <job-id> [--record [--session <name>] [--force]]
                                      PR state and CI rollup; recorded on the job when --token is given.
                                      --record needs no token: on a finished job or one in needs-human
                                      it re-reads the PR as the dashboard's Refresh PR does, and a PR a
                                      person merged on GitHub is recorded on a finished job (merge
                                      commit, verified or not) and closes the job's ticket when no
                                      checklist item is unchecked. It never merges
  ci <job-id>                         Reconcile CI for the PR head (ci stage): record GitHub's verdict for
                                      that exact commit; failing checks save logs and rework, checks that
                                      cannot run escalate, pending checks wait for the next call; a
                                      passing verdict completes the job and marks the draft PR ready

gh must be installed and authenticated (gh auth login). Nothing here merges or force-pushes;
merge a completed job with orch job merge or the dashboard's Merge.
`;

export function runGh(store: Store, args: string[], o: GhOptions, env = process.env): unknown {
  const [cmd, ...rest] = args;
  const auth = authFrom(o, env);
  switch (cmd) {
    case 'repo': {
      const repo = describeRepo(o.repo ?? process.cwd());
      return resolveRepo({ repo: repo.identity, repoPath: repo.root });
    }
    case 'issue':
      return issue(need(rest[0], '<ref>', GH_HELP), o.repo ?? process.cwd());
    case 'push':
      return pushBranch(store, need(rest[0], '<job-id>', GH_HELP), auth);
    case 'ci':
      return reconcileCi(store, need(rest[0], '<job-id>', GH_HELP), auth);
    case 'pr': {
      const [sub, id] = rest;
      if (sub === 'create') {
        return ensureDraftPr(store, need(id, '<job-id>', GH_HELP), {
          ...auth,
          title: o.title,
          bodyFile: need(o['body-file'], '--body-file <md>', GH_HELP),
        });
      }
      if (sub === 'status') {
        const job = need(id, '<job-id>', GH_HELP);
        if (!o.record) return prStatus(store, job, auth);
        if (o.token !== undefined) {
          throw new UsageError('orch gh pr status takes --record or --token, not both.');
        }
        // A name of its own per process, as orch job merge takes one.
        const session = o.session ?? `orch-refresh-${String(process.pid)}`;
        return refreshed(store, job, refreshPr(store, job, { session, force: o.force }));
      }
      throw new UsageError(`Usage: orch gh pr create|status <job-id>\n\n${GH_HELP}`);
    }
    case undefined:
      throw new UsageError(GH_HELP);
    default:
      throw new UsageError(`Unknown gh command: ${cmd}\n\n${GH_HELP}`);
  }
}
