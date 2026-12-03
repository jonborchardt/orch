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
import { STAGES } from './Help.tsx';
import tourSource from './Tour.tsx?raw';
import { theme } from './theme.ts';

configure({ asyncUtilTimeout: 10_000 });

const TITLES = [
  'The problem',
  'Unattended, not unchecked: what orch is',
  'How a ticket becomes a merged change',
  'The roles and their models',
  'The gates and the evidence',
  'Day to day',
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

function mount() {
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={50} />
    </ThemeProvider>,
  );
  return screen.getByRole('main');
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
  it('opens on section 1 inside the app shell, with no current Sections tab (AC1, AC2)', () => {
    const main = mount();
    expect(within(main).getByRole('heading', { level: 1, name: 'Tour' })).toBeInTheDocument();
    expect(shown(main)).toEqual({ title: TITLES[0], position: `1 of 8: ${TITLES[0] ?? ''}` });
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
    mount();
    expect(await screen.findByRole('link', { name: /^Tour/ })).toHaveAttribute('href', '#/tour');
  });

  it('moves one section at a time with Next and Previous, disabled at the ends (AC3, AC4)', () => {
    const main = mount();
    expect(previous()).toBeDisabled();
    TITLES.forEach((title, i) => {
      if (i > 0) fireEvent.click(next());
      expect(shown(main)).toEqual({ title, position: `${String(i + 1)} of 8: ${title}` });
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

  it('moves with the arrow keys, stops at both ends, and keeps focus off the body (AC4, AC5)', () => {
    const main = mount();
    const key = (k: string, init: KeyboardEventInit = {}, target: Element = document.body) =>
      fireEvent.keyDown(target, { key: k, ...init });
    // Opening the page moves no focus: the first Tab starts from the top of the document.
    expect(document.activeElement).toBe(document.body);
    key('ArrowLeft');
    expect(shown(main).position).toMatch(/^1 of 8/);
    TITLES.slice(1).forEach((title, i) => {
      key('ArrowRight');
      expect(shown(main)).toEqual({ title, position: `${String(i + 2)} of 8: ${title}` });
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(within(main).getByRole('heading', { level: 2 }));
    });
    key('ArrowRight');
    expect(shown(main).position).toMatch(/^8 of 8/);
    key('ArrowLeft');
    expect(shown(main).position).toMatch(/^7 of 8/);
    // The new section's title and position are announced politely.
    const status = within(main).getByRole('status');
    expect(status).toHaveTextContent(`7 of 8: ${TITLES[6] ?? ''}`);
    expect(status.getAttribute('aria-live') ?? 'polite').toBe('polite');
    // A modifier leaves the key to the browser.
    for (const mod of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
      key('ArrowLeft', { [mod]: true });
      key('ArrowRight', { [mod]: true });
    }
    expect(shown(main).position).toMatch(/^7 of 8/);
    // So does a text field with the focus.
    const field = document.createElement('input');
    document.body.append(field);
    key('ArrowLeft', {}, field);
    field.remove();
    expect(shown(main).position).toMatch(/^7 of 8/);
  });

  it('ignores the arrow keys while the Help dialog is open (AC5)', async () => {
    const main = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    const dialog = await screen.findByRole('dialog', { name: 'Help' });
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(shown(main).position).toMatch(/^1 of 8/);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => {
      expect(document.querySelector('[role="dialog"]')).toBeNull(); // gone after its fade
    });
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    expect(shown(main).position).toMatch(/^2 of 8/);
  });

  it('has three named, described diagrams: architecture, stages, roles (AC6, AC7)', () => {
    const main = mount();
    const diagrams: HTMLElement[] = [];
    TITLES.forEach((_, i) => {
      if (i > 0) fireEvent.click(next());
      for (const d of within(main).queryAllByRole('img')) {
        expect(d.tagName.toLowerCase()).toBe('svg');
        expect(d.getAttribute('aria-labelledby')).toBeTruthy();
        diagrams.push(d.cloneNode(true) as HTMLElement);
        expect(d).toHaveAccessibleName(/\S/);
        expect(d).toHaveAccessibleDescription(/\S/);
        // The description says what the drawing shows: every label drawn is in it.
        const desc = d.querySelector('desc')?.textContent ?? '';
        for (const t of d.querySelectorAll('text')) {
          expect(desc.replace(/\s+/g, ' ')).toContain(t.textContent);
        }
      }
    });
    expect(diagrams).toHaveLength(3);
    const [architecture, stages, roles] = diagrams.map((d) => ({
      labels: [...d.querySelectorAll('text')].map((t) => t.textContent),
      desc: d.querySelector('desc')?.textContent ?? '',
    }));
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

  it('states all six non-goals, and no ticket number in what is next (AC8)', () => {
    const sections = walk(mount());
    for (const nonGoal of [
      /uncoordinated parallelism/i,
      /live steering/i,
      /cloud or daemon/i,
      /team sync/i,
      /more AI-judged reviewers/i,
      /gate-skipping flags/i,
    ]) {
      expect(sections[6]?.text).toMatch(nonGoal);
    }
    // Only the position's own digits.
    expect(sections[7]?.text.replace('8 of 8', '')).not.toMatch(/\d/);
  });

  it('names nothing specific, links nowhere, and reads the same for any database (AC9, AC10)', async () => {
    const main = mount();
    const full = walk(main);
    expect(full).toHaveLength(8);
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
    expect(fetched).not.toHaveBeenCalled();

    cleanup();
    populated = false;
    expect(walk(mount()).map((s) => s.text)).toEqual(full.map((s) => s.text));
  });

  it('shows the Factory status box again on leaving the tour', async () => {
    mount();
    window.location.hash = '#/';
    const box = await screen.findByRole('region', { name: 'Factory status' });
    await waitFor(() => {
      expect(box).toHaveTextContent(JOB);
    });
    expect(await screen.findByText(REBUILD)).toBeInTheDocument();
  });

  it('reads no API and sets no colour, size, weight, or pixel spacing of its own (AC10, AC11)', () => {
    expect(tourSource).not.toMatch(/api\.ts|\bfetch\w*\(|usePolled/);
    expect(tourSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
    expect(tourSource).not.toMatch(
      /['"](?:black|white|red|green|blue|gray|grey|orange|yellow|purple)['"]/,
    );
    expect(tourSource).not.toMatch(/font(?:Size|Weight)|font-(?:size|weight)|\d(?:px|rem|em)\b/);
    // The heading that takes the focus keeps the browser's focus ring.
    expect(tourSource).not.toMatch(/outline:/);
  });
});
