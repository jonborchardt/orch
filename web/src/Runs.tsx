import {
  Box,
  Link,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tooltip,
  Typography,
} from '@mui/material';
import { useCallback, useEffect, useState } from 'react';

import type {
  MergedTicketRow,
  RunsHeadline,
  RunsView,
  TokenCounts,
  TrustRow,
} from '../../src/server/types.ts';
import { fetchRepos, fetchRuns } from './api.ts';
import { w, weight } from './format.ts';
import { PERIODS } from './periods.ts';
import { duration, Polled, UNAVAILABLE, usePolled } from './polled.tsx';
import { Pick } from './TicketDetail.tsx';
import { ticketHref, ticketKey } from './ticketState.ts';

const pct = (x: number | null) => (x === null ? UNAVAILABLE : `${(x * 100).toFixed(1)}%`);
const num = (x: number | null) => (x === null ? UNAVAILABLE : String(x));
const seconds = (s: number | null) => duration(s === null ? null : s * 1000);
/** A ticket's tokens as their cost weight (the Usage section's rule); Unavailable when null. */
const cost = (c: TokenCounts | null) => (c === null ? UNAVAILABLE : w(weight(c)));

const TRUST_ROWS: [string, (r: TrustRow) => string][] = [
  ['Finished jobs', (r) => String(r.finishedJobs)],
  ['Escalation rate (escalated / finished)', (r) => pct(r.escalationRate)],
  ['First-pass rate (first pass / merged)', (r) => pct(r.firstPassRate)],
  ['Rounds (median)', (r) => num(r.rounds.median)],
  ['Rounds (max)', (r) => num(r.rounds.max)],
  ['CI repairs (median)', (r) => num(r.ciRepairs.median)],
  ['CI repairs (max)', (r) => num(r.ciRepairs.max)],
  ['Elapsed (median)', (r) => duration(r.elapsedMs)],
  ['Agent time (median)', (r) => seconds(r.agentSeconds)],
  [
    'Tokens (median, plain total, not weighted)',
    (r) => (r.tokens === null ? UNAVAILABLE : w(r.tokens)),
  ],
];

const TICKET_COLUMNS: [string, (t: MergedTicketRow) => React.ReactNode][] = [
  ['Ticket', (t) => `${t.ticketKey} ${t.title}`],
  ['Job', (t) => <Link href={`#/jobs/${t.jobId}`}>{t.jobId}</Link>],
  ['Mode', (t) => t.mode],
  ['Jobs', (t) => String(t.jobCount)],
  ['Rounds', (t) => String(t.rounds)],
  ['CI repairs', (t) => String(t.ciRepairs)],
  ['Escalated', (t) => (t.escalated ? 'Yes' : 'No')],
  ['Elapsed', (t) => duration(t.elapsedMs)],
  ['Agent time', (t) => seconds(t.agentSeconds)],
  ['Weight', (t) => cost(t.tokens)],
];

function TrustTables({ data }: { data: RunsView }) {
  const recorded = data.tickets.filter((t) => t.tokens !== null).length;
  return (
    <>
      <Typography variant="subtitle1" component="h2" sx={{ mt: 3 }}>
        Trust and cost
      </Typography>
      <TableContainer>
        <Table aria-label="Trust and cost">
          <TableHead>
            <TableRow>
              <TableCell>Metric</TableCell>
              <TableCell align="right">Full</TableCell>
              <TableCell align="right">Fast</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {TRUST_ROWS.map(([k, f]) => (
              <TableRow key={k}>
                <TableCell component="th" scope="row">
                  {k}
                </TableCell>
                <TableCell align="right">{f(data.trust.full)}</TableCell>
                <TableCell align="right">{f(data.trust.fast)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
        {`Per-ticket medians and maxima cover the merged tickets with a recorded value; tokens recorded for ${String(recorded)} of ${String(data.tickets.length)} merged tickets.`}
      </Typography>
      <Typography variant="subtitle1" component="h2" sx={{ mt: 3 }}>
        Merged tickets
      </Typography>
      <TableContainer>
        <Table aria-label="Merged tickets">
          <TableHead>
            <TableRow>
              {TICKET_COLUMNS.map(([name]) => (
                <TableCell key={name}>{name}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {data.tickets.length === 0 && (
              <TableRow>
                <TableCell colSpan={TICKET_COLUMNS.length}>No merged tickets yet.</TableCell>
              </TableRow>
            )}
            {data.tickets.map((t) => (
              <TableRow key={t.jobId}>
                {TICKET_COLUMNS.map(([name, f]) => (
                  <TableCell key={name}>{f(t)}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  );
}

const DAY_MS = 86_400_000;

/** A server-computed rate with its counts. */
const rate = (x: number | null, n: number, of: number) =>
  x === null ? UNAVAILABLE : `${pct(x)} (${String(n)} of ${String(of)})`;
/** A duration, with its coverage when some samples were not recorded. */
const covered = (ms: number | null, d: { n: number; of: number }) =>
  ms === null
    ? UNAVAILABLE
    : duration(ms) + (d.n < d.of ? ` (${String(d.n)} of ${String(d.of)})` : '');

const STOPPED = 'runner-stopped';
interface Cause {
  name: string;
  n: number;
  members?: Record<string, number>;
}
/** Count descending, then name ascending, so the order holds across polls. */
const byCount = (a: Cause, b: Cause) =>
  b.n - a.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * One entry per cause, name left and count right, sorted for display only. At the top level the
 * `runner-stopped:*` causes sit under one heading, placed by their largest count; it shows no
 * total, because a job may have several causes.
 */
function Causes({ counts, nested = false }: { counts: Record<string, number>; nested?: boolean }) {
  const rows: Cause[] = [];
  const stopped: Record<string, number> = {};
  for (const [name, n] of Object.entries(counts)) {
    if (!nested && name.startsWith(`${STOPPED}:`)) stopped[name.slice(STOPPED.length + 1)] = n;
    else rows.push({ name, n });
  }
  const members = Object.values(stopped);
  if (members.length > 0) rows.push({ name: STOPPED, n: Math.max(...members), members: stopped });
  if (rows.length === 0) return 'None';
  return (
    <Box
      component="ul"
      role="list"
      sx={{
        display: nested ? 'block' : 'inline-block',
        listStyle: 'none',
        m: 0,
        p: 0,
        pl: nested ? 2 : 0,
      }}
    >
      {rows.sort(byCount).map((c) =>
        c.members ? (
          <Box component="li" key={`${c.name}:`} sx={{ textAlign: 'left' }}>
            {c.name}
            <Causes counts={c.members} nested />
          </Box>
        ) : (
          <Box
            component="li"
            key={c.name}
            sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}
          >
            <span>{c.name}</span>
            <span>{c.n}</span>
          </Box>
        ),
      )}
    </Box>
  );
}

const HEADLINE_ROWS: [
  string,
  keyof RunsHeadline['definitions'],
  (h: RunsHeadline) => React.ReactNode,
][] = [
  [
    'Unattended rate',
    'unattended',
    (h) => rate(h.unattended.rate, h.unattended.n, h.unattended.of),
  ],
  [
    'Adjusted unattended rate',
    'adjustedUnattended',
    (h) => {
      const a = h.adjustedUnattended;
      return a.rate === null
        ? UNAVAILABLE
        : `${rate(a.rate, a.n, a.of)}, ${String(a.excluded)} excluded`;
    },
  ],
  ['Interventions by cause', 'interventions', (h) => <Causes counts={h.interventions} />],
  ['Time to merge (median)', 'timeToMerge', (h) => covered(h.timeToMerge.medianMs, h.timeToMerge)],
  ['Time to merge (P90)', 'timeToMerge', (h) => covered(h.timeToMerge.p90Ms, h.timeToMerge)],
  [
    'Repeat build rate',
    'repeatBuildRate',
    (h) => rate(h.repeatBuildRate.rate, h.repeatBuildRate.repeats, h.repeatBuildRate.visits),
  ],
  [
    'Verification wait (median)',
    'verificationWait',
    (h) => covered(h.verificationWait.medianMs, h.verificationWait),
  ],
  [
    'Verification wait (P90)',
    'verificationWait',
    (h) => covered(h.verificationWait.p90Ms, h.verificationWait),
  ],
  [
    'Verification failure rate',
    'verificationFailureRate',
    (h) =>
      rate(
        h.verificationFailureRate.rate,
        h.verificationFailureRate.failed,
        h.verificationFailureRate.runs,
      ),
  ],
];

/** A label whose tooltip is its definition, shown on hover and on keyboard focus. */
function Defined({ label, definition }: { label: string; definition: string }) {
  return (
    <Tooltip title={definition} describeChild>
      <Box
        component="span"
        tabIndex={0}
        sx={{ cursor: 'help', textDecoration: 'underline dotted' }}
      >
        {label}
      </Box>
    </Tooltip>
  );
}

function Headline({ headline }: { headline: RunsHeadline }) {
  return (
    <TableContainer>
      <Table aria-label="Headline metrics">
        <TableBody>
          {HEADLINE_ROWS.map(([label, key, f]) => (
            <TableRow key={label}>
              <TableCell component="th" scope="row">
                <Defined label={label} definition={headline.definitions[key]} />
              </TableCell>
              <TableCell align="right">{f(headline)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

const CLASSES = [
  'inherently-human',
  'recoverable',
  'unnecessary',
  'system-defect',
  'external',
  'unknown',
] as const satisfies readonly (keyof RunsHeadline['incidentsByClass'])[];
const list = (xs: readonly (string | number)[]) => (xs.length === 0 ? 'None' : xs.join(', '));
type CauseRow = RunsHeadline['incidentsByCause'][number];
type Side = RunsHeadline['incidentOutcomes'][number]['before'];
const side = (s: Side) =>
  `${String(s.incidents)} in ${String(s.jobs)} jobs (${s.rate === null ? UNAVAILABLE : s.rate.toFixed(2)} per job)`;
const CAUSE_COLUMNS: [string, (c: CauseRow) => React.ReactNode][] = [
  ['Cause', (c) => c.cause],
  ['Class', (c) => c.class],
  ['Incidents', (c) => String(c.incidents)],
  ['Repositories', (c) => list(c.repos)],
  ['Stages', (c) => list(c.stages)],
  [
    'Resolution',
    (c) =>
      [
        ...Object.entries(c.resolution.choices).map(([k, v]) => `${k} ${String(v)}`),
        `unchanged ${String(c.resolution.unchanged)}`,
        `unresolved ${String(c.resolution.unresolved)}`,
      ].join(', '),
  ],
  ['Corrective tickets', (c) => list(c.correctiveTickets)],
  [
    'Jobs',
    (c) =>
      c.jobs.length === 0
        ? 'None'
        : c.jobs.map((id, i) => (
            <span key={id}>
              {i > 0 && ', '}
              <Link href={`#/jobs/${id}`}>{id}</Link>
            </span>
          )),
  ],
];

/** One table under a heading whose tooltip is its headline definition. */
function Titled({
  title,
  definition,
  head,
  rows,
  empty,
}: {
  title: string;
  definition: string;
  head: string[];
  rows: React.ReactNode[][];
  empty: string;
}) {
  return (
    <>
      <Typography variant="subtitle1" component="h2" sx={{ mt: 3 }}>
        <Defined label={title} definition={definition} />
      </Typography>
      <TableContainer>
        <Table aria-label={title}>
          <TableHead>
            <TableRow>
              {head.map((h) => (
                <TableCell key={h}>{h}</TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={head.length}>{empty}</TableCell>
              </TableRow>
            )}
            {rows.map((cells, r) => (
              <TableRow key={r}>
                {cells.map((v, i) => (
                  <TableCell key={head[i]}>{v}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </>
  );
}

/** Incidents by class, by cause (with links to their jobs), and by finish week. */
function Attribution({ headline: h }: { headline: RunsHeadline }) {
  const d = h.definitions;
  return (
    <>
      <Titled
        title="Incidents by class"
        definition={d.incidentsByClass}
        head={['Class', 'Incidents', 'Per job']}
        rows={CLASSES.map((k) => {
          const c = h.incidentsByClass[k];
          return [k, String(c.incidents), c.perJob === null ? UNAVAILABLE : c.perJob.toFixed(2)];
        })}
        empty="No incidents."
      />
      <Titled
        title="Incidents by cause"
        definition={d.incidentsByCause}
        head={CAUSE_COLUMNS.map(([name]) => name)}
        rows={h.incidentsByCause.map((c) => CAUSE_COLUMNS.map(([, f]) => f(c)))}
        empty="No incidents."
      />
      <Titled
        title="Incident trend"
        definition={d.incidentTrend}
        head={['Week (UTC Monday)', ...CLASSES]}
        rows={Object.entries(h.incidentTrend).map(([week, by]) => [
          week,
          ...CLASSES.map((k) => String(by[k])),
        ])}
        empty="No incidents."
      />
      <Titled
        title="Corrective outcome"
        definition={d.incidentOutcomes}
        head={['Cause', 'Class', 'Ticket', 'Fixed', 'Before', 'After', 'Verdict']}
        rows={h.incidentOutcomes.map((o) => [
          o.cause,
          o.class,
          <Link key="t" href={ticketHref(o.ticket)}>
            {ticketKey(o.ticket)}
          </Link>,
          o.fixedAt ?? 'Not merged',
          side(o.before),
          side(o.after),
          o.alongside.length === 0
            ? o.verdict
            : `${o.verdict}, alongside ${o.alongside.join(', ')}`,
        ])}
        empty="No linked corrective tickets."
      />
      <Titled
        title="Unattended trend"
        definition={d.unattendedTrend}
        head={[
          'Week (UTC Monday)',
          'Unattended',
          'Adjusted',
          ...CLASSES.map((k) => `${k} (raw / adjusted)`),
        ]}
        rows={Object.entries(h.unattendedTrend).map(([week, w]) => [
          week,
          `${String(w.unattended.n)} of ${String(w.unattended.of)}`,
          `${String(w.adjusted.n)} of ${String(w.adjusted.of)}, ${String(w.adjusted.excluded)} excluded`,
          ...CLASSES.map((k) => `${String(w.byClass[k].raw)} / ${String(w.byClass[k].adjusted)}`),
        ])}
        empty="No finished controller-run jobs."
      />
    </>
  );
}

/** Repository and Period (`''` all history, or a `PERIODS` value), kept in `#/runs` by App. */
export interface RunsFilters {
  repo: string;
  days: string;
}

export function RunsPage({
  refreshMs = 4000,
  filters,
  onFilters,
}: {
  refreshMs?: number;
  filters: RunsFilters;
  onFilters: (f: Partial<RunsFilters>) => void;
}) {
  const { repo, days } = filters;
  // Null until loaded; a failed request stays null, so it never resets the URL's repository.
  const [repos, setRepos] = useState<string[] | null>(null);
  useEffect(() => {
    // Without the list the filter still offers every repository together.
    fetchRepos().then(setRepos, () => undefined);
  }, []);
  // A repository the loaded list does not have (a stale or edited link) means All repositories.
  const unknownRepo = repos !== null && repo !== '' && !repos.includes(repo);
  useEffect(() => {
    if (unknownRepo) onFilters({ repo: '' });
  }, [unknownRepo]);
  // The window slides: `since` is taken at each request, and is a parameter, never a shown value.
  // The request's time is kept so the Period counts use the same `since` it sent.
  const fetcher = useCallback(() => {
    const at = Date.now();
    const since = (d: string) => new Date(at - Number(d) * DAY_MS).toISOString();
    return fetchRuns(repo || undefined, days ? since(days) : undefined).then((v) => ({
      ...v,
      since,
    }));
  }, [repo, days]);
  const { data, error } = usePolled(fetcher, refreshMs);
  // A job counts for all history if it is the repository's (Total jobs), for a period if it
  // finished inside it (the headline's cohort); no number before the first answer.
  const count = (r: string, d: string, label: string) => {
    if (!data) return label;
    const n = data.jobs.filter(
      (j) =>
        (!r || j.repo === r) && (!d || (j.finishedAt !== null && j.finishedAt >= data.since(d))),
    ).length;
    return `${label} (${String(n)})`;
  };
  const rows: [string, string][] = data
    ? [
        ['Total jobs', String(data.total)],
        ['Completed', String(data.completed)],
        ['Cancelled', String(data.cancelled)],
        ['Active', String(data.active)],
        ['Completion rate (completed / finished)', pct(data.completionRate)],
        ['Average duration (completed)', duration(data.durationMs.average)],
        ['Median duration (completed)', duration(data.durationMs.median)],
        ['Completed jobs with unknown duration', String(data.durationUnknown)],
        [
          'Completed per hour',
          data.completedPerHour === null ? UNAVAILABLE : data.completedPerHour.toFixed(2),
        ],
      ]
    : [];
  return (
    <Polled label="Runs" error={error} loaded={data !== null}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, my: 1 }}>
        <Pick
          size="small"
          label="Repository"
          value={repo}
          onChange={(v) => {
            onFilters({ repo: v });
          }}
          options={(repos ?? []).map((r) => ({ value: r, label: count(r, days, r) }))}
          all={count('', days, 'All repositories')}
          width={180}
        />
        <Pick
          size="small"
          label="Period"
          value={days}
          onChange={(v) => {
            onFilters({ days: v });
          }}
          options={PERIODS.map((p) => ({ value: p.value, label: count(repo, p.value, p.label) }))}
          all={count(repo, '', 'All history')}
        />
      </Box>
      {data && <Headline headline={data.headline} />}
      {data && <Attribution headline={data.headline} />}
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1, mb: 3 }}>
        The period applies to the headline metrics and incident tables above, by when a job
        finished. The tables below cover the whole history of the chosen repository.
      </Typography>
      <TableContainer>
        <Table aria-label="Runs">
          <TableBody>
            {rows.map(([k, v]) => (
              <TableRow key={k}>
                <TableCell component="th" scope="row">
                  {k}
                </TableCell>
                <TableCell align="right">{v}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {data && <TrustTables data={data} />}
    </Polled>
  );
}
