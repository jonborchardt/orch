/** `orch verify ...` handlers: run the repository's verification policy and read the evidence. */
import { UsageError } from '../core/errors.ts';
import { HISTORY_DAYS } from '../core/flake-history.ts';
import { BUSY_CPU, BUSY_CPU_TIMED_OUT, pct } from '../core/verification.ts';
import {
  backfillFailures,
  failureHistory,
  showVerification,
  type TestHistory,
  verifyJob,
} from '../ops/verify.ts';
import type { Store } from '../storage/client.ts';
import { authFrom, int, need } from './args.ts';
import { renderTable } from './output.ts';

export interface VerifyOptions {
  token?: string;
  revision?: string;
  repo?: string;
  test?: string;
  days?: string;
}

export const VERIFY_HELP = `Usage: orch verify <job-id> [--token <t>]
       orch verify show <job-id>
       orch verify history [--repo <alias|path|identity>] [--test <text>] [--days <N>]
       orch verify backfill

  <job-id>        Run every verification command from the effective policy (factory.json at the
                  merge base, or the policy a human accepted) inside the job's clean worktree,
                  in order, stopping at the first failed required check. Records the run, each
                  check (command, cwd, exit code, duration, output log and hash), the commit, and
                  the policy fingerprint. Exit 1 when a required check fails or no policy exists.
                  When the latest run passed and is still valid for this clean HEAD and policy,
                  it is returned as is (reused: true) and nothing runs. In pr and ci, on a
                  head the opted-in base-merge-ci rule asks no run for (a clean base merge that
                  touched none of the job's files), nothing runs either: "skipped" names the run
                  that stands, and status and run id are that run's, for the commit before the
                  merge (skipped.fromHead), not for HEAD: reused stays false, since no run
                  is valid for HEAD, and "hint" says so in a sentence. A failed run also records
                  the failing tests its logs name (Vitest, Playwright). A run that fails on a
                  busy machine (CPUs ${pct(BUSY_CPU)} busy at its start, another Claude session beside it, or
                  a check timed out at ${pct(BUSY_CPU_TIMED_OUT)}) is rerun once before the command returns, if the
                  worktree is still clean at the same commit: both runs are recorded, the result
                  is the second one's, and "rerun" names the first run and the reason.
  show <job-id>   The latest run and whether it is still valid for HEAD (read-only).
  history         The tests that failed in verification runs over the last --days (default
                  ${String(HISTORY_DAYS)}), across jobs, most failures first, with a class: baseline
                  (failed in a job with no commits), intermittent (failed where the job did not
                  change it and the same tree also passed), regression-candidate (every failing
                  job changed it or its subject), unknown. --test keeps tests whose
                  "file > name" contains the text; --repo must name a repository a job was
                  created in (exit 3 otherwise). Read-only; a class is a label and no gate
                  reads it.
  backfill        Record the failing tests of every earlier failed run from its saved logs. Runs
                  whose logs are gone are skipped; rows already recorded are left alone.

Verification never runs in the initiating checkout, never runs commands from job text, and
refuses a worktree with uncommitted changes.
`;

export interface VerifyOutcome {
  result: unknown;
  exitCode: number;
  /** The text rendering, when it is not the generic one. */
  text?: string;
}

/** `filter` is the --repo and --test given, so an empty result names what matched nothing. */
function formatHistory(
  rows: readonly TestHistory[],
  days: number,
  filter: { repo?: string | undefined; test?: string | undefined } = {},
): string {
  if (rows.length === 0) {
    const scope =
      `in the last ${String(days)} day(s)` +
      (filter.repo === undefined ? '' : ` for --repo ${filter.repo}`);
    return filter.test === undefined
      ? `No failing tests recorded ${scope}.`
      : `No recorded failing test matches --test "${filter.test}" ${scope}.`;
  }
  return renderTable([
    ['FAILS', 'JOBS', 'CLASS', 'LAST', 'REPO', 'CHECK', 'TEST'],
    ...rows.map((r) => [
      String(r.failures),
      String(r.jobs),
      r.class,
      r.lastFailedAt.slice(0, 10),
      r.repo,
      r.check,
      r.name ? `${r.file} > ${r.name}` : r.file,
    ]),
  ]);
}

export function runVerify(
  store: Store,
  args: string[],
  o: VerifyOptions,
  env = process.env,
): VerifyOutcome {
  const [first, second] = args;
  if (first === undefined) throw new UsageError(VERIFY_HELP);
  if (first === 'show') {
    const status = showVerification(store, need(second, '<job-id>', VERIFY_HELP));
    return { result: status ?? { configured: false, reason: 'job has no worktree' }, exitCode: 0 };
  }
  if (second !== undefined)
    throw new UsageError(`Unexpected argument: ${second}\n\n${VERIFY_HELP}`);
  if (first === 'history') {
    const days = int(o.days, '--days', 1) ?? HISTORY_DAYS;
    const rows = failureHistory(store, { repo: o.repo, test: o.test, days });
    return { result: rows, exitCode: 0, text: formatHistory(rows, days, o) };
  }
  if (first === 'backfill') {
    const r = backfillFailures(store);
    return {
      result: r,
      exitCode: 0,
      text:
        `Read ${String(r.runs)} failed run(s): added ${String(r.added)} failing test(s), ` +
        `skipped ${String(r.skipped)} run(s) with no saved log.`,
    };
  }
  const result = verifyJob(store, first, authFrom(o, env), {
    onWait: (message) => process.stderr.write(message + '\n'),
  });
  return { result, exitCode: result.status === 'passed' ? 0 : 1 };
}
