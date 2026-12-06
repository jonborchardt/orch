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

import rolesSource from '../../src/core/roles.ts?raw';
import { App } from './App.tsx';
import { STAGES } from './format.ts';
import resultsSource from './Results.tsx?raw';
import tourSource from './Tour.tsx?raw';
import iconsSource from './tourIcons.tsx?raw';
import { theme } from './theme.ts';

configure({ asyncUtilTimeout: 10_000 });

const TITLES = [
  'The problem',
  'Unattended, not unchecked: what orch is',
  'How a ticket becomes a merged change',
  'The roles and their models',
  'What orch records, and why',
  'The gates and the evidence',
  'Day to day',
  'Results so far',
  'What it deliberately does not do',
  'What is next',
];

// A populated database as the API would describe it: a controller working a ticket of a named
// repository, a job, a ticket, and a needs-you item. Every identifying value is in NAMED.
const REPO = 'github.com/acme/alpha';
const JOB = 'job-0000000a';
const TICKET_KEY = '0007';
const JOB_TITLE = 'Choose a way';
const TICKET_TITLE = 'Merged with boxes left';
const BRANCH = 'factory/job-0000000a-choose-a-way';
const PR_URL = 'https://github.com/acme/alpha/pull/12';
const SESSION = 'claude-session-one';
const REBUILD = 'built from aaaaaaa, main is at bbbbbbb';
const NAMED = [
  REPO,
  'acme/alpha',
  JOB,
  TICKET_KEY,
  JOB_TITLE,
  TICKET_TITLE,
  BRANCH,
  PR_URL,
  SESSION,
];
const POPULATED: Record<string, unknown> = {
  '/api/runner': {
    controllers: [
      {
        key: 'k1',
        scope: REPO,
        state: 'running',
        pid: 42,
        mode: 'queue',
        repo: null,
        startedAt: '2026-11-28T09:00:00.000Z',
        stop: { next: false, now: false },
        current: {
          ticket: TICKET_KEY,
          pick: 'ready',
          job: JOB,
          repo: REPO,
          stage: 'build',
          status: 'running',
          waiting: 'agent',
          childPid: null,
          childAlive: false,
        },
        inFlight: [],
        wait: null,
        next: 'Run the job through the factory, then take the next ready ticket.',
      },
    ],
    last: null,
    build: { builtFrom: 'a', head: 'b', upstream: null, stale: true, message: REBUILD },
    waiting: [],
    parked: [],
    questions: [],
  },
  '/api/home': {
    needs: [
      {
        kind: 'needs-human',
        repo: REPO,
        ref: JOB,
        title: JOB_TITLE,
        href: `#/jobs/${JOB}`,
        text: 'The job needs a decision from a person.',
        choices: [],
        finish: [],
      },
    ],
    dashboardStale: false,
  },
  '/api/jobs': [
    {
      id: JOB,
      title: JOB_TITLE,
      repo: REPO,
      branch: BRANCH,
      owner: { session: SESSION },
      pr: { url: PR_URL },
    },
  ],
  '/api/tickets': [{ key: TICKET_KEY, title: TICKET_TITLE, repo: REPO }],
  '/api/repos': [REPO],
};

let populated: boolean;
let fetched: ReturnType<typeof vi.fn>;
beforeEach(() => {
  populated = true;
  window.location.hash = '#/tour';
  fetched = vi.fn((input: RequestInfo | URL) => {
    const url = (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      .replace(/^https?:\/\/[^/]+/, '')
      .replace(/\?.*$/, '');
    const empty = url === '/api/runner' || url === '/api/home' ? { needs: [] } : [];
    return Promise.resolve(
      new Response(JSON.stringify(populated ? (POPULATED[url] ?? []) : empty), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Renders the App; on the Tour, waits for its lazy chunk. */
async function mount() {
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={50} />
    </ThemeProvider>,
  );
  const main = screen.getByRole('main');
  if (window.location.hash === '#/tour') {
    await within(main).findByRole('heading', { level: 1, name: 'Tour' });
  }
  return main;
}
const next = () => screen.getByRole('button', { name: 'Next' });
const previous = () => screen.getByRole('button', { name: 'Previous' });
/** The one section heading shown, and the position text beside the buttons. */
function shown(main: HTMLElement) {
  // By selector: `main` is hidden from role queries while the Help dialog is open.
  const headings = main.querySelectorAll('h2');
  expect(headings).toHaveLength(1);
  return {
    title: headings[0]?.textContent,
    position: main.querySelector('[role="status"]')?.textContent,
  };
}
/** Each section's text and hrefs, walking the tour with Next. */
function walk(main: HTMLElement) {
  return TITLES.map((_, i) => {
    if (i > 0) fireEvent.click(next());
    return {
      text: main.textContent,
      hrefs: [...main.querySelectorAll('[href]')].map((a) => a.getAttribute('href') ?? ''),
    };
  });
}

describe('Tour (ticket 0348)', () => {
  it('opens on section 1 inside the app shell, with no current Sections tab (AC1, AC2)', async () => {
    const main = await mount();
    expect(within(main).getByRole('heading', { level: 1, name: 'Tour' })).toBeInTheDocument();
    expect(shown(main)).toEqual({ title: TITLES[0], position: `1 of 10: ${TITLES[0] ?? ''}` });
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getAllByRole('link')).toHaveLength(7);
    expect(nav.querySelector('[aria-current]')).toBeNull();
    expect(within(nav).queryByText(/tour/i)).toBeNull();
    expect(document.title).toBe('Tour · orch');
    // Help stays on the tour.
    expect(screen.getByRole('button', { name: 'Help' })).toBeInTheDocument();
  });

  it('is linked from Home', async () => {
    window.location.hash = '#/';
    await mount();
    expect(await screen.findByRole('link', { name: /^Tour/ })).toHaveAttribute('href', '#/tour');
  });

  it('moves one section at a time with Next and Previous, disabled at the ends (AC3, AC4)', async () => {
    const main = await mount();
    expect(previous()).toBeDisabled();
    TITLES.forEach((title, i) => {
      if (i > 0) fireEvent.click(next());
      expect(shown(main)).toEqual({ title, position: `${String(i + 1)} of 10: ${title}` });
    });
    expect(next()).toBeDisabled();
    // Next became disabled under the focus: focus moved to the heading, never the body (AC5).
    for (let i = TITLES.length - 2; i >= 0; i--) {
      fireEvent.click(previous());
      expect(shown(main).title).toBe(TITLES[i]);
    }
    expect(previous()).toBeDisabled();
    expect(next()).toBeEnabled();
  });

  it('moves with the arrow keys, stops at both ends, and keeps focus off the body (AC4, AC5)', async () => {
    const main = await mount();
    const key = (k: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
      fireEvent.keyDown(target, { key: k, ...init });
    // Opening the page moves no focus: the first Tab starts from the top of the document.
    expect(document.activeElement).toBe(document.body);
    key('ArrowLeft');
    expect(shown(main).position).toMatch(/^1 of 10/);
    TITLES.slice(1).forEach((title, i) => {
      key('ArrowRight');
      expect(shown(main)).toEqual({ title, position: `${String(i + 2)} of 10: ${title}` });
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(within(main).getByRole('heading', { level: 2 }));
    });
    key('ArrowRight');
    expect(shown(main).position).toMatch(/^10 of 10/);
    key('ArrowLeft');
    expect(shown(main).position).toMatch(/^9 of 10/);
    // The new section's title and position are announced politely.
    const status = within(main).getByRole('status');
    expect(status).toHaveTextContent(`9 of 10: ${TITLES[8] ?? ''}`);
    // A modifier leaves the key to the browser.
    for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      key('ArrowLeft', { [mod]: true });
      key('ArrowRight', { [mod]: true });
    }
    expect(shown(main).position).toMatch(/^9 of 10/);
    // So does a text field with the focus.
    const field = document.createElement('input');
    document.body.append(field);
    key('ArrowLeft', {}, field);
    field.remove();
    expect(shown(main).position).toMatch(/^9 of 10/);
  });

  it('ignores the arrow keys while the Help dialog is open (AC5)', async () => {
    const main = await mount();
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    const dialog = await screen.findByRole('dialog', { name: 'Help' });
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(shown(main).position).toMatch(/^1 of 10/);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull(); // gone after its fade
    });
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(shown(main).position).toMatch(/^2 of 10/);
  });

  it('has one named, described diagram on every section but the results (AC6, AC7; ticket 0360 AC3)', async () => {
    const main = await mount();
    const diagrams: { labels: string[]; desc: string }[] = [];
    TITLES.forEach((title, i) => {
      if (i > 0) fireEvent.click(next());
      expect(within(main).queryAllByRole('img')).toHaveLength(title === 'Results so far' ? 0 : 1);
      for (const d of within(main).queryAllByRole('img')) {
        expect(d.tagName.toLowerCase()).toBe('svg');
        expect(d.getAttribute('aria-labelledby')).toBeTruthy();
        expect(d).toHaveAccessibleName(/\S/);
        expect(d).toHaveAccessibleDescription(/\S/);
        // The description says what the drawing shows: every label drawn is in it.
        const desc = d.querySelector('desc')?.textContent ?? '';
        const labels = [...d.querySelectorAll('text')].map((t) => t.textContent);
        expect(labels.length).toBeGreaterThan(2);
        for (const label of labels) expect(desc.replace(/\s+/g, ' ')).toContain(label);
        diagrams.push({ labels, desc });
      }
    });
    expect(diagrams).toHaveLength(9);
    const [, architecture, stages, roles] = diagrams;
    for (const part of [
      'CLI',
      'Controller',
      'SQLite',
      'Git',
      'GitHub',
      'Claude Code',
      'Dashboard',
    ]) {
      expect(architecture?.labels).toContain(part);
    }
    // The seven stages in workflow order, by Help's labels, then merged.
    const order = [STAGES.spec, STAGES.build, STAGES.simplify, STAGES.review, STAGES.approve];
    order.push(STAGES.pr, STAGES.ci, 'Merged');
    expect(stages?.labels.filter((l) => order.includes(l))).toEqual(order);
    expect(stages?.desc).toMatch(
      /^Spec \(gate: .+\), then Build \(gate: .+\), then Simplify .+, then Review .+, then Approve .+, then PR .+, then CI \(gate: .+\), then Merged\. Needs human.+ A person clicks Merge/,
    );
    // Every role of ROLES in src/core/roles.ts, each under a stage.
    const names = [...rolesSource.matchAll(/^\s+(?:\{ )?name: '([^']+)'/gm)].map((m) => m[1] ?? '');
    expect(names).toHaveLength(12);
    for (const name of names) {
      expect(roles?.labels.some((l) => l === name || l.startsWith(`${name} (`))).toBe(true);
      expect(roles?.desc).toContain(name);
    }
  });

  it('states all six non-goals, and no ticket number in what is next (AC8)', async () => {
    const sections = walk(await mount());
    for (const nonGoal of [
      /uncoordinated parallelism/i,
      /live steering/i,
      /cloud or daemon/i,
      /team sync/i,
      /more AI-judged reviewers/i,
      /gate-skipping flags/i,
    ]) {
      expect(sections[8]?.text).toMatch(nonGoal);
    }
    const coming = sections[9]?.text ?? '';
    // Measured parallelism is in place, not next (ticket 0360 AC8).
    expect(coming).not.toMatch(/Measured parallelism: more than one ticket/);
    for (const stated of [
      /The first step of measured parallelism is in place: a second ticket of a repository may start while the first waits for CI/,
      /It is opt-in/,
      /Next: measure that overlap on real work, one ticket in flight against two, then decide whether a bounded mode with two builders at once is built/,
      /Next: judge observed behaviour against the written definition of finished/,
      /The test for new work/,
      /Proves more/,
      /Interrupts less/,
      /Shows the receipt/,
      /Lowers intake friction/,
      /Delivers more/,
    ]) {
      expect(coming).toMatch(stated);
    }
    // Only the position's own digits.
    expect(sections[9]?.text.replace('10 of 10', '')).not.toMatch(/\d/);
  });

  it('says what orch records, why, and where to read it, in text and in the diagram (ticket 0360 AC2)', async () => {
    const main = await mount();
    const at = TITLES.indexOf('What orch records, and why');
    expect(at).toBe(4);
    for (let i = 0; i < at; i++) fireEvent.click(next());
    const prose = main.querySelector('section ul')?.textContent ?? '';
    for (const stated of [
      /Every accepted change appends an event to the job's history, in the same transaction/,
      /stage events/,
      /registered artifacts with their hash and commit/,
      /verification runs with their logs/,
      /review verdicts/,
      /CI results per commit/,
      /merge evidence/,
      /what the controller did/,
      /ticket history/,
      /Each gate decision is recomputed from that record, never from an agent's claim/,
      /one local SQLite file, and nothing is sent anywhere/,
      /a job's Events and Artifacts tabs/,
      /orch job events/,
      /orch metrics/,
    ]) {
      expect(prose).toMatch(stated);
    }
    const drawn = within(main).getByRole('img').querySelector('desc')?.textContent ?? '';
    for (const stated of [
      /An accepted change .+, then One event appended in the same transaction, then One local SQLite file nothing is sent anywhere/,
      /Stage events, Registered artifacts, Verification runs, Review verdicts, CI results, Merge evidence, Controller actions, Ticket history/,
      /Each gate decision is recomputed from this record, never from an agent's claim/,
    ]) {
      expect(drawn).toMatch(stated);
    }
  });

  it('gives every list item, diagram box, and chart title one decorative icon, never one icon for two things (ticket 0360 AC4, AC5)', async () => {
    const main = await mount();
    /** The path of the one icon under `el`: an svg hidden from assistive technology. */
    const iconOf = (el: Element, selector: string) => {
      const icons = el.querySelectorAll(selector);
      expect(icons).toHaveLength(1);
      expect(icons[0]).toHaveAttribute('aria-hidden', 'true');
      expect(icons[0]).not.toHaveAttribute('role');
      expect(icons[0]?.querySelector('text, title')).toBeNull();
      const d = icons[0]?.querySelector('path')?.getAttribute('d') ?? '';
      expect(d).not.toBe('');
      return d;
    };
    /** Within one list or one diagram, an icon stands for one label only. */
    const distinct = (pairs: [label: string, d: string][]) => {
      const labelOf = new Map<string, string>();
      for (const [label, d] of pairs) {
        expect(labelOf.get(d) ?? label).toBe(label);
        labelOf.set(d, label);
      }
    };
    const stageLabels = [...Object.values(STAGES), 'Merged'];
    const stageIcon = new Map<string, string>();
    const counted = { items: 0, boxes: 0, titles: 0 };
    for (const title of TITLES) {
      if (title !== TITLES[0]) fireEvent.click(next());
      const results = title === 'Results so far';
      if (results) await within(main).findAllByRole('heading', { level: 3 });
      const lists = [...main.querySelectorAll('section ul')];
      for (const list of lists) {
        const items = [...list.children];
        expect(items.every((li) => li.tagName === 'LI')).toBe(true);
        distinct(items.map((li) => [li.textContent, iconOf(li, 'svg')]));
        counted.items += items.length;
      }
      expect(main.querySelectorAll('section li')).toHaveLength(
        lists.reduce((n, list) => n + list.children.length, 0),
      );
      const diagrams = [...main.querySelectorAll('section svg[role="img"]')];
      expect(diagrams).toHaveLength(results ? 0 : 1);
      for (const diagram of diagrams) {
        const boxes = [...diagram.querySelectorAll('rect')].map((rect) => rect.parentElement);
        expect(boxes.length).toBeGreaterThan(2);
        distinct(
          boxes.map((box) => {
            if (box === null) throw new Error('a rect with no parent');
            const d = iconOf(box, ':scope > svg');
            // A stage has one icon wherever it is drawn.
            const heading = box.querySelector('text')?.textContent ?? '';
            if (stageLabels.includes(heading)) {
              expect(stageIcon.get(heading) ?? d).toBe(d);
              stageIcon.set(heading, d);
            }
            return [box.textContent, d];
          }),
        );
        // No icon outside a box, and none that reads as an image or draws text.
        expect(diagram.querySelectorAll('svg')).toHaveLength(boxes.length);
        counted.boxes += boxes.length;
      }
      for (const h of main.querySelectorAll('h3')) {
        iconOf(h, 'svg');
        counted.titles += 1;
      }
    }
    expect(counted.titles).toBe(5);
    expect(counted.items).toBeGreaterThanOrEqual(35);
    expect(counted.boxes).toBeGreaterThan(60);
    // The seven stages and Merged, each drawn at least once, each with its own icon.
    expect([...stageIcon.keys()].sort()).toEqual(
      stageLabels.filter((label) => label !== STAGES.done).sort(),
    );
    expect(new Set(stageIcon.values()).size).toBe(stageIcon.size);
  });

  it('names nothing specific, links nowhere, and reads the same for any database (AC9, AC10)', async () => {
    const main = await mount();
    const full = walk(main);
    expect(full).toHaveLength(10);
    for (const s of full) {
      for (const text of [s.text, ...s.hrefs]) {
        for (const pattern of [
          /job-[0-9a-f]{8}/,
          /github\.com\//,
          /#\d+/,
          /ticket \d+/i,
          /(?<!\d)\d{4}(?!\d)/,
          /@\w/,
        ]) {
          expect(text).not.toMatch(pattern);
        }
        for (const value of NAMED) expect(text).not.toContain(value);
      }
      expect(s.hrefs.filter((h) => !h.startsWith('#'))).toEqual([]);
    }
    // The shared header's two elements are not on the tour, whatever the runner would say.
    await new Promise((r) => setTimeout(r, 200)); // several refresh intervals
    expect(screen.queryByRole('region', { name: 'Factory status' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.textContent).not.toContain(REBUILD);
    for (const value of NAMED) expect(document.body.textContent).not.toContain(value);
    // Only the results section reads, and only its three aggregate read models.
    for (const [input] of fetched.mock.calls) {
      expect(String(input)).toMatch(/^\/api\/(metrics|runs|agents)(\?|$)/);
    }

    cleanup();
    populated = false;
    expect(walk(await mount()).map((s) => s.text)).toEqual(full.map((s) => s.text));
  });

  it('shows the Factory status box again on leaving the tour', async () => {
    await mount();
    window.location.hash = '#/';
    const box = await screen.findByRole('region', { name: 'Factory status' });
    await waitFor(() => {
      expect(box).toHaveTextContent(JOB);
    });
    expect(await screen.findByText(REBUILD)).toBeInTheDocument();
  });

  it('reads no API and sets no colour, size, weight, or pixel spacing of its own (AC10, AC11)', () => {
    // The results section alone reads, in its own module, and never on a poll.
    for (const source of [tourSource, iconsSource]) {
      expect(source).not.toMatch(/api\.ts|\bfetch\w*\(|usePolled/);
    }
    expect(resultsSource).not.toMatch(/usePolled|setInterval/);
    for (const source of [tourSource, resultsSource, iconsSource]) {
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
      expect(source).not.toMatch(
        /['"](?:black|white|red|green|blue|gray|grey|orange|yellow|purple)['"]/,
      );
      expect(source).not.toMatch(/font(?:Size|Weight)|font-(?:size|weight)|\d(?:px|rem|em)\b/);
      // The heading that takes the focus keeps the browser's focus ring.
      expect(source).not.toMatch(/outline:/);
    }
  });
});

describe('Tour: Results so far (ticket 0349)', () => {
  const NOW = Date.parse('2026-12-03T12:00:00.000Z'); // a Thursday: its week began on 30 November
  const MINUTE = 60_000;
  const CHARTS = [
    'Merged with no person involved',
    'Time from ticket start to merge',
    'Where the time goes',
    'Review: objections and confirmed catches',
    'Verification: runs, failures, flaky runs',
  ];
  const dayOf = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
  const WEEKLY = `UTC weeks starting ${dayOf('2026-10-12')} to ${dayOf('2026-11-30')}`;

  const dist = (n: number, of: number) => ({ medianMs: null, p90Ms: null, n, of });
  const week = (n: number, of: number, failed: number, runs: number, flaky: number) => ({
    unattended: { n, of, rate: of === 0 ? null : n / of, interventions: {} },
    verification: { runs, failed, flaky: { byRule: flaky ? { rerun: flaky } : {} } },
    stages: [],
  });
  /** A seeded store as the three read models describe it, identifying values included. */
  function seeded(path: string, query: URLSearchParams): unknown {
    if (path === '/api/metrics') {
      const since = query.get('since');
      if (since === '2026-11-30T00:00:00.000Z') return week(3, 6, 2, 10, 1);
      if (since === '2026-11-23T00:00:00.000Z') return week(1, 2, 1, 3, 0); // too few for a rate
      if (since !== null) return week(0, 0, 0, 0, 0);
      return {
        ...week(4, 9, 3, 13, 1),
        stages: [
          { stage: 'spec', totalMs: 60 * MINUTE, perVisit: dist(3, 3) },
          { stage: 'build', totalMs: 180 * MINUTE, perVisit: dist(4, 5) },
        ],
        sessions: { rows: [{ scope: REPO, session: SESSION }] },
      };
    }
    if (path === '/api/runs') {
      return {
        tickets: [20, 45, 90, 90, 180, 300, 1800, null].map((minutes) => ({
          ticketKey: TICKET_KEY,
          title: TICKET_TITLE,
          jobId: JOB,
          elapsedMs: minutes === null ? null : minutes * MINUTE,
        })),
      };
    }
    const reviewer = { role: 'security', model: 'model-a', fellBack: false };
    return {
      byModel: {
        reviewers: [
          { ...reviewer, sameAsAuthor: false, reviews: 4, objections: 2, realCatches: 1 },
          { ...reviewer, sameAsAuthor: true, reviews: 2, objections: 1, realCatches: 1 },
          { role: 'correctness', model: null, reviews: 3, objections: 1, realCatches: 1 },
        ],
      },
    };
  }
  /** An empty store: every count 0, every value null. */
  function emptyStore(path: string): unknown {
    if (path === '/api/metrics') {
      return {
        ...week(0, 0, 0, 0, 0),
        stages: [{ stage: 'spec', totalMs: null, perVisit: dist(0, 0) }],
      };
    }
    return path === '/api/runs' ? { tickets: [] } : { byModel: { reviewers: [] } };
  }

  function serve(answer: (path: string, query: URLSearchParams) => unknown, status = 200) {
    // The dashboard's fetch wrappers always pass a path.
    fetched = vi.fn((input: string) => {
      const url = new URL(input, 'http://localhost');
      return Promise.resolve(
        new Response(JSON.stringify(answer(url.pathname, url.searchParams)), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetched);
  }
  async function open() {
    const main = await mount();
    expect(fetched).not.toHaveBeenCalled(); // nothing is read on page open
    for (let i = 0; i < TITLES.indexOf('Results so far'); i++) fireEvent.click(next());
    expect(shown(main).title).toBe('Results so far');
    return main;
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('draws five described charts with period, sample size, median and P90 on a seeded store (AC3, AC5, AC6)', async () => {
    serve(seeded);
    const main = await open();
    const charts = await within(main).findAllByRole('img');
    expect(charts.map((c) => c.querySelector('title')?.textContent)).toEqual(CHARTS);
    for (const c of charts) {
      expect(c.tagName.toLowerCase()).toBe('svg');
      expect(c).toHaveAccessibleName(/\S/);
      expect(c).toHaveAccessibleDescription(/\S/);
    }
    expect(
      within(main)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(CHARTS);
    const text = main.textContent;
    for (const stated of [
      `${WEEKLY}. 4 of 8 jobs.`,
      'All merged tickets. 7 tickets.',
      'Median 1h 30m, P90 30h 0m',
      'All recorded jobs. 7 of 8 stage visits.',
      'All recorded reviews. 9 reviews.',
      'confirmed by a fix. All 2 reviewer role and model pairs',
      `${WEEKLY}. 3 of 13 runs failed, 1 flagged flaky.`,
    ]) {
      expect(text).toContain(stated);
    }
    const [merged, time, stages, review, verification] = charts.map((c) => ({
      desc: c.querySelector('desc')?.textContent ?? '',
      labels: [...c.querySelectorAll('text')].map((t) => t.textContent),
    }));
    // A week under the minimum is a labelled gap: its counts, and no rate (AC4).
    expect(merged?.desc).toContain(`${dayOf('2026-11-30')}: 50% (3 of 6 jobs)`);
    expect(merged?.desc).toContain(`${dayOf('2026-11-23')}: too few to show a rate (1 of 2 jobs)`);
    expect(merged?.labels.filter((l) => l.includes('%'))).toEqual(['50%']);
    expect(merged?.labels.filter((l) => l === 'too few')).toHaveLength(7);
    expect(verification?.desc).toContain(
      `${dayOf('2026-11-30')}: 20% (2 of 10 runs failed, 1 flaky)`,
    );
    expect(verification?.labels.filter((l) => l.includes('%'))).toEqual(['20%']);
    expect(time?.desc).toBe('<30m: 1; 30m-1h: 1; 1-2h: 2; 2-4h: 1; 4-8h: 1; 8-24h: 0; 1d+: 1');
    expect(stages?.desc).toBe('Spec: 25%; Build: 75%');
    // The same role and model, summed across the same-as-author split.
    expect(review?.desc).toBe(
      'security, model-a: 3 objections in 6 reviews, 2 confirmed catches; ' +
        'correctness, model not recorded: 1 objection in 3 reviews, 1 confirmed catch',
    );

    // Nothing from the fixtures that names a job, ticket, PR, repository, branch, or session.
    for (const pattern of [/job-[0-9a-f]{8}/, /github\.com\//, /#\d+/, /ticket \d+/i, /@\w/]) {
      expect(text).not.toMatch(pattern);
    }
    for (const value of NAMED) expect(main.innerHTML).not.toContain(value);
    expect(main.querySelectorAll('[href]')).toHaveLength(0);

    // One read: the whole history, eight UTC weeks, runs, and agents; no poll, no second read.
    const urls = fetched.mock.calls.map(([input]) => String(input));
    expect(urls).toHaveLength(11);
    expect(urls.filter((u) => u === '/api/metrics')).toHaveLength(1);
    const windows = urls.filter((u) => u.startsWith('/api/metrics?'));
    expect(windows).toHaveLength(8);
    expect(windows[0]).toBe(
      `/api/metrics?since=${encodeURIComponent('2026-10-12T00:00:00.000Z')}&until=${encodeURIComponent('2026-10-19T00:00:00.000Z')}`,
    );
    expect(windows[7]).toContain(`until=${encodeURIComponent('2026-12-07T00:00:00.000Z')}`);
    await new Promise((r) => setTimeout(r, 200));
    fireEvent.click(previous());
    // The section before has its own diagram (ticket 0360) and none of the charts.
    const before = within(main).queryAllByRole('img');
    expect(before).toHaveLength(1);
    expect(CHARTS).not.toContain(before[0]?.querySelector('title')?.textContent);
    fireEvent.click(next());
    expect(within(main).getAllByRole('img')).toHaveLength(5);
    expect(fetched).toHaveBeenCalledTimes(11);
  });

  it.each([
    ['an empty store', emptyStore],
    ['a reply with nothing in it', () => []],
  ])(
    'says "Not enough data yet" for every chart on %s, without an error (AC4, AC5)',
    async (_, answer) => {
      serve(answer);
      const main = await open();
      expect(await within(main).findAllByText('Not enough data yet (0 of 5 needed)')).toHaveLength(
        5,
      );
      expect(
        within(main)
          .getAllByRole('heading', { level: 3 })
          .map((h) => h.textContent),
      ).toEqual(CHARTS);
      expect(within(main).queryAllByRole('img')).toHaveLength(0);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(main.textContent).toContain(`${WEEKLY}. 0 of 0 jobs.`);
      expect(main.textContent).toContain('All merged tickets. 0 tickets.');
      expect(main.textContent).toContain('All recorded reviews. 0 reviews.');
      expect(main.textContent).not.toContain('All 0');
      expect(main.textContent).not.toMatch(/NaN|undefined|null/);
    },
  );

  it('shows a chart under the minimum as text, never a figure (AC4)', async () => {
    serve((path, query) => (path === '/api/runs' ? seeded(path, query) : emptyStore(path)));
    const main = await open();
    expect(await within(main).findAllByRole('img')).toHaveLength(1);
    expect(within(main).getAllByText('Not enough data yet (0 of 5 needed)')).toHaveLength(4);
  });

  it('prints no median or P90 under the minimum, and one stage visit as singular (AC4)', async () => {
    serve((path) => {
      if (path === '/api/runs')
        return { tickets: [20, 45, 90].map((m) => ({ elapsedMs: m * MINUTE })) };
      if (path !== '/api/metrics') return emptyStore(path);
      return {
        ...week(0, 0, 0, 0, 0),
        stages: [{ stage: 'spec', totalMs: MINUTE, perVisit: dist(1, 1) }],
      };
    });
    const main = await open();
    expect(await within(main).findAllByText('Not enough data yet (3 of 5 needed)')).toHaveLength(1);
    expect(within(main).queryAllByRole('img')).toHaveLength(0);
    expect(main.textContent).toContain('All merged tickets. 3 tickets.');
    expect(main.textContent).not.toMatch(/Median|P90/);
    expect(main.textContent).toContain('All recorded jobs. 1 of 1 stage visit.');
  });

  it('says so when the read fails', async () => {
    serve(() => ({ error: { type: 'HttpError', message: 'no answer' } }), 500);
    await open();
    expect(await screen.findByRole('alert')).toHaveTextContent('no answer');
  });
});
