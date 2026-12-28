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
  CiView,
  ControllerStatus,
  RepoRow,
  ReposOverview,
  RunnerStatus,
} from '../../src/server/types.ts';
import { App } from './App.tsx';
import { emptyRegions, expectSaidIn } from './testNotice.ts';
import { theme } from './theme.ts';

configure({ asyncUtilTimeout: 10_000 });

const ci: CiView = {
  head: null,
  current: null,
  status: 'pending',
  checkedAt: null,
  repairs: 0,
  maxRepairs: 2,
  outcome: null,
  reason: null,
  failures: [],
  completion: null,
  line: '',
  guidance: '',
};
const repo = (identity: string, over: Partial<RepoRow> = {}): RepoRow => ({
  identity,
  checkout: `/src/${identity.split('/').at(-1) ?? ''}`,
  checkoutReason: null,
  jobCheckout: null,
  slotKeys: [],
  tickets: { ready: 0, inProgress: 0, blocked: 0 },
  prs: [],
  readiness: { status: 'ready', ready: true, detail: 'ok', next: null },
  autoMerge: false,
  paused: false,
  flake: { flaky: 0, runs: 0 },
  ...over,
});
const controller = (over: Partial<ControllerStatus>): ControllerStatus => ({
  key: 'k',
  scope: 'x',
  state: 'running',
  pid: 42,
  mode: 'queue',
  repo: null,
  startedAt: '2026-11-28T09:00:00.000Z',
  stop: { next: false, now: false },
  current: null,
  inFlight: [],
  wait: null,
  next: 'n',
  maxJobsInFlight: 1,
  maxJobsInFlightIgnored: null,
  base: null,
  ...over,
});
const OVERVIEW: ReposOverview = {
  rows: [
    repo('github.com/acme/alpha', { slotKeys: ['ka'], flake: { flaky: 1, runs: 4 } }),
    repo('github.com/acme/beta', {
      slotKeys: ['kb'],
      jobCheckout: { path: '/clones/beta', refused: null },
      readiness: {
        status: 'ready',
        ready: true,
        detail: '1 check(s) committed. Local main is 2 commit(s) behind origin/main.',
        next: 'git pull --ff-only (optional)',
      },
    }),
    repo('github.com/acme/gamma', {
      checkout: 'C:\\My Repos\\gamma',
      jobCheckout: { path: '/clones/gone', refused: 'does not exist' },
      // The server sends no readiness for a refused entry (review round 1, finding 1.1).
      readiness: null,
      tickets: { ready: 2, inProgress: 1, blocked: 3 },
      prs: [
        {
          jobId: 'job-0000000c',
          title: 'Open PR',
          url: 'https://github.com/acme/gamma/pull/3',
          phase: 'ci-running',
          ci,
        },
      ],
    }),
    repo('github.com/acme/delta', {
      checkout: null,
      checkoutReason: 'no recorded checkout of it exists here any more',
      tickets: { ready: 1, inProgress: 0, blocked: 0 },
      readiness: null,
    }),
    repo('github.com/acme/ghost', {
      checkout: null,
      checkoutReason: 'no ticket or job records a checkout of it',
      jobCheckout: { path: '/clones/slow', refused: 'did not answer Git in time' },
      autoMerge: true,
      paused: true,
      readiness: null,
    }),
  ],
};
const runnerWith = (controllers: ControllerStatus[]): RunnerStatus => ({
  controllers,
  last: null,
  build: null,
  waiting: [],
  parked: [],
  notTaken: [],
  questions: [],
  needs: [],
  jobCheckouts: [],
});

let runner: RunnerStatus;
let posts: { url: string; body: unknown }[];
let write: ReturnType<typeof vi.fn>;
beforeEach(() => {
  runner = runnerWith([
    controller({ key: 'ka', scope: 'github.com/acme/alpha', state: 'running' }),
    controller({ key: 'kb', scope: 'github.com/acme/beta', state: 'interrupted', pid: null }),
  ]);
  posts = [];
  write = vi.fn(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: write },
    configurable: true,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
      if (init?.method === 'POST') posts.push({ url, body: JSON.parse(init.body as string) });
      const body =
        init?.method === 'POST'
          ? { message: 'Recorded.' }
          : url === '/api/repos/overview'
            ? OVERVIEW
            : url === '/api/runner'
              ? runner
              : url === '/api/running'
                ? {
                    controllers: [],
                    sessions: [],
                    idle: { since: null, source: 'none', last: null },
                  }
                : url === '/api/session'
                  ? { csrf: 'tok' }
                  : url.startsWith('/api/tickets')
                    ? {
                        total: 1,
                        tickets: [{ id: 7, key: '0007', title: 'Gamma ticket', status: 'open' }],
                      }
                    : url.startsWith('/api/runs')
                      ? { total: 2, completed: 1, cancelled: 0, active: 1, completionRate: 1 }
                      : url.startsWith('/api/jobs')
                        ? [
                            {
                              id: 'job-0000000c',
                              title: 'Gamma job',
                              stage: 'ci',
                              liveness: 'idle',
                            },
                          ]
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

function mount(hash: string) {
  window.location.hash = hash;
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <App refreshMs={60_000} />
    </ThemeProvider>,
  );
}
const rowOf = async (identity: string) => {
  const table = await screen.findByRole('table', { name: 'Repositories' });
  const tr = table.querySelector<HTMLElement>(`tr[data-repo="${identity}"]`);
  if (!tr) throw new Error(`no row ${identity}`);
  return tr;
};
/** The Alert a status region shows. */
const alertOf = (status: Element | null | undefined) => status?.querySelector('.MuiAlert-root');

/** Wait for the runner poll to reach the rows. */
const ready = () =>
  waitFor(async () => {
    expect(
      within(await rowOf('github.com/acme/alpha')).getByText('running', { selector: 'span' }),
    ).toBeInTheDocument();
  });

describe('Repos table', () => {
  it('shows each row: controller, tickets, PRs, readiness, auto-merge, flakes, checkout', async () => {
    mount('#/repos');
    await ready();
    expect(document.title).toBe('Repos · orch');
    const gamma = await rowOf('github.com/acme/gamma');
    expect(gamma).toHaveTextContent('2 ready · 1 in progress · 3 blocked');
    expect(within(gamma).getByRole('link', { name: 'job-0000000c' })).toBeInTheDocument();
    expect(gamma.querySelector('[data-phase="ci-running"]')).not.toBeNull();
    expect(within(gamma).getByText('idle')).toBeInTheDocument();
    expect(await rowOf('github.com/acme/alpha')).toHaveTextContent('1 of 4 runs');
    // A refused jobCheckouts entry reads not ready; no checkout at all reads Unavailable (ticket 0738).
    expect(gamma.querySelector('[data-readiness]')).not.toHaveTextContent('Unavailable');
    expect(gamma.querySelector('[data-readiness]')).toHaveTextContent('not ready');
    const delta = await rowOf('github.com/acme/delta');
    expect(delta).toHaveTextContent('No checkout: no recorded checkout of it exists here any more');
    expect(delta.querySelector('[data-readiness]')).toHaveTextContent('Unavailable');
    // A job checkout that did not answer Git could not be checked: still Unavailable.
    const ghost = await rowOf('github.com/acme/ghost');
    expect(ghost.querySelector('[data-readiness]')).toHaveTextContent('Unavailable');
    expect(ghost.querySelector('[data-readiness]')).not.toHaveTextContent('not ready');
    // A ready row says more only when it has a next step: behind origin (ticket 0533).
    const beta = await rowOf('github.com/acme/beta');
    expect(within(beta).getByText('ready')).toBeInTheDocument();
    expect(beta).toHaveTextContent('behind origin/main. Next: git pull --ff-only (optional)');
    expect(await rowOf('github.com/acme/alpha')).not.toHaveTextContent('Next:');
    // The checkout the user's jobCheckouts names, or why it is refused (ticket 0731).
    expect((await rowOf('github.com/acme/alpha')).querySelector('[data-job-checkout]')).toBeNull();
    expect(beta.querySelector('[data-job-checkout]')).toHaveTextContent(
      'Jobs are created from /clones/beta',
    );
    expect(gamma.querySelector('[data-job-checkout]')).toHaveTextContent(
      'No ticket job is created: jobCheckouts names /clones/gone, which does not exist',
    );
    expect(within(gamma).queryByText('ready')).toBeNull();
    // The model table moved to the Agents page (ticket 0513).
    expect(screen.queryByRole('table', { name: 'Models' })).toBeNull();
  });

  it('Stop next posts at once; Stop confirms first; both only post the stop request', async () => {
    mount('#/repos');
    await ready();
    const alpha = await rowOf('github.com/acme/alpha');
    fireEvent.click(
      within(alpha).getByRole('button', { name: 'Stop next for github.com/acme/alpha' }),
    );
    await waitFor(() => {
      expect(posts).toEqual([
        { url: '/api/controllers/stop', body: { action: 'stop', which: 'next', slot: 'ka' } },
      ]);
    });
    fireEvent.click(within(alpha).getByRole('button', { name: 'Stop github.com/acme/alpha' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/ends its Claude session now/);
    expect(dialog).toHaveTextContent(/job is kept as it is, and orch resume continues it/);
    expect(posts).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() => {
      expect(posts.at(-1)).toEqual({
        url: '/api/controllers/stop',
        body: { action: 'stop', which: 'now', slot: 'ka' },
      });
    });
  });

  it('Start and Resume copy the exact command, with a hint, and send nothing', async () => {
    mount('#/repos');
    await ready();
    fireEvent.click(
      within(await rowOf('github.com/acme/gamma')).getByRole('button', {
        name: 'Copy start command for github.com/acme/gamma',
      }),
    );
    expect(write).toHaveBeenLastCalledWith('orch start --repo "C:\\My Repos\\gamma"');
    expect(await screen.findByText(/Copied\. Run this in a terminal/)).toBeInTheDocument();
    fireEvent.click(
      within(await rowOf('github.com/acme/beta')).getByRole('button', {
        name: 'Copy resume command for github.com/acme/beta',
      }),
    );
    expect(write).toHaveBeenLastCalledWith('orch resume --repo /src/beta');
    // Alpha is running, delta has no checkout, ghost has no ready ticket: no Start.
    for (const id of ['alpha', 'delta', 'ghost']) {
      expect(
        within(await rowOf(`github.com/acme/${id}`)).queryByRole('button', { name: /Copy start/ }),
      ).toBeNull();
    }
    expect(posts).toEqual([]);
  });

  it('when the clipboard refuses, says so and shows the command to copy by hand', async () => {
    write.mockRejectedValue(new Error('denied'));
    mount('#/repos');
    await ready();
    fireEvent.click(
      within(await rowOf('github.com/acme/gamma')).getByRole('button', {
        name: 'Copy start command for github.com/acme/gamma',
      }),
    );
    const note = await screen.findByText(/Could not copy; copy it yourself/);
    expect(note).toHaveTextContent('orch start --repo "C:\\My Repos\\gamma"');
    expect(screen.queryByText(/^Copied/)).toBeNull();
  });

  it('shows the whole-queue controller first, and then offers no Start anywhere', async () => {
    runner = runnerWith([
      controller({ key: null, scope: 'every repository', state: 'interrupted', pid: null }),
    ]);
    mount('#/repos');
    const whole = await rowOf('');
    await waitFor(() => {
      expect(whole).toHaveTextContent('Every repository');
    });
    fireEvent.click(
      within(whole).getByRole('button', { name: 'Copy resume command for every repository' }),
    );
    expect(write).toHaveBeenLastCalledWith('orch resume');
    expect(screen.queryByRole('button', { name: /Copy start/ })).toBeNull();
  });

  it('a row no keyed slot covers shows the running whole-queue controller, not idle', async () => {
    runner = runnerWith([
      controller({ key: 'ka', scope: 'github.com/acme/alpha', state: 'running' }),
      controller({ key: null, scope: 'every repository', state: 'running' }),
    ]);
    mount('#/repos');
    await ready();
    const gamma = await rowOf('github.com/acme/gamma');
    expect(within(gamma).queryByText('idle')).toBeNull();
    expect(within(gamma).getByText('running (whole-queue controller)')).toBeInTheDocument();
    // A keyed slot still wins on its own row.
    expect(within(await rowOf('github.com/acme/alpha')).getByText('running')).toBeInTheDocument();
  });

  it('a row under the running whole-queue controller stops that controller, and says so', async () => {
    runner = runnerWith([
      controller({ key: 'ka', scope: 'github.com/acme/alpha', state: 'running' }),
      controller({ key: null, scope: 'every repository', state: 'running' }),
    ]);
    mount('#/repos');
    await ready();
    const gamma = await rowOf('github.com/acme/gamma');
    const whole = 'the whole-queue controller (every repository)';
    const next = within(gamma).getByRole('button', {
      name: 'Stop next (whole queue): stops the controller for every repository',
    });
    expect(next).toHaveTextContent('Stop next (whole queue)');
    fireEvent.click(next);
    await waitFor(() => {
      expect(posts).toEqual([
        { url: '/api/controllers/stop', body: { action: 'stop', which: 'next', slot: null } },
      ]);
    });
    fireEvent.click(
      within(gamma).getByRole('button', {
        name: 'Stop (whole queue): stops the controller for every repository',
      }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(`Stop ${whole}?`);
    expect(dialog).toHaveTextContent(/stops the one controller working on every repository/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));
    await waitFor(() => {
      expect(posts.at(-1)).toEqual({
        url: '/api/controllers/stop',
        body: { action: 'stop', which: 'now', slot: null },
      });
    });
    expect(posts).toHaveLength(2);
  });

  it('auto-merge: on confirms, off posts at once, by identity; no checkout cannot enable', async () => {
    mount('#/repos');
    await ready();
    fireEvent.click(screen.getByRole('switch', { name: 'Auto-merge for github.com/acme/alpha' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/merge this repository's verified PRs without a click/);
    expect(dialog).toHaveTextContent(/Every merge check still applies/);
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enable' }));
    await waitFor(() => {
      expect(posts).toEqual([
        { url: '/api/repos/merge', body: { repo: 'github.com/acme/alpha', enabled: true } },
      ]);
    });
    fireEvent.click(screen.getByRole('switch', { name: 'Auto-merge for github.com/acme/ghost' }));
    await waitFor(() => {
      expect(posts.at(-1)).toEqual({
        url: '/api/repos/merge',
        body: { repo: 'github.com/acme/ghost', enabled: false },
      });
    });
    const delta = screen.getByRole('switch', { name: 'Auto-merge for github.com/acme/delta' });
    expect(delta).toBeDisabled();
    expect(delta).toHaveAccessibleDescription('Cannot enable without a checkout.');
  });

  it('pause confirms that jobs in progress continue; a paused row is marked and resumes at once', async () => {
    mount('#/repos');
    await ready();
    const alpha = await rowOf('github.com/acme/alpha');
    expect(alpha.querySelector('[data-paused]')).toBeNull();
    const reads = () =>
      vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/repos/overview').length;
    const before = reads();
    fireEvent.click(
      within(alpha).getByRole('button', { name: 'Pause development on github.com/acme/alpha' }),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Pause development on github.com/acme/alpha?');
    expect(dialog).toHaveTextContent(/Jobs in progress continue/);
    expect(dialog).toHaveAccessibleDescription(/Jobs in progress continue/);
    expect(posts).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pause' }));
    await waitFor(() => {
      expect(posts).toEqual([
        { url: '/api/repos/pause', body: { repo: 'github.com/acme/alpha', paused: true } },
      ]);
    });
    await waitFor(() => {
      expect(reads()).toBe(before + 1);
    });
    const ghost = await rowOf('github.com/acme/ghost');
    expect(within(ghost).getByText('paused')).toBeInTheDocument();
    fireEvent.click(
      within(ghost).getByRole('button', { name: 'Resume development on github.com/acme/ghost' }),
    );
    await waitFor(() => {
      expect(posts.at(-1)).toEqual({
        url: '/api/repos/pause',
        body: { repo: 'github.com/acme/ghost', paused: false },
      });
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('while a pause request is in flight the button keeps focus and a second click posts nothing', async () => {
    mount('#/repos');
    await ready();
    const answer = vi.mocked(fetch).getMockImplementation();
    let finish: (r: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (input !== '/api/repos/pause') {
        return answer?.(input, init) ?? Promise.reject(new Error('no mock'));
      }
      posts.push({ url: input, body: JSON.parse(init?.body as string) });
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    const button = within(await rowOf('github.com/acme/ghost')).getByRole('button', {
      name: 'Resume development on github.com/acme/ghost',
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => {
      expect(posts).toHaveLength(1);
    });
    // Enabled, so the keyboard focus is not dropped to the page body.
    expect(button).toBeEnabled();
    expect(button).toHaveFocus();
    fireEvent.click(button);
    fireEvent.click(button);
    // Another row is not held by this one's request.
    fireEvent.click(
      screen.getByRole('button', { name: 'Pause development on github.com/acme/alpha' }),
    );
    expect(await screen.findByRole('dialog')).toHaveTextContent(/github\.com\/acme\/alpha/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(posts).toEqual([
      { url: '/api/repos/pause', body: { repo: 'github.com/acme/ghost', paused: false } },
    ]);
    finish(
      new Response(JSON.stringify({ message: 'Recorded.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(await screen.findByText('Recorded.')).toBeInTheDocument();
    expect(button).toHaveFocus();
    // Once it answered, the button works again.
    fireEvent.click(button);
    await waitFor(() => {
      expect(posts).toHaveLength(2);
    });
  });

  it('the Pause button activated again while its confirmed request is in flight opens no dialog and posts nothing', async () => {
    mount('#/repos');
    await ready();
    const answer = vi.mocked(fetch).getMockImplementation();
    let finish: (r: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (input !== '/api/repos/pause') {
        return answer?.(input, init) ?? Promise.reject(new Error('no mock'));
      }
      posts.push({ url: input, body: JSON.parse(init?.body as string) });
      return new Promise<Response>((resolve) => {
        finish = resolve;
      });
    });
    const name = 'Pause development on github.com/acme/alpha';
    const button = within(await rowOf('github.com/acme/alpha')).getByRole('button', { name });
    button.focus();
    fireEvent.click(button);
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause' }),
    );
    const one = [
      { url: '/api/repos/pause', body: { repo: 'github.com/acme/alpha', paused: true } },
    ];
    await waitFor(() => {
      expect(posts).toEqual(one);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts).toEqual(one);
    expect(button).toBeEnabled();
    expect(button).toHaveFocus();
    finish(
      new Response(JSON.stringify({ message: 'Recorded.' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(await screen.findByText('Recorded.')).toBeInTheDocument();
    // Once it answered, the button asks again (the static fixture still reads Pause).
    fireEvent.click(screen.getByRole('button', { name }));
    expect(await screen.findByRole('dialog')).toHaveTextContent(
      'Pause development on github.com/acme/alpha?',
    );
    expect(posts).toEqual(one);
  });

  /**
   * Hold each answer to `POST /api/repos/pause` open, one per repository; the returned function
   * sends a repository's.
   */
  const holdPause = () => {
    const answer = vi.mocked(fetch).getMockImplementation();
    const held = new Map<string, (r: Response) => void>();
    vi.mocked(fetch).mockImplementation((input, init) => {
      if (input !== '/api/repos/pause') {
        return answer?.(input, init) ?? Promise.reject(new Error('no mock'));
      }
      const body = JSON.parse(init?.body as string) as { repo: string };
      posts.push({ url: input, body });
      return new Promise<Response>((resolve) => {
        held.set(body.repo, resolve);
      });
    });
    return (repo: string, status: number, body: unknown) => {
      held.get(repo)?.(
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    };
  };

  it('a Resume request in flight shows on its button and as a status, and only on its row', async () => {
    mount('#/repos');
    await ready();
    const finish = holdPause();
    const name = 'Resume development on github.com/acme/ghost';
    const button = within(await rowOf('github.com/acme/ghost')).getByRole('button', { name });
    const other = screen.getByRole('button', {
      name: 'Pause development on github.com/acme/alpha',
    });
    button.focus();
    fireEvent.click(button);
    await waitFor(() => {
      expect(button).toHaveTextContent('Resuming…');
    });
    expect(button).toHaveAccessibleName('Resuming development on github.com/acme/ghost');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toBeEnabled();
    expect(button).toHaveFocus();
    const status = screen
      .getByText('Resuming development on github.com/acme/ghost…')
      .closest('[role="status"]');
    expect(status).not.toBeNull();
    expect(alertOf(status)?.className).not.toMatch(/success|error/i);
    expect(alertOf(status)?.className).toMatch(/colorInfo/);
    // Another row's button is unchanged.
    expect(other).toHaveTextContent(/^Pause$/);
    expect(other).toHaveAccessibleName('Pause development on github.com/acme/alpha');
    expect(other).not.toHaveAttribute('aria-busy');
    finish('github.com/acme/ghost', 200, { message: 'Recorded.' });
    expect((await screen.findByText('Recorded.')).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText(/Resuming development/)).toBeNull();
    expect(button).toHaveTextContent(/^Resume$/);
    expect(button).toHaveAccessibleName(name);
    expect(button).not.toHaveAttribute('aria-busy');
    expect(button).toHaveFocus();
  });

  it('a confirmed Pause request in flight shows on its button and as a status until it is refused', async () => {
    mount('#/repos');
    await ready();
    const finish = holdPause();
    const name = 'Pause development on github.com/acme/alpha';
    const button = within(await rowOf('github.com/acme/alpha')).getByRole('button', { name });
    const other = screen.getByRole('button', {
      name: 'Resume development on github.com/acme/ghost',
    });
    fireEvent.click(button);
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause' }),
    );
    await waitFor(() => {
      expect(button).toHaveTextContent('Pausing…');
    });
    expect(button).toHaveAccessibleName('Pausing development on github.com/acme/alpha');
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toBeEnabled();
    const status = screen
      .getByText('Pausing development on github.com/acme/alpha…')
      .closest('[role="status"]');
    expect(status).not.toBeNull();
    expect(alertOf(status)?.className).not.toMatch(/success|error/i);
    expect(alertOf(status)?.className).toMatch(/colorInfo/);
    expect(other).toHaveTextContent(/^Resume$/);
    expect(other).toHaveAccessibleName('Resume development on github.com/acme/ghost');
    expect(other).not.toHaveAttribute('aria-busy');
    finish('github.com/acme/alpha', 500, {
      error: { type: 'Refused', message: 'The pause was refused.' },
    });
    expect(
      (await screen.findByText('The pause was refused.')).closest('[role="status"]'),
    ).not.toBeNull();
    expect(screen.queryByText(/Pausing development/)).toBeNull();
    expect(button).toHaveTextContent(/^Pause$/);
    expect(button).toHaveAccessibleName(name);
    expect(button).not.toHaveAttribute('aria-busy');
  });

  it("two rows' requests in flight are held apart: answering the first leaves the second waiting", async () => {
    mount('#/repos');
    await ready();
    const finish = holdPause();
    const ghost = within(await rowOf('github.com/acme/ghost')).getByRole('button', {
      name: 'Resume development on github.com/acme/ghost',
    });
    const alpha = within(await rowOf('github.com/acme/alpha')).getByRole('button', {
      name: 'Pause development on github.com/acme/alpha',
    });
    fireEvent.click(ghost);
    await waitFor(() => {
      expect(ghost).toHaveTextContent('Resuming…');
    });
    fireEvent.click(alpha);
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause' }),
    );
    await waitFor(() => {
      expect(alpha).toHaveTextContent('Pausing…');
    });
    // The second request did not take the first row's in-flight state.
    expect(ghost).toHaveTextContent('Resuming…');
    expect(ghost).toHaveAttribute('aria-busy', 'true');
    const two = [
      { url: '/api/repos/pause', body: { repo: 'github.com/acme/ghost', paused: false } },
      { url: '/api/repos/pause', body: { repo: 'github.com/acme/alpha', paused: true } },
    ];
    expect(posts).toEqual(two);
    // While both are pending, each has its own status text.
    const ghostText = 'Resuming development on github.com/acme/ghost…';
    const alphaText = 'Pausing development on github.com/acme/alpha…';
    for (const text of [ghostText, alphaText]) {
      const status = screen.getByText(text).closest('[role="status"]');
      expect(status).not.toBeNull();
      expect(alertOf(status)?.className).toMatch(/colorInfo/);
    }
    finish('github.com/acme/ghost', 200, { message: 'Recorded.' });
    expect(await screen.findByText('Recorded.')).toBeInTheDocument();
    await waitFor(() => {
      expect(ghost).toHaveTextContent(/^Resume$/);
    });
    expect(ghost).not.toHaveAttribute('aria-busy');
    // The first row's result did not hide the second row's status text; its own is gone.
    expect(screen.getByText(alphaText).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText(ghostText)).toBeNull();
    // The first answer did not end the second row's wait.
    expect(alpha).toHaveTextContent('Pausing…');
    expect(alpha).toHaveAccessibleName('Pausing development on github.com/acme/alpha');
    expect(alpha).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(alpha);
    fireEvent.click(alpha);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(posts).toEqual(two);
    finish('github.com/acme/alpha', 200, { message: 'Recorded.' });
    await waitFor(() => {
      expect(alpha).toHaveTextContent(/^Pause$/);
    });
    expect(alpha).not.toHaveAttribute('aria-busy');
    expect(screen.queryByText(/(Pausing|Resuming) development on/)).toBeNull();
    expect(screen.getByText('Recorded.').closest('[role="status"]')).not.toBeNull();
  });

  it('each notice lands in a status region that was mounted, empty, before it', async () => {
    mount('#/repos');
    await ready();
    const finish = holdPause();
    const ghost = within(await rowOf('github.com/acme/ghost')).getByRole('button', {
      name: 'Resume development on github.com/acme/ghost',
    });
    const alpha = within(await rowOf('github.com/acme/alpha')).getByRole('button', {
      name: 'Pause development on github.com/acme/alpha',
    });
    const before = emptyRegions();
    expect(before).toHaveLength(3);
    fireEvent.click(ghost);
    fireEvent.click(alpha);
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Pause' }),
    );
    await waitFor(() => {
      expect(alpha).toHaveTextContent('Pausing…');
    });
    // Both in-flight lines, in the one region that was there before either request.
    const ghostText = 'Resuming development on github.com/acme/ghost…';
    const alphaText = 'Pausing development on github.com/acme/alpha…';
    expectSaidIn(before, ghostText);
    expectSaidIn(before, alphaText);
    expect(screen.getByText(ghostText).closest('[role="status"]')).toBe(
      screen.getByText(alphaText).closest('[role="status"]'),
    );
    finish('github.com/acme/ghost', 200, { message: 'Recorded.' });
    await screen.findByText('Recorded.');
    expectSaidIn(before, 'Recorded.');
    finish('github.com/acme/alpha', 200, { message: 'Recorded.' });
    await waitFor(() => {
      expect(alpha).toHaveTextContent(/^Pause$/);
    });
    fireEvent.click(
      within(await rowOf('github.com/acme/gamma')).getByRole('button', {
        name: 'Copy start command for github.com/acme/gamma',
      }),
    );
    await screen.findByText(/Copied\. Run this in a terminal/);
    expectSaidIn(before, /Copied\. Run this in a terminal/);
    // Three regions still, the same three nodes.
    expect(screen.getAllByRole('status')).toEqual(before);
  });
});

describe('Repository detail', () => {
  it("lists the repository's tickets, jobs, and runs, each with a link to its section", async () => {
    mount(`#/repos/${encodeURIComponent('github.com/acme/gamma')}`);
    expect(await screen.findByRole('link', { name: '0007 Gamma ticket' })).toHaveAttribute(
      'href',
      '#/tickets/7',
    );
    expect(screen.getByRole('link', { name: 'job-0000000c Gamma job' })).toHaveAttribute(
      'href',
      '#/jobs/job-0000000c',
    );
    expect(screen.getByRole('link', { name: 'On the Jobs board' })).toHaveAttribute(
      'href',
      `#/jobs?repo=${encodeURIComponent('github.com/acme/gamma')}`,
    );
    expect(screen.getByLabelText('Repository runs')).toHaveTextContent('2 jobs: 1 completed');
    expect(screen.getByRole('link', { name: 'All runs' })).toHaveAttribute('href', '#/runs');
  });

  it("never shows the previous repository's lists while the next one loads", async () => {
    mount(`#/repos/${encodeURIComponent('github.com/acme/gamma')}`);
    expect(await screen.findByRole('link', { name: '0007 Gamma ticket' })).toBeInTheDocument();
    const answer = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation((input, init) =>
      typeof input === 'string' && input.includes(encodeURIComponent('github.com/acme/alpha'))
        ? new Promise<Response>(() => undefined)
        : (answer?.(input, init) ?? Promise.reject(new Error('no mock'))),
    );
    window.location.hash = `#/repos/${encodeURIComponent('github.com/acme/alpha')}`;
    expect(await screen.findByLabelText('Loading repository')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '0007 Gamma ticket' })).toBeNull();
  });

  it('says an unknown repository is not known', async () => {
    mount(`#/repos/${encodeURIComponent('github.com/nobody/nothing')}`);
    expect(
      await screen.findByText(/No repository github.com\/nobody\/nothing is known/),
    ).toBeInTheDocument();
  });
});
