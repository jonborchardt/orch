/**
 * Results so far (ticket 0349): the one Tour section with live numbers. Five small charts drawn
 * from read models orch already has: `GET /api/metrics` (what `orch metrics --json` prints, once
 * for the whole history and once per week), `/api/runs`, and `/api/agents`. Read once, when the
 * section is first shown; never polled. Only aggregates are drawn: nothing here names a job, a
 * ticket, a pull request, a repository, or a person.
 */
import { Alert, Box, Typography } from '@mui/material';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import type { AgentsView, Metrics, RunsView } from '../../src/server/types.ts';
import { STAGES } from './Help.tsx';
import { errorText, fetchAgents, fetchMetrics, fetchRuns } from './api.ts';
import { elapsed } from './format.ts';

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
  period,
  sample,
  n,
  note,
  desc,
  height,
  children,
}: {
  title: string;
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
      <Typography variant="h6" component="h3">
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
  /** A count shown under the week, such as its flaky runs. */
  extra?: string;
}

const PLOT = { top: 16, height: 110 };

/** One column per week: the rate `n / of` as a bar; a week under the minimum is an empty gap. */
function weeklyChart(weeks: Week[], unit: string) {
  const w = WIDTH / Math.max(1, weeks.length);
  const base = PLOT.top + PLOT.height;
  const extras = weeks.some((x) => x.extra !== undefined);
  return {
    height: base + (extras ? 50 : 36),
    desc: weeks
      .map((x) => {
        const counts = `${count(x.n)} of ${count(x.of)} ${unit}${x.extra === undefined ? '' : `, ${x.extra}`}`;
        return x.of < MIN_SAMPLE
          ? `${day(x.since)}: too few to show a rate (${counts})`
          : `${day(x.since)}: ${percent(x.n / x.of)} (${counts})`;
      })
      .join('; '),
    children: (
      <g textAnchor="middle">
        <line x1={0} x2={WIDTH} y1={base} y2={base} stroke="currentColor" />
        {weeks.map((x, i) => {
          const mid = i * w + w / 2;
          const h = x.of < MIN_SAMPLE ? 0 : (x.n / x.of) * PLOT.height;
          return (
            <g key={x.since}>
              {x.of < MIN_SAMPLE ? (
                <>
                  <rect
                    x={i * w + 2}
                    y={PLOT.top}
                    width={w - 4}
                    height={PLOT.height}
                    fill="none"
                    stroke="currentColor"
                    strokeDasharray="4 4"
                    opacity={0.5}
                  />
                  <text x={mid} y={PLOT.top + PLOT.height / 2}>
                    too few
                  </text>
                </>
              ) : (
                <>
                  <Bars>
                    <rect x={i * w + 6} y={base - h} width={w - 12} height={h} />
                  </Bars>
                  <text x={mid} y={base - h - 4}>
                    {percent(x.n / x.of)}
                  </text>
                </>
              )}
              <text x={mid} y={base + 14}>
                {day(x.since)}
              </text>
              <text x={mid} y={base + 28}>
                {count(x.n)}/{count(x.of)}
              </text>
              {x.extra !== undefined && (
                <text x={mid} y={base + 42}>
                  {x.extra}
                </text>
              )}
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

// No height limit on a chart, so every chart keeps its column's scale and type size; the rows are
// tight instead, so the tall charts (seven stages, five pairs) still fit the screen.
const ROW = { label: 13, bar: 12, gap: 3 };

/** Rows of a label over one bar per value, each bar followed by its own text. */
function rowsChart(rows: { label: string; bars: { value: number; text: string }[] }[]) {
  const max = Math.max(1, ...rows.flatMap((r) => r.bars.map((b) => b.value)));
  const pitch = ROW.label + ROW.gap + ROW.bar * Math.max(0, ...rows.map((r) => r.bars.length));
  return {
    height: rows.length * pitch,
    desc: rows.map((r) => `${r.label}: ${r.bars.map((b) => b.text).join(', ')}`).join('; '),
    children: rows.map((r, i) => (
      <g key={r.label}>
        <text x={0} y={i * pitch + ROW.label - 3}>
          {r.label}
        </text>
        {r.bars.map((b, j) => {
          const y = i * pitch + ROW.label + j * ROW.bar;
          const w = (b.value / max) * (WIDTH / 2);
          return (
            <g key={b.text}>
              <Bars>
                <rect x={0} y={y + 1} width={w} height={ROW.bar - 3} />
              </Bars>
              <text x={w + 4} y={y + ROW.bar - 3}>
                {b.text}
              </text>
            </g>
          );
        })}
      </g>
    )),
  };
}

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
  const mid = middle(times);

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
        period={weekly}
        sample={`${count(merged.n)} of ${plural(merged.of, 'job')}`}
        n={merged.of}
        note="The share, by the week a job finished, of finished jobs the controller ran that it also merged, with no person stepping in. Under each week: jobs merged that way / jobs"
        {...weeklyChart(unattended, 'jobs')}
      />
      <Chart
        title="Time from ticket start to merge"
        period="All merged tickets"
        sample={plural(times.length, 'ticket')}
        n={times.length}
        note={
          `Merged tickets by the summed time of their jobs, each from creation to finish` +
          (mid === null || times.length < MIN_SAMPLE
            ? ''
            : `. Median ${elapsed(mid.median)}, P90 ${elapsed(mid.p90)}`)
        }
        {...histogram(times)}
      />
      <Chart
        title="Where the time goes"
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
        )}
      />
      <Chart
        title="Review: objections and confirmed catches"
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
        period={weekly}
        sample={`${count(runs.n)} of ${plural(runs.of, 'run')} failed, ${count(flaky)} flagged flaky`}
        n={runs.of}
        note="The failure rate of verification runs, by the week their job finished. Under each week: failed runs / runs, then runs flagged as intermittent"
        {...weeklyChart(
          verification.map((x) => ({ ...x, extra: `${count(x.flaky)} flaky` })),
          'runs failed',
        )}
      />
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
    </>
  );
}
