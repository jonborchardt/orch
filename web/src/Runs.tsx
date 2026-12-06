import {
  Alert,
  Box,
  LinearProgress,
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
import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  MergedTicketRow,
  RunsHeadline,
  RunsView,
  TokenCounts,
  TrustRow,
} from '../../src/server/types.ts';
import { errorText, fetchRepos, fetchRuns } from './api.ts';
import { elapsedCell, w, weight } from './format.ts';
import { Pick } from './TicketDetail.tsx';

export const UNAVAILABLE = 'Unavailable';

/**
 * Fetch now and every `refreshMs` while the tab is visible; the last good value stays shown. A
 * null fetcher polls nothing. A response from a superseded fetcher is dropped. `error` is the raw
 * rejection, cleared by the next good response; `reload()` resolves to the fresh value, or null.
 * `updatedAt` is the time of the latest good response, null before the first.
 */
export function usePolled<T>(
  fetcher: (() => Promise<T>) | null,
  refreshMs: number,
): {
  data: T | null;
  error: unknown;
  loading: boolean;
  updatedAt: number | null;
  reload: () => Promise<T | null>;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [inFlight, setInFlight] = useState(0);
  const current = useRef(fetcher);
  const reload = useCallback(async () => {
    if (!fetcher) return null;
    setInFlight((n) => n + 1);
    try {
      const d = await fetcher();
      if (current.current !== fetcher) return null;
      setData(d);
      setError(null);
      setUpdatedAt(Date.now());
      return d;
    } catch (err) {
      if (current.current === fetcher) setError(err);
      return null;
    } finally {
      setInFlight((n) => n - 1);
    }
  }, [fetcher]);
  useEffect(() => {
    current.current = fetcher;
    if (!fetcher) return;
    void reload();
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, refreshMs);
    return () => {
      clearInterval(timer);
    };
  }, [fetcher, reload, refreshMs]);
  return { data, error, loading: inFlight > 0, updatedAt, reload };
}

/** Loading bar before the first answer, the error above whatever was last shown. */
export function Polled({
  label,
  error,
  loaded,
  children,
}: {
  label: string;
  /** Raw, as `usePolled` returns it. */
  error: unknown;
  loaded: boolean;
  children: React.ReactNode;
}) {
  return (
    <Box sx={{ p: 2 }}>
      <Typography variant="h6" component="h1" gutterBottom>
        {label}
      </Typography>
      {error !== null && (
        <Alert severity="error" role="alert" sx={{ mb: 1 }}>
          {errorText(error)}
        </Alert>
      )}
      {loaded ? children : error === null && <LinearProgress aria-label={`Loading ${label}`} />}
    </Box>
  );
}

export const duration = (ms: number | null) => (ms === null ? UNAVAILABLE : elapsedCell(ms));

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

const PERIODS = [
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
];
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

function Headline({ headline }: { headline: RunsHeadline }) {
  return (
    <TableContainer>
      <Table aria-label="Headline metrics">
        <TableBody>
          {HEADLINE_ROWS.map(([label, key, f]) => (
            <TableRow key={label}>
              <TableCell component="th" scope="row">
                <Tooltip title={headline.definitions[key]} describeChild>
                  <Box
                    component="span"
                    tabIndex={0}
                    sx={{ cursor: 'help', textDecoration: 'underline dotted' }}
                  >
                    {label}
                  </Box>
                </Tooltip>
              </TableCell>
              <TableCell align="right">{f(headline)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

export function RunsPage({ refreshMs = 4000 }: { refreshMs?: number }) {
  const [repo, setRepo] = useState('');
  const [days, setDays] = useState('');
  const [repos, setRepos] = useState<string[]>([]);
  useEffect(() => {
    // Without the list the filter still offers every repository together.
    fetchRepos().then(setRepos, () => undefined);
  }, []);
  // The window slides: `since` is taken at each request, and is a parameter, never a shown value.
  const fetcher = useCallback(
    () =>
      fetchRuns(
        repo || undefined,
        days ? new Date(Date.now() - Number(days) * DAY_MS).toISOString() : undefined,
      ),
    [repo, days],
  );
  const { data, error } = usePolled(fetcher, refreshMs);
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
          onChange={setRepo}
          options={repos}
          all="All repositories"
          width={180}
        />
        <Pick
          size="small"
          label="Period"
          value={days}
          onChange={setDays}
          options={PERIODS}
          all="All history"
        />
      </Box>
      {data && <Headline headline={data.headline} />}
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1, mb: 3 }}>
        The period applies to the headline metrics above, by when a job finished. The tables below
        cover the whole history of the chosen repository.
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
