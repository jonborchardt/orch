// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import { cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import type { RunningView } from '../../src/server/types.ts';
import { Running, TARGET } from './Running.tsx';
import src from './Running.tsx?raw';
import { theme } from './theme.ts';

configure({ asyncUtilTimeout: 10_000 });
afterEach(cleanup);

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const IDLE: RunningView = {
  controllers: [],
  sessions: [],
  idle: {
    since: ago(134),
    source: 'controller',
    last: { scope: 'orch', at: ago(134), reason: 'queue empty', completed: 6, attempted: 6 },
  },
};

const TWO: RunningView = {
  controllers: [
    {
      key: 'k',
      scope: 'orch',
      repo: null,
      mode: 'queue',
      startedAt: ago(185),
      inFlight: [
        {
          ticket: '0495',
          pick: 'ready',
          job: null,
          repo: null,
          stage: null,
          status: null,
          waiting: 'agent',
          childPid: 1,
          childAlive: true,
        },
      ],
    },
  ],
  sessions: [{ session: 's1', checkout: 'E:/github2/orch', claimedAt: ago(42), activeAt: ago(1) }],
  idle: { since: null, source: 'none', last: null },
};

const mount = (view: RunningView) =>
  render(
    <ThemeProvider theme={theme}>
      <Running view={view} />
    </ThemeProvider>,
  );

describe('Running dots (ticket 0519)', () => {
  it('idle: one ring named Idle with the time since (AC6)', () => {
    mount(IDLE);
    expect(screen.getByRole('group', { name: 'Idle' })).toHaveTextContent('Idle');
    screen.getByRole('img', { name: 'Idle: Nothing running for 2 h 14 min' });
  });

  it('no session seen: says so instead of a duration', () => {
    mount({ ...TWO, controllers: [], sessions: [] });
    screen.getByRole('img', { name: 'Idle: Nothing running · no session seen' });
  });

  it('two running: two dots, "2 running", an aggregate name, and one name each (AC6)', () => {
    mount(TWO);
    const group = screen.getByRole('group', {
      name: '2 running: orch controller for orch, Claude Code session in E:/github2/orch',
    });
    expect(group).toHaveTextContent('2 running');
    expect(group.querySelectorAll('[data-dot]')).toHaveLength(2);
    screen.getByRole('link', { name: 'orch controller for orch' });
    screen.getByRole('img', { name: 'Claude Code session in E:/github2/orch' });
  });

  it('focus shows the tooltip; a controller dot opens Runs, a session dot does nothing (AC7)', async () => {
    window.location.hash = '#/';
    mount(TWO);
    const controller = screen.getByRole('link', { name: 'orch controller for orch' });
    controller.focus();
    const tip = await screen.findByRole('tooltip');
    expect(tip).toHaveTextContent('orch start · orch');
    expect(tip).toHaveTextContent('Running 3 h 05 min');
    expect(tip).toHaveTextContent('0495 (Claude running)');
    expect(controller).toHaveAttribute('href', '#/runs');
    fireEvent.click(controller);
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs');
    });

    window.location.hash = '#/';
    const session = screen.getByRole('img', { name: 'Claude Code session in E:/github2/orch' });
    session.focus();
    expect(await screen.findByText('Claude Code session · E:/github2/orch')).toBeInTheDocument();
    expect(await screen.findByText('Active 42 min, last activity 1 min ago')).toBeInTheDocument();
    fireEvent.click(session);
    expect(window.location.hash).toBe('#/');
  });

  it('each dot is a target of at least 24 × 24 px (WCAG 2.2 2.5.8)', () => {
    expect(TARGET).toBeGreaterThanOrEqual(24);
    mount(TWO);
    const dots = [...document.querySelectorAll<HTMLElement>('[data-dot]')];
    expect(dots).toHaveLength(2);
    for (const dot of dots) {
      const style = getComputedStyle(dot);
      expect(parseFloat(style.width)).toBeGreaterThanOrEqual(24);
      expect(parseFloat(style.height)).toBeGreaterThanOrEqual(24);
    }
  });

  it('uses palette colours only, and nothing moves (AC8)', () => {
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/keyframes|animation/);
    expect(src).toContain("'success.main'");
    expect(src).toContain("'error.main'");
  });
});
