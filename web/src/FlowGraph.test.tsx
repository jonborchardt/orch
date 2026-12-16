// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { ThemeProvider } from '@mui/material';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type {
  Actor,
  FlowEdge,
  FlowNode,
  FlowPass,
  NodeId,
  TicketFlow,
} from '../../src/server/types.ts';
import { FlowGraphView, labelAt, LOOPS, placeOf, route, TicketFlowGraph } from './FlowGraph.tsx';
import { localTime } from './format.ts';
import { flowGrid, theme } from './theme.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Give every element a laid-out size, as the ticket page's column would (jsdom has none). */
function sized(width: number, height: number) {
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height);
}
/** A CSS `translate(x[, y])` (jsdom drops a zero y) and `scale(z)`. */
function transform(t: string) {
  const [x = NaN, y = 0] = (/translate\(([^)]*)\)/.exec(t)?.[1] ?? '').split(',').map(parseFloat);
  return { x, y, zoom: parseFloat(/scale\(([^)]*)\)/.exec(t)?.[1] ?? '1') };
}
/** The viewport's pan and zoom, from React Flow's transform. */
function viewport(container: HTMLElement) {
  return transform(
    container.querySelector<HTMLElement>('.react-flow__viewport')?.style.transform ?? '',
  );
}
/** Where React Flow placed a card: its node's translate. */
function placed(el: Element) {
  const { x, y } = transform(el.closest<HTMLElement>('.react-flow__node')?.style.transform ?? '');
  return [x, y];
}

const REVIEWERS: NodeId[] = [
  'review-security',
  'review-correctness',
  'review-code-quality',
  'review-ui-design',
  'review-ux',
  'review-accessibility',
];

const pass = (round: number, result: string, open = false): FlowPass => ({
  round,
  result,
  startedAt: '2026-01-01T00:00:00.000Z',
  endedAt: open ? null : '2026-01-01T00:01:00.000Z',
});
const node = (
  id: NodeId,
  title: string,
  actor: Actor,
  passes: FlowPass[] = [],
  state: FlowNode['state'] = passes.length > 0 ? 'reached' : 'not-reached',
): FlowNode => ({
  id,
  title,
  actor,
  does: `${title} does`,
  produces: `${title}.out`,
  stage: 'build',
  state,
  passes,
});
const edge = (
  from: NodeId,
  to: NodeId,
  label: string,
  count = 0,
  extra: Partial<FlowEdge> = {},
): FlowEdge => {
  const back = extra.back ?? false;
  return {
    id: `${from}>${to}`,
    from,
    to,
    label,
    back,
    source: { kind: 'sequence', stage: 'build' },
    count,
    // Each take left round N of the source step, at minute N.
    passes: Array.from({ length: count }, (_, i) => ({
      round: i + 1,
      at: `2026-01-01T00:0${String(i + 1)}:00.000Z`,
      eventId: 100 + i,
      event: 'Review completed',
      why: back ? 'REWORK' : null,
    })),
    last: false,
    ...extra,
  };
};

/** A ci job in its second build pass, after a review rework. */
function flowAt(build: FlowPass[], counts: { rework: number; last: string }): TicketFlow {
  const nodes = [
    node('spec', 'Spec writer', 'claude', [pass(1, 'spec.md')]),
    node('build', 'Builder', 'claude', build, 'current'),
    node('verify', 'Local verification', 'orch', [pass(1, 'passed')]),
    node('ci', 'GitHub CI', 'github', [pass(1, 'green')]),
    node('select', 'Select reviewers', 'orch', [pass(1, '3 of 6')]),
    node('review-security', 'Security', 'claude', [pass(1, 'PASS')]),
    node('review-ux', 'UX', 'claude'),
    node('gate', 'Review gate', 'orch', [pass(1, 'REWORK')]),
    node('human', 'Resolve escalation', 'you'),
  ];
  const edges = [
    edge('build', 'verify', 'commit', 1),
    edge('verify', 'build', 'fix', 0, { back: true }),
    edge('select', 'review-security', '', 1),
    edge('select', 'review-ux', ''),
    edge('review-security', 'gate', 'review-security.md', 1),
    edge('review-ux', 'gate', 'review-ux.md'),
    edge('gate', 'build', 'REWORK-BUILD', counts.rework, { back: true }),
    edge('gate', 'human', 'escalate', 0, { back: true }),
  ].map((e) => ({ ...e, last: e.id === counts.last }));
  return {
    jobId: 'job-1',
    at: null,
    authority: 'ci',
    steps: [
      { id: 1, at: '2026-01-01T00:00:00.000Z', label: 'Created' },
      { id: 2, at: '2026-01-01T00:01:00.000Z', label: 'Build started' },
      { id: 3, at: '2026-01-01T00:02:00.000Z', label: 'Review completed' },
    ],
    graph: { authority: 'ci', mode: 'full', nodes, edges, current: 'build' },
  };
}

const later = () =>
  flowAt([pass(1, 'committed'), pass(2, 'committed'), pass(3, 'in progress', true)], {
    rework: 2,
    last: 'gate>build',
  });

const show = (flow: TicketFlow, onAt = vi.fn()) =>
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <FlowGraphView flow={flow} onAt={onAt} />
    </ThemeProvider>,
  );
const card = (title: string) => screen.getByRole('button', { name: `${title}: show its passes` });
/** The card a step's button stretches over. */
const box = (title: string) => {
  const found = card(title).closest<HTMLElement>('[data-node]');
  if (!found) throw new Error(`no card ${title}`);
  return found;
};

it('places every step of the ci shape in the ticket’s five rows, from constants', () => {
  const rows: Record<number, NodeId[]> = {
    0: ['spec', 'challenge', 'build', 'verify'],
    1: ['simplify', 'apply', 'pr', 'ci'],
    2: ['select', 'merge'],
    3: REVIEWERS,
    4: ['human', 'gate', 'approve'],
  };
  for (const [row, ids] of Object.entries(rows)) {
    for (const id of ids) expect([id, placeOf(id).y]).toEqual([id, flowGrid.rows[Number(row)]]);
  }
  // Row 1 left to right; row 2 right to left, with verification straight above the simplifier.
  const x = (id: NodeId) => placeOf(id).x;
  expect([x('spec'), x('challenge'), x('build'), x('verify')]).toEqual([...flowGrid.cols]);
  expect([x('simplify'), x('apply'), x('pr'), x('ci')]).toEqual([...flowGrid.cols].reverse());
  expect(x('select')).toBe(x('ci'));
  expect(x('merge')).toBe(x('verify'));
  expect([x('human'), x('gate'), x('approve')]).toEqual(flowGrid.cols.slice(0, 3));
  // The reviewers sit inside their frame, in order.
  const xs = REVIEWERS.map(x);
  expect(xs).toEqual([...xs].sort((a, b) => a - b));
  for (const id of REVIEWERS) {
    const p = placeOf(id);
    expect(p.x).toBeGreaterThan(flowGrid.frame.left);
    expect(p.x + p.w).toBeLessThan(flowGrid.frame.left + flowGrid.frame.width);
  }
});

it('puts every React Flow node of the ci shape at its constant place', () => {
  const ids: NodeId[] = [
    'spec',
    'challenge',
    'build',
    'verify',
    'simplify',
    'apply',
    'pr',
    'ci',
    'select',
    'merge',
    ...REVIEWERS,
    'human',
    'gate',
    'approve',
  ];
  const flow = later();
  const { container } = show({
    ...flow,
    graph: { ...flow.graph, nodes: ids.map((id) => node(id, id, 'orch')), edges: [] },
  });
  const cards = [...container.querySelectorAll('[data-node]')];
  expect(cards.map((c) => c.getAttribute('data-node')).sort()).toEqual([...ids].sort());
  for (const c of cards) {
    const id = c.getAttribute('data-node') as NodeId;
    expect([id, ...placed(c)]).toEqual([id, placeOf(id).x, placeOf(id).y]);
  }
});

it('routes every line orthogonally from one card’s side to the other’s', () => {
  const ids: [NodeId, NodeId][] = [
    ['spec', 'challenge'],
    ['challenge', 'spec'],
    ['challenge', 'build'],
    ['build', 'verify'],
    ['verify', 'build'],
    ['verify', 'simplify'],
    ['verify', 'pr'],
    ['simplify', 'apply'],
    ['apply', 'pr'],
    ['apply', 'select'],
    ['pr', 'ci'],
    ['ci', 'build'],
    ['ci', 'select'],
    ['ci', 'merge'],
    ['gate', 'approve'],
    ['gate', 'build'],
    ['gate', 'human'],
    ['approve', 'pr'],
    ...REVIEWERS.flatMap((r): [NodeId, NodeId][] => [
      ['select', r],
      [r, 'gate'],
    ]),
  ];
  const band = flowGrid.strip * flowGrid.strips;
  const onEdge = (id: NodeId, [px, py]: readonly [number, number]) => {
    const b = placeOf(id);
    const inX = px >= b.x && px <= b.x + b.w;
    const inY = py >= b.y && py <= b.y + b.h + band;
    return (
      (inX && (py === b.y || py === b.y + b.h + band)) || (inY && (px === b.x || px === b.x + b.w))
    );
  };
  for (const [from, to] of ids) {
    const pts = route({ id: `${from}>${to}`, from, to });
    pts.slice(1).forEach((p, i) => {
      const q = pts[i] ?? p;
      expect(p[0] === q[0] || p[1] === q[1]).toBe(true);
    });
    expect([from, to, onEdge(from, pts[0] ?? [0, 0]), onEdge(to, pts.at(-1) ?? [0, 0])]).toEqual([
      from,
      to,
      true,
      true,
    ]);
  }
});

it('draws a card of each actor with its actor line, title, purpose, output, and pass', () => {
  show(later());
  const spec = box('Spec writer');
  expect(spec).toHaveTextContent('Claude');
  expect(spec).toHaveTextContent('Spec writer does');
  expect(spec).toHaveTextContent('Spec writer.out');
  expect(spec).toHaveTextContent('r1 · spec.md');
  expect(box('Local verification')).toHaveTextContent('orchLocal verification');
  expect(box('GitHub CI')).toHaveTextContent('GitHub');
  expect(box('GitHub CI')).toHaveTextContent('r1 · green');
  expect(box('Review gate')).toHaveTextContent('r1 · REWORK');
  const you = box('Resolve escalation');
  expect(you).toHaveTextContent('You');
  expect(you).toHaveTextContent('not reached');
});

it('greys unreached steps and their lines, rings the current one, and colours taken lines', () => {
  const { container } = show(later());
  expect(box('Resolve escalation')).toHaveAttribute('data-reached', 'false');
  expect(box('Resolve escalation')).toHaveAttribute('data-state', 'not-reached');
  expect(box('UX')).toHaveAttribute('data-reached', 'false');
  expect(box('Security')).toHaveAttribute('data-reached', 'true');
  expect(card('Builder')).toHaveAttribute('aria-current', 'step');
  expect(card('Security')).not.toHaveAttribute('aria-current');
  const line = (id: string) => container.querySelector(`[data-edge="${id}"]`);
  expect(line('select>review-ux')).toHaveAttribute('data-state', 'untaken');
  expect(line('review-ux>gate')).toHaveAttribute('data-state', 'untaken');
  expect(line('verify>build')).toHaveAttribute('data-state', 'untaken');
  expect(line('verify>build')).toHaveAttribute('data-back', 'true');
  expect(line('build>verify')).toHaveAttribute('data-state', 'taken');
  expect(line('gate>build')).toHaveAttribute('data-state', 'last');
  expect(line('gate>build')).toHaveTextContent('REWORK-BUILD ×2');
  expect(line('build>verify')).toHaveTextContent(/^commit$/);
});

it('stacks older passes as strips and brings one forward in the same slot', () => {
  show(later());
  const builder = box('Builder');
  expect(builder).toHaveTextContent('r3 · in progress');
  const strips = screen.getAllByRole('button', {
    name: /^Builder r\d · .*: bring this pass forward/,
  });
  // Newest first under the card.
  expect(strips.map((s) => s.textContent)).toEqual(['r2 · committed+1 older', 'r1 · committed']);
  const before = placed(builder);
  expect(before).toEqual([placeOf('build').x, placeOf('build').y]);
  const [, older] = strips;
  if (!older) throw new Error('no older strip');
  fireEvent.click(older);
  expect(box('Builder')).toHaveTextContent('r1 · committed');
  expect(placed(box('Builder'))).toEqual(before);
  expect(
    screen
      .getAllByRole('button', { name: /^Builder r\d · .*: bring this pass forward/ })
      .map((s) => s.textContent),
  ).toEqual(['r3 · in progress+1 older', 'r2 · committed']);
});

it('counts the older passes scrolled out of the band on its first strip', () => {
  show(later());
  const builder = box('Builder');
  const band = builder.nextElementSibling as HTMLElement;
  expect(band).toHaveStyle({ maxHeight: `${String(flowGrid.strip * flowGrid.strips)}px` });
  const strips = within(band).getAllByRole('button');
  expect(strips.map((s) => s.getAttribute('aria-label'))).toEqual([
    'Builder r2 · committed: bring this pass forward, 1 older pass below',
    'Builder r1 · committed: bring this pass forward',
  ]);
  expect(strips[0]).toHaveTextContent('+1 older');
  expect(strips[1]).not.toHaveTextContent('older');
});

it('shows no older count when a card has a single strip', () => {
  show(
    flowAt([pass(1, 'committed'), pass(2, 'in progress', true)], { rework: 1, last: 'gate>build' }),
  );
  const [strip, ...rest] = screen.getAllByRole('button', { name: /^Builder r\d · / });
  expect(rest).toEqual([]);
  expect(strip).toHaveAccessibleName('Builder r1 · committed: bring this pass forward');
  expect(strip).not.toHaveTextContent('older');
});

it('keeps every step and line where it is from one event to another', () => {
  const layout = (flow: TicketFlow) => {
    const { container, unmount } = show(flow);
    const cards = [...container.querySelectorAll('[data-node]')].map((c) => [
      c.getAttribute('data-node'),
      ...placed(c),
    ]);
    const lines = [...container.querySelectorAll('[data-edge]')].map((g) => [
      g.getAttribute('data-edge'),
      g.querySelector('path')?.getAttribute('d'),
    ]);
    unmount();
    return { cards, lines: lines.sort() };
  };
  const early = flowAt([pass(1, 'in progress', true)], { rework: 0, last: 'build>verify' });
  expect(layout(early)).toEqual(layout(later()));
});

it('steps through events with Play, previous, the slider, next, and Now', () => {
  const onAt = vi.fn();
  const flow = { ...later(), at: 2 };
  show(flow, onAt);
  const live = document.querySelectorAll('[aria-live]');
  expect(live).toHaveLength(1);
  const status = live[0];
  expect(status).toHaveTextContent(/^Step 2 of 3 · .+ · Build started$/);
  const slider = screen.getByRole('slider', { name: 'Event' });
  expect(slider).toHaveAttribute('aria-valuetext', '2 of 3');
  fireEvent.click(screen.getByRole('button', { name: 'Previous event' }));
  expect(onAt).toHaveBeenLastCalledWith(1);
  fireEvent.click(screen.getByRole('button', { name: 'Next event' }));
  expect(onAt).toHaveBeenLastCalledWith(3);
  fireEvent.change(slider, { target: { value: 0 } });
  expect(onAt).toHaveBeenLastCalledWith(1);
  fireEvent.click(screen.getByRole('button', { name: 'Now' }));
  expect(onAt).toHaveBeenLastCalledWith(null);
  vi.useFakeTimers();
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(flowGrid.playMs);
    });
    expect(onAt).toHaveBeenLastCalledWith(3);
  } finally {
    vi.useRealTimers();
  }
});

it('shows a picked card’s passes under the map and moves focus to them', () => {
  show(later());
  const scroller = screen.getByRole('region', { name: 'Factory map' });
  expect(scroller).toContainElement(card('Builder'));
  // Focus shows the keyboard's ring.
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => {
    card('Builder').focus();
  });
  expect(card('Builder')).toHaveClass('Mui-focusVisible');
  fireEvent.click(card('Builder'));
  const heading = screen.getByRole('heading', { name: 'Builder', level: 3 });
  expect(heading).toHaveFocus();
  const details = heading.closest('section');
  if (!details) throw new Error('no details');
  expect(details).toHaveTextContent('Round 1: committed');
  expect(details).toHaveTextContent('Round 3: in progress');
  expect(details).toHaveTextContent('→ now');
  expect(within(details).getByRole('link', { name: 'Build' })).toHaveAttribute(
    'href',
    '#/jobs/job-1/build',
  );
});

const line = (name: string | RegExp) => screen.getByRole('button', { name });

it('makes every line a named control in a visible drawing, with no separate list', () => {
  const { container } = show(later());
  expect(screen.queryByRole('list', { name: 'Lines of the factory map' })).toBeNull();
  // React Flow's element around each drawn line is its button.
  const controls = [...container.querySelectorAll('[data-edge]')].map((g) =>
    g.closest('.react-flow__edge'),
  );
  expect(controls).toHaveLength(later().graph.edges.length);
  for (const g of controls) {
    expect(g).toHaveAttribute('role', 'button');
    expect(g).toHaveAttribute('tabindex', '0');
    expect(g).not.toHaveAttribute('aria-describedby');
    // No hidden ancestor: the drawing is visible to assistive technology up to the control.
    expect(g?.closest('[aria-hidden="true"]')).toBeNull();
  }
  expect(line('From Review gate to Builder: REWORK-BUILD ×2, taken 2 times, taken last')).toBe(
    container.querySelector('[data-edge="gate>build"]')?.closest('.react-flow__edge'),
  );
  expect(line('From Builder to Local verification: commit, taken once')).toBeInTheDocument();
  // Everything drawn inside a control is decoration.
  for (const part of container.querySelectorAll('[data-edge] > *')) {
    expect(part).toHaveAttribute('aria-hidden', 'true');
  }
});

it('shows a clicked line’s passes under the map, with links to where its verdict lives', () => {
  show(later());
  fireEvent.click(line(/^From Review gate to Builder: REWORK-BUILD/));
  const heading = screen.getByRole('heading', { name: 'Review gate → Builder', level: 3 });
  expect(heading).toHaveFocus();
  const details = heading.closest('section');
  if (!details) throw new Error('no details');
  expect(details).toHaveTextContent('Handover: REWORK-BUILD');
  const rows = within(details).getAllByTestId('edge-pass');
  expect(rows).toHaveLength(2);
  rows.forEach((row, i) => {
    const at = localTime(`2026-01-01T00:0${String(i + 1)}:00.000Z`);
    expect(row).toHaveTextContent(
      `Round ${String(i + 1)} · ${at} · Review completed · sent back: REWORK`,
    );
  });
  // Each pass links to its own round's verdict, round 1's included.
  const href = (name: string) => within(details).getByRole('link', { name }).getAttribute('href');
  expect([href('Reviews, round 1'), href('Reviews, round 2')]).toEqual([
    '#/jobs/job-1/reviews/1',
    '#/jobs/job-1/reviews/2',
  ]);
  // Each row holds only its own round's Reviews link: only Reviews opens at a round.
  rows.forEach((row, i) => {
    const links = within(row).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('aria-label') ?? l.textContent)).toEqual([
      `Reviews, round ${String(i + 1)}`,
    ]);
  });
  // No other link claims a round.
  const named = within(details)
    .getAllByRole('link')
    .map((l) => l.getAttribute('aria-label') ?? l.textContent);
  expect(named.filter((n) => n.includes('round'))).toEqual([
    'Reviews, round 1',
    'Reviews, round 2',
  ]);
  // The loop's whole tabs are linked once, below the rows, by their plain names.
  for (const [name, to] of [
    ['Reviews', '#/jobs/job-1/reviews'],
    ['Findings', '#/jobs/job-1/findings'],
    ['Events', '#/jobs/job-1/events'],
  ] as const) {
    const links = within(details).getAllByRole('link', { name });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', to);
    expect(links[0]?.closest('[data-testid="edge-pass"]')).toBeNull();
  }
});

it('opens a line with Enter or Space, and Close details returns focus to it', () => {
  show(later());
  const fix = line(/^From Local verification to Builder: fix/);
  act(() => {
    fix.focus();
  });
  fireEvent.keyDown(fix, { key: 'Enter' });
  expect(screen.getByRole('heading', { name: 'Local verification → Builder' })).toHaveFocus();
  expect(screen.getByText('Not taken yet.')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Verification' })).toHaveAttribute(
    'href',
    '#/jobs/job-1/verification',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
  expect(screen.queryByRole('heading', { level: 3 })).toBeNull();
  expect(fix).toHaveFocus();
  const commit = line(/^From Builder to Local verification/);
  fireEvent.keyDown(commit, { key: ' ' });
  expect(screen.getByRole('heading', { name: 'Builder → Local verification' })).toBeVisible();
  // A forward line has no verdict to link to.
  expect(screen.queryByRole('link', { name: 'Verification' })).toBeNull();
});

it('gives each loop its own colour and dash in every state; state is width and opacity', () => {
  const LOOP_IDS = ['challenge>spec', 'verify>build', 'ci>build', 'gate>build', 'gate>human'];
  const flowOf = (count: number, last: boolean): TicketFlow => {
    const base = later();
    const edges = LOOP_IDS.map((id) => {
      const [from, to] = id.split('>') as [NodeId, NodeId];
      return edge(from, to, id, count, { back: true, last });
    });
    edges.push(edge('build', 'verify', 'commit', count, { last }));
    // React Flow draws a line only between cards it has.
    const nodes = [...base.graph.nodes, node('challenge', 'Spec challenger', 'claude')];
    return { ...base, graph: { ...base.graph, nodes, edges } };
  };
  interface Look {
    id: string;
    width: string;
    opacity: string;
  }
  const read = (flow: TicketFlow): Record<string, Look | undefined> => {
    const { container, unmount } = show(flow);
    const out = Object.fromEntries(
      [...container.querySelectorAll('[data-edge]')].map((g): [string, Look] => {
        const path = g.querySelector<SVGPathElement>('[data-line]');
        if (!path) throw new Error('no line');
        const st = path.style;
        return [
          g.getAttribute('data-edge') ?? '',
          { id: `${st.stroke}|${st.strokeDasharray}`, width: st.strokeWidth, opacity: st.opacity },
        ];
      }),
    );
    unmount();
    return out;
  };
  const untaken = read(flowOf(0, false));
  const taken = read(flowOf(1, false));
  const last = read(flowOf(1, true));
  const ids = LOOP_IDS.map((id) => untaken[id]?.id);
  // Five loops, five pairs, none a forward line's in any state.
  expect(new Set(ids).size).toBe(5);
  for (const forward of [untaken, taken, last]) {
    expect(ids).not.toContain(forward['build>verify']?.id);
  }
  for (const id of LOOP_IDS) {
    expect([id, taken[id]?.id, last[id]?.id]).toEqual([id, untaken[id]?.id, untaken[id]?.id]);
    expect(untaken[id]?.width).not.toBe(taken[id]?.width);
    expect(untaken[id]?.opacity).not.toBe(taken[id]?.opacity);
    expect([untaken[id]?.opacity, taken[id]?.opacity]).toEqual([
      String(flowGrid.untakenOpacity),
      '1',
    ]);
    // An untaken loop is wider than an untaken forward line, so its dash reads.
    expect(untaken[id]?.width).toBe(String(flowGrid.stroke.untakenLoop));
    expect(flowGrid.stroke.untakenLoop).toBeGreaterThan(flowGrid.stroke.untaken);
    // The last taken loop is wider, never another colour.
    expect(last[id]?.width).toBe(String(flowGrid.stroke.last));
  }
});

it('names each loop in a legend with a sample of its line', () => {
  const { container } = show(later());
  const legend = screen.getByRole('list', { name: 'Send-back loops' });
  expect(
    within(legend)
      .getAllByRole('listitem')
      .map((li) => li.textContent),
  ).toEqual([
    'fix: Local verification → Builder',
    'REWORK-BUILD: Review gate → Builder',
    'escalate: Review gate → Resolve escalation',
  ]);
  for (const loop of ['fix', 'rework', 'escalate']) {
    const style = (sel: string) => {
      const el = container.querySelector<SVGElement>(sel);
      if (!el) throw new Error(`nothing at ${sel}`);
      return [el.style.stroke, el.style.strokeDasharray];
    };
    expect(style(`[data-legend="${loop}"] line`)).toEqual(
      style(`[data-loop="${loop}"] [data-line]`),
    );
  }
});

it('highlights a selected line and its two cards, dims the rest, and restores on close', () => {
  const { container } = show(later());
  const dimmedOf = (sel: string) =>
    [...container.querySelectorAll(sel)]
      .filter((x) => x.getAttribute('data-dimmed') === 'true')
      .map((x) => x.getAttribute(sel.slice(1, -1)));
  expect(dimmedOf('[data-edge]')).toEqual([]);
  expect(dimmedOf('[data-node]')).toEqual([]);
  fireEvent.click(line(/^From Review gate to Builder/));
  const edges = later().graph.edges.map((e) => e.id);
  expect(dimmedOf('[data-edge]').sort()).toEqual(edges.filter((id) => id !== 'gate>build').sort());
  const nodes = later().graph.nodes.map((n) => n.id);
  expect(dimmedOf('[data-node]').sort()).toEqual(
    nodes.filter((id) => id !== 'gate' && id !== 'build').sort(),
  );
  // Hovering another line highlights it instead; leaving it returns to the selection.
  const fix = container.querySelector('[data-edge="verify>build"]');
  if (!fix) throw new Error('no fix line');
  fireEvent.mouseEnter(fix);
  expect(fix).toHaveAttribute('data-dimmed', 'false');
  expect(box('Review gate')).toHaveAttribute('data-dimmed', 'true');
  fireEvent.mouseLeave(fix);
  expect(fix).toHaveAttribute('data-dimmed', 'true');
  // Close returns focus to the line, which keeps it highlighted until focus leaves it.
  fireEvent.click(screen.getByRole('button', { name: 'Close details' }));
  const rework = line(/^From Review gate to Builder/);
  expect(rework).toHaveFocus();
  expect(dimmedOf('[data-edge]')).toHaveLength(edges.length - 1);
  act(() => {
    rework.blur();
  });
  expect(dimmedOf('[data-edge]')).toEqual([]);
  expect(dimmedOf('[data-node]')).toEqual([]);
});

it('routes the five loops apart, each label on its own line (ci and local full shapes)', () => {
  type Seg = [readonly [number, number], readonly [number, number]];
  const segs = (pts: (readonly [number, number])[]): Seg[] =>
    pts.slice(1).map((p, i): Seg => [pts[i] ?? p, p]);
  const overlap = ([a, b]: Seg, [c, d]: Seg) => {
    if (a[1] === b[1] && c[1] === d[1] && a[1] === c[1]) {
      const [x1, x2] = [Math.min(a[0], b[0]), Math.max(a[0], b[0])];
      return Math.min(x2, Math.max(c[0], d[0])) > Math.max(x1, Math.min(c[0], d[0]));
    }
    if (a[0] === b[0] && c[0] === d[0] && a[0] === c[0]) {
      const [y1, y2] = [Math.min(a[1], b[1]), Math.max(a[1], b[1])];
      return Math.min(y2, Math.max(c[1], d[1])) > Math.max(y1, Math.min(c[1], d[1]));
    }
    return false;
  };
  // Every loop is in both full shapes; local and ci differ only in forward lines.
  const loops = Object.keys(LOOPS).map((id) => {
    const [from, to] = id.split('>') as [NodeId, NodeId];
    return { id, from, to };
  });
  for (const [i, a] of loops.entries()) {
    for (const b of loops.slice(i + 1)) {
      const shared = segs(route(a)).some((s) => segs(route(b)).some((t) => overlap(s, t)));
      expect([a.id, b.id, shared]).toEqual([a.id, b.id, false]);
    }
  }
  const gap = flowGrid.label.gap;
  for (const e of loops) {
    const pts = route(e);
    const at = labelAt(e, pts);
    const near = segs(pts).some(([p, q]) => {
      const dx = Math.max(Math.min(p[0], q[0]) - at.x, 0, at.x - Math.max(p[0], q[0]));
      const dy = Math.max(Math.min(p[1], q[1]) - at.y, 0, at.y - Math.max(p[1], q[1]));
      return Math.hypot(dx, dy) <= gap;
    });
    expect([e.id, near]).toEqual([e.id, true]);
  }
});

it('keeps focus in the card when a strip brings its pass forward', () => {
  show(later());
  const [, older] = screen.getAllByRole('button', {
    name: /^Builder r\d · .*: bring this pass forward/,
  });
  if (!older) throw new Error('no older strip');
  act(() => {
    older.focus();
  });
  fireEvent.click(older);
  expect(card('Builder')).toHaveFocus();
  expect(box('Builder')).toContainElement(document.activeElement as HTMLElement);
});

it('keeps focus on a card when it gains a pass, and brings the newest forward', () => {
  const view = (flow: TicketFlow) => (
    <ThemeProvider theme={theme} defaultMode="light">
      <FlowGraphView flow={flow} onAt={vi.fn()} />
    </ThemeProvider>
  );
  const { rerender } = render(view(later()));
  const [, older] = screen.getAllByRole('button', {
    name: /^Builder r\d · .*: bring this pass forward/,
  });
  if (!older) throw new Error('no older strip');
  fireEvent.click(older);
  expect(box('Builder')).toHaveTextContent('r1 · committed');
  const title = card('Builder');
  expect(title).toHaveFocus();
  rerender(
    view(
      flowAt(
        [
          pass(1, 'committed'),
          pass(2, 'committed'),
          pass(3, 'committed'),
          pass(4, 'in progress', true),
        ],
        { rework: 3, last: 'gate>build' },
      ),
    ),
  );
  expect(card('Builder')).toBe(title);
  expect(title).toHaveFocus();
  expect(box('Builder')).toHaveTextContent('r4 · in progress');
});

it('keeps focus on Next when it reaches the last event, and Previous at the first', () => {
  const onAt = vi.fn();
  const view = (at: number) => (
    <ThemeProvider theme={theme} defaultMode="light">
      <FlowGraphView flow={{ ...later(), at }} onAt={onAt} />
    </ThemeProvider>
  );
  const { rerender } = render(view(2));
  const next = screen.getByRole('button', { name: 'Next event' });
  act(() => {
    next.focus();
  });
  fireEvent.click(next);
  expect(onAt).toHaveBeenLastCalledWith(3);
  rerender(view(3));
  expect(next).toHaveFocus();
  expect(next).toHaveAttribute('aria-disabled', 'true');
  onAt.mockClear();
  fireEvent.click(next);
  expect(onAt).not.toHaveBeenCalled();
  const previous = screen.getByRole('button', { name: 'Previous event' });
  rerender(view(1));
  act(() => {
    previous.focus();
  });
  expect(previous).toHaveFocus();
  expect(previous).toHaveAttribute('aria-disabled', 'true');
});

it('silences the live region while Play runs', () => {
  show({ ...later(), at: 1 });
  const live = document.querySelector('[aria-live]');
  expect(live).toHaveAttribute('aria-live', 'polite');
  fireEvent.click(screen.getByRole('button', { name: 'Play' }));
  expect(live).toHaveAttribute('aria-live', 'off');
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  expect(live).toHaveAttribute('aria-live', 'polite');
});

it('says so when no job has run for the ticket', async () => {
  const empty: TicketFlow = {
    jobId: null,
    at: null,
    authority: 'local',
    steps: [],
    graph: { authority: 'local', mode: 'full', nodes: [], edges: [], current: null },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(empty), { status: 200 }))),
  );
  render(
    <ThemeProvider theme={theme} defaultMode="light">
      <TicketFlowGraph ticketId={1} refreshMs={60_000} />
    </ThemeProvider>,
  );
  expect(await screen.findByText('No job has run for this ticket yet.')).toBeInTheDocument();
});

/** Let React Flow's viewport settle (its pan and zoom run through a timer). */
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });

it('fits the map to the width of its container once, when it opens', async () => {
  // The ticket page's column, at the grid's own aspect ratio.
  const width = 1070;
  sized(width, (width * flowGrid.height) / flowGrid.width);
  const { container } = show(later());
  await waitFor(() => {
    expect(viewport(container).zoom).toBeLessThan(1);
  });
  const fitted = width / flowGrid.width;
  expect(viewport(container).zoom).toBeLessThanOrEqual(fitted + 1e-6);
  expect(viewport(container).zoom).toBeGreaterThanOrEqual(fitted / 1.1);
  // The viewport keeps the grid's aspect ratio, so its width decides the fit.
  expect(screen.getByTestId('flow-graph').style.aspectRatio).toBe('1288 / 1168');
  expect(screen.getByRole('region', { name: 'Factory map' })).not.toHaveStyle({
    overflowX: 'auto',
  });
});

it('zooms with named buttons and keeps the viewport when new data arrives', async () => {
  sized(1070, 970);
  const view = (flow: TicketFlow) => (
    <ThemeProvider theme={theme} defaultMode="light">
      <FlowGraphView flow={flow} onAt={vi.fn()} />
    </ThemeProvider>
  );
  const { container, rerender } = render(view(later()));
  await waitFor(() => {
    expect(viewport(container).zoom).toBeLessThan(1);
  });
  const fitted = viewport(container);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  await settle();
  const zoomed = viewport(container);
  expect(zoomed.zoom).toBeGreaterThan(fitted.zoom);
  // A poll's new object, then a later event: the user's zoom and pan stay.
  rerender(view(later()));
  await settle();
  expect(viewport(container)).toEqual(zoomed);
  rerender(view({ ...later(), at: 2 }));
  await settle();
  expect(viewport(container)).toEqual(zoomed);
  fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
  await settle();
  expect(viewport(container).zoom).toBeLessThan(zoomed.zoom);
  fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }));
  await settle();
  expect(viewport(container).zoom).toBeCloseTo(fitted.zoom, 5);
});

it('pans a focused card into view without changing the zoom', async () => {
  sized(400, 300);
  const { container } = show(later());
  await waitFor(() => {
    expect(viewport(container).zoom).toBeLessThan(1);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  await settle();
  const before = viewport(container);
  // The gate sits low on the grid, out of a small viewport.
  const gate = placeOf('gate');
  expect(gate.y * before.zoom + before.y).toBeGreaterThan(300);
  act(() => {
    card('Review gate').focus();
  });
  await settle();
  const after = viewport(container);
  expect(after.zoom).toBe(before.zoom);
  const top = gate.y * after.zoom + after.y;
  const left = gate.x * after.zoom + after.x;
  expect(top).toBeGreaterThanOrEqual(0);
  expect(top + (gate.h + flowGrid.strip * flowGrid.strips) * after.zoom).toBeLessThanOrEqual(
    300 + 1e-3,
  );
  expect(left).toBeGreaterThanOrEqual(0);
  expect(left + gate.w * after.zoom).toBeLessThanOrEqual(400 + 1e-3);
});

it('pans a focused line into view without changing the zoom', async () => {
  sized(400, 300);
  const { container } = show(later());
  await waitFor(() => {
    expect(viewport(container).zoom).toBeLessThan(1);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  await settle();
  const before = viewport(container);
  // The send-back from the gate starts low on the grid, out of a small viewport.
  const rework = later().graph.edges.find((e) => e.id === 'gate>build');
  if (!rework) throw new Error('no line');
  const ys = route(rework).map((p) => p[1]);
  expect(Math.max(...ys) * before.zoom + before.y).toBeGreaterThan(300);
  act(() => {
    line(/^From Review gate to Builder/).focus();
  });
  await settle();
  const after = viewport(container);
  expect(after.zoom).toBe(before.zoom);
  // Its route now starts inside the view (a route taller than the view shows from its top).
  const pts = route(rework);
  const top = Math.min(...pts.map((p) => p[1])) * after.zoom + after.y;
  const left = Math.min(...pts.map((p) => p[0])) * after.zoom + after.x;
  expect(top).toBeGreaterThanOrEqual(0);
  expect(left).toBeGreaterThanOrEqual(0);
  expect(top).toBeLessThan(300);
  expect(left).toBeLessThan(400);
  expect(after).not.toEqual(before);
});

it('never zooms a pass strip below 24 CSS px, and anchors a narrow fit top-left', async () => {
  // Narrower than the grid at the floor (about 670px with the 2% fit padding): the width fit
  // would go below it.
  const width = 400;
  sized(width, (width * flowGrid.height) / flowGrid.width);
  const { container } = show(later());
  await waitFor(() => {
    expect(viewport(container).zoom).toBeLessThan(1);
  });
  await settle();
  expect(viewport(container).zoom * flowGrid.strip).toBeGreaterThanOrEqual(24);
  expect(viewport(container)).toMatchObject({ x: 0, y: 0 });
  // At the floor Zoom out looks disabled, stays focusable, and does nothing.
  const out = screen.getByRole('button', { name: 'Zoom out' });
  expect(out).toHaveAttribute('aria-disabled', 'true');
  expect(out).not.toHaveAttribute('disabled');
  const floor = viewport(container).zoom;
  for (let i = 0; i < 4; i++) {
    fireEvent.click(out);
    await settle();
    expect(viewport(container).zoom * flowGrid.strip).toBeGreaterThanOrEqual(24);
    expect(viewport(container).zoom).toBe(floor);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
  await settle();
  expect(out).not.toHaveAttribute('aria-disabled');
  fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }));
  await settle();
  expect(viewport(container).zoom * flowGrid.strip).toBeGreaterThanOrEqual(24);
  expect(viewport(container)).toMatchObject({ x: 0, y: 0 });
});
