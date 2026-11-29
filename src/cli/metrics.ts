/** `orch metrics`: parse the filters, call the read model (ops/metrics.ts), print it. */
import { UsageError } from '../core/errors.ts';
import { TICKET_TYPES } from '../core/tickets.ts';
import { JOB_MODES } from '../core/workflow.ts';
import { type Dist, type Metrics, metrics } from '../ops/metrics.ts';
import type { Store } from '../storage/client.ts';
import { oneOf } from './args.ts';

export const METRICS_HELP = `Usage: orch metrics [--repo <path|identity|name>] [--since <date>] [--until <date>]
                    [--type ${TICKET_TYPES.join('|')}] [--mode ${JOB_MODES.join('|')}] [--json]

Factory-level measurements computed from what orch already records. Read-only. Every metric's
definition, source, and denominator is in docs/metrics.md.

  --repo    Only that repository's jobs, resolved as orch ticket list --repo does
  --since   Only jobs that finished at or after this instant
  --until   Only jobs that finished before this instant; the unfinished count is then derived
            for that instant instead of read from the job rows
  --type    Only jobs whose ticket has this type (a job without a ticket matches none)
  --mode    Only jobs of this mode

A date is an ISO date (2026-11-28, UTC midnight) or datetime (2026-11-28T02:15:00Z). Rates,
medians, and P90s (nearest rank) are over jobs finished in [since, until) and carry "n of m":
n samples measured out of m that should have one. A value with no sample prints n/a, never 0.
--since does not apply to the unfinished count, which is a point in time.
`;

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

function instant(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined;
  if (!ISO.test(value) || Number.isNaN(Date.parse(value))) {
    throw new UsageError(`${flag} must be an ISO date or datetime, such as 2026-11-28`);
  }
  return new Date(value).toISOString();
}

export function runMetrics(
  store: Store,
  args: string[],
  o: { repo?: string; since?: string; until?: string; type?: string; mode?: string },
): Metrics {
  if (args.length > 0)
    throw new UsageError(`Unexpected argument ${args[0] ?? ''}\n\n${METRICS_HELP}`);
  const since = instant(o.since, '--since');
  const until = instant(o.until, '--until');
  if (since !== undefined && until !== undefined && since >= until) {
    throw new UsageError('--since must be before --until');
  }
  return metrics(store, {
    repo: o.repo,
    since,
    until,
    type: oneOf(o.type, TICKET_TYPES, '--type'),
    mode: oneOf(o.mode, JOB_MODES, '--mode'),
  });
}

function dur(ms: number | null): string {
  if (ms === null) return 'n/a';
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 3_600_000) return `${(ms / 60_000).toFixed(1)}m`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

const n = String;
const dist = (d: Dist) =>
  `median ${dur(d.medianMs)}, P90 ${dur(d.p90Ms)} (${n(d.n)} of ${n(d.of)})`;
const counts = (m: Record<string, number>) =>
  Object.keys(m).length === 0
    ? 'none'
    : Object.entries(m)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k} ${n(v)}`)
        .join(', ');

export function formatMetrics(m: Metrics): string {
  const f = m.filters;
  const filters = Object.entries(f).flatMap(([k, v]) => (v == null ? [] : [`${k}=${v}`]));
  const v = m.verification;
  const rate = m.unattended.rate === null ? 'n/a' : `${(m.unattended.rate * 100).toFixed(1)}%`;
  return [
    `Filters: ${filters.length ? filters.join(' ') : 'none (whole history)'}`,
    `Finished jobs: ${n(m.jobs.finished)} (${n(m.jobs.completed)} completed, ${n(m.jobs.cancelled)} cancelled, ${n(m.jobs.controllerRun)} controller-run)`,
    '',
    `Unattended completion: ${n(m.unattended.n)} of ${n(m.unattended.of)} (${rate})`,
    `  interventions (jobs per cause): ${counts(m.unattended.interventions)}`,
    `Creation to merge: ${dist(m.timeToMerge)}`,
    '',
    'Stages:',
    ...m.stages.flatMap((s) => [
      `  ${s.stage}: ${n(s.visits)} visits, ${n(s.repeats)} repeats`,
      `    per visit: ${dist(s.perVisit)}`,
      `    per job:   ${dist(s.perJob)}`,
    ]),
    `CI wait: ${dist(m.ciWait)}`,
    '',
    `Base integration: ${dist(m.integration.time)}`,
    `  by outcome: ${counts(m.integration.byStatus)}`,
    `Verification runs: ${n(v.runs)}, ${n(v.failed)} failed`,
    `  duration: ${dist(v.duration)}`,
    `  flaky by rule: ${counts(v.flaky.byRule)} (${n(v.flaky.covered)} of ${n(v.flaky.of)} runs recorded since flags began)`,
    `  reused: not recorded (${n(v.reused.covered)} covered)`,
    '',
    `Dependency wait (ticket): ${dist(m.dependencyWait.ticket)}`,
    `Dependency wait (job):    ${dist(m.dependencyWait.job)}`,
    '',
    `Unfinished jobs ${m.unfinished.at === null ? 'now' : `at ${m.unfinished.at} (derived)`}: ${n(m.unfinished.total)}${f.since === null ? '' : ' (--since does not apply)'}`,
    `  by stage: ${counts(m.unfinished.byStage)}`,
  ].join('\n');
}
