// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import { cleanup, configure, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HomeView, RunnerStatus } from '../../src/server/types.ts';
import { App } from './App.tsx';
import { DOCS } from './Home.tsx';
import { theme } from './theme.ts';

configure({ asyncUtilTimeout: 10_000 });

const HOME: HomeView = {
  needs: [
    {
      kind: 'needs-human',
      repo: 'github.com/acme/alpha',
      ref: 'job-0000000a',
      title: 'Choose a way',
      href: '#/jobs/job-0000000a',
      ticket: '0007',
      prUrl: null,
      text: 'The job needs a decision from a person: pick "Resume" or "Cancel".',
      choices: [
        {
          label: 'Resume',
          effect: 'the job goes back',
          link: 'http://127.0.0.1:7410/#/jobs/job-0000000a?choose=0',
          recommended: true,
          command: null,
        },
        {
          label: 'Accept delivery',
          effect: 'closed',
          link: null,
          recommended: false,
          command: null,
        },
      ],
      remaining: [],
      finish: [],
    },
    {
      kind: 'person-merge',
      repo: 'github.com/acme/beta',
      ref: 'job-0000000b',
      title: 'Workflow change',
      href: '#/jobs/job-0000000b',
      ticket: '0008',
      prUrl: 'https://github.com/acme/beta/pull/8',
      text: "merge job job-0000000b's PR with Merge on the dashboard (orch ui)",
      choices: [],
      remaining: [],
      finish: [],
    },
    {
      kind: 'ticket',
      repo: 'github.com/acme/alpha',
      ref: '0007',
      title: 'Merged with boxes left',
      href: '#/tickets/0007',
      ticket: '0007',
      prUrl: null,
      text: 'merged, not closed',
      choices: [],
      remaining: ['Run the installer'],
      finish: [
        {
          label: 'They are done, close',
          href: '#/tickets/0007?finish=close',
          command: 'orch ticket done 0007 --tick-all',
        },
      ],
    },
    {
      kind: 'question',
      repo: 'github.com/acme/gamma',
      ref: '0009',
      title: 'Which port?',
      href: '#/tickets/0009',
      ticket: '0009',
      prUrl: null,
      text: 'Pick the port the dashboard uses.',
      choices: [],
      remaining: [],
      finish: [],
    },
  ],
  dashboardStale: false,
};
const REBUILD = 'built from aaaaaaa, main is at bbbbbbb: pull, `npm run build`, `orch install`';
const RUNNER: RunnerStatus = {
  controllers: [
    {
      key: 'k1',
      scope: 'github.com/acme/alpha',
      state: 'running',
      pid: 42,
      mode: 'queue',
      repo: null,
      startedAt: '2026-11-28T09:00:00.000Z',
      stop: { next: false, now: false },
      current: {
        ticket: '0007',
        pick: 'ready',
        job: 'job-0000000a',
        repo: 'github.com/acme/alpha',
        stage: 'build',
        status: 'running',
        waiting: 'agent',
        childPid: null,
        childAlive: false,
      },
      inFlight: [],
      wait: null,
      next: 'Run the job through the factory, then take the next ready ticket.',
      maxJobsInFlight: 1,
      maxJobsInFlightIgnored: null,
      base: null,
    },
  ],
  last: null,
  build: { builtFrom: 'a', head: 'b', upstream: null, stale: true, message: REBUILD },
  waiting: [],
  parked: [],
  notTaken: [],
  questions: [],
  needs: [],
  jobCheckouts: [],
};

let home: HomeView;
let urls: string[];
beforeEach(() => {
  home = HOME;
  urls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
      urls.push(url);
      const body =
        url === '/api/home'
          ? home
          : url === '/api/runner'
            ? RUNNER
            : url === '/api/running'
              ? { controllers: [], sessions: [], idle: { since: null, source: 'none', last: null } }
              : url === '/api/repos'
                ? []
                : [];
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

function mount(hash?: string) {
  if (hash !== undefined) window.location.hash = hash;
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={60_000} />
    </ThemeProvider>,
  );
}

describe('Navigation (ticket 0258 AC1)', () => {
  it('lists Home, Repos, Tickets, Jobs, Agents, Runs, Usage in order, each a link', async () => {
    mount('#/');
    await screen.findByRole('list', { name: 'Needs you' });
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => [a.textContent, a.getAttribute('href')]),
    ).toEqual([
      ['Home', '#/'],
      ['Repos', '#/repos'],
      ['Tickets', '#/tickets'],
      ['Jobs', '#/jobs'],
      ['Agents', '#/agents'],
      ['Runs', '#/runs'],
      ['Usage', '#/usage'],
    ]);
    expect(document.title).toBe('Home · orch');
  });

  it('replaces a legacy board hash with the same parameters under #/jobs', async () => {
    window.location.hash = '#/?show=finished&sort=job:desc';
    const length = window.history.length;
    mount();
    expect(await screen.findByRole('combobox', { name: 'Show' })).toHaveValue('finished');
    expect(window.location.hash).toBe('#/jobs?show=finished&sort=job:desc');
    expect(window.history.length).toBe(length);
  });
});

describe('Home', () => {
  it('lists what needs you with its links, and the shared status box with the rebuild steps', async () => {
    mount('#/');
    const list = await screen.findByRole('list', { name: 'Needs you' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.getAttribute('data-needs'))).toEqual([
      'needs-human',
      'person-merge',
      'ticket',
      'question',
    ]);
    // A choice link opens on this dashboard's own port; an unavailable choice has no link.
    expect(within(list).getByRole('link', { name: 'Resume' })).toHaveAttribute(
      'href',
      '#/jobs/job-0000000a?choose=0',
    );
    expect(within(list).queryByRole('link', { name: 'Accept delivery' })).toBeNull();
    expect(within(list).getByText(/Accept delivery \(not available now\)/)).toHaveTextContent(
      'Accept delivery (not available now): closed',
    );
    // A needs-human item takes the board's colour for that state (statusColor.needsHuman).
    expect(items[0]?.querySelector('.MuiChip-colorError')).not.toBeNull();
    expect(within(list).getByText(/Merge on the dashboard/)).toBeInTheDocument();
    expect(within(list).getByRole('link', { name: 'They are done, close' })).toHaveAttribute(
      'href',
      '#/tickets/0007?finish=close',
    );
    expect(within(list).getAllByText('github.com/acme/alpha')).toHaveLength(2);
    // A question waiting on you (ticket 0755): its label and a link to its ticket page.
    expect(items[3]).toHaveTextContent('question');
    expect(within(list).getByRole('link', { name: '0009 Which port?' })).toHaveAttribute(
      'href',
      '#/tickets/0009',
    );
    // AC3: the shared Factory status box and the build warning, unchanged, on Home.
    const box = screen.getByRole('region', { name: 'Factory status' });
    expect(box.querySelector('[data-controller="github.com/acme/alpha"]')).toHaveTextContent(
      /ticket 0007.*job-0000000a at build/,
    );
    expect(screen.getByText(REBUILD)).toBeInTheDocument();
  });

  it('gives the Tour a prominent entry above what needs you, and no text link under it (ticket 0390 AC8)', async () => {
    mount('#/');
    const list = await screen.findByRole('list', { name: 'Needs you' });
    // getBy: exactly one link names the Tour.
    const tour = screen.getByRole('link', { name: /tour/i });
    expect(tour).toHaveAttribute('href', '#/tour');
    expect(tour).toHaveTextContent('Tour: a guided walkthrough of orch');
    expect(tour).toHaveClass('MuiButton-contained');
    const heading = screen.getByRole('heading', { level: 2, name: 'Needs you' });
    for (const after of [heading, list]) {
      expect(tour.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('introduces orch with the stacked lockup above the Tour button (ticket 0487)', async () => {
    mount('#/');
    const mark = await screen.findByRole('img', { name: 'orch' });
    expect([...mark.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual([
      'brand/orch-stacked-light.svg',
      'brand/orch-stacked-dark.svg',
    ]);
    expect(Number(mark.querySelector('img')?.getAttribute('width'))).toBeGreaterThanOrEqual(64);
    const tour = screen.getByRole('link', { name: /tour/i });
    expect(mark.compareDocumentPosition(tour) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says nothing needs you, and warns when the web build is newer than the server', async () => {
    home = { needs: [], dashboardStale: true };
    mount('#/');
    expect(await screen.findByText('Nothing needs you.')).toBeInTheDocument();
    expect(screen.getByText(/older than the web build/)).toHaveTextContent(/restart orch ui/);
  });

  it('links the docs in a new tab without fetching anything for them', async () => {
    mount('#/');
    const docs = await screen.findByRole('navigation', { name: 'Docs' });
    const links = within(docs).getAllByRole('link');
    expect(links.map((a) => a.textContent)).toEqual(DOCS.map((d) => d.label));
    for (const a of links) {
      expect(a).toHaveAttribute('target', '_blank');
      expect(a).toHaveAttribute('rel', 'noreferrer noopener');
      expect(a.getAttribute('href')).toMatch(/^https:\/\/github\.com\/.+\.md$/);
    }
    await waitFor(() => {
      expect(urls).toContain('/api/home');
    });
    expect(urls.every((u) => u.startsWith('/api/'))).toBe(true);
  });
});
