/**
 * `orch start | do | stop | status | resume`: the foreground factory controller (decision
 * 2026-11-21-foreground-factory-runner). start, do, and resume run until the session ends;
 * stop and status are one-shot.
 */
import { resolve } from 'node:path';

import { UsageError } from '../core/errors.ts';
import { displayPath, displayPaths, findProjectRoot } from '../core/paths.ts';
import { parseTicketId, ticketKey } from '../core/tickets.ts';
import {
  type ControllerStatus,
  handOff,
  HANDOFF_ENV,
  type HandoffLaunch,
  IDLE_NEXT,
  resumeSession,
  type RunnerStatus,
  runnerStatus,
  type RunSummary,
  startSession,
  stopSession,
} from '../ops/run.ts';
import { choiceLine } from '../ops/actions.ts';
import { describeBase, newJobBase } from '../ops/repo.ts';
import { formatSummary } from '../ops/run-report.ts';
import { questionSections } from '../ops/tickets.ts';
import { openStoreWithBackup } from '../ops/backup.ts';

export const RUN_COMMANDS = ['start', 'do', 'stop', 'status', 'resume'] as const;

export const RUN_HELP = `Usage: orch start [repo | --repo <alias|path>] | do <ticket-id> [--fast] | stop [next] [--repo <alias|path>]
     | status | resume [--force] [--repo <alias|path>]

The factory controller: a foreground process that takes ready tickets from the global queue, runs
each one's job with the /factory skill in a headless Claude Code session (claude -p), reads CI,
merges through orch job merge's operation, and goes on to the next ticket. It runs only while this
command runs; nothing is left behind when it exits. One controller per repository may run at a
time, each in its own terminal and each one ticket at a time (a repository-scoped start with
maxJobsInFlight 2 to 4 may hold that many tickets in flight, with one Claude child unless
maxChildren for the repository says up to 4, never above maxJobsInFlight); a controller for the
whole queue runs alone.

  start           Work the whole queue, best ready ticket first, one at a time. A ticket whose job
                  needs a person, or whose merge only a person can unblock, is released, passed
                  over for the session, and reported at the end with its next step. Ends when no ready ticket is left, a stop was requested, or a ticket could
                  not be finished (blocked, a retry budget spent): it reports that ticket and
                  stops rather than start unrelated work
  start repo      The same, only for the repository containing the current directory
  start --repo <alias|path>
                  The same, only for the repository containing <path>, or with that alias
                  (orch repo list shows every repository's alias). Run one per repository,
                  in two terminals, to work two repositories at once. Only a repository-scoped
                  start (start repo, start --repo) honours maxJobsInFlight and maxChildren above
                  1 (both opt-in, in your factory.json, default 1): a whole-queue start and do
                  ignore them, keep one job in flight and one Claude child, and say so at start
  do <ticket-id>  One ticket, to its outcome: start its job, or continue the unfinished one, or
                  merge the completed one. Refused while a controller covers the ticket's
                  repository
  do <ticket-id> --fast
                  The same, but a job it creates is a fast job: one agent builds, then PR, CI,
                  merge; no spec, simplify, review, or approval. For small, low-risk tickets you
                  pick; a change to factory.json, CI, test configuration, dependencies, or tests
                  it disables is refused and escalates. An unfinished job keeps its own mode
  stop next       Ask the controller to exit once the current ticket has reached its outcome; no
                  further ticket is started. Kept across an interruption
  stop            End the current execution now: the Claude session is terminated and the job is
                  kept as it is (never cancelled) for orch resume. With no controller alive,
                  discards an interrupted session instead
  stop [next] --repo <alias|path>
                  The same for that repository's controller. Without --repo, stop acts on the
                  one live controller, else on the one interrupted session; with several it
                  lists them and exits 2
  status          Each controller that is running or was interrupted, its ticket and job, what it
                  waits on, pending stop requests, and what happens next; first, each of the
                  session's jobs waiting for a person, with a dashboard link per choice
  resume          Continue an interrupted session: same scope, same ticket and job, same stop
                  request. Refused while the Claude process of the dead controller may still be
                  running (--force: that PID is another program now). With several interrupted
                  sessions, --repo <alias|path> names the one

The merge opt-in (orch factory config merge enable --repo <alias|path>) decides only whether orch
merges: without it the controller runs the ticket to a ready PR with CI passing and stops at
needs-human / not-authorized, leaving the merge to a person's Merge on the dashboard. Only a merge
of the CI-verified head that closes the ticket counts as done.
Exit status: 0 unless a ticket ended blocked, refused, or waiting for a person.
`;

export interface RunCliOptions {
  json?: boolean | undefined;
  force?: boolean | undefined;
  /** `orch do --fast` only. */
  fast?: boolean | undefined;
  /** `--repo <alias|path>` of start, stop, and resume: the controller of that repository. */
  repo?: string | undefined;
}

function controllerLines(s: ControllerStatus): string[] {
  const lines = [
    `controller  ${s.state}${s.pid === null ? '' : ` (PID ${String(s.pid)})`}, ${s.scope}`,
  ];
  if (s.mode !== null) {
    lines.push(
      `session     ${s.mode === 'ticket' ? 'one ticket' : `queue, ${displayPath(s.repo ?? 'every repository')}`}, ` +
        `started ${s.startedAt ?? '?'}`,
    );
  }
  // One ticket in flight is `current`, printed as it always was; two are listed in admission order.
  for (const c of s.inFlight.length > 1 ? s.inFlight : s.current === null ? [] : [s.current]) {
    lines.push(`ticket      ${c.ticket}${c.pick === null ? '' : ` (pick ${c.pick})`}`);
    if (c.job !== null) {
      lines.push(`job         ${c.job} ${c.stage ?? '?'}/${c.status ?? '?'} (${c.repo ?? '?'})`);
    }
    if (c.waiting !== null) lines.push(`waiting on  ${c.waiting}`);
    if (c.childPid !== null) {
      lines.push(`claude      PID ${String(c.childPid)}${c.childAlive ? '' : ' (exited)'}`);
    }
  }
  if (s.base !== null) lines.push(`base        new jobs get ${describeBase(s.base)}`);
  if (s.wait !== null) lines.push(`wait        ${s.wait.reason}, until ${s.wait.until}`);
  // Only when the user set maxJobsInFlight above 1: honoured (repository queue) or ignored.
  const n = String(s.inFlight.length);
  const children = s.maxChildren ?? 1;
  if (s.maxJobsInFlight > 2 || children > 1) {
    const alive = s.inFlight.filter((e) => e.childAlive).length;
    lines.push(
      `in flight   ${n} of ${String(s.maxJobsInFlight)}, ` +
        `children ${String(alive)} of ${String(children)} (opt-in)`,
    );
  } else if (s.maxJobsInFlight === 2) lines.push(`in flight   ${n} of 2 (CI overlap, opt-in)`);
  else if (s.maxJobsInFlightIgnored !== null) {
    const kind = s.mode === 'ticket' ? 'one ticket' : 'whole queue';
    lines.push(`in flight   ${n} (${kind}: maxJobsInFlight applies to orch start --repo)`);
  }
  const after = s.inFlight.length > 1 ? 'after these tickets' : 'after the current ticket';
  const stops = [s.stop.next ? after : '', s.stop.now ? 'now' : ''];
  lines.push(`stop        ${stops.filter(Boolean).join(', ') || 'not requested'}`);
  lines.push(`next        ${s.next}`);
  return lines;
}

export function formatStatus(s: RunnerStatus): string {
  // One block per controller, headed by its scope; with none, the idle one.
  const lines =
    s.controllers.length === 0
      ? ['controller  idle', `next        ${IDLE_NEXT}`]
      : s.controllers.flatMap(controllerLines);
  if (s.last !== null) {
    lines.push(
      `last ended  ${s.last.at}: ${s.last.reason} ` +
        `(${String(s.last.completed)} of ${String(s.last.attempted)} completed, ${s.last.scope})`,
    );
  }
  if (s.build?.stale) lines.push(`build       ${s.build.message}`);
  // The user's jobCheckouts: where each repository's ticket jobs are created, or why not.
  for (const c of s.jobCheckouts) {
    lines.push(
      `jobs from   ${c.repo}: ${displayPath(c.path)}` +
        (c.refused === null ? '' : ` (refused: it ${c.refused}; no ticket job is created)`),
    );
  }
  // What waits for a person comes first, with a link per choice; the internal detail follows.
  const waiting = s.waiting.flatMap((w) => [
    `needs you   ${ticketKey(w.ticketId)}: ${w.needed}`,
    ...w.brief.map((l) => `              ${l}`),
    `              job ${w.jobId}`,
  ]);
  // A job parked on other tickets needs nobody: it continues once they are done.
  const parked = s.parked.map(
    (p) =>
      `waiting on  ${p.on.map(ticketKey).join(', ')}: ticket ${ticketKey(p.ticketId)} ` +
      `(job ${p.jobId}); no person needed`,
  );
  // A job the open session passed over and will not take again.
  const notTaken = s.notTaken.map(
    (n) => `not taken   ticket ${ticketKey(n.ticketId)} (job ${n.jobId}): ${n.reason}`,
  );
  // Open questions of every repository, whatever the controllers are doing.
  return [
    ...waiting,
    ...parked,
    ...notTaken,
    ...lines,
    ...needsSection(s.needs),
    ...questionSections(s.questions),
  ].join('\n');
}

/** `orch status`'s Waiting on you: each `needsYou` item's fields as computed, nothing derived. */
function needsSection(needs: RunnerStatus['needs']): string[] {
  if (needs.length === 0) return [];
  return [
    '',
    `Waiting on you (${String(needs.length)})`,
    ...needs.flatMap((n) => [
      `${n.kind}  ${n.ref} ${n.title} (${n.repo})`,
      ...[
        ...(n.ticket === null ? [] : [`ticket ${n.ticket}`]),
        ...(n.prUrl === null ? [] : [`PR ${n.prUrl}`]),
        n.text,
        ...n.choices.map((c) => choiceLine({ ...c, recommended: false })),
        ...n.remaining.map((r) => `[ ] ${r}`),
        ...n.finish.map((f) => (f.command === null ? f.label : `${f.label}: ${f.command}`)),
        ...(n.kind === 'question' ? [`orch ticket show ${n.ref}`] : []),
      ].map((l) => `     ${l}`),
    ]),
  ];
}

/**
 * Exit 1 when the session left a ticket that needs a person or was interrupted run-wide; a
 * requested stop is not a failure.
 */
export function summaryExitCode(s: RunSummary): number {
  return s.blocked > 0 || s.interrupted ? 1 : 0;
}

interface RunnerResult {
  text: string;
  data: unknown;
  exitCode: number;
  /** Already written to the terminal (a handoff): the caller prints nothing more. */
  printed?: boolean;
  handoff?: RunSummary['handoff'];
}

/**
 * One controller command. A session that halted on a rebuilt `orch` is handed to the new build
 * once its store is closed and its lock released: the parent's summary is printed (to stderr
 * under --json, so stdout is the child's one object), and the child's exit code is returned.
 */
export async function runRunner(
  command: (typeof RUN_COMMANDS)[number],
  args: string[],
  o: RunCliOptions,
  launch?: HandoffLaunch,
): Promise<RunnerResult> {
  const r = await runOnce(command, args, o);
  const handoff = r.handoff;
  if (handoff === undefined) return r;
  if (o.json) console.error(JSON.stringify(displayPaths(r.data), null, 2));
  else console.log(r.text);
  const exitCode = await handOff(handoff, { json: o.json, log: progress(o), launch });
  return { text: '', data: null, exitCode, printed: true };
}

/** Progress goes to stderr under --json, so stdout stays one object. */
const progress =
  (o: RunCliOptions) =>
  (line: string): void => {
    if (o.json) process.stderr.write(line + '\n');
    else console.log(line);
  };

async function runOnce(
  command: (typeof RUN_COMMANDS)[number],
  args: string[],
  o: RunCliOptions,
): Promise<RunnerResult> {
  const [arg, extra] = args;
  const noMore = (unexpected: string | undefined) => {
    if (unexpected !== undefined) {
      throw new UsageError(`Unexpected argument: ${unexpected}\n\n${RUN_HELP}`);
    }
  };
  if (o.fast && command !== 'do') {
    throw new UsageError(`--fast belongs to orch do <ticket-id> only\n\n${RUN_HELP}`);
  }
  if (o.repo !== undefined && (command === 'do' || command === 'status')) {
    throw new UsageError(`--repo belongs to orch start, stop, and resume\n\n${RUN_HELP}`);
  }
  // The mark of a rebuilt controller's hand-off: read once and removed, so no Claude session this
  // process starts inherits it.
  const handoff = process.env[HANDOFF_ENV] === '1';
  Reflect.deleteProperty(process.env, HANDOFF_ENV);
  const store = openStoreWithBackup();
  try {
    if (command === 'status') {
      noMore(arg);
      const status = runnerStatus(store, { base: newJobBase });
      return { text: formatStatus(status), data: status, exitCode: 0 };
    }
    if (command === 'stop') {
      noMore(extra);
      if (arg !== undefined && arg !== 'next') {
        throw new UsageError(`Usage: orch stop [next] [--repo <alias|path>]\n\n${RUN_HELP}`);
      }
      const which = arg === 'next' ? 'next' : 'now';
      const stopped = stopSession(store, which, undefined, undefined, o.repo);
      return { text: stopped.message, data: stopped, exitCode: 0 };
    }

    // The long-running commands.
    const log = progress(o);
    const stop = new AbortController();
    const abort = () => {
      stop.abort();
    };
    process.on('SIGINT', abort);
    process.on('SIGTERM', abort);
    try {
      const opts = { log, signal: stop.signal };
      let summary: RunSummary;
      if (command === 'resume') {
        noMore(arg);
        summary = await resumeSession(store, { force: o.force, repo: o.repo, handoff }, opts);
      } else if (command === 'do') {
        noMore(extra);
        if (arg === undefined) {
          throw new UsageError(`Usage: orch do <ticket-id> [--fast]\n\n${RUN_HELP}`);
        }
        summary = await startSession(
          store,
          { mode: 'ticket', ticket: parseTicketId(arg), fast: o.fast },
          opts,
        );
      } else {
        noMore(extra);
        if (arg !== undefined && arg !== 'repo') {
          throw new UsageError(`Usage: orch start [repo]\n\n${RUN_HELP}`);
        }
        if (arg === 'repo' && o.repo !== undefined) {
          throw new UsageError(
            `Give orch start repo or --repo <alias|path>, not both\n\n${RUN_HELP}`,
          );
        }
        // `startSession` resolves the path to its repository's controller slot (`runnerScope`).
        const repo =
          o.repo !== undefined
            ? resolve(o.repo)
            : arg === 'repo'
              ? findProjectRoot(process.cwd())
              : null;
        if (repo === undefined) {
          throw new UsageError('orch start repo must be run inside a Git repository.');
        }
        summary = await startSession(store, { mode: 'queue', repo }, opts);
      }
      return {
        text: formatSummary(summary),
        data: summary,
        exitCode: summaryExitCode(summary),
        handoff: summary.handoff,
      };
    } finally {
      process.off('SIGINT', abort);
      process.off('SIGTERM', abort);
    }
  } finally {
    store.close();
  }
}
