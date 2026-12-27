// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { RunsHeadline, RunsView } from '../../src/server/types.ts';
import { RunsPage, type RunsFilters } from './Runs.tsx';
import { theme } from './theme.ts';

const NO_TRUST: RunsView['trust']['full'] = {
  finishedJobs: 0,
  escalationRate: null,
  firstPassRate: null,
  rounds: { median: null, max: null },
  ciRepairs: { median: null, max: null },
  elapsedMs: null,
  agentSeconds: null,
  tokens: null,
};

const NO_INCIDENTS = { incidents: 0, perJob: null };
const EMPTY: RunsHeadline = {
  unattended: { n: 0, of: 0, rate: null },
  adjustedUnattended: { n: 0, of: 0, rate: null, excluded: 0 },
  incidentsByClass: {
    'inherently-human': NO_INCIDENTS,
    recoverable: NO_INCIDENTS,
    unnecessary: NO_INCIDENTS,
    'system-defect': NO_INCIDENTS,
    external: NO_INCIDENTS,
    unknown: NO_INCIDENTS,
  },
  incidentsByCause: [],
  incidentTrend: {},
  incidentOutcomes: [],
  unattendedTrend: {},
  interventions: {},
  timeToMerge: { medianMs: null, p90Ms: null, n: 0, of: 0 },
  repeatBuildRate: { repeats: 0, visits: 0, rate: null },
  verificationWait: { medianMs: null, p90Ms: null, n: 0, of: 0 },
  verificationFailureRate: { failed: 0, runs: 0, rate: null },
  definitions: {
    unattended: 'Unattended definition.',
    adjustedUnattended: 'Adjusted definition.',
    incidentsByClass: 'By class definition.',
    incidentsByCause: 'By cause definition.',
    incidentTrend: 'Trend definition.',
    incidentOutcomes: 'Outcome definition.',
    unattendedTrend: 'Unattended trend definition.',
    interventions: 'Interventions definition.',
    timeToMerge: 'Time to merge definition.',
    repeatBuildRate: 'Repeat build definition.',
    verificationWait: 'Verification wait definition.',
    verificationFailureRate: 'Verification failure definition.',
  },
};

const POPULATED: RunsHeadline = {
  ...EMPTY,
  unattended: { n: 130, of: 155, rate: 0.839 },
  interventions: { resumed: 12, 'policy-authorized': 3 },
  timeToMerge: { medianMs: 2 * 3_600_000, p90Ms: 5 * 3_600_000, n: 40, of: 40 },
  repeatBuildRate: { repeats: 5, visits: 20, rate: 0.25 },
  // Partial coverage: 7 of 9 runs recorded a wait.
  verificationWait: { medianMs: 42_000, p90Ms: 120_000, n: 7, of: 9 },
  verificationFailureRate: { failed: 3, runs: 24, rate: 0.125 },
};

let headline: RunsHeadline;
let gets: string[];
beforeEach(() => {
  headline = EMPTY;
  gets = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : '';
      gets.push(url);
      const runs: RunsView = {
        total: 0,
        completed: 0,
        cancelled: 0,
        active: 0,
        completionRate: null,
        durationMs: { average: null, median: null },
        durationUnknown: 0,
        completedPerHour: null,
        trust: { full: NO_TRUST, fast: NO_TRUST },
        tickets: [],
        jobs: [],
        headline,
      };
      const body = url.startsWith('/api/runs') ? runs : ['github.com/acme/alpha'];
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** RunsPage's filters are its caller's (App keeps them in `#/runs`); here a plain state. */
function Controlled() {
  const [filters, setFilters] = useState<RunsFilters>({ repo: '', days: '' });
  return (
    <RunsPage
      refreshMs={60_000}
      filters={filters}
      onFilters={(f) => {
        setFilters((old) => ({ ...old, ...f }));
      }}
    />
  );
}

async function mount() {
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <Controlled />
    </ThemeProvider>,
  );
  const table = await screen.findByRole('table', { name: 'Headline metrics' });
  return (label: string) => cell(table, label).textContent;
}

function cell(table: HTMLElement, label: string) {
  const row = within(table).getByRole('rowheader', { name: label }).closest('tr');
  return within(row as HTMLElement).getByRole('cell');
}

/** Each entry of a cause list as [name, count], read from its two separate elements. */
const entries = (list: Element | null | undefined) =>
  [...(list?.children ?? [])].map((li) => [...li.children].map((e) => e.textContent));

async function causes(interventions: RunsHeadline['interventions']) {
  headline = { ...EMPTY, interventions };
  await mount();
  const value = cell(
    screen.getByRole('table', { name: 'Headline metrics' }),
    'Interventions by cause',
  );
  expect(value.textContent).not.toContain(', ');
  // The outer list comes first; a runner-stopped group nests a second one.
  const [list] = within(value).getAllByRole('list');
  if (!list) throw new Error('no cause list');
  // Explicit, since `list-style: none` drops the list semantics in Safari's VoiceOver.
  for (const ul of value.querySelectorAll('ul')) expect(ul).toHaveAttribute('role', 'list');
  return list;
}

it('lists each cause with its count, by count descending and then by name', async () => {
  const list = await causes({ resumed: 12, 'policy-authorized': 3, merge: 12 });
  expect(within(list).getAllByRole('listitem')).toHaveLength(3);
  expect(entries(list)).toEqual([
    ['merge', '12'],
    ['resumed', '12'],
    ['policy-authorized', '3'],
  ]);
});

it('groups the runner-stopped causes under one heading, placed by their largest count', async () => {
  const list = await causes({
    'runner-stopped:ticket-open': 9,
    resume: 18,
    'runner-stopped:needs-human': 20,
    'needs-human': 20,
  });
  const top = [...list.children];
  expect(top.map((li) => li.firstChild?.textContent)).toEqual([
    'needs-human',
    'runner-stopped',
    'resume',
  ]);
  expect(entries(top[1]?.querySelector('ul'))).toEqual([
    ['needs-human', '20'],
    ['ticket-open', '9'],
  ]);
  expect(list.textContent).not.toContain('runner-stopped:');
});

it('reads Unavailable for every rate and duration of an empty store', async () => {
  const value = await mount();
  for (const label of [
    'Unattended rate',
    'Adjusted unattended rate',
    'Time to merge (median)',
    'Time to merge (P90)',
    'Repeat build rate',
    'Verification wait (median)',
    'Verification wait (P90)',
    'Verification failure rate',
  ]) {
    expect(value(label)).toBe('Unavailable');
  }
  expect(value('Interventions by cause')).toBe('None');
  // The headline leads the page.
  expect(screen.getAllByRole('table')[0]).toHaveAccessibleName('Headline metrics');
});

it("shows the server's values, and the covered count only for a partly covered metric", async () => {
  headline = POPULATED;
  const value = await mount();
  expect(value('Unattended rate')).toBe('83.9% (130 of 155)');
  expect(value('Interventions by cause')).toBe('resumed12policy-authorized3');
  expect(value('Time to merge (median)')).toBe('2h 0m');
  expect(value('Time to merge (P90)')).toBe('5h 0m');
  expect(value('Repeat build rate')).toBe('25.0% (5 of 20)');
  expect(value('Verification wait (median)')).toBe('42s (7 of 9)');
  expect(value('Verification wait (P90)')).toBe('2m (7 of 9)');
  expect(value('Verification failure rate')).toBe('12.5% (3 of 24)');
});

it("shows a metric's definition from the response when its label is hovered", async () => {
  await mount();
  fireEvent.mouseOver(screen.getByText('Repeat build rate'));
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Repeat build definition.');
});

it('reads exactly Unavailable for a null duration whose samples were not all recorded', async () => {
  headline = {
    ...EMPTY,
    timeToMerge: { medianMs: null, p90Ms: null, n: 0, of: 1 },
    verificationWait: { medianMs: null, p90Ms: null, n: 0, of: 3 },
  };
  const value = await mount();
  expect(value('Time to merge (median)')).toBe('Unavailable');
  expect(value('Time to merge (P90)')).toBe('Unavailable');
  expect(value('Verification wait (median)')).toBe('Unavailable');
  expect(value('Verification wait (P90)')).toBe('Unavailable');
});

it("shows a metric's definition when its label takes keyboard focus", async () => {
  await mount();
  const label = screen.getByText('Unattended rate');
  expect(label).toHaveAttribute('tabindex', '0');
  act(() => {
    label.focus();
  });
  expect(label).toHaveFocus();
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Unattended definition.');
});

it('refetches with the chosen repository and period', async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-03T00:00:00.000Z'), toFake: ['Date'] });
  try {
    await mount();
    expect(gets).toContain('/api/runs');
    fireEvent.change(screen.getByLabelText('Repository'), {
      target: { value: 'github.com/acme/alpha' },
    });
    await waitFor(() => {
      expect(gets).toContain('/api/runs?repo=github.com%2Facme%2Falpha');
    });
    fireEvent.change(screen.getByLabelText('Period'), { target: { value: '7' } });
    await waitFor(() => {
      expect(gets).toContain(
        '/api/runs?repo=github.com%2Facme%2Falpha&since=2026-11-26T00%3A00%3A00.000Z',
      );
    });
  } finally {
    vi.useRealTimers();
  }
});

it('shows the adjusted rate beside the raw one, and the incident tables with job links (ticket 0383)', async () => {
  const zero = {
    'inherently-human': 0,
    recoverable: 0,
    unnecessary: 0,
    'system-defect': 0,
    external: 0,
    unknown: 0,
  };
  headline = {
    ...POPULATED,
    adjustedUnattended: { n: 130, of: 150, rate: 130 / 150, excluded: 5 },
    incidentsByClass: {
      ...EMPTY.incidentsByClass,
      recoverable: { incidents: 6, perJob: 6 / 155 },
    },
    incidentsByCause: [
      {
        cause: 'review-budget',
        class: 'recoverable',
        incidents: 6,
        repos: ['github.com/acme/alpha'],
        stages: ['review'],
        resolution: { choices: { 'Resume build': 2 }, unchanged: 1, unresolved: 3 },
        correctiveTickets: [12, 40],
        jobs: ['job-aaaa', 'job-bbbb'],
      },
    ],
    incidentTrend: { '2026-11-30': { ...zero, recoverable: 6 } },
  };
  const value = await mount();
  expect(value('Unattended rate')).toBe('83.9% (130 of 155)');
  expect(value('Adjusted unattended rate')).toBe('86.7% (130 of 150), 5 excluded');

  const byClass = screen.getByRole('table', { name: 'Incidents by class' });
  const recoverable = within(byClass).getByText('recoverable').closest('tr');
  expect(recoverable?.textContent).toBe('recoverable60.04');

  const byCause = screen.getByRole('table', { name: 'Incidents by cause' });
  for (const id of ['job-aaaa', 'job-bbbb']) {
    expect(within(byCause).getByRole('link', { name: id })).toHaveAttribute('href', `#/jobs/${id}`);
  }
  expect(byCause.textContent).toContain('Resume build 2, unchanged 1, unresolved 3');
  expect(byCause.textContent).toContain('12, 40');

  const trend = screen.getByRole('table', { name: 'Incident trend' });
  // Week, then inherently-human, recoverable, unnecessary, system-defect, external, unknown.
  expect(within(trend).getByText('2026-11-30').closest('tr')?.textContent).toBe('2026-11-30060000');
});

it('shows the corrective outcome and the raw and adjusted unattended trend (ticket 0385)', async () => {
  const counts = (raw: number, adjusted: number) => ({ raw, adjusted });
  const none = counts(0, 0);
  headline = {
    ...POPULATED,
    incidentOutcomes: [
      {
        cause: 'review-budget',
        class: 'recoverable',
        ticket: 12,
        fixedAt: '2026-11-30T10:00:00.000Z',
        before: { jobs: 4, incidents: 4, rate: 1 },
        after: { jobs: 10, incidents: 0, rate: 0 },
        verdict: 'stopped',
        alongside: ['orch-defect'],
      },
    ],
    unattendedTrend: {
      '2026-11-30': {
        byClass: {
          'inherently-human': counts(2, 0),
          recoverable: counts(1, 1),
          unnecessary: none,
          'system-defect': none,
          external: none,
          unknown: none,
        },
        unattended: { n: 5, of: 8 },
        adjusted: { n: 5, of: 6, excluded: 2 },
      },
    },
  };
  await mount();
  const outcome = screen.getByRole('table', { name: 'Corrective outcome' });
  expect(within(outcome).getByRole('link', { name: '0012' })).toHaveAttribute(
    'href',
    '#/tickets/12',
  );
  expect(outcome.textContent).toContain('4 in 4 jobs (1.00 per job)');
  expect(outcome.textContent).toContain('0 in 10 jobs (0.00 per job)');
  expect(outcome.textContent).toContain('stopped, alongside orch-defect');

  const trend = screen.getByRole('table', { name: 'Unattended trend' });
  const row = within(trend).getByText('2026-11-30').closest('tr');
  expect(row?.textContent).toBe('2026-11-305 of 85 of 6, 2 excluded2 / 01 / 10 / 00 / 00 / 00 / 0');
  expect(
    within(trend).getByRole('columnheader', { name: 'recoverable (raw / adjusted)' }),
  ).toBeInTheDocument();
});

it('says so when there is no corrective outcome or unattended trend (ticket 0385)', async () => {
  await mount();
  expect(screen.getByRole('table', { name: 'Corrective outcome' }).textContent).toContain(
    'No linked corrective tickets.',
  );
  expect(screen.getByRole('table', { name: 'Unattended trend' }).textContent).toContain(
    'No finished controller-run jobs.',
  );
});
