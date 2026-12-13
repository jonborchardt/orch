// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import type { FlowPass, FlowStation, TicketFlow } from '../../src/server/types.ts';
import { FlowGraphView, mainEdges } from './FlowGraph.tsx';
import { stubResizeObserver } from './testLayout.ts';
import { theme } from './theme.ts';

beforeAll(stubResizeObserver);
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
  // Keyboard focus raises a buried card above the whole stack, so its label and ring show.
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => {
    older.focus();
  });
  expect(older).toHaveClass('Mui-focusVisible');
  expect(older).toHaveStyle({ zIndex: '2' });
  act(() => {
    older.blur();
  });
  expect(older).toHaveStyle({ zIndex: '0' });
  fireEvent.click(older);
  expect(older).toHaveAttribute('aria-pressed', 'true');
  expect(older).toHaveStyle({ zIndex: '1' });
  expect(card('Build r2')).toHaveStyle({ zIndex: '0' });
  // The live pass keeps the current marker under the older card brought to the front.
  expect(card('Build r2')).toHaveAttribute('aria-current', 'step');
  expect(card('Build r2')).toHaveStyle({ borderWidth: '2px' });
  expect(older).not.toHaveAttribute('aria-current');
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

it('draws the empty map for a ticket with no job', () => {
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <FlowGraphView
        flow={{
          jobId: null,
          at: null,
          steps: [],
          graph: {
            stations: [station('build', [], 'not-reached'), station('merge', [], 'not-reached')],
            loops: [],
            current: null,
            status: null,
            next: [],
          },
        }}
        onAt={vi.fn()}
      />
    </ThemeProvider>,
  );
  expect(screen.getByText('Build')).toBeInTheDocument();
  expect(screen.getByText('Merge')).toBeInTheDocument();
  expect(screen.getAllByText('not reached')).toHaveLength(2);
  expect(screen.queryByRole('slider')).toBeNull();
});

it('fades the main path into stations the job has not reached', () => {
  const edges = mainEdges(flow.graph.stations, { reached: 'solid', faded: 'faint' });
  expect(edges.map((e) => [e.target, e.style])).toEqual([
    ['review', { stroke: 'solid' }],
    ['merge', { stroke: 'faint', strokeDasharray: '4 4' }],
  ]);
});
