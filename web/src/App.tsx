import {
  Alert,
  AppBar,
  Box,
  Button,
  Chip,
  IconButton,
  LinearProgress,
  Stack,
  SvgIcon,
  TextField,
  Toolbar,
} from '@mui/material';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';

import type { BoardRow, UsageRange } from '../../src/server/types.ts';
import { FactoryStatus } from './FactoryStatus.tsx';
import { Help } from './Help.tsx';
import { HomePage } from './Home.tsx';
import { LoadError } from './LoadError.tsx';
import { Logo } from './Logo.tsx';
import { JobBoard, parseSort, type Sort } from './JobBoard.tsx';
import { type DetailActivity, JobDetail } from './JobDetail.tsx';
import { FINISH_OPTIONS, Pick } from './TicketDetail.tsx';
import type { RunsFilters } from './Runs.tsx';
import { TICKETS, TicketsPage } from './Tickets.tsx';
import { failureText, fetchBoard, fetchRepos, fetchRunner, fetchRunning } from './api.ts';
import { type HashPage, onPage, pageParams, useHashParams } from './hashParams.ts';
import { PERIODS, RANGES } from './periods.ts';
import { usePolled } from './polled.tsx';
import { Running } from './Running.tsx';
import { tabOf } from './tabs.ts';
import { statusColor } from './theme.ts';

// Pages off the first screen are their own chunks, fetched on first visit (ticket 0380).
const TourPage = lazy(() => import('./Tour.tsx').then((m) => ({ default: m.TourPage })));
const RunsPage = lazy(() => import('./Runs.tsx').then((m) => ({ default: m.RunsPage })));
const UsagePage = lazy(() => import('./Usage.tsx').then((m) => ({ default: m.UsagePage })));
const AgentsPage = lazy(() => import('./Agents.tsx').then((m) => ({ default: m.AgentsPage })));
const ReposPage = lazy(() => import('./Repos.tsx').then((m) => ({ default: m.ReposPage })));

/**
 * The board lived at `#/` before Home (ticket 0258): a board hash with parameters there is
 * replaced (no history entry) by the same parameters under `#/jobs`. Returns the hash now.
 */
function moveLegacyBoard(): string {
  const hash = window.location.hash;
  const query = LEGACY_BOARD.exec(hash)?.[1];
  if (query === undefined || pageParams(BOARD, `#/jobs?${query}`) === null) return hash;
  window.history.replaceState(window.history.state, '', `#/jobs?${query}`);
  return window.location.hash;
}

function useHashRoute(): string {
  const [hash, setHash] = useState(moveLegacyBoard);
  useEffect(() => {
    const on = () => {
      setHash(moveLegacyBoard());
    };
    window.addEventListener('hashchange', on);
    return () => {
      window.removeEventListener('hashchange', on);
    };
  }, []);
  return hash;
}

// `?finish=<option>` (the mail's and terminal's per-option link) only opens that option's confirm
// on a ticket; the list takes its filters' query (`TICKETS` in Tickets.tsx) and never `finish`.
// Two branches: `#/tickets/<id>[?finish=<option>]` (groups 1, 2), or the list `#/tickets[?<query>]`.
const TICKETS_ROUTE = /^#\/tickets(?:\/(\d{1,9})\/?(?:\?finish=([a-z-]*))?|\/?(?:\?.*)?)$/;
const AGENTS_ROUTE = /^#\/agents\/?$/;
// The Tour is a route, not a section: Home links to it and no Sections tab is current on it.
// `#/tour/<slide-id>` opens that slide; `#/tour` and an unknown id open the first (ticket 0390).
const TOUR_ROUTE = /^#\/tour(?:\/([^/?]*))?\/?$/;
const REPOS_ROUTE = /^#\/repos(?:\/([^/?]+))?\/?$/;
const LEGACY_BOARD = /^#\/?\?(.*)$/;
// `?choose=<n>` (the mail's and terminal's per-choice link) only opens that choice's confirm;
// `?panel=acceptance` (the mail's acceptance link) scrolls to the acceptance panel.
const JOB_ROUTE =
  /^#\/jobs\/(job-[0-9a-f]{8})(?:\/([^/?]*)(?:\/([^/?]*)(?:\/([^/?]*))?)?)?(?:\?(?:choose=(\d{1,2})|panel=(acceptance)))?$/;

/** A URL part decoded; null for a malformed escape, which would otherwise throw in render. */
function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
}

/** `#/jobs/<id>[/<tab>[/<round>[/<reviewer>]]][?choose=<n>]`; an unknown part reads as absent. */
function parseJobRoute(hash: string) {
  const m = JOB_ROUTE.exec(hash);
  if (!m) return null;
  const tab = tabOf(m[2]);
  const round = tab === 'Reviews' && /^\d{1,9}$/.test(m[3] ?? '') ? Number(m[3]) : null;
  const reviewer = round !== null && m[4] ? safeDecode(m[4]) : null;
  return {
    id: m[1] ?? '',
    tab,
    round,
    reviewer,
    choose: m[5] === undefined ? null : Number(m[5]),
    panel: m[6] === 'acceptance' ? ('acceptance' as const) : null,
  };
}

/** The board's settings: App session state, mirrored in `#/jobs?show=&repo=&q=&sort=` (ticket 0007). */
interface BoardSettings {
  show: StatusFilter;
  repo: string;
  q: string;
  sort: Sort;
}
const BOARD: HashPage<BoardSettings> = {
  path: '#/jobs',
  keys: ['show', 'repo', 'q', 'sort'],
  defaults: { show: 'current', repo: '', q: '', sort: null },
  parse: (p) => {
    const show = (p.get('show') ?? '').replace(/-/g, ' ');
    return {
      show: STATUS_FILTERS.find((f) => f === show) ?? 'current',
      repo: p.get('repo') ?? '',
      q: p.get('q') ?? '',
      sort: parseSort(p.get('sort')),
    };
  },
  query: (b) => {
    const p = new URLSearchParams();
    if (b.show !== 'current') p.set('show', b.show.replace(/ /g, '-'));
    if (b.repo) p.set('repo', b.repo);
    if (b.q) p.set('q', b.q);
    if (b.sort) p.set('sort', `${b.sort.id}:${b.sort.dir}`);
    return p;
  },
};

/** The Runs page's filters, `#/runs?repo=&period=` (ticket 0516); `period` is `PERIODS` in Runs.tsx. */
const RUNS: HashPage<RunsFilters> = {
  path: '#/runs',
  keys: ['repo', 'period'],
  defaults: { repo: '', days: '' },
  parse: (p) => ({
    repo: p.get('repo') ?? '',
    days: PERIODS.find((d) => d.value === p.get('period'))?.value ?? '',
  }),
  query: (r) => {
    const p = new URLSearchParams();
    if (r.repo) p.set('repo', r.repo);
    if (r.days) p.set('period', r.days);
    return p;
  },
};

/** The Usage page's range in hours, `#/usage?range=168` (ticket 0516); `RANGES[0]` is the default. */
const DEFAULT_RANGE = RANGES[0]?.hours ?? 24;
const USAGE: HashPage<{ range: UsageRange }> = {
  path: '#/usage',
  keys: ['range'],
  defaults: { range: DEFAULT_RANGE },
  parse: (p) => ({
    range: RANGES.find((r) => String(r.hours) === p.get('range'))?.hours ?? DEFAULT_RANGE,
  }),
  query: (u) => new URLSearchParams(u.range === DEFAULT_RANGE ? {} : { range: String(u.range) }),
};

// The GitHub mark (Octicons `mark-github`, one path on a 16-unit grid), drawn in the text colour.
const GITHUB_MARK =
  'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z';

/** The top-level sections. A new one is an entry here and a branch where `main` is rendered. */
const SECTIONS = [
  { label: 'Home', href: '#/' },
  { label: 'Repos', href: '#/repos' },
  { label: 'Tickets', href: '#/tickets' },
  { label: 'Jobs', href: '#/jobs' },
  { label: 'Agents', href: '#/agents' },
  { label: 'Runs', href: '#/runs' },
  { label: 'Usage', href: '#/usage' },
] as const;

const STATUS_FILTERS = [
  'current',
  'active',
  'needs human',
  'running',
  'stale',
  'failed',
  'idle',
  'finished',
  'cancelled',
  'archived',
] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

function matches(row: BoardRow, f: StatusFilter): boolean {
  // Archived jobs appear only under `archived`; every other view hides them.
  if (f === 'archived') return row.archivedAt !== null;
  if (row.archivedAt !== null) return false;
  switch (f) {
    case 'current':
      return true;
    case 'active':
      return !['blocked', 'completed', 'cancelled'].includes(row.liveness);
    case 'needs human':
      return row.liveness === 'blocked';
    case 'running':
    case 'stale':
    case 'idle':
      return row.liveness === f;
    case 'failed':
      return row.liveness === 'failed' || row.liveness === 'interrupted';
    case 'finished':
      return row.liveness === 'completed' || row.liveness === 'cancelled';
    case 'cancelled':
      return row.liveness === 'cancelled';
  }
}

/** Summary chips in the Job filters row; each is a shortcut for its Show option and shares its count. */
const CHIPS = [
  { filter: 'running', label: 'running', color: statusColor.running },
  { filter: 'stale', label: 'stale', color: 'warning' },
  { filter: 'needs human', label: 'need human', color: statusColor.needsHuman },
  { filter: 'failed', label: 'failed', color: statusColor.failed },
  { filter: 'idle', label: 'idle', color: 'default' },
] as const;

/** Free-text filter: any of title, id, repo, stage, liveness, session, or branch contains it. */
function matchesText(row: BoardRow, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (!q) return true;
  return [row.title, row.id, row.repo, row.stage, row.liveness, row.owner?.session, row.branch]
    .filter((x): x is string => typeof x === 'string')
    .some((x) => x.toLowerCase().includes(q));
}

export function App({ refreshMs = 4000 }: { refreshMs?: number }) {
  const hash = useHashRoute();
  const { value: settings, change, flush, href: boardHref } = useHashParams(BOARD);
  const { show: status, repo, q: text } = settings;
  // Every listing page's filters are App session state in its URL (ticket 0516), so they survive
  // a visit elsewhere and its section tab links back to them.
  const tickets = useHashParams(TICKETS);
  const runs = useHashParams(RUNS);
  const usage = useHashParams(USAGE);
  const hrefs: Record<string, string> = {
    Jobs: boardHref,
    Tickets: tickets.href,
    Runs: runs.href,
    Usage: usage.href,
  };
  const [detailActivity, setDetailActivity] = useState<DetailActivity>('loading');
  const ticketMatch = TICKETS_ROUTE.exec(hash);
  const runsMatch = onPage(RUNS, hash);
  const agentsMatch = AGENTS_ROUTE.test(hash);
  const usageMatch = onPage(USAGE, hash);
  const reposMatch = REPOS_ROUTE.exec(hash);
  const jobMatch = parseJobRoute(hash);
  const tourMatch = TOUR_ROUTE.exec(hash);
  const section = ticketMatch
    ? 'Tickets'
    : runsMatch
      ? 'Runs'
      : agentsMatch
        ? 'Agents'
        : usageMatch
          ? 'Usage'
          : reposMatch
            ? 'Repos'
            : tourMatch
              ? 'Tour'
              : jobMatch || onPage(BOARD, hash)
                ? 'Jobs'
                : 'Home';
  // Tickets, Runs, and Agents poll what they show and Usage loads on demand; the board, its
  // alert, and filters rest.
  const other = section !== 'Jobs';
  // The Tour's presentation mode hides the app bar; leaving the Tour ends it (ticket 0390).
  const [presenting, setPresenting] = useState(false);
  useEffect(() => {
    if (section !== 'Tour') setPresenting(false);
  }, [section]);

  // The other sections poll what they show themselves; the job board rests meanwhile.
  const fetcher = useMemo(
    () =>
      other
        ? null
        : () =>
            // The whole board: Repository's counts need every repository's rows.
            Promise.all([fetchBoard(), fetchRepos()]).then(([rows, repos]) => ({
              rows,
              repos,
              now: Date.now(),
            })),
    [other],
  );
  const board = usePolled(fetcher, refreshMs);
  const allRows = board.data?.rows ?? null;
  const rows = useMemo(
    () => allRows?.filter((r) => !repo || r.repo === repo) ?? null,
    [allRows, repo],
  );
  const repos = board.data?.repos ?? [];
  const now = board.data?.now ?? 0;
  // A repository the loaded list does not have (a stale or edited link) means All repositories.
  const unknownRepo = board.data !== null && repo !== '' && !board.data.repos.includes(repo);
  useEffect(() => {
    if (unknownRepo) change({ repo: '' });
  }, [unknownRepo]); // `change` reads only refs
  const error = board.error === null ? null : failureText(board.error);

  // The shared header's one runner poll, on every section: the Factory status box and whether
  // the installed build lags its checkout. A failed request shows no build warning: that is
  // advice, never an error. Not on the Tour, a presentation that is not about this
  // installation's live state: no poll there, and neither element is rendered.
  const runner = usePolled(section === 'Tour' ? null : fetchRunner, refreshMs);
  const build = runner.data?.build ?? null;
  // The header's running dots (ticket 0519), polled alike and also not on the Tour.
  const running = usePolled(section === 'Tour' ? null : fetchRunning, refreshMs);

  const visible = useMemo(
    () => (rows ?? []).filter((r) => matches(r, status) && matchesText(r, text)),
    [rows, status, text],
  );
  // Counts come from the selected repository's rows, before the text filter; none until the
  // first response, so the first load never reads as real zeros.
  const counts = useMemo(
    () =>
      rows &&
      (Object.fromEntries(
        STATUS_FILTERS.map((f) => [f, rows.filter((r) => matches(r, f)).length]),
      ) as Record<StatusFilter, number>),
    [rows],
  );
  // Repository's numbers: the rows each would give under the current Show, before the text.
  const repoCount = (r: string, label = r) =>
    allRows
      ? `${label} (${String(allRows.filter((x) => (!r || x.repo === r) && matches(x, status)).length)})`
      : label;
  // The tab title; JobDetail is its only writer on a job page, so the board poll behind it
  // never puts a count there.
  const needHuman = counts?.['needs human'] ?? 0;
  const onJob = jobMatch !== null;
  useEffect(() => {
    if (onJob) return;
    document.title =
      section !== 'Jobs'
        ? `${section} · orch`
        : needHuman > 0
          ? `(${String(needHuman)}) orch`
          : 'orch';
  }, [section, onJob, needHuman]);
  // A background poll after the first load; never shown alongside a first-load bar.
  const boardPolling = board.loading && rows !== null;
  const refreshing = other
    ? false
    : jobMatch
      ? detailActivity === 'refreshing' || (detailActivity === 'idle' && boardPolling)
      : boardPolling;

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      {!(presenting && section === 'Tour') && (
        <AppBar
          position="sticky"
          color="default"
          elevation={0}
          sx={{ borderBottom: 1, borderColor: 'divider' }}
        >
          {/* The same on every section: logo, sections, then at the right the running dots, Help, and
            GitHub. Jobs filters are a row below. */}
          <Toolbar variant="dense" sx={{ columnGap: 1.5, rowGap: 2, py: 1.5, flexWrap: 'wrap' }}>
            {/* The toolbar's padding and gaps are the lockup's clear space (theme.test.tsx). */}
            <Box component="a" href="#/" aria-label="orch" sx={{ display: 'inline-flex' }}>
              <Logo lockup="horizontal" />
            </Box>
            <Box component="nav" aria-label="Sections" sx={{ display: 'flex', gap: 0.5 }}>
              {SECTIONS.map((s) => (
                <Button
                  key={s.label}
                  href={hrefs[s.label] ?? s.href}
                  variant={s.label === section ? 'outlined' : 'text'}
                  color="inherit"
                  aria-current={s.label === section ? 'page' : undefined}
                >
                  {s.label}
                </Button>
              ))}
            </Box>
            <Running view={section === 'Tour' ? null : running.data} />
            <Help refreshMs={refreshMs} />
            {/* The bar's right end: the code the dashboard runs (ticket 0520). */}
            <IconButton
              size="small"
              href="https://github.com/jonborchardt/orch"
              target="_blank"
              rel="noreferrer noopener"
              aria-label="orch on GitHub"
              color="inherit"
            >
              <SvgIcon viewBox="0 0 16 16" aria-hidden>
                <path d={GITHUB_MARK} />
              </SvgIcon>
            </IconButton>
          </Toolbar>
          {/* Fixed-height slot so the page never shifts when a poll starts or ends. */}
          <Box sx={{ height: 4 }}>
            {refreshing && <LinearProgress aria-label="Refreshing" sx={{ height: 4 }} />}
          </Box>
        </AppBar>
      )}
      {section !== 'Tour' && (
        <>
          <FactoryStatus
            runner={runner.data}
            error={runner.error}
            updatedAt={runner.updatedAt}
            refreshMs={refreshMs}
          />
          {build?.stale && (
            <Alert severity="warning" sx={{ m: 1 }}>
              {build.message}
            </Alert>
          )}
        </>
      )}
      {/* Job counts and filters belong to the Jobs board only (not a job's page, ticket 0518), in
        a row like the Tickets page's. */}
      {!other && !jobMatch && (
        <Box
          role="search"
          aria-label="Job filters"
          sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5, rowGap: 2, px: 1, py: 1.5 }}
        >
          {/* The outlined chips sit on the page background, where a chip's text in its role's
            colour is under 4.5:1 (warning about 3:1), so the row gives them the text colour. */}
          <Stack
            direction="row"
            spacing={0.5}
            useFlexGap
            role="group"
            aria-label="Summary"
            sx={{ flexWrap: 'wrap', '& .MuiChip-outlined': { color: 'text.primary' } }}
          >
            {CHIPS.map((c) => {
              const pressed = status === c.filter;
              return (
                <Chip
                  key={c.filter}
                  label={counts ? `${String(counts[c.filter])} ${c.label}` : c.label}
                  color={c.color}
                  variant={counts?.[c.filter] ? 'filled' : 'outlined'}
                  aria-pressed={pressed}
                  onClick={() => {
                    change({ show: pressed ? 'current' : c.filter });
                  }}
                  // A full ring in the text colour reads on filled and outlined chips, light or dark.
                  sx={
                    pressed
                      ? { outline: '2px solid', outlineColor: 'text.primary', outlineOffset: 2 }
                      : undefined
                  }
                />
              );
            })}
          </Stack>
          {/* The board's controls, wrapping as one group. */}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5, rowGap: 2 }}>
            <TextField
              type="search"
              label="Filter"
              placeholder="title, id, stage, branch…"
              value={text}
              onChange={(e) => {
                change({ q: e.target.value }, true);
              }}
              onBlur={flush}
              slotProps={{ inputLabel: { shrink: true } }}
              sx={{ minWidth: 200 }}
            />
            <Pick
              label="Repository"
              value={repo}
              onChange={(v) => {
                change({ repo: v });
              }}
              options={repos.map((r) => ({ value: r, label: repoCount(r) }))}
              all={repoCount('', 'All repositories')}
              width={180}
            />
            <Pick
              label="Show"
              value={status}
              onChange={(v) => {
                change({ show: v as StatusFilter });
              }}
              options={STATUS_FILTERS.map((s) => ({
                value: s,
                label: counts ? `${s} (${String(counts[s])})` : s,
              }))}
              width={140}
            />
          </Box>
        </Box>
      )}
      {error && !other && (
        <Alert severity="error" sx={{ m: 1 }} role="alert">
          {error}
        </Alert>
      )}
      <Box component="main" sx={{ flex: 1 }}>
        {/* Keyed by section: a page that failed to load is retried when the reader leaves it. */}
        <LoadError key={section}>
          <Suspense
            fallback={
              <Box sx={{ p: 2 }}>
                <LinearProgress aria-label="Loading page" />
              </Box>
            }
          >
            {ticketMatch ? (
              <TicketsPage
                id={ticketMatch[1] === undefined ? null : Number(ticketMatch[1])}
                finish={FINISH_OPTIONS.find((o) => o === ticketMatch[2]) ?? null}
                refreshMs={refreshMs}
                filters={tickets.value}
                // Search writes the URL after a pause; the other filters, and a blur, at once.
                onFilters={(f) => {
                  tickets.change(f, f.text !== tickets.value.text);
                }}
              />
            ) : runsMatch ? (
              <RunsPage refreshMs={refreshMs} filters={runs.value} onFilters={runs.change} />
            ) : agentsMatch ? (
              <AgentsPage refreshMs={refreshMs} />
            ) : usageMatch ? (
              <UsagePage
                range={usage.value.range}
                onRange={(range) => {
                  usage.change({ range });
                }}
              />
            ) : reposMatch ? (
              <ReposPage
                identity={reposMatch[1] === undefined ? null : safeDecode(reposMatch[1])}
                runner={runner.data}
              />
            ) : section === 'Tour' ? (
              <TourPage
                slideId={tourMatch?.[1] ?? null}
                presenting={presenting}
                onPresent={setPresenting}
              />
            ) : section === 'Home' ? (
              <HomePage refreshMs={refreshMs} />
            ) : jobMatch ? (
              <JobDetail
                key={jobMatch.id}
                id={jobMatch.id}
                choose={jobMatch.choose}
                panel={jobMatch.panel}
                tab={jobMatch.tab}
                round={jobMatch.round}
                reviewer={jobMatch.reviewer}
                refreshMs={refreshMs}
                onActivity={setDetailActivity}
              />
            ) : rows === null ? (
              // A failed first load shows only the error alert above, not a bar that never ends.
              !error && (
                <Box sx={{ p: 2 }}>
                  <LinearProgress aria-label="Loading jobs" />
                </Box>
              )
            ) : (
              <JobBoard
                rows={visible}
                total={rows.length}
                now={now}
                onChanged={() => void board.reload()}
                sort={settings.sort}
                onSort={(sort) => {
                  change({ sort });
                }}
                beforeOpen={flush}
              />
            )}
          </Suspense>
        </LoadError>
      </Box>
    </Box>
  );
}
