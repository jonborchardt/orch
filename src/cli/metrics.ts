/** `orch metrics`: parse the filters, call the read model (ops/metrics.ts), print it. */
import { UsageError } from '../core/errors.ts';
import type { OutcomeSide } from '../core/corrective-tickets.ts';
import { displayPath } from '../core/paths.ts';
import { INTERRUPTION_KINDS } from '../core/interruption.ts';
import { INTERVENTION_CLASSES } from '../core/intervention.ts';
import { TICKET_TYPES } from '../core/tickets.ts';
import { JOB_MODES } from '../core/workflow.ts';
import {
  type BaseCost,
  COMPANY_GROUPS,
  type CompanyJobs,
  type CompanyRuns,
  type CorrectiveRates,
  type Cost,
  type Dist,
  LOAD_BUCKETS,
  type Metrics,
  metrics,
  OVERLAP_GROUPS,
  parseWindow,
  type Per100,
  SPLIT_GROUPS,
} from '../ops/metrics.ts';
import { UNKNOWN_CAUSE } from '../ops/repeat-causes.ts';
import type { Store } from '../storage/client.ts';
import { oneOf } from './args.ts';

export const METRICS_HELP = `Usage: orch metrics [--repo <alias|path|identity>] [--since <date>] [--until <date>]
                    [--type ${TICKET_TYPES.join('|')}] [--mode ${JOB_MODES.join('|')}]
                    [--build <commit prefix>] [--max-in-flight 1|2|3|4] [--json]

Factory-level measurements computed from what orch already records. Read-only. Every metric's
definition, source, and denominator is in docs/metrics.md.

  --repo    Only that repository's jobs, resolved as orch ticket list --repo does
  --since   Only jobs that finished at or after this instant
  --until   Only jobs that finished before this instant; the unfinished count is then derived
            for that instant instead of read from the job rows
  --type    Only jobs whose ticket has this type (a job without a ticket matches none)
  --mode    Only jobs of this mode
  --build   Only controller runs of builds whose commit starts with this prefix, and only jobs
            a controller of such a build ran
  --max-in-flight
            Only controller runs whose maxJobsInFlight was this, and only jobs such a run gave
            a Claude session; a run or job recorded before the setting existed counts as 1

Controller sessions come from each controller slot's session log. --type and --mode do not
apply to them (a run has no ticket type or job mode), so under either the delivered rate puts a
narrowed numerator over unfiltered active hours; the output says so. Child time is the part of
a run's active time a Claude child was running, from runner.session events matched by session id;
no-child time is the rest. Child wait is the time a job needing a child waited for the slot.

Queue liveness and Recovery read the same runs as Controller sessions (so --type and --mode do
not apply), with the session logs' wait and take lines. Liveness: the time of empty-queue waits,
the part of it a ticket was eligible, the runs that ended with an eligible ticket, and the
tickets that sat ready over 24 hours (the ten longest; --json has all). Recovery: one line per
interruption (a run end not coded finished or discarded, or a limit wait waited out) with the
jobs it affected, the stage time redone, the jobs that duplicated a cancelled one, and what
continued the run after how many commands. A value with no evidence prints unknown, never 0.

A date is an ISO date (2026-11-28, UTC midnight) or datetime (2026-11-28T02:15:00Z). Rates,
medians, and P90s (nearest rank) are over jobs finished in [since, until) and carry "n of m":
n samples measured out of m that should have one. A value with no sample prints n/a, never 0.
The three by-company blocks group verification runs and controller-run jobs by the Claude
children of other jobs alive beside them (alone, other-repo, same-repo; the last two also by the
number of live children), and merged deliveries by whether another job merged under them, also
by maxJobsInFlight; what was recorded before that evidence existed is in "of"
only. Corrective tickets per 100 merged jobs count recorded causes (orch ticket cause).
Effort against actual compares each ticket's effort (days of 24 hours) with its merged job's
start-to-completion time, with the median and nearest-rank P70 per effort value.
--since does not apply to the unfinished count, which is a point in time.
`;

function maxInFlight(value: string | undefined): 1 | 2 | 3 | 4 | undefined {
  const v = oneOf(value, ['1', '2', '3', '4'], '--max-in-flight');
  return v === undefined ? undefined : (Number(v) as 1 | 2 | 3 | 4);
}

export function runMetrics(
  store: Store,
  args: string[],
  o: {
    repo?: string;
    since?: string;
    until?: string;
    type?: string;
    mode?: string;
    build?: string;
    'max-in-flight'?: string;
  },
): Metrics {
  if (args.length > 0)
    throw new UsageError(`Unexpected argument ${args[0] ?? ''}\n\n${METRICS_HELP}`);
  const { since, until } = parseWindow(o.since, o.until, '--');
  if (o.build === '') throw new UsageError('--build needs a commit prefix');
  return metrics(store, {
    repo: o.repo,
    since,
    until,
    type: oneOf(o.type, TICKET_TYPES, '--type'),
    mode: oneOf(o.mode, JOB_MODES, '--mode'),
    build: o.build,
    maxInFlight: maxInFlight(o['max-in-flight']),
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

const pct = (r: number | null) => (r === null ? 'n/a' : `${(r * 100).toFixed(1)}%`);
const num = (x: number | null) => (x === null ? 'n/a' : x.toFixed(2));
const cost = (c: Cost) => `${n(c.count)}, ${dur(c.ms)} (${n(c.n)} of ${n(c.of)} timed)`;

function formatSessions(m: Metrics): string[] {
  const s = m.sessions;
  const ignored =
    s.filtersIgnored.length === 0 ? '' : ` (--${s.filtersIgnored.join(' and --')} not applied)`;
  if (s.runs === null || s.ends === null || s.rows === null || s.child === null) {
    return [`Controller sessions: n/a, no controller slot resolves for ${s.unresolved.join(', ')}`];
  }
  return [
    `Controller sessions: ${n(s.count)} (${n(s.runs.count)} runs, ${n(s.runs.open)} open), active ${dur(s.activeMs)}${ignored}`,
    `  covered from: ${s.coverageFrom ?? 'no session log entry'}`,
    `  ends: ${n(s.ends.count)}; by code: ${counts(s.ends.byCode)}`,
    `  ends by reason: ${counts(s.ends.byReason)}`,
    `  child time: ${dur(s.child.ms)}, no child ${dur(s.child.noChildMs)}, of active ${dur(s.child.activeMs)} (${n(s.child.runs.n)} of ${n(s.child.runs.of)} runs, ${n(s.child.events.n)} of ${n(s.child.events.of)} events)`,
    ...s.rows.map(
      (r) =>
        `  run ${r.startedAt} to ${r.endedAt ?? 'open'}: session ${r.session ?? 'none'}, build ${r.build ?? 'none'}, ${r.mode}, ${displayPath(r.scope ?? 'every repository')}, active ${dur(r.activeMs)}, child ${dur(r.childMs)}, no child ${dur(r.noChildMs)}, ended ${r.code ?? 'n/a'}`,
    ),
  ];
}

/** Printed for a null in the queue blocks: nothing recorded says, which is not 0. */
const UNKNOWN = 'unknown';
const knownDur = (ms: number | null) => (ms === null ? UNKNOWN : dur(ms));
const knownNum = (x: number | null) => (x === null ? UNKNOWN : n(x));
const UNTAKEN_SHOWN = 10;
const slot = (r: { slot: string | null; session: string | null }) =>
  `slot ${displayPath(r.slot ?? 'every repository')}, session ${r.session ?? 'none'}`;
const list = (xs: readonly (string | number)[]) => (xs.length === 0 ? 'none' : xs.join(', '));
/** Repeat causes: `unknown` last, then most repeats first, then by name. */
const byCause = ([a, x]: [string, Cost], [b, y]: [string, Cost]) =>
  Number(a === UNKNOWN_CAUSE) - Number(b === UNKNOWN_CAUSE) ||
  y.count - x.count ||
  a.localeCompare(b);

function formatLiveness(m: Metrics): string[] {
  const l = m.liveness;
  if (l === null) {
    return [
      `Queue liveness: n/a, no controller slot resolves for ${m.sessions.unresolved.join(', ')}`,
    ];
  }
  const ignored =
    l.filtersIgnored.length === 0 ? '' : ` (--${l.filtersIgnored.join(' and --')} not applied)`;
  const u = l.untaken;
  return [
    `Queue liveness: covered from ${l.coverageFrom ?? 'no take line'}${ignored}`,
    `  idle in queue waits: ${knownDur(l.idle.ms)}, with an eligible ticket ${knownDur(l.idle.eligibleMs)} (${n(l.idle.n)} of ${n(l.idle.of)} waits covered)`,
    ...l.idle.waits.map(
      (w) =>
        `    wait ${w.from} to ${w.to}, ${slot(w)}: ${dur(w.ms)}, eligible ${knownDur(w.eligibleMs)}; tickets ${w.tickets === null ? UNKNOWN : list(w.tickets)}`,
    ),
    `  runs ended with an eligible ticket: ${n(l.ends.rows.length)} (${n(l.ends.n)} of ${n(l.ends.of)} ends covered); by code: ${counts(l.ends.byCode)}`,
    ...l.ends.rows.map(
      (r) =>
        `    end ${r.at}, ${slot(r)}: ${r.code ?? 'unrecorded'}, ${r.reason ?? 'no reason'}; ${n(r.tickets.length)} tickets: ${list(r.tickets)}`,
    ),
    `  ready over ${n(u.thresholdMs / 3_600_000)} hours and not taken: ${n(u.count)} spans, median ${dur(u.medianMs)}, P90 ${dur(u.p90Ms)}${u.count > UNTAKEN_SHOWN ? ` (the ${n(UNTAKEN_SHOWN)} longest)` : ''}`,
    ...u.rows
      .slice(0, UNTAKEN_SHOWN)
      .map(
        (r) =>
          `    ticket ${n(r.ticket)} (${r.repo}): ${r.from} to ${r.to ?? 'still ready'}, ${dur(r.ms)}; ready by ${r.readyBecause}, ended by ${r.endedBy ?? 'nothing yet'}`,
      ),
    `  limits: ${l.limits}`,
  ];
}

function formatRecovery(m: Metrics): string[] {
  const r = m.recovery;
  if (r === null) {
    return [`Recovery: n/a, no controller slot resolves for ${m.sessions.unresolved.join(', ')}`];
  }
  const kinds = INTERRUPTION_KINDS.filter((kind) => r.byKind[kind] !== undefined);
  return [
    `Recovery: ${n(r.count)} interruptions; by kind: ${list(kinds.map((kind) => `${kind} ${n(r.byKind[kind] ?? 0)}`))}`,
    `  covered from: ${r.coverageFrom ?? 'no take line'}`,
    `  lost work: ${knownDur(r.lost.ms)} (${n(r.lost.n)} of ${n(r.lost.of)} known); duplicated jobs: ${knownNum(r.duplicated.jobs)} (${n(r.duplicated.n)} of ${n(r.duplicated.of)} known); most commands to continue: ${knownNum(r.maxCommands)}`,
    ...r.rows.map(
      (i) =>
        `  ${i.at} ${i.kind} (${i.code ?? 'unrecorded'}), ${slot(i)}: jobs ${i.jobs === null ? UNKNOWN : list(i.jobs)}; lost ${knownDur(i.lostMs)}, duplicated ${knownNum(i.duplicated)}; continued by ${i.continuedBy ?? UNKNOWN} after ${knownDur(i.gapMs)}, commands ${knownNum(i.commands)}`,
    ),
  ];
}

function formatAttribution(m: Metrics): string[] {
  const a = m.attribution;
  const weeks = Object.entries(a.trend);
  return [
    `Incidents by class (per controller-run job): ${INTERVENTION_CLASSES.map(
      (k) => `${k} ${n(a.byClass[k].incidents)} (${num(a.byClass[k].perJob)})`,
    ).join(', ')}`,
    `Incidents by cause${a.byCause.length === 0 ? ': none' : ':'}`,
    ...a.byCause.map((c) => {
      const r = c.resolution;
      return `  ${c.cause} (${c.class}): ${n(c.incidents)}; repos ${list(c.repos)}; stages ${list(c.stages)}; choices ${counts(r.choices)}, unchanged ${n(r.unchanged)}, unresolved ${n(r.unresolved)}; corrective tickets ${list(c.correctiveTickets)}; jobs ${list(c.jobs)}`;
    }),
    `Incident trend (by finish week, UTC Monday)${weeks.length === 0 ? ': none' : ':'}`,
    ...weeks.map(([week, by]) => `  ${week}: ${counts(by)}`),
    ...formatOutcomes(m),
  ];
}

const side = (s: OutcomeSide) => `${n(s.incidents)} in ${n(s.jobs)} jobs (${num(s.rate)})`;

function formatOutcomes(m: Metrics): string[] {
  const { outcomes, unattendedTrend } = m.attribution;
  const weeks = Object.entries(unattendedTrend);
  return [
    `Corrective outcome (incidents before and after each linked ticket's first merge)${outcomes.length === 0 ? ': none' : ':'}`,
    ...outcomes.map(
      (o) =>
        `  ${o.cause} (${o.class}), ticket ${n(o.ticket)}, fixed ${o.fixedAt ?? 'not merged'}: before ${side(o.before)}, after ${side(o.after)}; ${o.verdict}${o.alongside.length === 0 ? '' : `, alongside ${o.alongside.join(', ')}`}`,
    ),
    `Unattended trend (by finish week, UTC Monday; incidents raw/adjusted)${weeks.length === 0 ? ': none' : ':'}`,
    ...weeks.map(([week, w]) => {
      const classes = INTERVENTION_CLASSES.filter((k) => w.byClass[k].raw > 0).map(
        (k) => `${k} ${n(w.byClass[k].raw)}/${n(w.byClass[k].adjusted)}`,
      );
      return `  ${week}: unattended ${n(w.unattended.n)} of ${n(w.unattended.of)}, adjusted ${n(w.adjusted.n)} of ${n(w.adjusted.of)} (${n(w.adjusted.excluded)} excluded); ${classes.length === 0 ? 'no incidents' : classes.join(', ')}`;
    }),
  ];
}

function formatCosts(m: Metrics): string[] {
  const d = m.delivered;
  const c = m.costs;
  const i = m.interventions;
  const split = m.buildSplit;
  const load = m.failureByLoad;
  return [
    `Delivered tickets: ${n(d.tickets)} (${d.covered === null ? 'n/a' : n(d.covered)} covered), ${num(d.perActiveHour)} per active hour over ${num(d.activeHours)} active hours${m.sessions.filtersIgnored.length > 0 ? ' (active hours unfiltered)' : ''}`,
    `  base integration: ${cost(c.integration)}`,
    `  re-verification after a base move: ${cost(c.reverification)}; local runs skipped after a clean base merge: ${n(m.skippedRuns)}`,
    `  repeat visits: ${cost(c.repeats)}`,
    ...Object.entries(c.repeatsByCause)
      .sort(byCause)
      .map(([k, v]) => `    ${k}: ${cost(v)}`),
    `  discarded work (jobs): ${cost(c.discarded)}`,
    `  failed verification runs: ${n(c.failedRuns.failed)} of ${n(c.failedRuns.of)}, flaky ${n(c.failedRuns.flaky)}`,
    `  intervention events: ${n(c.interventions.count)} (${n(c.interventions.covered)} with a source)`,
    `Interventions: ${n(i.events)} events over ${n(i.finishedJobs)} finished jobs, ${num(i.perFinishedJob)} per job (${n(i.covered)} of ${n(i.events)} with a source)`,
    `  by source: ${
      Object.keys(i.bySource).length === 0
        ? 'none'
        : Object.entries(i.bySource)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${k} ${n(v.events)} (${num(v.perFinishedJob)} per job)`)
            .join(', ')
    }`,
    `  by choice: ${counts(i.byChoice)}`,
    `Build split (${n(split.n)} of ${n(split.of)} build visits): agent ${dur(split.agentMs)}, verification ${dur(split.executionMs)}, waiting for verification ${dur(split.waitMs)}`,
    `Verification wait: ${dist(m.verificationWait)}`,
    `Failure by load (${n(load.n)} of ${n(load.of)} runs with a load): ${LOAD_BUCKETS.map(
      (b) =>
        `${b} ${n(load.buckets[b].failed)} of ${n(load.buckets[b].runs)} (${pct(load.buckets[b].rate)})`,
    ).join(', ')}`,
  ];
}

const per100 = (r: Per100) =>
  `${n(r.n)} of ${n(r.of)} (${r.per100 === null ? 'n/a' : r.per100.toFixed(1)})`;
const rates = (r: CorrectiveRates) =>
  `confirmed ${per100(r.confirmed)}, confirmed or inferred ${per100(r.confirmedOrInferred)}`;
const groups = (label: string, g: Record<string, CorrectiveRates>) =>
  Object.keys(g).length === 0
    ? [`  ${label}: none`]
    : [`  ${label}:`, ...Object.entries(g).map(([k, r]) => `    ${k}: ${rates(r)}`)];

function formatCorrectives(m: Metrics): string[] {
  const c = m.correctives;
  return [
    `Corrective tickets per 100 merged jobs (${n(c.mergedJobs)} merged): ${rates(c)}`,
    `  suspected: ${n(c.suspected)} (not counted)`,
    ...groups('by category', c.byCategory),
    ...groups('by ticket type', c.byType),
    ...groups('by merge week (UTC Monday)', c.byPeriod),
  ];
}

function formatOverlap(m: Metrics): string[] {
  return [
    'Overlap (merged deliveries another job merged under, by maxJobsInFlight):',
    ...OVERLAP_GROUPS.map((k) => {
      const g = m.overlap[k];
      return `  ${k}: ${n(g.recorded)} of ${n(g.merged)} merged; shared files ${per100(g.shared)}, unreadable ${n(g.unreadable)}; conflicts ${n(g.conflicts)}, material merges ${n(g.material)}, repeated stages ${n(g.repeated)}`;
    }),
  ];
}

function baseCost(label: string, g: BaseCost, covered: number): string {
  if (g.jobs === null || g.reverificationTimed === null) return `  ${label}: n/a`;
  const t = g.reverificationTimed;
  return `  ${label}: ${n(g.jobs)} of ${n(covered)} jobs; per job: expected reopens ${num(g.expectedReopens)}, re-verifications ${num(g.reverifications)} taking ${dur(g.reverificationMs)} (${n(t.n)} of ${n(t.of)} timed), conflicts ${num(g.conflicts)}, material merges ${num(g.materialMerges)}, repeated stages ${num(g.repeatedStages)}, corrective tickets ${num(g.correctives)}`;
}

/** The three readings by company (docs/metrics.md "Company"); a group with no covered member is n/a. */
function formatCompany(m: Metrics): string[] {
  const f = m.failureByCompany;
  const d = m.deliveredByCompany;
  const c = m.sharedBaseCost;
  const runs = (label: string, g: CompanyRuns, of: number, what: string) =>
    g.runs === null || g.failed === null || g.changed === null || g.flaky === null
      ? `${label}: n/a`
      : `${label}: ${n(g.runs)} of ${n(of)} runs; failed ${n(g.failed)} of ${n(g.runs)}, changed ${what} ${n(g.changed)} of ${n(g.runs)}, flaky ${g.flaky.n === null ? 'n/a' : n(g.flaky.n)} of ${n(g.flaky.covered)} covered runs`;
  const jobs = (label: string, g: CompanyJobs, of: number) =>
    g.jobs === null || g.delivered === null
      ? `${label}: n/a`
      : `${label}: ${n(g.jobs)} of ${n(of)} jobs; ${num(g.perChildHour)} delivered per child hour (${n(g.delivered)} tickets over ${num(g.childHours)} child hours)`;
  return [
    `Verification failure by company (${n(f.n)} of ${n(f.of)} runs with other children's repositories recorded; the rest not recorded):`,
    ...COMPANY_GROUPS.map((k) => runs(`  ${k}`, f.groups[k], f.n, 'group')),
    `Delivered per child hour by company (${n(d.n)} of ${n(d.of)} controller-run jobs with other children's repositories recorded on every child; manual jobs not counted):`,
    ...COMPANY_GROUPS.map((k) => jobs(`  ${k}`, d.groups[k], d.n)),
    c.coverageFrom === null
      ? `Shared-base cost per delivered job (${n(c.n)} of ${n(c.of)} deliveries; the store has no job.overlap event, so none is recorded):`
      : `Shared-base cost per delivered job (${n(c.n)} of ${n(c.of)} deliveries merged since ${c.coverageFrom}; the rest not recorded):`,
    baseCost('another job merged under', c.mergedUnder, c.n),
    baseCost('no other job merged under', c.notMergedUnder, c.n),
    'Verification failure beside other children, by number of live children (the larger of the two points; out of the group):',
    ...SPLIT_GROUPS.flatMap((k) => {
      const g = f.groups[k];
      return Object.entries(g.byChildren).map(([x, v]) =>
        runs(`  ${k} ${x}`, v, g.runs ?? 0, 'number'),
      );
    }),
    "Delivered per child hour beside other children, by number of live children (a job at its children's largest; out of the group):",
    ...SPLIT_GROUPS.flatMap((k) => {
      const g = d.groups[k];
      return Object.entries(g.byChildren).map(([x, v]) => jobs(`  ${k} ${x}`, v, g.jobs ?? 0));
    }),
    'Shared-base cost per delivered job by maxJobsInFlight:',
    ...OVERLAP_GROUPS.flatMap((k) => [
      baseCost(`${k}, another job merged under`, c.byMaxInFlight[k].mergedUnder, c.n),
      baseCost(`${k}, no other job merged under`, c.byMaxInFlight[k].notMergedUnder, c.n),
    ]),
  ];
}

function formatEffort(m: Metrics): string[] {
  return [
    `Effort against actual (merged ticket jobs, start to completion)${m.effort.length === 0 ? ': none' : ':'}`,
    ...m.effort.map(
      (r) =>
        `  ${n(r.effort)} (${n(Number(r.estimateHours.toFixed(1)))}h): median ${dur(r.medianMs)}, P70 ${dur(r.p70Ms)} (${n(r.n)} of ${n(r.m)}), ${n(r.within)} within the estimate`,
    ),
  ];
}

export function formatMetrics(m: Metrics): string {
  const f = m.filters;
  const filters = Object.entries(f).flatMap(([k, v]) => (v == null ? [] : [`${k}=${String(v)}`]));
  const v = m.verification;
  const rate = m.unattended.rate === null ? 'n/a' : `${(m.unattended.rate * 100).toFixed(1)}%`;
  return [
    `Filters: ${filters.length ? filters.join(' ') : 'none (whole history)'}`,
    `Finished jobs: ${n(m.jobs.finished)} (${n(m.jobs.completed)} completed, ${n(m.jobs.cancelled)} cancelled, ${n(m.jobs.controllerRun)} controller-run)`,
    '',
    `Unattended completion: ${n(m.unattended.n)} of ${n(m.unattended.of)} (${rate})`,
    `Adjusted unattended completion: ${n(m.unattended.adjusted.n)} of ${n(m.unattended.adjusted.of)} (${pct(m.unattended.adjusted.rate)}), ${n(m.unattended.adjusted.excluded)} excluded (every incident inherently-human)`,
    `  interventions (jobs per cause): ${counts(m.unattended.interventions)}`,
    ...formatAttribution(m),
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
    `  rerun under load: ${n(v.rerunUnderLoad.runs)}, ${n(v.rerunUnderLoad.passed)} passed on the rerun`,
    '',
    `Dependency wait (ticket): ${dist(m.dependencyWait.ticket)}`,
    `Dependency wait (job):    ${dist(m.dependencyWait.job)}`,
    '',
    `Unfinished jobs ${f.until == null ? 'now' : `at ${f.until} (derived)`}: ${n(m.unfinished.total)}${f.since === null ? '' : ' (--since does not apply)'}`,
    `  by stage: ${counts(m.unfinished.byStage)}`,
    '',
    ...formatSessions(m),
    `Child wait: ${dist(m.childWait)}`,
    '',
    ...formatLiveness(m),
    '',
    ...formatRecovery(m),
    '',
    ...formatCosts(m),
    '',
    ...formatOverlap(m),
    '',
    ...formatCompany(m),
    '',
    ...formatCorrectives(m),
    '',
    ...formatEffort(m),
  ].join('\n');
}
