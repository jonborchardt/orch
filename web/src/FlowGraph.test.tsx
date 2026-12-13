// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import type { FlowPass, FlowStation, TicketFlow } from '../../src/server/types.ts';
import { FlowGraphView } from './FlowGraph.tsx';
import { theme } from './theme.ts';

beforeAll(() => {
  // React Flow measures its container and nodes; jsdom has no layout.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});
afterEach(cleanup);
afterAll(() => {
  vi.unstubAllGlobals();
});

const pass = (round: number, extra: Partial<FlowPass> = {}): FlowPass => ({
  round,
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: '2026-01-01T00:01:00.000Z',
  result: 'done',
  label: 'done',
  findings: null,
  marks: [],
  ...extra,
});
const station = (id: FlowStation['id'], passes: FlowPass[], state: FlowStation['state']) => ({
  id,
  label: id === 'review' ? 'Review' : id === 'build' ? 'Build' : 'Merge',
  role: 'someone',
  state,
  passes,
  marks: [],
});

// React Flow keeps a node hidden until it has measured it, which jsdom never does, so a card is
// found by its text rather than as an accessible button.
const card = (title: string) => {
  const found = screen.getByText(title).closest('button');
  if (!found) throw new Error(`no card ${title}`);
  return found;
};

const flow: TicketFlow = {
  jobId: 'job-1',
  at: null,
  steps: [
    { id: 1, at: '2026-01-01T00:00:00.000Z', label: 'Created' },
    { id: 2, at: '2026-01-01T00:01:00.000Z', label: 'Build started' },
  ],
  graph: {
    stations: [
      station(
        'build',
        [pass(1), pass(2, { result: 'open', label: 'in progress', endedAt: null })],
        'current',
      ),
      station(
        'review',
        [pass(1, { result: 'changes', label: 'CHANGES correctness', findings: 2 })],
        'done',
      ),
      station('merge', [], 'not-reached'),
    ],
    loops: [{ from: 'review', to: 'build', round: 1, label: 'r1 CHANGES correctness', at: '' }],
    current: 'build',
    status: 'running',
    next: [{ action: 'escalate', to: 'needs-human', label: 'may escalate' }],
  },
};

it('draws station cards, brings an older pass to the front, and scrubs', () => {
  const onAt = vi.fn();
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <FlowGraphView flow={flow} onAt={onAt} />
    </ThemeProvider>,
  );
  const older = card('Build r1');
  expect(card('Build r2')).toBeInTheDocument();
  // Newest on top; a click on the older card brings it to the front.
  expect(older).toHaveStyle({ zIndex: '0' });
  fireEvent.click(older);
  expect(older).toHaveAttribute('aria-pressed', 'true');
  expect(older).toHaveStyle({ zIndex: '1' });
  expect(card('Build r2')).toHaveStyle({ zIndex: '0' });
  const details = screen.getByRole('region', { name: 'Pass details' });
  expect(details).toHaveTextContent('Findings (blocking): n/a');
  expect(within(details).getByRole('link', { name: 'Build' })).toHaveAttribute(
    'href',
    '#/jobs/job-1/build',
  );
  fireEvent.click(card('Review r1'));
  expect(screen.getByRole('region', { name: 'Pass details' })).toHaveTextContent(
    'Findings (blocking): 2',
  );

  const slider = screen.getByRole('slider', { name: "Event in the job's history" });
  fireEvent.change(slider, { target: { value: 0 } });
  expect(onAt).toHaveBeenCalledWith(1);
  expect(screen.getByRole('button', { name: 'Now' })).toBeDisabled();
});
