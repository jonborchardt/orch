// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  BoardRow,
  ControllerStatus,
  Progress,
  RunnerStatus,
  FinishOption,
  TicketEvent,
  TicketFinish,
  TicketJob,
  TicketOutcome,
  TicketView,
} from '../../src/server/types.ts';
import { App } from './App.tsx';
import { localTime, shortDateTime } from './format.ts';
import { theme } from './theme.ts';

// The full suite runs ~20 process-heavy files in parallel; the 1 s default flakes under that load.
configure({ asyncUtilTimeout: 10_000 });

const ALPHA = 'github.com/acme/alpha';
/** `finishOptions` with no box marked as a step after the merge. */
const GENERIC_FINISH: FinishOption[] = [
  {
    finish: 'split',
    label: 'Move to a follow-up and close',
    command: 'orch ticket split 0006',
    item: null,
    recommended: false,
    outcome: 'The unticked boxes move to a new open follow-up ticket, and this one closes.',
    holdOutcome:
      'The unticked boxes move to a follow-up held as a question for a person, and this one closes.',
  },
  {
    finish: 'close',
    label: 'They are done, close',
    command: 'orch ticket done 0006 --tick-all',
    item: null,
    recommended: false,
    outcome: 'Every box is ticked and the ticket closes as done.',
  },
  {
    finish: 'rework',
    label: 'Rework',
    command: 'orch ticket reopen 0006',
    item: null,
    recommended: false,
    outcome: 'The ticket reopens and the controller works it again.',
  },
];
const BETA = 'github.com/acme/beta';

function ticket(over: Partial<TicketView> & { id: number }): TicketView {
  return {
    repo: ALPHA,
    repoPath: '/r/alpha',
    title: `Ticket ${String(over.id)}`,
    status: 'open',
    type: 'feature',
    area: 'web',
    priority: 'P3',
    effort: 1,
    rank: null,
    duplicateOf: null,
    classified: 'auto',
    body: '',
    origin: null,
    originJob: null,
    originTicket: null,
    originCommit: null,
    originRole: null,
    seedBranch: null,
    seedSha: null,
    revision: 1,
    createdAt: '2026-11-20T08:00:00.000Z',
    updatedAt: '2026-11-20T08:00:00.000Z',
    dependsOn: [],
    related: [],
    key: String(over.id).padStart(4, '0'),
    ready: (over.status ?? 'open') === 'open',
    blockedBy: [],
    activeJob: null,
    waitingOn: [],
    waits: null,
    brief: null,
    briefMissing: false,
    briefHint: null,
    questionOptions: [],
    ...over,
  };
}

const STEP_IDS = ['spec', 'build', 'simplify', 'review', 'approve', 'pr', 'ci', 'done'] as const;
/** A progress model as the server builds it; a fast job has only build, pr, ci, done. */
function progress(
  id: (typeof STEP_IDS)[number] | 'completed',
  at: 'current' | 'stopped',
  label: string,
  fast = false,
): Progress {
  const ids = STEP_IDS.filter((s) => !fast || ['build', 'pr', 'ci', 'done'].includes(s));
  const position = id === 'completed' ? ids.length : ids.indexOf(id);
  return {
    steps: ids.map((s, i) => ({
      id: s,
      label: s,
      state: i < position ? 'done' : i === position ? at : 'not-started',
    })),
    position,
    label,
    specChallenge: null,
  };
}

/** Only what the Tickets section reads of a board row. */
function job(n: number, over: Partial<BoardRow> = {}): BoardRow {
  return {
    id: `job-0000000${String(n)}`,
    ticketId: n,
    title: `Job ${String(n)}`,
    repo: ALPHA,
    repoPath: '/r/alpha',
    stage: 'build',
    status: 'running',
    liveness: 'running',
    outcome: null,
    updatedAt: '2026-11-20T09:00:00.000Z',
    pr: { url: null, state: null, phase: 'no-pr', refreshable: false },
    mode: 'full',
    round: 0,
    maxRounds: 3,
    ci: { repairs: 0, maxRepairs: 2 },
    progress: progress('build', 'current', 'Build'),
    ...over,
  } as BoardRow;
}

const idle = (over: Partial<RunnerStatus> = {}): RunnerStatus => ({
  controllers: [],
  last: null,
  build: null,
  waiting: [],
  parked: [],
  questions: [],
  ...over,
});
const controller = (over: Partial<ControllerStatus> = {}): ControllerStatus => ({
  key: null,
  scope: 'every repository',
  state: 'running',
  pid: 4242,
  mode: 'queue',
  repo: null,
  startedAt: '2026-11-20T09:00:00.000Z',
  stop: { next: false, now: false },
  current: null,
  inFlight: [],
  wait: null,
  next: 'Resume a stranded in-progress ticket, else select the next ready one.',
  maxJobsInFlight: 1,
  maxJobsInFlightIgnored: null,
  ...over,
});

interface Refusal {
  status: number;
  type: string;
  message: string;
}
let db: {
  tickets: TicketView[];
  /** The server's order of the open tickets. */
  order: number[];
  rows: BoardRow[];
  runner: RunnerStatus;
  jobs: Record<number, TicketJob[]>;
  /** Merge receipts the server computed, by ticket. */
  receipts: Record<number, { jobId: string; markdown: string; summary: string }>;
  /** How a closed ticket ended, as the server computed it, by ticket. */
  outcomes: Record<number, TicketOutcome>;
  /** The causes a ticket recorded (`corrects`), by ticket. */
  causes: Record<
    number,
    { jobId: string; status: string; basis: string; correctedTicket?: number }[]
  >;
  /** What the server says is left of a merged ticket, by ticket; served only while in progress. */
  finish: Record<number, TicketFinish>;
  /** `/api/tickets/areas` answers 500 while set. */
  areasDown?: boolean;
  /** What the server's `finishOptions` gives for a ticket with something to finish. */
  finishOptions: FinishOption[];
  /** The artifact that raised an agent ticket (`originArtifact`), by ticket. */
  originArtifacts: Record<number, string>;
  history: TicketEvent[];
  /** Every POST, in order. */
  posts: { url: string; body: Record<string, unknown> }[];
  /** The next POST is answered with this instead of being applied. */
  refuse: Refusal | null;
  gets: string[];
};

const STATUS_AFTER = {
  start: 'in-progress',
  done: 'done',
  split: 'done',
  drop: 'dropped',
  duplicate: 'duplicate',
  reopen: 'open',
} as const;

/** A stand-in for the ticket API: it applies writes plainly and validates nothing. */
function mockFetch() {
  const f = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.pathname : '';
    const json = (status: number, body: unknown) =>
      Promise.resolve(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    const summaries = (ts: TicketView[]) => ({
      total: ts.length,
      tickets: ts.map((t) => ({ ...t, body: undefined })),
    });
    const find = (n: string) => db.tickets.find((t) => t.id === Number(n));
    const missing = (n: string) =>
      json(404, { error: { type: 'NotFoundError', message: `No ticket ${n.padStart(4, '0')}` } });
    if (init?.method === 'POST') {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      db.posts.push({ url, body });
      if (db.refuse) {
        const { status, type, message } = db.refuse;
        db.refuse = null;
        return json(status, { error: { type, message } });
      }
      if (url === '/api/tickets') {
        const created = ticket({
          ...(body as Partial<TicketView>),
          id: Math.max(0, ...db.tickets.map((t) => t.id)) + 1,
          repo: ALPHA,
          repoPath: String(body['repo']),
        });
        db.tickets.push(created);
        return json(201, created);
      }
      const m = /^\/api\/tickets\/(\d+)\/actions$/.exec(url);
      const t = m ? find(m[1] ?? '') : undefined;
      if (!t) return missing(m?.[1] ?? '?');
      const { action, target, of, ...fields } = body;
      delete fields['revision'];
      if (action === 'edit') Object.assign(t, fields);
      else if (action === 'cause-set') {
        const cause = db.causes[t.id]?.find((c) => c.jobId === fields['job']);
        if (cause) cause.status = String(fields['status']);
      } else if (action === 'dep-add') t.dependsOn.push(Number(target));
      else if (action === 'dep-remove') t.dependsOn = t.dependsOn.filter((d) => d !== target);
      else if (typeof action === 'string' && action in STATUS_AFTER) {
        t.status = STATUS_AFTER[action as keyof typeof STATUS_AFTER];
        t.ready = t.status === 'open';
        t.duplicateOf = of === undefined ? null : Number(of);
      }
      t.revision++;
      return json(200, t);
    }
    db.gets.push(url);
    if (url === '/api/jobs') return json(200, db.rows);
    if (url === '/api/repos') return json(200, []);
    if (url === '/api/session') return json(200, { csrf: 'tok' });
    if (url === '/api/runner') return json(200, db.runner);
    if (url === '/api/running')
      return json(200, {
        controllers: [],
        sessions: [],
        idle: { since: null, source: 'none', last: null },
      });
    if (url === '/api/tickets?view=all') return json(200, summaries(db.tickets));
    if (url === '/api/tickets?view=order') {
      return json(200, summaries(db.order.flatMap((n) => find(String(n)) ?? [])));
    }
    if (url === '/api/tickets/areas') {
      if (db.areasDown) return json(500, { error: { type: 'Error', message: 'down' } });
      return json(
        200,
        ['core', 'web', 'other'].map((name) => ({ name, description: name })),
      );
    }
    const one = /^\/api\/tickets\/(\d+)(\/history|\/flow)?$/.exec(url);
    if (one) {
      const t = find(one[1] ?? '');
      if (!t) return missing(one[1] ?? '');
      if (one[2] === '/flow') {
        const graph = { authority: 'local', mode: 'full', nodes: [], edges: [], current: null };
        const repository = {
          verify: { runs: [] },
          ci: { reads: [], prUrl: null },
          pr: { branch: null, pushes: [], prUrl: null },
          merge: null,
        };
        return json(200, {
          jobId: null,
          jobs: [],
          steps: [],
          at: null,
          authority: 'local',
          graph,
          waiting: null,
          repository,
        });
      }
      if (one[2]) return json(200, db.history);
      return json(200, {
        ticket: t,
        dependents: db.tickets.filter((x) => x.dependsOn.includes(t.id)).map((x) => x.id),
        jobs: db.jobs[t.id] ?? [],
        assets: [],
        assetDir: '/assets',
        receipt: db.receipts[t.id] ?? null,
        outcome: db.outcomes[t.id] ?? null,
        acceptance: null,
        corrects: (db.causes[t.id] ?? []).map((c) => ({
          ticketId: t.id,
          correctedTicket: null,
          ...c,
        })),
        // The same rows, read from the corrected ticket's side.
        correctedBy: Object.entries(db.causes).flatMap(([by, list]) =>
          list
            .filter((c) => c.correctedTicket === t.id)
            .map((c) => ({ ticketId: Number(by), ...c })),
        ),
        finish: t.status === 'in-progress' && !t.activeJob ? (db.finish[t.id] ?? null) : null,
        finishOptions:
          t.status === 'in-progress' && !t.activeJob && db.finish[t.id] ? db.finishOptions : [],
        originArtifact: db.originArtifacts[t.id] ?? null,
      });
    }
    return json(404, { error: { type: 'NotFoundError', message: `no ${url}` } });
  });
  vi.stubGlobal('fetch', f);
  return f;
}

function mount(hash: string) {
  window.location.hash = hash;
  return render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={50} />
    </ThemeProvider>,
  );
}
function go(hash: string) {
  window.location.hash = hash;
  fireEvent(window, new HashChangeEvent('hashchange'));
}
const table = () => screen.findByRole('table', { name: 'Tickets' });
const ids = () =>
  [...document.querySelectorAll('[data-ticket-id]')].map((r) => r.getAttribute('data-ticket-id'));
const rowOf = (n: number) => {
  const r = document.querySelector<HTMLElement>(`[data-ticket-id="${String(n)}"]`);
  if (!r) throw new Error(`no row for ticket ${String(n)}`);
  return r;
};
const stateOf = (el: HTMLElement) =>
  el.querySelector('[data-ticket-state]')?.getAttribute('data-ticket-state');
const pick = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
const header = () => screen.findByTestId('ticket-header');
const lastPost = () => db.posts.at(-1);

beforeEach(() => {
  window.localStorage.clear();
  db = {
    tickets: [
      ticket({
        id: 1,
        title: 'Fix the race',
        type: 'bug',
        area: 'core',
        priority: 'P1',
        body: '## What\n\n- [ ] open item\n- [x] finished item\n',
      }),
      ticket({
        id: 2,
        title: 'Add export',
        repo: BETA,
        repoPath: '/r/beta',
        priority: 'P2',
        effort: 0.5,
        createdAt: '2026-11-21T17:45:30.000Z',
        dependsOn: [3],
        ready: false,
        blockedBy: [
          { kind: 'dependency', ticket: 3, detail: 'depends on 0003, which is in-progress' },
        ],
      }),
      ticket({
        id: 3,
        title: 'Refactor store',
        status: 'in-progress',
        activeJob: 'job-00000003',
      }),
      ticket({ id: 4, title: 'Old thing', status: 'done' }),
      ticket({
        id: 5,
        title: 'Needs a person',
        status: 'in-progress',
        activeJob: 'job-00000005',
      }),
      ticket({ id: 6, title: 'Merged but open', status: 'in-progress' }),
      ticket({ id: 7, title: 'Waiting on CI', status: 'in-progress', activeJob: 'job-00000007' }),
      ticket({ id: 8, title: 'By hand', status: 'in-progress' }),
      ticket({ id: 9, title: 'Urgent and newest', priority: 'P1' }),
    ],
    // Not by id: only the server knows the order.
    order: [9, 1, 2],
    rows: [
      job(3),
      job(5, { stage: 'needs-human', status: 'blocked', liveness: 'blocked' }),
      job(6, {
        stage: 'completed',
        status: 'completed',
        liveness: 'completed',
        outcome: { kind: 'merged', label: 'completed: merged' },
        pr: {
          url: 'https://github.com/acme/alpha/pull/6',
          state: 'merged',
          phase: 'merged',
          refreshable: false,
        },
      }),
      job(7, { stage: 'ci', status: 'pending', liveness: 'idle' }),
    ],
    runner: idle(),
    jobs: {
      3: [
        {
          id: 'job-00000003',
          title: 'Ticket 0003: Refactor store',
          stage: 'build',
          status: 'running',
          prUrl: 'https://github.com/acme/alpha/pull/3',
          prState: 'draft',
          supersededBy: null,
          createdAt: '2026-11-20T09:00:00.000Z',
        },
      ],
    },
    history: [
      {
        id: 1,
        ticketId: 1,
        type: 'ticket.created',
        payload: { title: 'Fix the race' },
        actor: 'cli',
        createdAt: '2026-11-20T08:00:00.000Z',
      },
      {
        id: 2,
        ticketId: 1,
        type: 'ticket.priority-changed',
        payload: { from: 'P2', to: 'P1' },
        actor: 'dashboard',
        createdAt: '2026-11-20T08:05:00.000Z',
      },
    ],
    receipts: {},
    outcomes: {},
    causes: {},
    finish: {},
    finishOptions: GENERIC_FINISH,
    originArtifacts: {},
    posts: [],
    refuse: null,
    gets: [],
  };
  mockFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('sections', () => {
  it('offers Jobs and Tickets, and keeps the job controls in Jobs', async () => {
    db.rows = [];
    mount('#/jobs');
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    const link = (name: string) => within(nav).getByRole('link', { name });
    expect(link('Jobs')).toHaveAttribute('aria-current', 'page');
    expect(link('Jobs')).toHaveAttribute('href', '#/jobs');
    expect(link('Tickets')).toHaveAttribute('href', '#/tickets');
    expect(link('Tickets')).not.toHaveAttribute('aria-current');
    expect(screen.getByLabelText('Summary')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Filter' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('No jobs yet');
    });
    // Nothing about tickets is asked for until the section is opened; the factory's status is the
    // shared header's, polled on every section.
    expect(db.gets.some((u) => u.includes('ticket'))).toBe(false);
    expect(await screen.findByRole('region', { name: 'Factory status' })).toBeInTheDocument();
    expect(screen.queryByTestId('ready-line')).toBeNull();

    go('#/tickets');
    await table();
    expect(link('Tickets')).toHaveAttribute('aria-current', 'page');
    expect(link('Jobs')).not.toHaveAttribute('aria-current');
    expect(screen.queryByLabelText('Summary')).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'Filter' })).toBeNull();

    go('#/jobs');
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('No jobs yet');
    });
    expect(screen.queryByRole('table', { name: 'Tickets' })).toBeNull();
  });

  it('shows a useful empty state, and says why a ticket cannot be filed without a repository', async () => {
    db.tickets = [];
    db.order = [];
    db.rows = [];
    mount('#/tickets');
    expect(await screen.findByRole('status')).toHaveTextContent('No tickets yet');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('No ticket is ready.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New ticket' }));
    const dialog = await screen.findByRole('dialog', { name: 'New ticket' });
    expect(dialog).toHaveTextContent('No repository is known yet');
    expect(within(dialog).queryByRole('button', { name: 'Create ticket' })).toBeNull();
  });
});

describe('ticket list', () => {
  it('shows what is left in the server order, with real states, jobs, and blockers', async () => {
    mount('#/tickets');
    const t = await table();
    // In progress first, then the open tickets exactly as the server ordered them; done is hidden.
    expect(ids()).toEqual(['3', '5', '6', '7', '8', '9', '1', '2']);
    expect(
      within(t)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual([
      'Queue',
      'ID',
      'Title',
      'Repository',
      'Priority',
      'Effort (h)',
      'State',
      'Area / Type',
      'Created',
      'Job',
      'Blocked by',
    ]);
    // In progress is not "running": each ticket says what its job is actually doing.
    expect([3, 5, 6, 7, 8, 9, 2].map((n) => stateOf(rowOf(n)))).toEqual([
      'running',
      'needs human',
      'merged, not closed',
      'awaiting CI',
      'in progress',
      'ready',
      'blocked',
    ]);
    const cells = (n: number) => within(rowOf(n)).getAllByRole('cell');
    // An open row's place is its position input.
    expect(cells(9)[0]).toHaveTextContent(/^UpDownTop$/);
    expect(within(rowOf(9)).getByLabelText('Position of 0009')).toHaveValue(1);
    expect(within(rowOf(2)).getByLabelText('Position of 0002')).toHaveValue(3);
    expect(cells(3)[0]).toHaveTextContent(/^$/);
    expect(cells(1)[1]).toHaveTextContent('0001');
    expect(within(rowOf(1)).getByRole('link', { name: 'Fix the race' })).toHaveAttribute(
      'href',
      '#/tickets/1',
    );
    expect(cells(2)[3]).toHaveTextContent('beta');
    // Effort reads in hours; the stored days are the hover text.
    expect(cells(1)[5]).toHaveTextContent(/^24\.0 h$/);
    expect(cells(1)[5]).toHaveAttribute('title', '1 d');
    expect(cells(2)[5]).toHaveTextContent(/^12\.0 h$/);
    expect(cells(2)[5]).toHaveAttribute('title', '0.5 d');
    expect(cells(1)[7]).toHaveTextContent('core / bug');
    // Created is the short local date-time; the full one is the hover text and the exact ISO
    // string stays on the <time> element.
    for (const [n, iso] of [
      [1, '2026-11-20T08:00:00.000Z'],
      [2, '2026-11-21T17:45:30.000Z'],
    ] as const) {
      const time = cells(n)[8]?.querySelector('time');
      expect(time).toHaveAttribute('dateTime', iso);
      expect(time).toHaveAttribute('title', localTime(iso));
      expect(time?.textContent).toBe(shortDateTime(iso));
    }
    // The blocker is the server's sentence, with the ticket it names as a link.
    expect(cells(2)[10]).toHaveTextContent('depends on 0003, which is in-progress');
    expect(within(rowOf(2)).getByRole('link', { name: '0003' })).toHaveAttribute(
      'href',
      '#/tickets/3',
    );
    expect(within(rowOf(3)).getByRole('link', { name: 'job-00000003' })).toHaveAttribute(
      'href',
      '#/jobs/job-00000003',
    );
    // A merge is shown as what the job did, apart from the ticket's own state.
    expect(cells(6)[9]).toHaveTextContent('job-00000006 completed: merged');
    // The whole view costs a fixed number of requests: none is per ticket.
    await waitFor(() => {
      expect(db.gets.filter((u) => u === '/api/runner').length).toBeGreaterThan(1);
    });
    expect(new Set(db.gets)).toEqual(
      new Set([
        '/api/tickets?view=all',
        '/api/tickets?view=order',
        '/api/jobs',
        '/api/runner',
        '/api/running',
        '/api/tickets/areas',
      ]),
    );
  });

  it('filters by readiness, status, repository, priority, area, type, and text', async () => {
    mount('#/tickets');
    await table();
    expect(screen.getByLabelText('Show')).toHaveValue('current');
    expect(screen.getByRole('option', { name: 'ready (2)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'blocked (1)' })).toBeInTheDocument();
    pick('Show', 'ready');
    expect(ids()).toEqual(['9', '1']);
    pick('Show', 'blocked');
    expect(ids()).toEqual(['2']);
    pick('Show', 'done');
    expect(ids()).toEqual(['4']);
    pick('Show', 'all');
    expect(ids()).toHaveLength(9);

    pick('Show', 'current');
    pick('Repository', BETA);
    expect(ids()).toEqual(['2']);
    pick('Repository', '');
    pick('Priority', 'P1');
    expect(ids()).toEqual(['9', '1']);
    pick('Priority', '');
    pick('Area', 'core');
    expect(ids()).toEqual(['1']);
    pick('Area', '');
    pick('Type', 'bug');
    expect(ids()).toEqual(['1']);
    pick('Type', '');

    const search = screen.getByRole('searchbox', { name: 'Search' });
    fireEvent.change(search, { target: { value: 'EXPORT' } });
    expect(ids()).toEqual(['2']);
    fireEvent.change(search, { target: { value: '0009' } });
    expect(ids()).toEqual(['9']);
    fireEvent.change(search, { target: { value: 'nothing like this' } });
    expect(screen.getByRole('status')).toHaveTextContent(
      'No ticket matches these filters (9 in all)',
    );
  });

  it('keeps the filters across a visit to a ticket', async () => {
    mount('#/tickets');
    await table();
    pick('Show', 'ready');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search' }), {
      target: { value: 'race' },
    });
    expect(ids()).toEqual(['1']);
    go('#/tickets/1');
    expect(await header()).toHaveTextContent('Fix the race');
    fireEvent.click(screen.getByRole('link', { name: '← Tickets' }));
    go('#/tickets');
    await table();
    expect(screen.getByLabelText('Show')).toHaveValue('ready');
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('race');
    expect(ids()).toEqual(['1']);
  });

  it('filters by origin, and keeps the choice across a visit to a ticket', async () => {
    const set = (id: number, origin: TicketView['origin']) => {
      const t = db.tickets.find((x) => x.id === id);
      if (t) t.origin = origin;
    };
    set(1, 'agent');
    set(2, 'person');
    set(7, 'orch');
    mount('#/tickets');
    await table();
    expect(
      within(screen.getByLabelText('Origin'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Any', 'person', 'agent', 'orch']);
    // A row with no recorded origin shows only under Any.
    expect(ids()).toContain('8');
    pick('Origin', 'person');
    expect(ids()).toEqual(['2']);
    pick('Origin', 'orch');
    expect(ids()).toEqual(['7']);
    pick('Origin', 'agent');
    expect(ids()).toEqual(['1']);
    go('#/tickets/1');
    await header();
    go('#/tickets');
    await table();
    expect(screen.getByLabelText('Origin')).toHaveValue('agent');
    expect(ids()).toEqual(['1']);
  });

  it('changes a priority from the row with its revision, then shows the order the server gives', async () => {
    mount('#/tickets');
    await table();
    db.order = [9, 2, 1];
    const values = (label: string) =>
      within(screen.getByLabelText(label))
        .getAllByRole('option')
        .map((o) => (o as HTMLOptionElement).value)
        .filter(Boolean);
    expect(values('Priority of 0001')).toEqual(['P0', 'P1', 'P2', 'P3', 'P4', 'P5']);
    expect(values('Priority')).toEqual(['P0', 'P1', 'P2', 'P3', 'P4', 'P5']);
    fireEvent.change(screen.getByLabelText('Priority of 0001'), { target: { value: 'P5' } });
    await waitFor(() => {
      expect(ids().slice(-3)).toEqual(['9', '2', '1']);
    });
    expect(db.posts).toEqual([
      { url: '/api/tickets/1/actions', body: { action: 'edit', priority: 'P5', revision: 1 } },
    ]);
    expect(screen.getByLabelText('Priority of 0001')).toHaveValue('P5');

    // A refusal is shown, and the row goes back to what the server holds.
    db.refuse = {
      status: 409,
      type: 'OwnershipError',
      message: 'Stale revision: expected 2, ticket 0001 is at 3.',
    };
    fireEvent.change(screen.getByLabelText('Priority of 0001'), { target: { value: 'P1' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ticket 0001: Stale revision: expected 2, ticket 0001 is at 3.',
    );
    expect(screen.getByLabelText('Priority of 0001')).toHaveValue('P5');
  });

  it('moves an open ticket with Up, Down, and Top, then shows the order the server gives', async () => {
    mount('#/tickets');
    await table();
    // Only open rows can move.
    expect(within(rowOf(3)).queryByRole('button', { name: /^Move/ })).toBeNull();
    db.order = [1, 9, 2];
    fireEvent.click(screen.getByRole('button', { name: 'Move 0001 up' }));
    await waitFor(() => {
      expect(ids().slice(-3)).toEqual(['1', '9', '2']);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move 0009 down' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move 0002 to the top' }));
    await waitFor(() => {
      expect(db.posts).toHaveLength(3);
    });
    expect(db.posts).toEqual([
      { url: '/api/tickets/1/actions', body: { action: 'move', up: true, revision: 1 } },
      { url: '/api/tickets/9/actions', body: { action: 'move', down: true, revision: 1 } },
      { url: '/api/tickets/2/actions', body: { action: 'move', top: true, revision: 1 } },
    ]);

    db.refuse = {
      status: 422,
      type: 'ValidationError',
      message: 'Ticket 0001 is already first.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Move 0001 up' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ticket 0001: Ticket 0001 is already first.',
    );
  });

  it('moves an open ticket to a typed position with one request, from the keyboard', async () => {
    mount('#/tickets');
    await table();
    expect(screen.queryByLabelText('Position of 0003')).toBeNull();
    for (const [key, at] of [
      ['0009', '1'],
      ['0001', '2'],
      ['0002', '3'],
    ] as const) {
      expect(screen.getByLabelText(`Position of ${key}`)).toHaveValue(Number(at));
    }
    const two = screen.getByLabelText('Position of 0002');
    // Unchanged, or typed and left without Enter: nothing is sent.
    fireEvent.keyDown(two, { key: 'Enter' });
    fireEvent.change(two, { target: { value: '1' } });
    fireEvent.blur(two);
    expect(two).toHaveValue(3);
    expect(db.posts).toEqual([]);

    db.order = [2, 9, 1];
    two.focus();
    fireEvent.change(two, { target: { value: '1' } });
    fireEvent.keyDown(two, { key: 'Enter' });
    await waitFor(() => {
      expect(ids().slice(-3)).toEqual(['2', '9', '1']);
    });
    expect(db.posts).toEqual([
      { url: '/api/tickets/2/actions', body: { action: 'move', position: 1, revision: 1 } },
    ]);
    // The same input, now showing the new place, still has keyboard focus.
    expect(screen.getByLabelText('Position of 0002')).toBe(two);
    expect(two).toHaveValue(1);
    expect(two).toHaveFocus();

    db.refuse = {
      status: 422,
      type: 'ValidationError',
      message: 'Ticket 0001 cannot move before 0009: it depends on 0009.',
    };
    const one = screen.getByLabelText('Position of 0001');
    fireEvent.change(one, { target: { value: '1' } });
    fireEvent.keyDown(one, { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ticket 0001: Ticket 0001 cannot move before 0009: it depends on 0009.',
    );
    expect(db.posts).toHaveLength(2);
  });

  it('files a ticket for a known checkout and opens it', async () => {
    mount('#/tickets');
    await table();
    fireEvent.click(screen.getByRole('button', { name: 'New ticket' }));
    const dialog = await screen.findByRole('dialog', { name: 'New ticket' });
    const d = within(dialog);
    const create = d.getByRole('button', { name: 'Create ticket' });
    expect(create).toBeDisabled();
    // The API takes a path: the choices are the checkouts of existing tickets and jobs.
    expect(
      within(d.getByLabelText('Repository'))
        .getAllByRole('option')
        .map((o) => [o.getAttribute('value'), o.textContent]),
    ).toEqual([
      ['/r/alpha', `${ALPHA} (/r/alpha)`],
      ['/r/beta', `${BETA} (/r/beta)`],
    ]);
    fireEvent.change(d.getByLabelText(/^Title/), { target: { value: 'Brand new' } });
    fireEvent.change(d.getByLabelText('Repository'), { target: { value: '/r/beta' } });
    fireEvent.change(d.getByLabelText('Priority'), { target: { value: 'P2' } });
    fireEvent.change(d.getByLabelText('Description (Markdown)'), {
      target: { value: '- [ ] first' },
    });

    db.refuse = { status: 422, type: 'ValidationError', message: 'area must be one of core, web' };
    fireEvent.click(create);
    expect(await d.findByRole('alert')).toHaveTextContent('area must be one of core, web');
    expect(db.tickets).toHaveLength(9);

    fireEvent.click(create);
    expect(await header()).toHaveTextContent('Brand new');
    expect(window.location.hash).toBe('#/tickets/10');
    expect(lastPost()).toEqual({
      url: '/api/tickets',
      body: {
        title: 'Brand new',
        repo: '/r/beta',
        type: 'feature',
        area: 'other',
        priority: 'P2',
        // The form's default, the one the server stores when none is given.
        effort: 0.075,
        body: '- [ ] first',
      },
    });
  });
});

describe('filters in the URL (ticket 0516)', () => {
  const ticketsNav = () =>
    within(screen.getByRole('navigation', { name: 'Sections' })).getByRole('link', {
      name: 'Tickets',
    });
  const search = () => screen.getByRole('searchbox', { name: 'Search' });
  const url = (q: Record<string, string>) => `#/tickets?${new URLSearchParams(q).toString()}`;

  it('a fresh load shows the URL filters and lists only the matching tickets (AC1)', async () => {
    mount(url({ repo: BETA, area: 'web', priority: 'P2' }));
    await table();
    expect(screen.getByLabelText('Repository')).toHaveValue(BETA);
    expect(screen.getByLabelText('Area')).toHaveValue('web');
    expect(screen.getByLabelText('Priority')).toHaveValue('P2');
    expect(ids()).toEqual(['2']);
  });

  it('every filter round-trips through the URL (AC1)', async () => {
    const t = db.tickets.find((x) => x.id === 1);
    if (t) t.origin = 'agent';
    const all = url({
      show: 'all',
      repo: ALPHA,
      priority: 'P1',
      area: 'core',
      type: 'bug',
      origin: 'agent',
      q: 'race',
    });
    mount(all);
    await table();
    expect(screen.getByLabelText('Show')).toHaveValue('all');
    expect(screen.getByLabelText('Type')).toHaveValue('bug');
    expect(screen.getByLabelText('Origin')).toHaveValue('agent');
    expect(search()).toHaveValue('race');
    expect(ids()).toEqual(['1']);
    await new Promise((r) => setTimeout(r, 100));
    expect(window.location.hash).toBe(all);
    expect(ticketsNav()).toHaveAttribute('href', all);
  });

  it('changes replace the URL without history or hashchange; clearing gives #/tickets (AC2)', async () => {
    mount('#/tickets');
    await table();
    const length = window.history.length;
    const changes = vi.fn();
    window.addEventListener('hashchange', changes);
    try {
      pick('Priority', 'P1');
      expect(window.location.hash).toBe('#/tickets?priority=P1');
      pick('Repository', ALPHA);
      expect(window.location.hash).toBe(url({ repo: ALPHA, priority: 'P1' }));
      pick('Show', 'all');
      expect(window.location.hash).toBe(url({ show: 'all', repo: ALPHA, priority: 'P1' }));
      pick('Show', 'current');
      pick('Repository', '');
      pick('Priority', '');
      expect(window.location.hash).toBe('#/tickets');
      expect(window.history.length).toBe(length);
      expect(changes).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('hashchange', changes);
    }
  });

  it('Search writes the URL once after typing stops, or at once on blur (AC2)', async () => {
    mount('#/tickets');
    await table();
    const replace = vi.spyOn(window.history, 'replaceState');
    vi.useFakeTimers();
    try {
      for (const v of ['r', 'ra', 'rac']) {
        fireEvent.change(search(), { target: { value: v } });
        vi.advanceTimersByTime(300);
        expect(window.location.hash).toBe('#/tickets');
      }
      vi.advanceTimersByTime(100);
      expect(window.location.hash).toBe('#/tickets?q=rac');
      expect(replace.mock.calls.map((c) => c[2])).toEqual(['#/tickets?q=rac']);
      fireEvent.change(search(), { target: { value: 'race' } });
      fireEvent.blur(search());
      expect(window.location.hash).toBe('#/tickets?q=race');
      // A pending write is dropped when the route changes.
      fireEvent.change(search(), { target: { value: 'zzz' } });
      go('#/tickets/1');
      vi.advanceTimersByTime(1000);
      expect(window.location.hash).toBe('#/tickets/1');
    } finally {
      vi.useRealTimers();
      replace.mockRestore();
    }
  });

  it.each([
    ['#/tickets?priority=P9', 'Priority', ''],
    ['#/tickets?show=bogus', 'Show', 'current'],
    ['#/tickets?type=nope', 'Type', ''],
    ['#/tickets?origin=nope', 'Origin', ''],
    ['#/tickets?area=nope', 'Area', ''],
  ])('%s falls back to its default and leaves the URL (AC5)', async (hash, label, value) => {
    mount(hash);
    await table();
    expect(screen.getByLabelText(label)).toHaveValue(value);
    await waitFor(() => {
      expect(window.location.hash).toBe('#/tickets');
    });
  });

  it('a repo no ticket has gives All repositories once the tickets load (AC5)', async () => {
    mount(url({ repo: 'github.com/nobody/nothing', priority: 'P1' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/tickets?priority=P1');
    });
    expect(screen.getByLabelText('Repository')).toHaveValue('');
    expect(screen.getByLabelText('Priority')).toHaveValue('P1');
  });

  it('keeps an area that only the areas list has, and survives a malformed escape (AC5)', async () => {
    // No ticket matches either, so the filters show without a table.
    const filters = () => screen.findByRole('search', { name: 'Ticket filters' });
    mount('#/tickets?area=other');
    await filters();
    await waitFor(() => {
      expect(db.gets).toContain('/api/tickets/areas');
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByLabelText('Area')).toHaveValue('other');
    expect(window.location.hash).toBe('#/tickets?area=other');
    cleanup();
    mount('#/tickets?q=%E0%A4%A');
    await filters();
    expect(search()).toHaveValue(new URLSearchParams('q=%E0%A4%A').get('q'));
  });

  it('a failed areas list keeps showing the URL area in the picker (AC5)', async () => {
    db.areasDown = true;
    mount('#/tickets?area=nope');
    await screen.findByRole('search', { name: 'Ticket filters' });
    await waitFor(() => {
      expect(db.gets).toContain('/api/tickets/areas');
    });
    expect(screen.getByLabelText('Area')).toHaveValue('nope');
    expect(window.location.hash).toBe('#/tickets?area=nope');
  });

  it('a hashchange with parameters sets exactly those; a bare #/tickets keeps them (AC6)', async () => {
    mount('#/tickets');
    await table();
    pick('Priority', 'P1');
    fireEvent.change(search(), { target: { value: 'race' } });
    fireEvent.blur(search());
    go('#/tickets?type=bug');
    await waitFor(() => {
      expect(screen.getByLabelText('Type')).toHaveValue('bug');
    });
    expect(screen.getByLabelText('Priority')).toHaveValue('');
    expect(search()).toHaveValue('');
    pick('Priority', 'P1');
    const kept = url({ priority: 'P1', type: 'bug' });
    expect(window.location.hash).toBe(kept);
    go('#/tickets/1');
    await header();
    go('#/tickets');
    await table();
    expect(window.location.hash).toBe(kept);
    expect(screen.getByLabelText('Priority')).toHaveValue('P1');
    expect(ids()).toEqual(['1']);
  });

  it('the Tickets tab links to the filtered list from a ticket and another section (AC7)', async () => {
    mount('#/tickets');
    await table();
    pick('Priority', 'P1');
    go('#/tickets/1');
    await header();
    expect(ticketsNav()).toHaveAttribute('href', '#/tickets?priority=P1');
    go('#/jobs');
    expect(ticketsNav()).toHaveAttribute('href', '#/tickets?priority=P1');
    // The ticket page keeps `?finish=`; the list ignores it.
    go('#/tickets?finish=close');
    await table();
    expect(screen.getByLabelText('Priority')).toHaveValue('P1');
    expect(window.location.hash).toBe('#/tickets?priority=P1');
  });
});

describe('factory status', () => {
  const region = () => screen.findByRole('region', { name: 'Factory status' });
  const stateIs = async (state: string) => {
    const r = await region();
    await waitFor(() => {
      expect(r.querySelector('[data-runner]')).toHaveAttribute('data-runner', state);
    });
    return r;
  };

  it('shows idle, running, a stop request, and an interrupted session, with no control', async () => {
    db.runner = idle({
      last: {
        scope: ALPHA,
        at: '2026-11-20T07:00:00.000Z',
        reason: 'no ready ticket is left',
        completed: 2,
        attempted: 3,
      },
    });
    mount('#/tickets');
    let r = await stateIs('idle');
    expect(r).toHaveTextContent('Nothing is running. orch start resumes a stranded');
    expect(r.querySelectorAll('[data-runner]')).toHaveLength(1);
    expect(r).toHaveTextContent(
      `no ready ticket is left (2 of 3 attempted tickets done, ${ALPHA})`,
    );
    // The first ready ticket of the queue, never promised as what runs next: the Tickets list's
    // line, below the shared header's box and outside it.
    const ready = await screen.findByTestId('ready-line');
    expect(ready).toHaveTextContent(
      'Highest-priority ready ticket: 0009 Urgent and newest (2 ready)',
    );
    expect(r).not.toHaveTextContent('Highest-priority ready ticket');
    expect(r).not.toHaveTextContent(/next ticket/i);
    expect(r.contains(ready)).toBe(false);
    expect(r.compareDocumentPosition(ready) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(ready).getByRole('link', { name: '0009' })).toHaveAttribute(
      'href',
      '#/tickets/9',
    );

    const building: ControllerStatus['current'] = {
      ticket: '0003',
      pick: 'ready',
      job: 'job-00000003',
      repo: ALPHA,
      stage: 'build',
      status: 'running',
      waiting: 'agent',
      childPid: 5,
      childAlive: true,
    };
    db.runner = idle({
      controllers: [
        controller({
          stop: { next: true, now: false },
          current: building,
          next: 'Run the job through the factory, then exit.',
        }),
      ],
    });
    r = await stateIs('running');
    expect(r).toHaveTextContent('queue of every repository');
    expect(r).toHaveTextContent(
      `ticket 0003 · job-00000003 at build (running) · ${ALPHA} · waiting for agent`,
    );
    // Only what /api/runner returns: the ticket key, not its title.
    expect(r).not.toHaveTextContent('Refactor store');
    expect(within(r).getByRole('link', { name: '0003' })).toHaveAttribute('href', '#/tickets/3');
    expect(within(r).getByRole('link', { name: 'job-00000003' })).toHaveAttribute(
      'href',
      '#/jobs/job-00000003',
    );
    expect(r).toHaveTextContent('stop requested: after this ticket');
    expect(r).toHaveTextContent('Run the job through the factory, then exit.');

    db.runner = idle({
      controllers: [
        controller({
          scope: ALPHA,
          state: 'interrupted',
          pid: null,
          mode: 'ticket',
          stop: { next: false, now: true },
          current: {
            ticket: '0005',
            pick: null,
            job: 'job-00000005',
            repo: ALPHA,
            stage: 'needs-human',
            status: 'blocked',
            waiting: 'human',
            childPid: null,
            childAlive: false,
          },
          next: 'The controller is gone. orch resume continues the session; orch stop discards it.',
        }),
      ],
    });
    r = await stateIs('interrupted');
    expect(r).toHaveTextContent(`one ticket (orch do) in ${ALPHA}`);
    expect(r).toHaveTextContent('waiting for a person');
    expect(r).toHaveTextContent('stop requested: now');
    expect(r).toHaveTextContent('orch resume continues the session');
    // The status box has no control: the CLI starts and resumes; the Repos tab files stops.
    expect(within(r).queryAllByRole('button')).toHaveLength(0);
    expect(db.posts).toEqual([]);
  });

  it('shows one line per controller when two repositories run at once', async () => {
    db.runner = idle({
      controllers: [
        controller({ scope: ALPHA, repo: 'E:/alpha', stop: { next: true, now: false } }),
        controller({
          scope: BETA,
          state: 'interrupted',
          pid: null,
          repo: 'E:/beta',
          next: 'The controller is gone. orch resume continues the session; orch stop discards it.',
        }),
      ],
    });
    mount('#/tickets');
    const r = await region();
    await waitFor(() => {
      expect(r.querySelectorAll('[data-controller]')).toHaveLength(2);
    });
    const [a, b] = [...r.querySelectorAll<HTMLElement>('[data-controller]')];
    expect(a).toHaveAttribute('data-controller', ALPHA);
    expect(a).toHaveTextContent(`running`);
    expect(a).toHaveTextContent(`queue of ${ALPHA}`);
    expect(a).toHaveTextContent('stop requested: after this ticket');
    expect(b).toHaveTextContent('interrupted');
    expect(b).toHaveTextContent(`queue of ${BETA}`);
    expect(b).not.toHaveTextContent('stop requested');
    expect(b).toHaveTextContent('orch resume continues the session');
    expect(within(r).queryAllByRole('button')).toHaveLength(0);
  });
});

describe('ticket detail', () => {
  it('shows where a ticket came from, and nothing when no origin is recorded', async () => {
    const one = db.tickets.find((t) => t.id === 1);
    if (!one) throw new Error('no ticket 1');
    Object.assign(one, {
      origin: 'agent',
      originJob: 'job-x',
      originRole: 'builder',
      originCommit: '0123456789abcdef0123456789abcdef01234567',
    });
    const view = mount('#/tickets/1');
    await header();
    const origin = screen.getByTestId('ticket-origin');
    expect(origin).toHaveTextContent('filed by agent builder in job-x at 0123456');
    expect(origin).not.toHaveTextContent('01234567');
    expect(within(origin).getByRole('link', { name: 'job-x' })).toHaveAttribute(
      'href',
      '#/jobs/job-x',
    );
    view.unmount();

    // A part the row does not hold is left out.
    Object.assign(one, { originRole: null, originCommit: null });
    const partial = mount('#/tickets/1');
    await header();
    expect(screen.getByTestId('ticket-origin').textContent).toBe(' · filed by agent in job-x');
    partial.unmount();

    for (const o of ['person', 'orch'] as const) {
      // Origin parts on a non-agent row are not shown.
      Object.assign(one, { origin: o, originJob: 'job-x', originRole: 'builder' });
      const v = mount('#/tickets/1');
      await header();
      const el = screen.getByTestId('ticket-origin');
      expect(el.textContent).toBe(` · filed by ${o}`);
      expect(within(el).queryByRole('link')).toBeNull();
      v.unmount();
    }

    Object.assign(one, { origin: null, originJob: null, originRole: null });
    mount('#/tickets/1');
    const h = await header();
    expect(screen.queryByTestId('ticket-origin')).toBeNull();
    expect(h).not.toHaveTextContent(/filed by|origin|unknown|person/i);
  });

  it("links an agent ticket's origin ticket and the artifact that raised it (ticket 0510)", async () => {
    const one = db.tickets.find((t) => t.id === 1);
    if (!one) throw new Error('no ticket 1');
    Object.assign(one, {
      origin: 'agent',
      originJob: 'job-x',
      originTicket: 505,
      originRole: 'correctness',
      originCommit: null,
    });
    db.originArtifacts = { 1: 'round-2/review-correctness.md' };
    const view = mount('#/tickets/1');
    await header();
    const origin = screen.getByTestId('ticket-origin');
    expect(origin).toHaveTextContent(
      'filed by agent correctness in job-x on ticket 0505, raised in round-2/review-correctness.md',
    );
    expect(within(origin).getByRole('link', { name: 'ticket 0505' })).toHaveAttribute(
      'href',
      '#/tickets/505',
    );
    expect(
      within(origin).getByRole('link', { name: 'round-2/review-correctness.md' }),
    ).toHaveAttribute('href', '/api/jobs/job-x/artifacts/round-2/review-correctness.md');
    view.unmount();

    // Without a registered artifact, only the job and the ticket are linked.
    db.originArtifacts = {};
    mount('#/tickets/1');
    await header();
    const bare = screen.getByTestId('ticket-origin');
    expect(
      within(bare)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['job-x', 'ticket 0505']);
  });

  it('shows the seed of an adopted ticket, and nothing for a ticket without one', async () => {
    const one = db.tickets.find((t) => t.id === 1);
    if (!one) throw new Error('no ticket 1');
    Object.assign(one, {
      seedBranch: 'orch/seed/20261208-101500-fix-it',
      seedSha: '0123456789abcdef0123456789abcdef01234567',
    });
    const view = mount('#/tickets/1');
    await header();
    expect(screen.getByTestId('ticket-seed').textContent).toBe(
      ' · seed orch/seed/20261208-101500-fix-it at 0123456',
    );
    // The full commit is one hover away, and a long branch name wraps instead of overflowing.
    expect(screen.getByTestId('ticket-seed')).toHaveAttribute(
      'title',
      '0123456789abcdef0123456789abcdef01234567',
    );
    expect(getComputedStyle(screen.getByTestId('ticket-seed')).overflowWrap).toBe('anywhere');
    view.unmount();

    Object.assign(one, { seedBranch: null, seedSha: null });
    mount('#/tickets/1');
    await header();
    expect(screen.queryByTestId('ticket-seed')).toBeNull();
  });

  it('opens from its URL with the description, read-only checklist, links, jobs, and history', async () => {
    mount('#/tickets/1');
    const h = await header();
    expect(h).toHaveTextContent('Fix the race');
    expect(h).toHaveTextContent('0001');
    expect(h).toHaveTextContent(`${ALPHA} · open · P1 · bug · core · 1 d`);
    expect(stateOf(h)).toBe('ready');
    const description = screen.getByRole('region', { name: 'Description' });
    const boxes = within(description).getAllByRole('checkbox');
    expect(boxes.map((b) => [(b as HTMLInputElement).checked, b.hasAttribute('disabled')])).toEqual(
      [
        [false, true],
        [true, true],
      ],
    );
    expect(description).toHaveTextContent('open item');
    expect(description).not.toHaveTextContent('[ ]');
    expect(description).not.toHaveTextContent('[x]');
    // Clicking a box changes nothing: the checklist is edited as Markdown.
    for (const box of boxes) fireEvent.click(box);
    expect(db.posts).toEqual([]);
    const history = screen.getByRole('region', { name: 'History' });
    expect(
      within(history)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      '2026-11-20 08:00 · cli created title: Fix the race',
      '2026-11-20 08:05 · dashboard priority-changed P2 → P1',
    ]);
    expect(screen.getByRole('region', { name: 'Jobs' })).toHaveTextContent(
      'No job has worked on this ticket.',
    );
  });

  it('explains a blocked ticket and links its dependencies, dependents, and jobs', async () => {
    mount('#/tickets/2');
    const h = await header();
    expect(stateOf(h)).toBe('blocked');
    const why = screen.getByTestId('ticket-blockers');
    expect(why).toHaveTextContent('depends on 0003, which is in-progress');
    expect(within(why).getByRole('link', { name: '0003' })).toHaveAttribute('href', '#/tickets/3');
    const links = screen.getByRole('region', { name: 'Links' });
    await waitFor(() => {
      expect(within(links).getByRole('link', { name: /0003 Refactor store/ })).toHaveAttribute(
        'href',
        '#/tickets/3',
      );
    });

    go('#/tickets/3');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Refactor store');
    });
    // What depends on this one, and the jobs that worked on it, each a link.
    expect(
      within(screen.getByRole('region', { name: 'Links' })).getByRole('link', {
        name: /0002 Add export/,
      }),
    ).toHaveAttribute('href', '#/tickets/2');
    const jobs = within(screen.getByRole('table', { name: 'Jobs of this ticket' }));
    expect(jobs.getByRole('link', { name: 'job-00000003' })).toHaveAttribute(
      'href',
      '#/jobs/job-00000003',
    );
    expect(jobs.getByRole('link', { name: 'draft' })).toHaveAttribute(
      'href',
      'https://github.com/acme/alpha/pull/3',
    );
    expect(jobs.getAllByRole('row')[1]).toHaveTextContent('build');
    expect(screen.getByRole('link', { name: '← Tickets' })).toHaveAttribute('href', '#/tickets');
  });

  it('shows the merge receipt the server computed, and no section without one', async () => {
    db.receipts[4] = {
      jobId: 'job-00000004',
      markdown: '## Merge receipt\n\n- Verified commit: `abc1234`\n\n### Merge\n\nNot merged.\n',
      summary: 'Merge receipt: verified `abc1234`, 2 checks passed, 1 review round',
    };
    mount('#/tickets/4');
    const receipt = await screen.findByRole('region', { name: 'Merge receipt' });
    // Collapsed: the heading and the server's one line, its SHA as code, and nothing of the body.
    const line = within(receipt).getByRole('button', { expanded: false });
    expect(receipt).toHaveTextContent(
      /^Merge receiptverified abc1234, 2 checks passed, 1 review round$/,
    );
    expect(line.querySelector('code')).toHaveTextContent('abc1234');
    expect(within(receipt).getAllByRole('heading', { name: 'Merge receipt' })).toHaveLength(1);

    line.focus();
    fireEvent.click(line);
    expect(line).toHaveAttribute('aria-expanded', 'true');
    expect(receipt).toHaveTextContent('Verified commit: abc1234');
    expect(receipt).toHaveTextContent('Not merged.');
    expect(within(receipt).getAllByRole('heading', { name: 'Merge receipt' })).toHaveLength(1);

    go('#/tickets/1');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Fix the race');
    });
    expect(screen.queryByRole('region', { name: 'Merge receipt' })).toBeNull();
  });

  it('shows an inferred cause as a candidate, and confirms or rejects it (ticket 0274)', async () => {
    db.causes[1] = [{ jobId: 'job-0000000a', status: 'inferred', basis: 'blame: 12 lines' }];
    mount('#/tickets/1');
    const causes = within(await screen.findByRole('region', { name: 'Causes' }));
    expect(causes.getByText(/blame candidate, not proof/)).toBeInTheDocument();
    const row = () => causes.getByRole('row', { name: /job-0000000a/ });
    expect(row()).toHaveTextContent('inferred');
    expect(row()).toHaveTextContent('blame: 12 lines');
    expect(causes.getByRole('link', { name: 'job-0000000a' })).toHaveAttribute(
      'href',
      '#/jobs/job-0000000a',
    );

    expect(causes.getByRole('table')).toHaveAccessibleDescription(/blame candidate, not proof/);
    expect(causes.getByRole('columnheader', { name: 'Action' })).toBeInTheDocument();

    const confirm = causes.getByRole('button', { name: 'Confirm cause on job-0000000a' });
    confirm.focus();
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(row()).toHaveTextContent('confirmed');
    });
    // The clicked button is gone: keyboard focus stays in its row, not on the page.
    expect(confirm).not.toBeInTheDocument();
    expect(row()).toHaveFocus();
    expect(lastPost()).toEqual({
      url: '/api/tickets/1/actions',
      body: { action: 'cause-set', job: 'job-0000000a', status: 'confirmed', revision: 1 },
    });
    // Confirmed: no candidate wording and no second Confirm, but it can still be rejected.
    expect(causes.queryByText(/blame candidate/)).toBeNull();
    expect(causes.queryByRole('button', { name: /^Confirm/ })).toBeNull();
    const reject = causes.getByRole('button', { name: 'Reject cause on job-0000000a' });
    reject.focus();
    fireEvent.click(reject);
    await waitFor(() => {
      expect(row()).toHaveFocus();
    });
    expect(row()).toHaveTextContent('rejected');
    expect(reject).not.toBeInTheDocument();
    expect(lastPost()?.body).toMatchObject({
      action: 'cause-set',
      job: 'job-0000000a',
      status: 'rejected',
    });

    go('#/tickets/2');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Add export');
    });
    expect(screen.queryByRole('region', { name: 'Causes' })).toBeNull();
  });

  it('shows causes in both directions, a rejected one included (ticket 0308)', async () => {
    // Ticket 1 corrects a job of ticket 2 and a job with no ticket; ticket 2 corrects a job of 1.
    db.causes[1] = [
      { jobId: 'job-0000000b', status: 'rejected', basis: 'blame: 3 lines', correctedTicket: 2 },
      { jobId: 'job-0000000c', status: 'confirmed', basis: 'by hand' },
    ];
    db.causes[2] = [
      { jobId: 'job-0000000a', status: 'rejected', basis: 'review of 1', correctedTicket: 1 },
    ];
    mount('#/tickets/1');
    const causes = within(await screen.findByRole('region', { name: 'Causes' }));
    expect(causes.getAllByRole('table')).toHaveLength(2);

    const corrects = within(causes.getByRole('table', { name: 'Jobs this ticket corrects' }));
    const row = within(corrects.getByRole('row', { name: /job-0000000b/ }));
    expect(row.getByRole('link', { name: 'job-0000000b' })).toHaveAttribute(
      'href',
      '#/jobs/job-0000000b',
    );
    expect(row.getByRole('link', { name: '0002' })).toHaveAttribute('href', '#/tickets/2');
    expect(row.getByText('rejected')).toBeInTheDocument();
    expect(row.getByText('blame: 3 lines')).toBeInTheDocument();
    // A corrected job with no ticket: its job link and status, no ticket link, no "null".
    const bare = corrects.getByRole('row', { name: /job-0000000c/ });
    expect(within(bare).getAllByRole('link')).toHaveLength(1);
    expect(bare).toHaveTextContent('confirmed');
    expect(bare).not.toHaveTextContent('null');

    const by = within(causes.getByRole('table', { name: 'Jobs of this ticket corrected by' }));
    const byRow = within(by.getByRole('row', { name: /job-0000000a/ }));
    expect(byRow.getByRole('link', { name: 'job-0000000a' })).toHaveAttribute(
      'href',
      '#/jobs/job-0000000a',
    );
    expect(byRow.getByRole('link', { name: '0002' })).toHaveAttribute('href', '#/tickets/2');
    expect(byRow.getByText('rejected')).toBeInTheDocument();
    expect(byRow.getByText('review of 1')).toBeInTheDocument();
    // Read-only: the correcting ticket's page is where its cause is confirmed or rejected.
    expect(by.queryByRole('button')).toBeNull();
    expect(by.queryByRole('columnheader', { name: 'Action' })).toBeNull();

    // Only one direction: no table or heading for the other.
    db.causes[1] = [];
    go('#/tickets/2');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Add export');
    });
    const two = within(screen.getByRole('region', { name: 'Causes' }));
    expect(two.getByRole('table')).toHaveAccessibleName('Jobs this ticket corrects');
    expect(two.queryByText('Jobs of this ticket corrected by')).toBeNull();
    go('#/tickets/1');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Fix the race');
    });
    const one = within(screen.getByRole('region', { name: 'Causes' }));
    expect(one.getByRole('table')).toHaveAccessibleName('Jobs of this ticket corrected by');
    expect(one.queryByText('Jobs this ticket corrects')).toBeNull();
  });

  it('explains an inferred cause recorded against this ticket, without actions (ticket 0308)', async () => {
    db.causes[2] = [
      { jobId: 'job-0000000a', status: 'inferred', basis: 'blame: 4 lines', correctedTicket: 1 },
    ];
    mount('#/tickets/1');
    const causes = within(await screen.findByRole('region', { name: 'Causes' }));
    const table = causes.getByRole('table', { name: 'Jobs of this ticket corrected by' });
    expect(within(table).getByRole('row', { name: /job-0000000a/ })).toHaveTextContent('inferred');
    // The help names where the cause is decided: this side offers no Confirm or Reject.
    const help = causes.getByText(/blame candidate, not proof/);
    expect(help).toHaveTextContent(/That ticket's page confirms or rejects it/);
    expect(help).not.toHaveTextContent('Confirm or reject it');
    expect(table).toHaveAccessibleDescription(/That ticket's page confirms or rejects it/);
    expect(causes.queryByRole('button')).toBeNull();
  });

  it('shows no Causes section for a ticket with no cause in either direction', async () => {
    mount('#/tickets/1');
    expect(await screen.findByRole('region', { name: 'Jobs' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Causes' })).toBeNull();
    expect(screen.queryByText(/corrects|corrected by/)).toBeNull();
  });

  it('says so when the ticket does not exist', async () => {
    mount('#/tickets/999');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('There is no ticket 0999.');
    expect(within(alert).getByRole('link', { name: '← Tickets' })).toHaveAttribute(
      'href',
      '#/tickets',
    );
  });

  it('edits fields and the Markdown body in one form, sending only what changed', async () => {
    mount('#/tickets/1');
    await header();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const form = within(screen.getByRole('form', { name: 'Edit ticket 0001' }));
    const body = form.getByLabelText('Description (Markdown)');
    // The raw Markdown, exactly.
    expect(body).toHaveValue('## What\n\n- [ ] open item\n- [x] finished item\n');
    fireEvent.change(form.getByLabelText('Title'), { target: { value: 'Fix the race for good' } });
    fireEvent.change(form.getByLabelText('Priority'), { target: { value: 'P0' } });
    expect(
      within(form.getByLabelText('Priority'))
        .getAllByRole('option')
        .map((o) => o.getAttribute('value')),
    ).toEqual(['P0', 'P1', 'P2', 'P3', 'P4', 'P5']);
    fireEvent.change(form.getByLabelText('Effort (days)'), { target: { value: '2' } });
    fireEvent.change(body, { target: { value: '## What\n\n- [x] open item\n' } });

    // Polls keep arriving while the form is open; none of them touches the draft.
    const polls = db.gets.filter((u) => u === '/api/tickets/1').length;
    await waitFor(() => {
      expect(db.gets.filter((u) => u === '/api/tickets/1').length).toBeGreaterThan(polls + 2);
    });
    expect(form.getByLabelText('Title')).toHaveValue('Fix the race for good');
    expect(body).toHaveValue('## What\n\n- [x] open item\n');
    expect(db.posts).toEqual([]);

    fireEvent.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('form')).toBeNull();
    });
    expect(db.posts).toEqual([
      {
        url: '/api/tickets/1/actions',
        body: {
          action: 'edit',
          title: 'Fix the race for good',
          priority: 'P0',
          effort: 2,
          body: '## What\n\n- [x] open item\n',
          revision: 1,
        },
      },
    ]);
    expect(await header()).toHaveTextContent('Fix the race for good');
    expect(await header()).toHaveTextContent('P0 · bug · core · 2 d');

    // Cancel sends nothing, and so does a Save that changed nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Thrown away' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Fix the race for good');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('form')).toBeNull();
    });
    expect(db.posts).toHaveLength(1);
  });

  it('never overwrites a ticket changed elsewhere: the draft is kept and the conflict shown', async () => {
    mount('#/tickets/1');
    await header();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My title' } });
    // Someone else changed the ticket meanwhile; the server refuses the stale revision.
    const other = db.tickets.find((t) => t.id === 1);
    if (!other) throw new Error('fixture has no ticket 1');
    other.priority = 'P4';
    other.revision = 2;
    db.refuse = {
      status: 409,
      type: 'OwnershipError',
      message: 'Stale revision: expected 1, ticket 0001 is at 2.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ticket 0001 was changed elsewhere while you were editing, so nothing was saved. Your draft is kept.',
    );
    expect(lastPost()?.body).toEqual({ action: 'edit', title: 'My title', revision: 1 });
    expect(other.title).toBe('Fix the race');
    expect(screen.getByLabelText('Title')).toHaveValue('My title');
    // The current ticket is on screen next to the draft.
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('P4 · bug');
    });

    // A second, deliberate Save applies only the user's own change, on the current revision.
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('form')).toBeNull();
    });
    expect(lastPost()?.body).toEqual({ action: 'edit', title: 'My title', revision: 2 });
    expect(other).toMatchObject({ title: 'My title', priority: 'P4' });
  });

  it('adds and removes dependencies by id, and shows the server refusing one', async () => {
    mount('#/tickets/2');
    await header();
    const links = () => within(screen.getByRole('region', { name: 'Links' }));
    const add = links().getByRole('button', { name: 'Add dependency' });
    expect(add).toBeDisabled();
    fireEvent.change(links().getByLabelText('Ticket id'), { target: { value: '1' } });
    fireEvent.click(add);
    expect(await links().findByRole('link', { name: /0001 Fix the race/ })).toBeInTheDocument();
    expect(lastPost()).toEqual({
      url: '/api/tickets/2/actions',
      body: { action: 'dep-add', target: '1', revision: 1 },
    });
    expect(links().getByLabelText('Ticket id')).toHaveValue('');

    const chip = links().getByRole('link', { name: /0003 Refactor store/ });
    const remove = links().getByRole('button', { name: 'Remove dependency on 0003' });
    // A native button after the link, not inside it; the chip itself is only a link.
    expect(remove.tagName).toBe('BUTTON');
    expect(remove.previousElementSibling).toBe(chip);
    expect(chip).toHaveAttribute('href', '#/tickets/3');
    expect(chip).not.toHaveAttribute('aria-description');
    expect(chip.querySelector('svg')).toBeNull();
    const before = db.posts.length;
    fireEvent.click(remove);
    // Disabled while the action is in flight: a second click posts nothing.
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    await waitFor(() => {
      expect(links().queryByRole('link', { name: /0003/ })).toBeNull();
    });
    expect(lastPost()?.body).toEqual({ action: 'dep-remove', target: 3, revision: 2 });
    expect(db.posts).toHaveLength(before + 1);
    expect(window.location.hash).toBe('#/tickets/2');

    db.refuse = {
      status: 422,
      type: 'ValidationError',
      message: 'Dependency cycle: 0002 -> 0009 -> 0002. Nothing was changed.',
    };
    fireEvent.change(links().getByLabelText('Ticket id'), { target: { value: '9' } });
    fireEvent.click(links().getByRole('button', { name: 'Add dependency' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Dependency cycle: 0002 -> 0009 -> 0002. Nothing was changed.',
    );
    expect(links().queryByRole('link', { name: /0009/ })).toBeNull();
    // What the user typed stays, to be corrected.
    expect(links().getByLabelText('Ticket id')).toHaveValue('9');

    fireEvent.click(links().getByRole('button', { name: 'Add related' }));
    await waitFor(() => {
      expect(lastPost()?.body).toMatchObject({ action: 'related-add', target: '9' });
    });
  });

  it('names each removal control after the link it removes, and gives Blocks none', async () => {
    const byId = (id: number) => {
      const t = db.tickets.find((x) => x.id === id);
      if (!t) throw new Error(`fixture has no ticket ${String(id)}`);
      return t;
    };
    byId(2).related = [4];
    byId(5).dependsOn = [2]; // so the Blocks row of ticket 2 has an entry
    mount('#/tickets/2');
    await header();
    const links = within(screen.getByRole('region', { name: 'Links' }));
    expect(links.getByRole('link', { name: /0005 Needs a person/ })).toBeInTheDocument();
    expect(
      links.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent),
    ).toEqual([
      'Remove dependency on 0003',
      'Remove related ticket 0004',
      'Add dependency',
      'Add related',
    ]);
    expect(links.getByRole('button', { name: 'Remove related ticket 0004' })).toBeEnabled();
  });

  it('keeps focus in the row after a removal, and where it was after a refused one', async () => {
    const two = db.tickets.find((x) => x.id === 2);
    if (!two) throw new Error('fixture has no ticket 2');
    two.dependsOn = [1, 3];
    mount('#/tickets/2');
    await header();
    const links = within(screen.getByRole('region', { name: 'Links' }));
    // jsdom does not turn Enter into a click; a focused native button's activation is one.
    const press = (name: string) => {
      const button = links.getByRole('button', { name });
      button.focus();
      expect(button).toHaveFocus();
      fireEvent.click(button);
      return button;
    };

    db.refuse = { status: 422, type: 'ValidationError', message: 'Nothing was changed.' };
    const refused = press('Remove dependency on 0001');
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was changed.');
    await waitFor(() => {
      expect(refused).toBeEnabled();
    });
    expect(refused).toHaveFocus();

    // The row itself, which outlives the button and is not a Tab stop, gets the focus.
    press('Remove dependency on 0001');
    await waitFor(() => {
      expect(links.queryByRole('link', { name: /0001/ })).toBeNull();
    });
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveTextContent(/^Depends on.*0003/);
    expect(document.activeElement).toHaveAttribute('tabindex', '-1');
    // Named, so a screen reader has something to announce where focus landed.
    expect(links.getByRole('group', { name: 'Depends on' })).toHaveFocus();
  });

  it('offers the lifecycle actions of the status, confirms the consequential ones, and shows a refusal', async () => {
    mount('#/tickets/1');
    await header();
    const actions = () =>
      ['Start', 'Done', 'Drop', 'Mark duplicate', 'Reopen'].filter(
        (name) => screen.queryByRole('button', { name }) !== null,
      );
    expect(actions()).toEqual(['Start', 'Done', 'Drop', 'Mark duplicate']);
    // Start is the ticket's own status change; it says it starts no job.
    expect(screen.getByRole('button', { name: 'Start' })).toHaveAttribute(
      'title',
      expect.stringContaining('does not start a job'),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Drop' }));
    const dialog = await screen.findByRole('dialog', { name: 'Drop ticket 0001?' });
    expect(db.posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Drop ticket' }));
    await waitFor(() => {
      expect(actions()).toEqual(['Reopen']);
    });
    expect(lastPost()?.body).toEqual({ action: 'drop', revision: 1 });
    expect(stateOf(await header())).toBe('dropped');

    fireEvent.click(screen.getByRole('button', { name: 'Reopen' }));
    await waitFor(() => {
      expect(actions()).toContain('Mark duplicate');
    });
    expect(lastPost()?.body).toEqual({ action: 'reopen', revision: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Mark duplicate' }));
    const dup = await screen.findByRole('dialog', { name: 'Mark ticket 0001 a duplicate?' });
    const confirm = within(dup).getByRole('button', { name: 'Mark duplicate' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dup).getByLabelText('Duplicate of (ticket id)'), {
      target: { value: '9' },
    });
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('duplicate of 0009');
    });
    expect(lastPost()?.body).toEqual({ action: 'duplicate', of: '9', revision: 3 });

    // The server decides: its refusal is shown word for word and nothing changes.
    go('#/tickets/3');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Refactor store');
    });
    expect(actions()).toEqual(['Done', 'Drop', 'Mark duplicate', 'Reopen']);
    db.refuse = {
      status: 409,
      type: 'WorkflowError',
      message:
        'Job job-00000003 is still working on ticket 0003; let it finish or cancel it first.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Job job-00000003 is still working on ticket 0003; let it finish or cancel it first.',
    );
    expect(stateOf(screen.getByTestId('ticket-header'))).toBe('running');
  });
});

describe('ticket flow', () => {
  const NODES = [
    'Queued',
    'Spec',
    'Spec challenge',
    'Build',
    'Simplify',
    'Review',
    'Approve',
    'PR',
    'CI',
    'Merge',
    'Done',
  ];
  /** The Flow region of ticket `n`, its list items, and the text of each highlighted one. */
  async function flow(n: number) {
    mount(`#/tickets/${String(n)}`);
    await header();
    const region = screen.getByRole('region', { name: 'Flow' });
    // A closed ticket's Flow is one line that opens to the diagram.
    const fold = within(region).queryByRole('button');
    if (fold) fireEvent.click(fold);
    const items = within(region).getAllByRole('listitem');
    // Each item starts with its arrow (none on the first) and glyph; then "Label: words".
    expect(items.map((li) => /([A-Z][A-Za-z ]*):/.exec(li.textContent)?.[1])).toEqual(NODES);
    const node = (label: string) => {
      const li = items[NODES.indexOf(label)];
      if (!li) throw new Error(`no node ${label}`);
      return li;
    };
    const current = items.filter((li) => li.getAttribute('aria-current') === 'step');
    return { region, items, node, current: current.map((li) => li.textContent) };
  }
  const states = (items: HTMLElement[]) => items.map((li) => li.getAttribute('data-flow-state'));
  const CI = { repairs: 1, maxRepairs: 2 } as BoardRow['ci'];

  it('highlights Queued for a ticket with no job, before the Jobs section, with every loop edge', async () => {
    const { region, items, node, current } = await flow(1);
    expect(current).toEqual(['▶Queued: ready']);
    expect(items.slice(1).every((li) => li.textContent.startsWith('↓'))).toBe(true);
    expect(states(items.slice(1))).toEqual(NODES.slice(1).map(() => 'not-started'));
    expect(node('Spec challenge')).toHaveTextContent(/Spec challenge CHANGES → Spec$/);
    expect(node('Review')).toHaveTextContent(/Review rework → Build$/);
    expect(node('Approve')).toHaveTextContent(/Approve rework → Build or Spec$/);
    expect(node('CI')).toHaveTextContent(/CI repair → Build$/);
    const jobs = screen.getByRole('region', { name: 'Jobs' });
    expect(region.compareDocumentPosition(jobs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    go('#/tickets/2');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Add export');
    });
    expect(
      within(screen.getByRole('region', { name: 'Flow' })).getByText(/Queued: blocked/),
    ).toBeInTheDocument();
  });

  it('highlights Review for a job in review and shows the round after the first', async () => {
    db.rows = [
      job(3, { stage: 'review', round: 2, progress: progress('review', 'current', 'Review') }),
    ];
    const { items, node, current } = await flow(3);
    expect(current).toEqual(['↓▶Review: currentReview rework → Build, round 2 of 3']);
    expect(states(items)).toEqual([
      ...NODES.slice(0, 5).map(() => 'done'),
      'current',
      ...NODES.slice(6).map(() => 'not-started'),
    ]);
    // No count without a repair, and never one on the spec loop.
    expect(node('CI')).toHaveTextContent(/CI repair → Build$/);
    expect(node('Spec challenge')).toHaveTextContent(/Spec challenge CHANGES → Spec$/);
  });

  it('highlights CI for a CI repair and shows the repairs', async () => {
    db.rows = [
      job(3, { stage: 'ci', round: 1, ci: CI, progress: progress('ci', 'current', 'CI') }),
    ];
    const { node, current } = await flow(3);
    expect(current).toEqual(['↓▶CI: currentCI repair → Build, repairs 1 of 2']);
    // Round 1 is the first pass, not a rework.
    expect(node('Review')).toHaveTextContent(/Review rework → Build$/);
  });

  it('marks the step of a needs-human stop as stopped, in the words of the server', async () => {
    db.rows = [
      job(5, {
        stage: 'needs-human',
        status: 'blocked',
        liveness: 'blocked',
        progress: progress('review', 'stopped', 'Review, needs human'),
      }),
    ];
    const { node, current } = await flow(5);
    expect(current).toEqual(['↓■Review: stopped (Review, needs human)Review rework → Build']);
    expect(node('Review')).toHaveAttribute('data-flow-state', 'stopped');
  });

  it('highlights Merge for a completed job whose PR is not merged', async () => {
    db.rows = [
      job(8, {
        stage: 'completed',
        status: 'completed',
        liveness: 'completed',
        progress: progress('completed', 'current', 'Done'),
      }),
    ];
    const { node, current } = await flow(8);
    expect(current).toEqual(['↓▶Merge: awaiting integration']);
    expect(node('CI')).toHaveAttribute('data-flow-state', 'done');
    expect(node('Done')).toHaveAttribute('data-flow-state', 'not-started');
  });

  it('highlights Done for a done ticket', async () => {
    const { node, current } = await flow(4);
    expect(current).toEqual(['↓✓Done: done']);
    expect(node('Merge')).toHaveAttribute('data-flow-state', 'done');
  });

  it('shows the stages a fast job never visits as skipped, without their loop edges', async () => {
    db.rows = [job(3, { mode: 'fast', progress: progress('build', 'current', 'Build', true) })];
    const { items, current } = await flow(3);
    expect(current).toEqual(['↓▶Build: current']);
    expect(
      items
        .filter((li) => li.getAttribute('data-flow-state') === 'skipped')
        .map((li) => li.textContent),
    ).toEqual([
      '↓⊘Spec: skipped',
      '↓⊘Spec challenge: skipped',
      '↓⊘Simplify: skipped',
      '↓⊘Review: skipped',
      '↓⊘Approve: skipped',
    ]);
  });

  it('highlights nothing for a dropped or duplicate ticket, and says so', async () => {
    db.tickets.push(
      ticket({ id: 10, status: 'dropped' }),
      ticket({ id: 11, status: 'duplicate', duplicateOf: 1 }),
    );
    const { region, current } = await flow(10);
    expect(current).toEqual([]);
    expect(region).toHaveTextContent('No current step: the ticket is dropped.');
    go('#/tickets/11');
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Flow' })).toHaveTextContent(
        'No current step: the ticket is a duplicate.',
      );
    });
    expect(document.querySelector('[aria-current="step"]')).toBeNull();
  });
});

describe('a closed ticket leads with how it ended (ticket 0471)', () => {
  const AT = '2026-11-20T07:00:00.000Z';
  const line = async (n: number) => {
    mount(`#/tickets/${String(n)}`);
    await header();
    return screen.getByTestId('ticket-outcome');
  };
  const merged = (reviewRounds: number): TicketOutcome => ({
    kind: 'merged',
    at: AT,
    jobId: 'job-00000004',
    prUrl: 'https://github.com/acme/alpha/pull/360',
    mergeCommit: '75ef908aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    reviewRounds,
  });

  it('a merge: PR link, short commit, relative time, job link, and review rounds, under the header', async () => {
    db.outcomes[4] = merged(3);
    db.tickets
      .find((t) => t.id === 4)
      ?.blockedBy.push({ kind: 'repository', detail: 'no checkout' });
    const out = await line(4);
    expect(out).toHaveTextContent(
      /^Merged as PR #360 \(75ef908\) .+ ago by job-00000004 after 3 review rounds$/,
    );
    const pr = within(out).getByRole('link', { name: 'PR #360' });
    expect(pr).toHaveAttribute('href', 'https://github.com/acme/alpha/pull/360');
    expect(pr).toHaveAttribute('target', '_blank');
    expect(out.querySelector('code')).toHaveTextContent(/^75ef908$/);
    expect(out.querySelector('time')).toHaveAttribute('dateTime', AT);
    expect(out.querySelector('time')).toHaveAttribute('title', AT);
    expect(within(out).getByRole('link', { name: 'job-00000004' })).toHaveAttribute(
      'href',
      '#/jobs/job-00000004',
    );
    // Directly under the header, before the blockers.
    expect(screen.getByTestId('ticket-header').nextElementSibling).toBe(out);
    expect(screen.getAllByTestId('ticket-outcome')).toHaveLength(1);
    const blockers = screen.getByTestId('ticket-blockers');
    expect(out.compareDocumentPosition(blockers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says one review round in the singular and leaves out none', async () => {
    db.outcomes[4] = merged(1);
    expect(await line(4)).toHaveTextContent(/by job-00000004 after 1 review round$/);
    cleanup();
    db.outcomes[4] = merged(0);
    expect(await line(4)).toHaveTextContent(/by job-00000004$/);
  });

  it('closed by a person, dropped with and without a note, and a duplicate', async () => {
    db.tickets.push(
      ticket({ id: 10, status: 'dropped' }),
      ticket({ id: 11, status: 'duplicate', duplicateOf: 1 }),
      ticket({ id: 12, status: 'dropped' }),
    );
    db.outcomes = {
      4: { kind: 'closed', at: AT },
      10: { kind: 'dropped', at: AT, note: 'superseded by the importer' },
      11: { kind: 'duplicate', at: AT, of: 1 },
      12: { kind: 'dropped', at: AT, note: null },
    };
    expect(await line(4)).toHaveTextContent(/^Closed by a person .+ ago$/);
    cleanup();
    expect(await line(10)).toHaveTextContent(/^Dropped: superseded by the importer .+ ago$/);
    cleanup();
    expect(await line(12)).toHaveTextContent(/^Dropped .+ ago$/);
    cleanup();
    const duplicate = await line(11);
    expect(duplicate).toHaveTextContent(/^Duplicate of 0001 .+ ago$/);
    expect(within(duplicate).getByRole('link', { name: '0001' })).toHaveAttribute(
      'href',
      '#/tickets/1',
    );
    expect(duplicate.querySelector('time')).toHaveAttribute('dateTime', AT);
  });

  it('folds Flow to one line that opens to the diagram', async () => {
    mount('#/tickets/4');
    await header();
    const flow = screen.getByRole('region', { name: 'Flow' });
    const fold = within(flow).getByRole('button', { name: 'Flow: all stages done' });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(within(flow).queryByRole('list')).toBeNull();
    fireEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(within(flow).getAllByRole('listitem')).toHaveLength(11);
  });

  it('lists only the links it has, without the add form; none at all, no Links section', async () => {
    db.tickets.push(ticket({ id: 10, status: 'dropped', dependsOn: [1] }));
    mount('#/tickets/10');
    await header();
    const links = screen.getByRole('region', { name: 'Links' });
    expect(within(links).getByRole('group', { name: 'Depends on' })).toHaveTextContent('0001');
    expect(within(links).queryByRole('group', { name: 'Blocks' })).toBeNull();
    expect(within(links).queryByRole('group', { name: 'Related' })).toBeNull();
    expect(links).not.toHaveTextContent('none');
    expect(within(links).queryByLabelText('Ticket id')).toBeNull();
    expect(within(links).queryByRole('button', { name: /^Add / })).toBeNull();

    go('#/tickets/4');
    await waitFor(() => {
      expect(screen.getByTestId('ticket-header')).toHaveTextContent('Old thing');
    });
    expect(screen.queryByRole('region', { name: 'Links' })).toBeNull();
  });

  it('leaves an open ticket as it was: no outcome line, three link rows, the add form, the diagram', async () => {
    mount('#/tickets/1');
    await header();
    expect(screen.queryByTestId('ticket-outcome')).toBeNull();
    const links = within(screen.getByRole('region', { name: 'Links' }));
    expect(links.getAllByRole('group')).toHaveLength(3);
    expect(links.getByLabelText('Ticket id')).toBeInTheDocument();
    expect(links.getByRole('button', { name: 'Add dependency' })).toBeInTheDocument();
    expect(links.getByRole('button', { name: 'Add related' })).toBeInTheDocument();
    const flow = within(screen.getByRole('region', { name: 'Flow' }));
    expect(flow.queryByRole('button')).toBeNull();
    expect(flow.getAllByRole('listitem')).toHaveLength(11);
  });
});

describe('finishing a merged ticket', () => {
  const FINISH = [
    'Move to a follow-up and close',
    'Hold a follow-up for a person and close',
    'They are done, close',
    'Rework',
  ];
  const offered = () => FINISH.filter((name) => screen.queryByRole('button', { name }) !== null);
  const left: TicketFinish = {
    jobId: 'job-00000006',
    prUrl: 'https://github.com/acme/alpha/pull/6',
    remaining: ['run the benchmark', 'tell support', 'update the runbook'],
    knownGaps: 'Not measured on **Windows**.',
    steps: [null, null, null],
  };
  const open = async (hash = '#/tickets/6') => {
    mount(hash);
    await header();
    return screen.findByRole('region', { name: 'Needs a person' });
  };
  beforeEach(() => {
    db.finish = { 6: left };
  });

  it('shows each step after the merge, then Done first among the ways to finish', async () => {
    db.finishOptions = [
      {
        finish: null,
        label: 'Do: run npm run bench, then tick box 1 and close',
        command: null,
        item: 'run the benchmark',
        recommended: false,
      },
      {
        finish: 'close',
        label: 'Done: tick box 1 and close',
        command: 'orch ticket done 0006 --tick-all',
        item: null,
        recommended: true,
      },
      ...GENERIC_FINISH.filter((o) => o.finish !== 'close'),
    ];
    const section = await open();
    expect(within(section).getByTestId('finish-steps')).toHaveTextContent(
      'Do: run npm run bench, then tick box 1 and close (box: “run the benchmark”)',
    );
    expect(
      within(section)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      'Done: tick box 1 and close',
      'Move to a follow-up and close',
      'Hold a follow-up for a person and close',
      'Rework',
    ]);
    fireEvent.click(within(section).getByRole('button', { name: 'Done: tick box 1 and close' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Close ticket 0006');
    expect(db.posts).toEqual([]);
  });

  it('shows what each way to finish leads to beside its button, split-and-hold too (ticket 0510)', async () => {
    const section = await open();
    const described = within(section)
      .getAllByRole('button')
      .map((b) => [b.textContent, b.getAttribute('aria-describedby')]);
    const outcome = (id: string | null) =>
      id === null ? null : (section.querySelector(`[id="${id}"]`)?.textContent ?? null);
    expect(described.map(([label, id]) => [label, outcome(id ?? null)])).toEqual([
      [
        'Move to a follow-up and close',
        'The unticked boxes move to a new open follow-up ticket, and this one closes.',
      ],
      [
        'Hold a follow-up for a person and close',
        'The unticked boxes move to a follow-up held as a question for a person, and this one closes.',
      ],
      ['They are done, close', 'Every box is ticked and the ticket closes as done.'],
      ['Rework', 'The ticket reopens and the controller works it again.'],
    ]);
  });

  it('offers the four ways to finish only when the server says something is left', async () => {
    const section = await open();
    expect(offered()).toEqual(FINISH);
    for (const item of left.remaining) expect(section).toHaveTextContent(`“${item}”`);
    expect(within(section).getByTestId('known-gaps')).toHaveTextContent('Not measured on Windows.');
    expect(within(section).getByRole('link', { name: 'job-00000006' })).toHaveAttribute(
      'href',
      '#/jobs/job-00000006',
    );
    expect(db.posts).toEqual([]);

    // An open ticket, a done one, and an in-progress one with a job working on it: none.
    db.finish = { 1: left, 4: left, 3: left, 6: left };
    for (const [n, title] of [
      [1, 'Fix the race'],
      [4, 'Old thing'],
      [3, 'Refactor store'],
      [8, 'By hand'],
    ] as const) {
      go(`#/tickets/${String(n)}`);
      await waitFor(() => {
        expect(screen.getByTestId('ticket-header')).toHaveTextContent(title);
      });
      expect(screen.queryByRole('region', { name: 'Needs a person' })).not.toBeInTheDocument();
      expect(offered(), title).toEqual([]);
    }
  });

  it('moves the selected boxes to a follow-up, held or not, with the revision on screen', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Move to a follow-up and close' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Move unticked boxes of ticket 0006 to a follow-up?',
    });
    expect(db.posts).toEqual([]);
    const hold = within(dialog).getByRole('checkbox', { name: 'Hold for a person' });
    expect(hold).not.toBeChecked();
    expect(dialog).toHaveTextContent('The controller never picks up a question');
    // Box 2 stays behind; the follow-up goes to another area and priority.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'tell support' }));
    fireEvent.change(within(dialog).getByLabelText('Area'), { target: { value: 'core' } });
    fireEvent.change(within(dialog).getByLabelText('Priority'), { target: { value: 'P1' } });
    fireEvent.change(within(dialog).getByLabelText('Repository'), { target: { value: '/r/beta' } });
    fireEvent.click(hold);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move and close' }));
    await waitFor(() => {
      expect(stateOf(screen.getByTestId('ticket-header'))).toBe('done');
    });
    expect(db.posts).toHaveLength(1);
    expect(lastPost()).toEqual({
      url: '/api/tickets/6/actions',
      body: {
        action: 'split',
        boxes: [1, 3],
        hold: true,
        repo: '/r/beta',
        area: 'core',
        priority: 'P1',
        revision: 1,
      },
    });
    expect(offered()).toEqual([]);
  });

  it('the hold button opens the same confirm with hold ticked; nothing selected cannot be sent', async () => {
    await open();
    fireEvent.click(
      screen.getByRole('button', { name: 'Hold a follow-up for a person and close' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('checkbox', { name: 'Hold for a person' })).toBeChecked();
    expect(
      within(dialog).getByRole('checkbox', { name: 'Hold for a person' }),
    ).toHaveAccessibleDescription(/The controller never picks up a question/);
    const confirm = within(dialog).getByRole('button', { name: 'Move and close' });
    expect(dialog).not.toHaveTextContent('Select at least one box to move.');
    for (const item of left.remaining) {
      fireEvent.click(within(dialog).getByRole('checkbox', { name: item }));
    }
    expect(confirm).toBeDisabled();
    expect(dialog).toHaveTextContent('Select at least one box to move.');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'run the benchmark' }));
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(db.posts).toHaveLength(1);
    });
    expect(lastPost()?.body).toEqual({ action: 'split', boxes: [1], hold: true, revision: 1 });
  });

  it('a cancelled split leaves nothing behind for the next confirm', async () => {
    await open();
    fireEvent.click(
      screen.getByRole('button', { name: 'Hold a follow-up for a person and close' }),
    );
    let dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'tell support' }));
    fireEvent.change(within(dialog).getByLabelText('Priority'), { target: { value: 'P1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Move to a follow-up and close' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move and close' }));
    await waitFor(() => {
      expect(db.posts).toHaveLength(1);
    });
    expect(lastPost()?.body).toEqual({
      action: 'split',
      boxes: [1, 2, 3],
      hold: false,
      revision: 1,
    });
  });

  it('closes with every box ticked, or reopens for rework, each after its own confirm', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'They are done, close' }));
    const close = await screen.findByRole('dialog', {
      name: 'Close ticket 0006 with every box ticked?',
    });
    expect(close).toHaveTextContent('Ticks all 3 unticked box(es)');
    expect(db.posts).toEqual([]);
    fireEvent.click(within(close).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(db.posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'They are done, close' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tick all and close' }));
    await waitFor(() => {
      expect(stateOf(screen.getByTestId('ticket-header'))).toBe('done');
    });
    expect(lastPost()?.body).toEqual({ action: 'done', tickAll: true, revision: 1 });

    cleanup();
    db.posts = [];
    const t = db.tickets.find((x) => x.id === 6);
    if (t) Object.assign(t, { status: 'in-progress', revision: 7 });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Rework' }));
    const rework = await screen.findByRole('dialog', { name: 'Rework ticket 0006?' });
    expect(rework).toHaveTextContent('Nothing starts now');
    expect(rework).toHaveTextContent('orch do 0006');
    fireEvent.click(within(rework).getByRole('button', { name: 'Reopen for rework' }));
    await waitFor(() => {
      expect(db.posts).toHaveLength(1);
    });
    expect(lastPost()?.body).toEqual({
      action: 'reopen',
      note: 'rework: boxes left unticked after job-00000006',
      revision: 7,
    });
  });

  it('a ?finish= link opens that confirm and posts nothing; elsewhere it opens nothing', async () => {
    for (const [option, name] of [
      ['split', 'Move unticked boxes of ticket 0006 to a follow-up?'],
      ['close', 'Close ticket 0006 with every box ticked?'],
      ['rework', 'Rework ticket 0006?'],
    ] as const) {
      mount(`#/tickets/6?finish=${option}`);
      expect(await screen.findByRole('dialog', { name })).toBeInTheDocument();
      expect(db.posts, option).toEqual([]);
      cleanup();
    }
    // An unknown option, and a ticket with nothing to finish: the page, no dialog, no POST.
    for (const hash of ['#/tickets/6?finish=bogus', '#/tickets/1?finish=close']) {
      mount(hash);
      await header();
      await screen.findByRole('button', { name: 'Edit' });
      expect(screen.queryByRole('dialog'), hash).not.toBeInTheDocument();
      expect(db.posts, hash).toEqual([]);
      cleanup();
    }
    // A link the ticket cannot honour yet is dropped: becoming finishable later opens nothing.
    db.finish = {};
    mount('#/tickets/6?finish=close');
    await header();
    await screen.findByRole('button', { name: 'Edit' });
    db.finish = { 6: left };
    await screen.findByRole('region', { name: 'Needs a person' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(db.posts).toEqual([]);
  });

  it('shows a 409 refusal, re-reads the ticket, and never retries', async () => {
    await open();
    db.refuse = {
      status: 409,
      type: 'OwnershipError',
      message: 'Stale revision: expected 1, ticket 0006 is at 2.',
    };
    fireEvent.click(screen.getByRole('button', { name: 'They are done, close' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Tick all and close' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Ticket 0006 was changed elsewhere, so nothing was saved',
    );
    const reads = () => db.gets.filter((u) => u === '/api/tickets/6').length;
    const before = reads();
    await waitFor(() => {
      expect(reads()).toBeGreaterThan(before);
    });
    expect(db.posts).toHaveLength(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(stateOf(screen.getByTestId('ticket-header'))).not.toBe('done');
    expect(offered()).toEqual(FINISH);
  });
});

describe('a question ticket', () => {
  const option = (
    finish: FinishOption['finish'],
    label: string,
    command: string,
    recommended = false,
  ): FinishOption => ({
    finish,
    label,
    command,
    item: null,
    recommended,
    outcome: `What ${label} leads to.`,
  });
  const OPTIONS = [
    option(
      'retype',
      'Answer: make it a chore',
      'orch ticket edit 0021 --type chore --note <answer>',
    ),
    // What each ticks and leaves is the server's to say (`questionOptions`); the page only shows it.
    {
      ...option('close-met', 'Tick the met boxes and close', 'orch ticket done 0021 --tick-met'),
      ticks: ['smoke test'],
      leaves: ['sign-off'],
    },
    {
      ...option(
        'split-met',
        'Tick the met boxes and split the rest into a follow-up',
        'orch ticket split 0021 --boxes 2 --tick-met',
        true,
      ),
      ticks: ['smoke test'],
      leaves: [],
    },
    option('drop', 'Drop', 'orch ticket drop 0021'),
    option('duplicate', 'Mark a duplicate', 'orch ticket duplicate 0021 --of <id>'),
  ];
  const asked = (): TicketView =>
    ticket({
      id: 21,
      title: 'Ship the beta?',
      type: 'question',
      ready: false,
      blockedBy: [{ kind: 'question', detail: 'waits on you: say yes or no' }],
      waits: 'person',
      brief: {
        ticket: '0021',
        title: 'Ship the beta?',
        reason: null,
        acceptance: [],
        recommended: 2,
        asks: 'Whether the beta ships this week',
        needs: 'say yes or no',
        waitsFor: null,
        recordedBy: null,
        type: null,
        of: null,
        boxes: [
          { item: 'smoke test', ticked: false, n: 1, status: 'met', evidence: 'ran green' },
          { item: 'sign-off', ticked: false, n: 2, status: 'person', evidence: 'yours to give' },
        ],
      },
      questionOptions: OPTIONS,
    });
  const waiting = (): TicketView =>
    ticket({
      id: 22,
      title: 'Adopt the new runner?',
      type: 'question',
      ready: false,
      waits: 'event',
      brief: {
        ticket: '0022',
        title: 'Adopt the new runner?',
        reason: null,
        acceptance: [],
        recommended: 0,
        asks: 'Whether to adopt it',
        needs: null,
        waitsFor: 'the vendor ships 2.0',
        recordedBy: 'the next session',
        boxes: [],
      },
      questionOptions: OPTIONS.slice(0, 1),
    });
  const seed = () => {
    db.tickets = db.tickets.filter((t) => t.id < 21);
    db.tickets.push(asked(), waiting());
    db.posts = [];
  };
  beforeEach(seed);
  const region = () => screen.findByRole('region', { name: 'Question' });

  it("a held agent question shows what it asks, why you're asked, and each option's outcome (ticket 0510)", async () => {
    const held = asked();
    const what =
      'Builder on r3 shows only one pass, for example `r2 · committed`; `r1` is hidden. ' +
      'Show every pass, because a person cannot see that r1 ran.';
    Object.assign(held, {
      origin: 'agent',
      originJob: 'job-x',
      originRole: 'ux',
      brief: {
        ...held.brief,
        asks: what,
        needs: 'Build this as a feature, or drop it?',
        why: 'an agent files a feature for a person to accept',
      },
    });
    db.tickets = db.tickets.map((t) => (t.id === 21 ? held : t));
    mount('#/tickets/21');
    const brief = await region();
    expect(brief).toHaveTextContent(`Asked: ${what}`);
    expect(brief).toHaveTextContent('Needs: Build this as a feature, or drop it?');
    expect(brief).toHaveTextContent(
      "Why you're asked: an agent files a feature for a person to accept",
    );
    expect(brief).not.toHaveTextContent('held as a question');
    const buttons = within(brief).getAllByRole('button');
    expect(buttons).toHaveLength(OPTIONS.length);
    for (const [i, button] of buttons.entries()) {
      const id = button.getAttribute('aria-describedby') ?? '';
      expect(brief.querySelector(`[id="${id}"]`)?.textContent).toBe(OPTIONS[i]?.outcome);
    }
    expect(within(brief).getAllByTestId('option-outcome')).toHaveLength(OPTIONS.length);
  });

  it('shows the brief, and each option is one button whose confirm posts that ticket action', async () => {
    mount('#/tickets/21');
    const brief = await region();
    expect(brief).toHaveTextContent('This question waits on you.');
    expect(brief).toHaveTextContent('Asked: Whether the beta ships this week');
    expect(brief).toHaveTextContent('Needs: say yes or no');
    expect(brief).toHaveTextContent('[met] smoke test: ran green');
    expect(brief).toHaveTextContent('[waiting on you] sign-off: yours to give');
    expect(within(brief).getAllByRole('button')).toHaveLength(5);
    expect(
      within(brief).getByRole('button', {
        name: 'Tick the met boxes and split the rest into a follow-up (recommended)',
      }),
    ).toBeInTheDocument();
    cleanup();

    const cases: [string, string, string, Record<string, unknown>, string, (() => void)?][] = [
      [
        'Answer: make it a chore',
        'Answer question 0021?',
        'Answer and queue it',
        { action: 'edit', type: 'chore', note: 'yes, ship it' },
        'Question 0021 answered: it is now a chore.',
        () => {
          fireEvent.change(screen.getByLabelText('Answer (optional)'), {
            target: { value: 'yes, ship it' },
          });
        },
      ],
      [
        'Tick the met boxes and close',
        'Close question 0021 as done?',
        'Close as done',
        { action: 'done', tickMet: true },
        'Question 0021 closed as done.',
      ],
      [
        'Tick the met boxes and split the rest into a follow-up (recommended)',
        'Tick the met boxes of 0021 and split the rest?',
        'Tick, split, and close',
        { action: 'split', tickMet: true },
        'Question 0021 closed as done; its other boxes moved to a follow-up.',
      ],
      ['Drop', 'Drop question 0021?', 'Drop ticket', { action: 'drop' }, 'Question 0021 dropped.'],
      [
        'Mark a duplicate',
        'Mark question 0021 a duplicate?',
        'Mark duplicate',
        { action: 'duplicate', of: '1' },
        'Question 0021 marked a duplicate.',
        () => {
          fireEvent.change(screen.getByLabelText('Duplicate of (ticket id)'), {
            target: { value: '1' },
          });
        },
      ],
    ];
    for (const [button, title, confirm, body, said, fill] of cases) {
      seed();
      mount('#/tickets/21');
      fireEvent.click(within(await region()).getByRole('button', { name: button }));
      const dialog = await screen.findByRole('dialog', { name: title });
      // Opening the confirm posts nothing.
      expect(db.posts, button).toEqual([]);
      fill?.();
      fireEvent.click(within(dialog).getByRole('button', { name: confirm }));
      await waitFor(() => {
        expect(db.posts, button).toHaveLength(1);
      });
      expect(lastPost()?.url).toBe('/api/tickets/21/actions');
      expect(lastPost()?.body, button).toEqual({ ...body, revision: 1 });
      // The option's button is gone with its region: the outcome is announced and focus is on
      // the title, not the page.
      await waitFor(() => {
        expect(screen.getByRole('status'), button).toHaveTextContent(said);
      });
      expect(screen.getByRole('heading', { level: 1 }), button).toHaveFocus();
      cleanup();
    }
  });

  it('the close-met confirm shows what the server says it ticks and leaves, never its own count', async () => {
    const t = db.tickets.find((x) => x.id === 21);
    if (t) {
      t.questionOptions = OPTIONS.map((o) =>
        o.finish === 'close-met' ? { ...o, ticks: ['a', 'b'], leaves: ['only this one'] } : o,
      );
    }
    mount('#/tickets/21?finish=close-met');
    const dialog = await screen.findByRole('dialog', { name: 'Close question 0021 as done?' });
    expect(dialog).toHaveTextContent('Ticks the 2 box(es) the brief records as met');
    expect(dialog).toHaveTextContent('1 box(es) stay unticked');
    const left = within(dialog).getByRole('list', { name: 'Boxes left unticked' });
    expect(
      within(left)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['only this one']);
  });

  it('a ?finish= link opens a question option, and a missing brief is flagged with its command', async () => {
    mount('#/tickets/21?finish=close-met');
    const dialog = await screen.findByRole('dialog', { name: 'Close question 0021 as done?' });
    expect(dialog).toHaveTextContent('Ticks the 1 box(es) the brief records as met');
    // What closing leaves behind is named, so it is not taken for the split.
    expect(dialog).toHaveTextContent(
      '1 box(es) stay unticked on the closed ticket and are not moved',
    );
    expect(within(dialog).getByRole('list', { name: 'Boxes left unticked' })).toHaveTextContent(
      'sign-off',
    );
    expect(db.posts).toEqual([]);
    cleanup();

    const bare = db.tickets.find((t) => t.id === 21);
    if (bare) {
      Object.assign(bare, {
        brief: null,
        briefMissing: true,
        briefHint: 'orch ticket brief 0021 --asks <text> --needs <text>',
      });
    }
    mount('#/tickets/21');
    expect(await screen.findByTestId('brief-missing')).toHaveTextContent(
      'orch ticket brief 0021 --asks <text> --needs <text>',
    );
  });

  it('lists questions waiting on you apart from those waiting on an event', async () => {
    mount('#/tickets');
    await table();
    const you = screen.getByRole('region', { name: 'Questions waiting on you' });
    expect(you).toHaveTextContent('Questions waiting on you (1)');
    expect(you).toHaveTextContent('0021 Ship the beta?: say yes or no');
    const event = screen.getByRole('region', { name: 'Questions waiting on an event' });
    expect(event).toHaveTextContent('Questions waiting on an event (1)');
    expect(event).toHaveTextContent(
      '0022 Adopt the new runner?: waits for the vendor ships 2.0; evidence recorded by: the next session',
    );
    expect(you).not.toHaveTextContent('0022');
  });
});
