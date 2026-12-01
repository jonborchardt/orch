/**
 * Which earlier jobs a bug fix corrects, proposed from `git blame` (ticket 0274). For each line the
 * fix deleted or modified in a non-test file, blame at the merge's base names a commit; a commit
 * that reached the base only through a merge commit recorded in a successful `pr.merged` event
 * belongs to that event's job. The top jobs by line count are recorded on the bug ticket as
 * `inferred` causes. Blame is a candidate, not causality: a person confirms or rejects it.
 *
 * Best effort, once, from `mergeJob` after the evidence is recorded: nothing here may change a
 * merge's outcome, so every failure ends as a `cause.inference-failed` event on the fix's job.
 */
import { ValidationError } from '../core/errors.ts';
import { classifyPath } from '../core/sensitive.ts';
import { rankCauses } from '../core/tickets.ts';
import { git } from '../git/run.ts';
import type { Db, Store } from '../storage/client.ts';
import { mergeEvidence, recordEvent } from '../storage/jobs.ts';
import type { Job } from '../storage/schema.ts';
import { addTicketCause, getTicket, mergedJobs } from '../storage/tickets.ts';

interface CauseCandidate {
  job: string;
  lines: number;
  /** False when the pair already has a cause or the job did not merge before the ticket. */
  recorded: boolean;
  /** Why it was not recorded. */
  reason?: string;
}

/** Lines per job among the pre-image lines the diff `base..head` deleted or modified. */
function blameLines(
  db: Db,
  cwd: string,
  base: string,
  head: string,
): { lines: Map<string, number>; reason: string | null } {
  const lines = new Map<string, number>();
  // added <TAB> deleted <TAB> path, NUL-terminated; a binary file reads `-`.
  const stat = git(cwd, 'diff', '--no-renames', '--numstat', '-z', base, head, '--')
    .split('\0')
    .map((row) => row.split('\t'));
  const changed = stat.filter((f) => Number(f[1]) > 0).map((f) => f.slice(2).join('\t'));
  if (changed.length === 0) {
    const binary = stat.some((f) => f[1] === '-');
    return {
      lines,
      reason: binary
        ? 'the fix only adds lines or changes binary files'
        : 'the fix only adds lines',
    };
  }
  // The rule that labels a job's test changes sensitive decides what a test file is here too.
  const files = changed.filter((p) => classifyPath(p)?.kind !== 'tests');
  if (files.length === 0) return { lines, reason: 'the fix only changes lines in test files' };

  const perCommit = new Map<string, number>();
  for (const path of files) {
    const diff = git(cwd, 'diff', '--no-renames', '-U0', base, head, '--', path);
    const ranges = [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? /gm)]
      .map((m) => [m[1] ?? '', m[2] ?? '1'] as const)
      .filter(([, count]) => count !== '0')
      .flatMap(([start, count]) => ['-L', `${start},+${count}`]);
    if (ranges.length === 0) continue;
    const blame = git(cwd, 'blame', '--line-porcelain', ...ranges, base, '--', path);
    // One header per line: `<sha> <original line> <final line> [<group size>]`.
    for (const m of blame.matchAll(/^([0-9a-f]{40,64}) \d+ \d+/gm)) {
      const sha = m[1] ?? '';
      perCommit.set(sha, (perCommit.get(sha) ?? 0) + 1);
    }
  }

  const merges = new Map<string, string>();
  for (const { job } of mergedJobs(db)) {
    const commit = mergeEvidence(db, job.id)?.['mergeCommit'];
    if (typeof commit === 'string') merges.set(commit, job.id);
  }
  // The base's first-parent chain, newest first: what was on the base without any merge.
  const chain = new Map(
    git(cwd, 'rev-list', '--first-parent', base)
      .split('\n')
      .map((sha, i) => [sha, i] as const),
  );
  for (const [sha, n] of perCommit) {
    let job = merges.get(sha);
    if (job === undefined && !chain.has(sha)) {
      // The oldest commit on the chain that descends from `sha` is the one that brought it in.
      const via = git(cwd, 'rev-list', '--ancestry-path', `${sha}..${base}`)
        .split('\n')
        .filter((c) => chain.has(c))
        .reduce<string | null>(
          (old, c) => (old === null || (chain.get(c) ?? 0) > (chain.get(old) ?? 0) ? c : old),
          null,
        );
      job = via === null ? undefined : merges.get(via);
    }
    if (job !== undefined) lines.set(job, (lines.get(job) ?? 0) + n);
  }
  return {
    lines,
    reason: lines.size === 0 ? 'no changed line was last touched by a recorded merge' : null,
  };
}

/**
 * Record `inferred` causes on the bug ticket of `job`, whose verified merge of `head` onto `base`
 * was just recorded, as the holder of `token`. Writes `cause.inferred` (or
 * `cause.inference-failed`) on the job; nothing for a job without a bug ticket. Never throws.
 */
export function inferCauses(
  store: Store,
  job: Job,
  merge: { baseSha: string | null; head: string | null },
  token: string,
): void {
  try {
    if (job.ticketId === null || getTicket(store.db, job.ticketId).type !== 'bug') return;
    const ticketId = job.ticketId;
    try {
      const { baseSha, head } = merge;
      if (baseSha === null || head === null) {
        throw new ValidationError('the merge evidence names no base or no head');
      }
      // They become Git arguments: a full object id, never an option or a revision expression.
      if (![baseSha, head].every((sha) => /^[0-9a-f]{40,64}$/.test(sha))) {
        throw new ValidationError(
          'the merge evidence names a base or head that is not a commit id',
        );
      }
      const { lines, reason } = blameLines(store.db, job.repoPath, baseSha, head);
      const candidates = rankCauses(lines).map((c): CauseCandidate => {
        try {
          addTicketCause(store, ticketId, {
            job: { id: c.job },
            status: 'inferred',
            basis: `blame: ${String(c.lines)} ${c.lines === 1 ? 'line' : 'lines'}`,
            actor: 'orch',
          });
          return { ...c, recorded: true };
        } catch (err) {
          if (!(err instanceof ValidationError)) throw err;
          return { ...c, recorded: false, reason: err.message };
        }
      });
      recordEvent(store, job.id, { token }, 'cause.inferred', {
        ticketId,
        base: baseSha,
        head,
        candidates,
        ...(reason === null ? {} : { reason }),
      });
    } catch (err) {
      recordEvent(store, job.id, { token }, 'cause.inference-failed', {
        ticketId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } catch {
    // Not even the failure could be recorded; the merge stands either way.
  }
}
