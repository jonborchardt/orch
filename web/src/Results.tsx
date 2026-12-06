/**
 * Results so far (ticket 0349): the one Tour section with live numbers. Five small charts drawn
 * from read models orch already has: `GET /api/metrics` (what `orch metrics --json` prints, once
 * for the whole history and once per week), `/api/runs`, and `/api/agents`. Read once, when the
 * section is first shown; never polled. Only aggregates are drawn: nothing here names a job, a
 * ticket, a pull request, a repository, or a person. Under the charts (ticket 0389): the live count
 * of tickets delivered by a merge of the verified commit (`delivered.tickets` of the whole-history
 * reply), then dated text from the completion review of `docs/completion.md`, the same for any
 * database, since no read model aggregates receipts by assurance level.
 */
import { Alert, Box, Typography } from '@mui/material';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import type { AgentsView, Metrics, RunsView } from '../../src/server/types.ts';
import { errorText, fetchAgents, fetchMetrics, fetchRuns } from './api.ts';
import { elapsed, STAGES } from './format.ts';
import { Icon, type IconName } from './tourIcons.tsx';

export const RESULTS_TITLE = 'Results so far';
/** Below this many samples a chart, or a week of one, shows no figure. */
export const MIN_SAMPLE = 5;
const WEEKS = 8;
const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;
/** Every chart is this many units wide; its type scales with it, as the Tour's diagrams do. */
const WIDTH = 400;

// Partial: a reply missing a part reads as no data. A failed request is not partial: any one
// failing puts the error in place of the whole section.
interface Data {
  weeks: { since: string; metrics: Partial<Metrics> }[];
  all: Partial<Metrics>;
  runs: Partial<RunsView>;
  agents: Partial<AgentsView>;
}

/** The last `WEEKS` UTC weeks, oldest first, each from its Monday 00:00 to the next. */
function weekWindows(now: number): { since: string; until: string }[] {
  const d = new Date(now);
  const monday = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() - ((d.getUTCDay() + 6) % 7),
  );
  return Array.from({ length: WEEKS }, (_, i) => {
    const since = monday - (WEEKS - 1 - i) * WEEK_MS;
    return {
      since: new Date(since).toISOString(),
      until: new Date(since + WEEK_MS).toISOString(),
    };
  });
}

async function load(now: number): Promise<Data> {
  const windows = weekWindows(now);
  const [all, runs, agents, ...weekly] = await Promise.all([
    fetchMetrics(),
    fetchRuns(),
    fetchAgents(),
    ...windows.map((w) => fetchMetrics(w)),
  ]);
  return {
    all,
    runs,
    agents,
    weeks: windows.map((w, i) => ({ since: w.since, metrics: weekly[i] ?? {} })),
  };
}

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const count = (n: number) => n.toLocaleString();
/** A count with its noun: `1 review`, `3 reviews`. */
const plural = (n: number, noun: string) => `${count(n)} ${noun}${n === 1 ? '' : 's'}`;
const percent = (share: number) => `${String(Math.round(share * 100))}%`;
/** A week's Monday without its year, in UTC. */
const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A chart: its title, then the drawing or "not enough data", then its period and sample size. */
function Chart({
  title,
  icon,
  period,
  sample,
  n,
  note,
  desc,
  height,
  children,
}: {
  title: string;
  icon: IconName;
  period: string;
  sample: string;
  /** The sample size held against `MIN_SAMPLE`. */
  n: number;
  note: string;
  /** The text alternative: every figure drawn. */
  desc: string;
  height: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Box>
      <Typography
        variant="h6"
        component="h3"
        sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
      >
        <Icon name={icon} />
        {title}
      </Typography>
      {n < MIN_SAMPLE ? (
        <Typography sx={{ my: 2 }}>
          Not enough data yet ({count(n)} of {String(MIN_SAMPLE)} needed)
        </Typography>
      ) : (
        <Box
          component="svg"
          role="img"
          viewBox={`0 0 ${String(WIDTH)} ${String(height)}`}
          aria-labelledby={`${id}-name`}
          aria-describedby={`${id}-desc`}
          sx={{
            display: 'block',
            width: '100%',
            my: 1,
            color: 'text.primary',
            fill: 'currentColor',
            typography: 'caption',
          }}
        >
          <title id={`${id}-name`}>{title}</title>
          <desc id={`${id}-desc`}>{desc}</desc>
          {children}
        </Box>
      )}
      <Typography color="text.secondary">
        {period}. {sample}. {note}
      </Typography>
    </Box>
  );
}

/** Bars take the theme's primary colour; text and outlines keep the text colour. */
function Bars({ children }: { children: ReactNode }) {
  return (
    <Box component="g" sx={{ color: 'primary.main' }}>
      {children}
    </Box>
  );
}

// --- Weekly rates (charts 1 and 5) ---

interface Week {
  since: string;
  n: number;
  of: number;
  /** A third count under the week: its runs flagged flaky. */
  flaky?: number;
}

const PLOT = { top: 20, height: 110 };
/** One line of labels: tall enough that two lines of the chart's type never touch. */
const LINE = 18;
/** The margin left of a weekly chart's columns, for the names of the rows under them. */
const GUTTER = 48;
/** Where a left-aligned label starts: clear of the edge, for a first letter that overhangs it. */
const INSET = 2;

/**
 * One column per week: the rate `n / of` as a bar; a week under the minimum is an empty gap.
 * Under each week, a row per count, named once in the left margin (`names`), so no label has to
 * carry its unit and none is wider than its column. A date names its month only where the month
 * changes.
 */
function weeklyChart(weeks: Week[], unit: string, names: string[]) {
  const w = (WIDTH - GUTTER) / Math.max(1, weeks.length);
  const base = PLOT.top + PLOT.height;
  const rowY = (row: number) => base + 14 + row * LINE;
  const monthOf = (iso: string | undefined) =>
    iso === undefined ? -1 : new Date(iso).getUTCMonth();
  return {
    height: rowY(names.length) + 6,
    desc: weeks
      .map((x) => {
        const counts = `${count(x.n)} of ${count(x.of)} ${unit}${x.flaky === undefined ? '' : `, ${count(x.flaky)} flaky`}`;
        return x.of < MIN_SAMPLE
          ? `${day(x.since)}: too few to show a rate (${counts})`
          : `${day(x.since)}: ${percent(x.n / x.of)} (${counts})`;
      })
      .join('; '),
    children: (
      <g textAnchor="middle">
        <line x1={GUTTER} x2={WIDTH} y1={base} y2={base} stroke="currentColor" />
        {names.map((name, row) => (
          <text key={name} x={INSET} y={rowY(row + 1)} textAnchor="start">
            {name}
          </text>
        ))}
        {weeks.map((x, i) => {
          const left = GUTTER + i * w;
          const mid = left + w / 2;
          const h = x.of < MIN_SAMPLE ? 0 : (x.n / x.of) * PLOT.height;
          return (
            <g key={x.since}>
              {x.of < MIN_SAMPLE ? (
                <>
                  <rect
                    x={left + 2}
                    y={PLOT.top}
                    width={w - 4}
                    height={PLOT.height}
                    fill="none"
                    stroke="currentColor"
                    strokeDasharray="4 4"
                    opacity={0.5}
                  />
                  <text>
                    <tspan x={mid} y={PLOT.top + PLOT.height / 2}>
                      too{' '}
                    </tspan>
                    <tspan x={mid} dy={LINE}>
                      few
                    </tspan>
                  </text>
                </>
              ) : (
                <>
                  <Bars>
                    <rect x={left + 6} y={base - h} width={w - 12} height={h} />
                  </Bars>
                  <text x={mid} y={base - h - 4}>
                    {percent(x.n / x.of)}
                  </text>
                </>
              )}
              <text x={mid} y={rowY(0)}>
                {monthOf(x.since) === monthOf(weeks[i - 1]?.since)
                  ? String(new Date(x.since).getUTCDate())
                  : day(x.since)}
              </text>
              {names.map((name, row) => (
                <text key={name} x={mid} y={rowY(row + 1)}>
                  {count([x.n, x.of, x.flaky ?? 0][row] ?? 0)}
                </text>
              ))}
            </g>
          );
        })}
      </g>
    ),
  };
}

// --- Time to merge (chart 2) ---

// ponytail: fixed bins, so two databases read on the same scale; derive them from the data if a
// real spread ever sits in one bin.
const BINS: { label: string; underHours: number }[] = [
  { label: '<30m', underHours: 0.5 },
  { label: '30m-1h', underHours: 1 },
  { label: '1-2h', underHours: 2 },
  { label: '2-4h', underHours: 4 },
  { label: '4-8h', underHours: 8 },
  { label: '8-24h', underHours: 24 },
  { label: '1d+', underHours: Infinity },
];

/** Median and nearest-rank P90, as `src/ops/stats.ts` and docs/metrics.md define them. */
function middle(xs: readonly number[]): { median: number; p90: number } | null {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const p90 = s[Math.ceil(0.9 * s.length) - 1];
  const upper = s[mid];
  if (p90 === undefined || upper === undefined) return null;
  return { median: s.length % 2 ? upper : ((s[mid - 1] ?? upper) + upper) / 2, p90 };
}

function histogram(ms: readonly number[]) {
  const counts = BINS.map(() => 0);
  for (const x of ms) {
    const i = BINS.findIndex((b) => x < b.underHours * HOUR_MS);
    counts[i] = (counts[i] ?? 0) + 1;
  }
  const max = Math.max(1, ...counts);
  const w = WIDTH / BINS.length;
  const base = PLOT.top + PLOT.height;
  return {
    height: base + 22,
    desc: BINS.map((b, i) => `${b.label}: ${count(counts[i] ?? 0)}`).join('; '),
    children: (
      <g textAnchor="middle">
        <line x1={0} x2={WIDTH} y1={base} y2={base} stroke="currentColor" />
        {BINS.map((b, i) => {
          const h = ((counts[i] ?? 0) / max) * PLOT.height;
          return (
            <g key={b.label}>
              <Bars>
                <rect x={i * w + 6} y={base - h} width={w - 12} height={h} />
              </Bars>
              <text x={i * w + w / 2} y={base - h - 4}>
                {count(counts[i] ?? 0)}
              </text>
              <text x={i * w + w / 2} y={base + 14}>
                {b.label}
              </text>
            </g>
          );
        })}
      </g>
    ),
  };
}

// --- Horizontal bars (charts 3 and 4) ---

/** The longest bar: short enough that the text after it stays inside the chart. */
const BAR = 150;

/**
 * Rows of bars, each bar followed by its own text, every label on a line of its own height. With
 * a `gutter`, a row is one line: its label in that left margin, its bar beside it. Without one,
 * the label, which may be long, takes a line above the row's bars.
 */
function rowsChart(rows: { label: string; bars: { value: number; text: string }[] }[], gutter = 0) {
  const max = Math.max(1, ...rows.flatMap((r) => r.bars.map((b) => b.value)));
  const above = gutter === 0 ? 1 : 0;
  const pitch = (above + Math.max(1, ...rows.map((r) => r.bars.length))) * LINE + above * 4;
  const baseline = 13;
  return {
    height: rows.length * pitch + 2,
    desc: rows.map((r) => `${r.label}: ${r.bars.map((b) => b.text).join(', ')}`).join('; '),
    children: rows.map((r, i) => (
      <g key={r.label}>
        <text x={INSET} y={1 + i * pitch + baseline}>
          {r.label}
        </text>
        {r.bars.map((b, j) => {
          const y = 1 + i * pitch + (above + j) * LINE;
          const w = (b.value / max) * BAR;
          return (
            <g key={b.text}>
              <Bars>
                <rect x={gutter} y={y + 3} width={w} height={LINE - 6} />
              </Bars>
              <text x={gutter + w + 4} y={y + baseline}>
                {b.text}
              </text>
            </g>
          );
        })}
      </g>
    )),
  };
}

/** The margin left of the stage bars: as wide as the longest stage name. */
const STAGE_GUTTER = 56;

/** The role and model pairs drawn: the ones with most reviews. */
const PAIRS = 5;

function Charts({ data }: { data: Data }) {
  const first = data.weeks[0]?.since;
  const last = data.weeks.at(-1)?.since;
  const weekly =
    first === undefined || last === undefined
      ? 'Recent weeks'
      : `UTC weeks starting ${day(first)} to ${day(last)}`;

  const unattended = data.weeks.map((w) => ({
    since: w.since,
    n: w.metrics.unattended?.n ?? 0,
    of: w.metrics.unattended?.of ?? 0,
  }));
  const verification = data.weeks.map((w) => {
    const v = w.metrics.verification;
    return {
      since: w.since,
      n: v?.failed ?? 0,
      of: v?.runs ?? 0,
      flaky: sum(Object.values(v?.flaky.byRule ?? {})),
    };
  });
  const total = (xs: { n: number; of: number }[]) => ({
    n: sum(xs.map((x) => x.n)),
    of: sum(xs.map((x) => x.of)),
  });
  const [merged, runs] = [total(unattended), total(verification)];
  const flaky = sum(verification.map((x) => x.flaky));

  const times = (data.runs.tickets ?? []).flatMap((t) => t.elapsedMs ?? []);
  const mid = times.length < MIN_SAMPLE ? null : middle(times);

  const stages = data.all.stages ?? [];
  const stageMs = sum(stages.map((s) => s.totalMs ?? 0));
  const visits = total(stages.map((s) => s.perVisit));

  const pairs = new Map<string, { reviews: number; objections: number; catches: number }>();
  for (const r of data.agents.byModel?.reviewers ?? []) {
    const key = `${r.role}, ${r.model ?? 'model not recorded'}`;
    const p = pairs.get(key) ?? { reviews: 0, objections: 0, catches: 0 };
    pairs.set(key, {
      reviews: p.reviews + r.reviews,
      objections: p.objections + r.objections,
      catches: p.catches + r.realCatches,
    });
  }
  const reviews = sum([...pairs.values()].map((p) => p.reviews));
  const top = [...pairs].sort(([, a], [, b]) => b.reviews - a.reviews).slice(0, PAIRS);

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' },
        columnGap: 4,
        rowGap: 3,
      }}
    >
      <Chart
        title="Merged with no person involved"
        icon="merge"
        period={weekly}
        sample={`${count(merged.n)} of ${plural(merged.of, 'job')}`}
        n={merged.of}
        note="The share, by the week a job finished, of finished jobs the controller ran that it also merged, with no person stepping in. Under each week: jobs merged that way / jobs"
        {...weeklyChart(unattended, 'jobs', ['merged', 'jobs'])}
      />
      <Chart
        title="Time from ticket start to merge"
        icon="clock"
        period="All merged tickets"
        sample={plural(times.length, 'ticket')}
        n={times.length}
        note={
          `Merged tickets by the summed time of their jobs, each from creation to finish` +
          (mid === null ? '' : `. Median ${elapsed(mid.median)}, P90 ${elapsed(mid.p90)}`)
        }
        {...histogram(times)}
      />
      <Chart
        title="Where the time goes"
        icon="hourglass"
        period="All recorded jobs"
        sample={`${count(visits.n)} of ${plural(visits.of, 'stage visit')}`}
        n={visits.n}
        note="Each stage's share of the time finished jobs spent in closed stage visits"
        {...rowsChart(
          stages.map((s) => {
            const share = stageMs === 0 ? 0 : (s.totalMs ?? 0) / stageMs;
            return {
              label: (STAGES as Record<string, string | undefined>)[s.stage] ?? s.stage,
              bars: [{ value: share, text: percent(share) }],
            };
          }),
          STAGE_GUTTER,
        )}
      />
      <Chart
        title="Review: objections and confirmed catches"
        icon="magnifier"
        period="All recorded reviews"
        sample={plural(reviews, 'review')}
        n={reviews}
        note={
          `Per reviewer role and model: reviews that asked for changes, and blocking findings ` +
          `confirmed by a fix` +
          (pairs.size === 0
            ? ''
            : pairs.size === 1
              ? '. The one reviewer role and model pair'
              : top.length === pairs.size
                ? `. All ${String(pairs.size)} reviewer role and model pairs`
                : `. The ${String(top.length)} of ${String(pairs.size)} role and model pairs with most reviews`)
        }
        {...rowsChart(
          top.map(([label, p]) => ({
            label,
            bars: [
              {
                value: p.objections,
                text: `${plural(p.objections, 'objection')} in ${plural(p.reviews, 'review')}`,
              },
              {
                value: p.catches,
                text: `${count(p.catches)} confirmed ${p.catches === 1 ? 'catch' : 'catches'}`,
              },
            ],
          })),
        )}
      />
      <Chart
        title="Verification: runs, failures, flaky runs"
        icon="check"
        period={weekly}
        sample={`${count(runs.n)} of ${plural(runs.of, 'run')} failed, ${count(flaky)} flagged flaky`}
        n={runs.of}
        note="The failure rate of verification runs, by the week their job finished. Under each week: failed runs / runs, then runs flagged as intermittent"
        {...weeklyChart(verification, 'runs failed', ['failed', 'runs', 'flaky'])}
      />
    </Box>
  );
}

const SOURCE = 'Source: Completion review, 2026-11-29 to 2026-12-06, docs/completion.md.';
/** Dated text: what the completion review found, the same for any database. */
const REVIEWED: [icon: IconName, text: string][] = [
  ['check', '89 of 89 merges were of the exact commit orch verified.'],
  [
    'shield',
    'Assurance level of those merges: prevented 27 (GitHub required an up-to-date branch, so ' +
      'the merged code was the checked code); detected 40 (the base could move first, so the ' +
      'merged code was compared with the verified code after the merge); not recorded 22 ' +
      '(merged before orch compared them).',
  ],
  ['loop', '70 of those 89 delivered tickets were changes to orch itself.'],
  [
    'target',
    'Scorecard against thresholds a person set on 2026-12-06: 3 met: unattended execution, ' +
      '85.6% against at least 84% (target 90%); merge assurance; useful throughput, 0.59 against ' +
      'at least 0.5 tickets per active hour. 1 not met: code quality, 5.6 corrective tickets per ' +
      '100 merged jobs against at most 3.0, under review. 4 not yet observable: queue liveness, ' +
      'recovery, discovered work, daily usability.',
  ],
];

/** What the merges rest on: one live count, then the dated review. */
function Evidence({ delivered }: { delivered: number }) {
  return (
    <Box
      component="ul"
      role="list"
      sx={{ listStyle: 'none', mt: 3, mb: 0, pl: 0, '& li': { display: 'flex', gap: 1, mb: 1 } }}
    >
      <li>
        <Icon name="merge" />
        <span>
          {plural(delivered, 'ticket')} delivered by a merge of the exact commit orch verified, in
          this machine&apos;s whole record. Merges made before verification are not counted.
        </span>
      </li>
      {REVIEWED.map(([icon, text]) => (
        <li key={icon}>
          <Icon name={icon} />
          <span>
            {text} {SOURCE}
          </span>
        </li>
      ))}
    </Box>
  );
}

/** Rendered by the Tour on every section; draws, and reads, only once `shown`. */
export function Results({ shown }: { shown: boolean }) {
  const [data, setData] = useState<Data | { error: string } | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!shown || started.current) return;
    started.current = true;
    load(Date.now()).then(setData, (err: unknown) => {
      setData({ error: errorText(err) });
    });
  }, [shown]);

  if (!shown) return null;
  if (data === null) return <Typography role="status">Loading the results.</Typography>;
  if ('error' in data) return <Alert severity="error">{data.error}</Alert>;
  return (
    <>
      <Typography sx={{ mb: 2 }}>
        Computed from this machine&apos;s record when this section opened. A chart, or a week of
        one, with fewer than {String(MIN_SAMPLE)} samples shows no figure.
      </Typography>
      <Charts data={data} />
      <Evidence delivered={data.all.delivered?.tickets ?? 0} />
    </>
  );
}
