/**
 * The ticket page's factory map (tickets 0494, 0502): a fixed state diagram of the steps a job
 * goes through, hand placed on a grid (`flowGrid` in theme.ts), with the server's flow graph of
 * the ticket's newest job recolouring it. Everything shown is what `/api/tickets/<id>/flow`
 * computed; this module only places it. Cards are buttons, and so is every line: React Flow's edge
 * element named for the line, its drawing hidden from assistive technology. A send-back loop keeps
 * its own colour and dash in every state; state is width and opacity (decision
 * 2026-12-14-factory-map-lines-are-controls), except into a step not reached yet, where a card and
 * every line into it take the opaque unreached colours and a loop keeps only its dash (ticket
 * 0495). React Flow (ticket 0504) only adds the viewport:
 * zoom, pan, and one fit when the map opens; every position is a constant here.
 */
import '@xyflow/react/dist/base.css';

import { Box, Button, ButtonBase, Link, Slider, Stack, Typography, useTheme } from '@mui/material';
import {
  type Edge,
  type EdgeProps,
  Handle,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
  ReactFlowProvider,
  Position,
  ReactFlow,
  useReactFlow,
  useViewportStore,
} from '@xyflow/react';
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {
  Actor,
  FlowEdge,
  FlowNode,
  FlowRepository,
  NodeId,
  TicketFlow,
} from '../../src/server/types.ts';
import { fetchJobFlow, fetchTicketFlow, failureText } from './api.ts';
import { localTime } from './format.ts';
import { usePolled } from './polled.tsx';
import { jobHref, type TabName } from './tabs.ts';
import { flowActorText, flowGrid as G, type FlowLoop, weight } from './theme.ts';

/** A card's box on the grid. */
interface Place {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Pt = readonly [number, number];

/** Column and row of every step but the reviewers, who share row 4. */
const CELLS: Partial<Record<NodeId, readonly [number, number]>> = {
  spec: [0, 0],
  challenge: [1, 0],
  build: [2, 0],
  verify: [3, 0],
  simplify: [3, 1],
  apply: [2, 1],
  pr: [1, 1],
  ci: [0, 1],
  select: [0, 2],
  merge: [3, 2],
  human: [0, 4],
  gate: [1, 4],
  approve: [2, 4],
};
const REVIEW_ROW = 3;

/** Where a step's card sits: a constant per step, never computed from the job. */
export function placeOf(id: NodeId): Place {
  if (id.startsWith('review-')) {
    const i = REVIEWER_ORDER.indexOf(id);
    return {
      x: G.cols[0] + Math.max(0, i) * G.reviewer.pitch,
      y: G.rows[REVIEW_ROW],
      w: G.reviewer.width,
      h: G.card.height,
    };
  }
  const [c, r] = CELLS[id] ?? [0, 0];
  return { x: G.cols[c] ?? 0, y: G.rows[r] ?? 0, w: G.card.width, h: G.card.height };
}
/** The reviewers left to right, in the order of `ROLES`. */
const REVIEWER_ORDER: readonly NodeId[] = [
  'review-security',
  'review-correctness',
  'review-code-quality',
  'review-ui-design',
  'review-ux',
  'review-accessibility',
];

const band = G.strip * G.strips;
const left = (b: Place, f: number): Pt => [b.x, b.y + b.h * f];
const right = (b: Place, f: number): Pt => [b.x + b.w, b.y + b.h * f];
const top = (b: Place, f: number): Pt => [b.x + b.w * f, b.y];
// A line entering or leaving below a card does so under its pass strips.
const bottom = (b: Place, f: number): Pt => [b.x + b.w * f, b.y + b.h + band];
/** An orthogonal path from `s` to `t` through horizontal run `y`. */
const via = (s: Pt, y: number, t: Pt): Pt[] => [s, [s[0], y], [t[0], y], t];

/** The orthogonal points of an edge, from its source card's side to its target's. */
export function route(e: Pick<FlowEdge, 'id' | 'from' | 'to'>): Pt[] {
  const a = placeOf(e.from);
  const b = placeOf(e.to);
  const L = G.lane;
  switch (e.id) {
    case 'spec>challenge':
    case 'challenge>build':
    case 'build>verify':
      return [right(a, L.forward), left(b, L.forward)];
    case 'challenge>spec':
    case 'verify>build':
      return [left(a, L.back), right(b, L.back)];
    case 'verify>simplify':
    case 'ci>select':
      return [bottom(a, L.middle), top(b, L.middle)];
    case 'simplify>apply':
    case 'apply>pr':
    case 'pr>ci':
    case 'gate>human':
      return [left(a, L.middle), right(b, L.middle)];
    case 'gate>approve':
      return [right(a, L.middle), left(b, L.middle)];
    case 'verify>pr': {
      const s = bottom(a, L.middle);
      const t = right(b, L.middle);
      return [s, [s[0], t[1]], t];
    }
    case 'apply>select':
      return via(bottom(a, L.middle), G.gap2[1], top(b, L.back));
    case 'ci>merge':
      return via(bottom(a, L.side), G.gap2[2], top(b, L.middle));
    case 'ci>build':
      return via(top(a, L.early), G.gap1[0], bottom(b, L.early));
    case 'gate>build': {
      // REWORK-BUILD goes round the left.
      const s = bottom(a, L.early);
      const t = bottom(b, L.late);
      return [s, [s[0], G.bottom], [G.left, G.bottom], [G.left, G.gap1[1]], [t[0], G.gap1[1]], t];
    }
    case 'approve>pr': {
      // The approved change goes round the right to the final PR.
      const s = bottom(a, L.middle);
      const t = bottom(b, L.middle);
      return [s, [s[0], G.bottom], [G.right, G.bottom], [G.right, G.gap2[0]], [t[0], G.gap2[0]], t];
    }
    default:
      // Select reviewers fans out to each reviewer; each reviewer joins the gate.
      return via(
        bottom(a, L.middle),
        e.from === 'select' ? G.bus.fan : G.bus.gate,
        top(b, L.middle),
      );
  }
}

/** Where an edge's label sits: on its longest horizontal run, or beside a reviewer's own drop. */
export function labelAt(
  e: Pick<FlowEdge, 'id' | 'from' | 'to'>,
  pts: Pt[],
): { x: number; y: number; anchor: 'start' | 'middle' | 'end'; vertical: boolean } {
  let best = 0;
  let longest = -1;
  pts.slice(1).forEach((p, i) => {
    const q = pts[i] ?? p;
    const horizontal = q[1] === p[1];
    const length = Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) + (horizontal ? G.width : 0);
    if (length > longest) {
      longest = length;
      best = i;
    }
  });
  if (e.to === 'gate' && e.from.startsWith('review-')) best = 0;
  const [p, q] = [pts[best] ?? [0, 0], pts[best + 1] ?? [0, 0]];
  const vertical = p[0] === q[0];
  // CI's line down to select reviewers is labelled on its left, clear of the line to merge.
  const leftSide = e.id === 'ci>select';
  if (!vertical) return { x: (p[0] + q[0]) / 2, y: p[1] - G.label.gap, anchor: 'middle', vertical };
  return {
    x: p[0] + (leftSide ? -G.label.gap : G.label.gap),
    y: (p[1] + q[1]) / 2,
    anchor: leftSide ? 'end' : 'start',
    vertical,
  };
}

/** The arrowhead at the end of the last segment. */
function arrow(pts: Pt[]): string {
  const t = pts.at(-1) ?? [0, 0];
  const s = pts.at(-2) ?? t;
  const len = Math.hypot(t[0] - s[0], t[1] - s[1]) || 1;
  const [dx, dy] = [(t[0] - s[0]) / len, (t[1] - s[1]) / len];
  const [bx, by] = [t[0] - dx * G.arrow.length, t[1] - dy * G.arrow.length];
  const [nx, ny] = [-dy * G.arrow.half, dx * G.arrow.half];
  return `${String(t[0])},${String(t[1])} ${String(bx + nx)},${String(by + ny)} ${String(bx - nx)},${String(by - ny)}`;
}

const edgeState = (e: FlowEdge) => (e.count === 0 ? 'untaken' : e.last ? 'last' : 'taken');
const edgeText = (e: FlowEdge) => `${e.label}${e.count > 1 ? ` ×${String(e.count)}` : ''}`;

/**
 * Pan, at the current zoom, just enough to bring a box of the grid into a viewport of the given
 * size; a box larger than the view shows from its top left. A focused card or line calls it.
 */
function panInto(
  flow: Pick<ReactFlowInstance, 'getViewport' | 'setViewport'>,
  box: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
) {
  const v = flow.getViewport();
  const into = (pos: number, size: number, view: number, offset: number) => {
    const start = pos * v.zoom + offset;
    const end = start + size * v.zoom;
    if (start < 0) return offset - start;
    if (end > view) return offset - Math.min(start, end - view);
    return offset;
  };
  const x = into(box.x, box.w, width, v.x);
  const y = into(box.y, box.h, height, v.y);
  if (x !== v.x || y !== v.y) void flow.setViewport({ x, y, zoom: v.zoom });
}

/** The send-back loops, each its own path on the map. */
export const LOOPS: Readonly<Record<string, FlowLoop>> = {
  'challenge>spec': 'changes',
  'verify>build': 'fix',
  'ci>build': 'repair',
  'gate>build': 'rework',
  'gate>human': 'escalate',
};
const VERDICT_TABS: readonly TabName[] = ['Reviews', 'Findings', 'Events'];
/** The job tabs a send-back's verdict lives on, linked once below the line's passes. */
const LOOP_TABS: Record<FlowLoop, readonly TabName[]> = {
  changes: ['Spec', 'Artifacts'],
  fix: ['Verification'],
  repair: ['PR', 'Verification'],
  rework: VERDICT_TABS,
  escalate: VERDICT_TABS,
};
/**
 * A loop's tab links. Without a round: every tab, plainly named. With a round: only the tabs
 * `jobHref` opens at a round (Reviews), each named for that round; none for the other loops.
 */
const loopLinks = (jobId: string, loop: FlowLoop, round?: number) => {
  const tabs = LOOP_TABS[loop].filter((tab) => round === undefined || tab === 'Reviews');
  if (tabs.length === 0) return null;
  return (
    <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {tabs.map((tab) => (
        <Link
          key={tab}
          variant="body2"
          aria-label={round === undefined ? undefined : `${tab}, round ${String(round)}`}
          href={jobHref(jobId, tab, round)}
        >
          {tab}
        </Link>
      ))}
    </Stack>
  );
};

interface LineData extends Record<string, unknown> {
  edge: FlowEdge;
  /** Another line is highlighted: this one fades. */
  dim: boolean;
  /** It points to a step not reached yet: drawn in the unreached colours, its dash kept. */
  faded: boolean;
}

/**
 * One line of the map: its `route`, arrow, and label, drawn in grid coordinates. React Flow's
 * edge element around it is the line's button (see `edges` in `FlowGraphView`); everything drawn
 * here is decoration.
 */
function Line({ data }: EdgeProps<Edge<LineData, 'route'>>) {
  const theme = useTheme();
  const P = (theme.vars ?? theme).palette;
  const e = data?.edge;
  if (!e) return null;
  const { dim, faded } = data;
  const pts = route(e);
  const at = labelAt(e, pts);
  const state = edgeState(e);
  // A loop keeps its colour and dash in every state; state is width and opacity. A forward line
  // keeps its look: gray dashed untaken, dark taken, blue taken last. A line into a step not
  // reached yet is the unreached colour, opaque, and keeps its dash so a loop still reads as one.
  const loop = LOOPS[e.id];
  const look = faded
    ? {
        colour: P.flow.unreachedLine,
        dash: loop ? G.loopDash[loop] : G.dash,
        width: loop ? G.stroke.untakenLoop : G.stroke.untaken,
        opacity: 1,
      }
    : loop
      ? {
          colour: P.flow[loop],
          dash: G.loopDash[loop],
          width:
            state === 'untaken'
              ? G.stroke.untakenLoop
              : state === 'last'
                ? G.stroke.last
                : G.stroke.taken,
          opacity: state === 'untaken' ? G.untakenOpacity : 1,
        }
      : {
          colour: P.flow[state],
          dash: state === 'untaken' ? G.dash : 'none',
          width: state === 'untaken' ? G.stroke.untaken : G.stroke.taken,
          opacity: 1,
        };
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${String(p[0])} ${String(p[1])}`).join(' ');
  return (
    <g
      data-edge={e.id}
      data-state={state}
      data-faded={String(faded)}
      data-back={String(e.back)}
      data-loop={loop}
      data-dimmed={String(dim)}
      style={{ opacity: dim ? G.dim : 1 }}
    >
      <g aria-hidden="true">
        <path
          data-ring=""
          d={d}
          style={{ fill: 'none', stroke: P.primary.main, strokeWidth: G.stroke.focus }}
        />
        {/* The wide, invisible stroke the pointer hits. */}
        <path d={d} style={{ fill: 'none', stroke: 'transparent', strokeWidth: G.stroke.hit }} />
        <path
          data-line=""
          d={d}
          style={{
            fill: 'none',
            stroke: look.colour,
            strokeWidth: look.width,
            strokeDasharray: look.dash,
            opacity: look.opacity,
          }}
        />
        <polygon points={arrow(pts)} style={{ fill: look.colour, opacity: look.opacity }} />
      </g>
      {e.label !== '' && (
        <text
          aria-hidden="true"
          x={at.x}
          y={at.y}
          textAnchor={at.anchor}
          dominantBaseline={at.vertical ? 'middle' : 'auto'}
          style={{
            fontFamily: theme.typography.fontFamily,
            fontSize: theme.typography.caption.fontSize,
            fill: faded
              ? P.flow.unreachedText
              : state === 'untaken' || dim
                ? P.text.secondary
                : P.text.primary,
            fontWeight: state === 'untaken' ? weight.regular : weight.semibold,
            stroke: P.background.paper,
            strokeWidth: G.label.halo,
            paintOrder: 'stroke',
          }}
        >
          {edgeText(e)}
        </text>
      )}
    </g>
  );
}

/** The whole grid under the cards: it gives the fit its bounds and draws the reviewers' frame. */
function Backdrop({ data }: NodeProps<Node<{ reviewers: boolean }, 'grid'>>) {
  const theme = useTheme();
  const P = (theme.vars ?? theme).palette;
  if (!data.reviewers) return null;
  return (
    <svg width={G.width} height={G.height} style={{ display: 'block' }}>
      <rect
        x={G.frame.left}
        y={G.frame.top}
        width={G.frame.width}
        height={G.frame.height}
        rx={G.frame.radius}
        style={{ fill: P.flow.frame, stroke: P.flow.frameBorder }}
      />
      <text
        x={G.frame.labelX}
        y={G.frame.labelY}
        style={{
          fontFamily: theme.typography.fontFamily,
          fontSize: theme.typography.caption.fontSize,
          fill: P.flow.claude,
          fontWeight: weight.bold,
        }}
      >
        REVIEWERS · in parallel
      </text>
    </svg>
  );
}

interface CardData extends Record<string, unknown> {
  node: FlowNode;
  colour: string;
  /** Another line is highlighted: the card reads in gray, still readable. */
  dimmed: boolean;
  /** What the current card waits on (`TicketFlow.waiting`); null on every other card. */
  waiting: string | null;
  /** What orch ran on the repository at this step (`repoMark`); null when nothing. */
  mark: { count: number; name: string } | null;
  onPick: (id: NodeId) => void;
}

const nodeTypes = { card: Card, grid: Backdrop };
const edgeTypes = { route: Line };
/**
 * A card's one source and one target point; lines ignore them and follow `route`. Declared here so
 * React Flow knows them without measuring; the hidden `Handle`s in `Card` must also exist, or it
 * draws no edge.
 */
const HANDLES = [
  { type: 'source', position: Position.Bottom, x: 0, y: 0 },
  { type: 'target', position: Position.Top, x: 0, y: 0 },
] as const;
/** Fit padding, a fraction of the grid: the width decides the fit. */
const FIT = { padding: 0.02 } as const;
const hidden = { visibility: 'hidden' } as const;
/**
 * The lowest zoom: a pass strip at the 24 CSS px target size (WCAG 2.2 2.5.8). Strips touch, so the
 * spacing exception does not apply, and nothing else brings a pass forward.
 */
const MIN_ZOOM = 24 / G.strip;
/**
 * The one fit, when the map opens and on Fit to view: the region's width, unless that is below the
 * floor; then the floor with the grid's top-left corner at the region's, so spec shows and the rest
 * pans.
 */
async function fit(flow: ReactFlowInstance) {
  await flow.fitView(FIT);
  if (flow.getZoom() <= MIN_ZOOM) await flow.setViewport({ x: 0, y: 0, zoom: MIN_ZOOM });
}

/** Zoom in, zoom out, and fit to view, in the row under the map. */
function Zoom() {
  const flow = useReactFlow();
  const { zoomIn, zoomOut } = flow;
  const floor = useViewportStore((s) => s.transform[2]) <= MIN_ZOOM;
  return (
    <>
      <Button variant="outlined" onClick={() => void zoomIn()}>
        Zoom in
      </Button>
      <Button
        variant="outlined"
        {...atEnd(floor)}
        onClick={() => {
          if (!floor) void zoomOut();
        }}
      >
        Zoom out
      </Button>
      <Button variant="outlined" onClick={() => void fit(flow)}>
        Fit to view
      </Button>
    </>
  );
}

/** The job tabs with more about a step's passes. */
const TABS: Partial<Record<NodeId, readonly TabName[]>> = {
  spec: ['Spec', 'Session'],
  challenge: ['Spec', 'Artifacts'],
  build: ['Build', 'Session'],
  verify: ['Verification'],
  simplify: ['Build', 'Artifacts'],
  apply: ['Build', 'Artifacts'],
  pr: ['PR', 'Git'],
  ci: ['PR', 'Verification'],
  approve: ['Decision', 'Session'],
  merge: ['PR', 'Git'],
  human: ['Events'],
};
const TABS_OF = (id: NodeId): readonly TabName[] => {
  if (id.startsWith('review-') || id === 'select' || id === 'gate') return ['Reviews', 'Findings'];
  return TABS[id] ?? ['Overview'];
};

/**
 * A step control at its end: it looks disabled but stays focusable, so the press that reaches
 * the end does not drop keyboard focus. Its handler does nothing there.
 */
const atEnd = (end: boolean) => (end ? { 'aria-disabled': true, className: 'Mui-disabled' } : {});

const ACTOR_NAME: Record<Actor, string> = {
  claude: 'Claude',
  orch: 'orch',
  github: 'GitHub',
  you: 'You',
};

function Card({ data }: NodeProps<Node<CardData, 'card'>>) {
  const { node: n, colour, dimmed, waiting, mark, onPick } = data;
  const at = placeOf(n.id);
  const titleButton = useRef<HTMLButtonElement>(null);
  const waitingId = useId();
  const theme = useTheme();
  const P = (theme.vars ?? theme).palette;
  // The pass brought forward, with the pass count it was pinned at; a newer pass releases it.
  const [pinned, setPinned] = useState<{ pass: number; of: number } | null>(null);
  const front = pinned?.of === n.passes.length ? pinned.pass : n.passes.length - 1;
  const reached = n.passes.length > 0;
  // A step not reached yet sits further back: opaque unreached colours, never an opacity, so the
  // focus outline drawn by its title stays at full strength.
  const faded = n.state === 'not-reached';
  const lit = reached && !dimmed;
  const quiet = faded ? P.flow.unreachedText : 'text.secondary';
  const pass = n.passes[front];
  // Older passes under the card, newest first; the one brought forward is on the card.
  const strips = n.passes.map((p, i) => ({ p, i })).filter(({ i }) => i !== front);
  strips.reverse();
  // The band shows one strip; the first one counts the older passes scrolled out below it.
  const older = strips.length - 1;
  const hiddenBelow =
    older > 0 ? `, ${String(older)} older ${older === 1 ? 'pass' : 'passes'} below` : '';
  const flow = useReactFlow();
  const width = useViewportStore((s) => s.width);
  const height = useViewportStore((s) => s.height);
  /** Bring the card and its strips into view. */
  const reveal = () => {
    panInto(flow, { ...at, h: at.h + band }, width, height);
  };
  return (
    <>
      <Handle type="target" position={Position.Top} isConnectable={false} style={hidden} />
      <Handle type="source" position={Position.Bottom} isConnectable={false} style={hidden} />
      <Box
        data-node={n.id}
        data-state={n.state}
        data-reached={String(reached)}
        data-dimmed={String(dimmed)}
        data-faded={String(faded)}
        sx={{
          position: 'relative',
          pointerEvents: 'auto',
          width: at.w,
          height: at.h,
          px: 1,
          py: 0.5,
          borderRadius: 1,
          border: 1,
          borderStyle: reached ? 'solid' : 'dashed',
          borderColor: faded ? P.flow.unreachedLine : reached ? 'divider' : 'text.secondary',
          borderTopWidth: G.bar,
          borderTopStyle: 'solid',
          borderTopColor: faded ? P.flow.unreachedLine : lit ? colour : 'text.secondary',
          bgcolor: 'background.paper',
          color: lit ? 'text.primary' : quiet,
          boxShadow:
            n.state === 'current' && !dimmed ? `0 0 0 ${String(G.ring)}px ${colour}` : 'none',
        }}
      >
        <Typography
          variant="caption"
          component="span"
          sx={{ display: 'block', ...flowActorText, color: lit ? colour : quiet }}
        >
          {ACTOR_NAME[n.actor]}
        </Typography>
        {mark && (
          <Typography
            variant="caption"
            component="span"
            role="img"
            aria-label={mark.name}
            data-mark=""
            sx={{
              position: 'absolute',
              top: G.bar,
              right: theme.spacing(1),
              fontWeight: weight.bold,
              color: lit ? colour : quiet,
            }}
          >
            {`repo ${String(mark.count)}`}
          </Typography>
        )}
        {/* The title is the button; it stretches over the whole card (its ::after). */}
        <ButtonBase
          ref={titleButton}
          aria-label={`${n.title}: show its passes`}
          aria-current={n.state === 'current' ? 'step' : undefined}
          aria-describedby={waiting === null ? undefined : waitingId}
          onClick={() => {
            onPick(n.id);
          }}
          onFocus={reveal}
          sx={{
            display: 'block',
            position: 'static',
            width: '100%',
            textAlign: 'left',
            color: 'inherit',
            '&::after': { content: '""', position: 'absolute', inset: 0 },
            '&.Mui-focusVisible::after': {
              outline: G.ring,
              outlineStyle: 'solid',
              outlineColor: 'primary.main',
              outlineOffset: G.ring * 2,
            },
          }}
        >
          <Typography
            variant="body2"
            component="span"
            noWrap
            sx={{ display: 'block', fontWeight: weight.bold }}
          >
            {n.title}
          </Typography>
        </ButtonBase>
        {/* The current card says what it waits on in place of its purpose and output, wrapping over
            their two lines (both stay in the details, the full text in the description too). */}
        {waiting === null ? (
          <>
            <Typography variant="caption" component="span" noWrap sx={{ display: 'block' }}>
              {n.does}
            </Typography>
            <Typography
              variant="caption"
              component="span"
              noWrap
              sx={{ display: 'block', color: lit ? 'primary.main' : quiet }}
            >
              {n.produces}
            </Typography>
          </>
        ) : (
          <Typography
            variant="caption"
            component="span"
            id={waitingId}
            title={waiting}
            data-testid="waiting"
            sx={{
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 2,
              overflow: 'hidden',
              overflowWrap: 'anywhere',
              fontWeight: weight.bold,
            }}
          >
            {waiting}
          </Typography>
        )}
        <Typography
          variant="caption"
          component="span"
          noWrap
          sx={{ display: 'block', fontWeight: weight.bold }}
          data-testid="pass-status"
        >
          {pass ? `r${String(pass.round)} · ${pass.result}` : 'not reached'}
        </Typography>
      </Box>
      {strips.length > 0 && (
        <Box
          sx={{
            position: 'absolute',
            pointerEvents: 'auto',
            left: 0,
            top: at.h,
            width: at.w,
            maxHeight: band,
            overflowY: 'auto',
          }}
        >
          {strips.map(({ p, i }, k) => (
            <ButtonBase
              key={p.round}
              aria-label={`${n.title} r${String(p.round)} · ${p.result}: bring this pass forward${k === 0 ? hiddenBelow : ''}`}
              onClick={() => {
                setPinned({ pass: i, of: n.passes.length });
                // The strip pressed leaves the stack; focus stays in the card.
                titleButton.current?.focus();
              }}
              onFocus={reveal}
              sx={{
                display: 'block',
                width: '100%',
                height: G.strip,
                px: 1,
                textAlign: 'left',
                border: 1,
                borderTop: 0,
                borderColor: 'divider',
                bgcolor: 'background.paper',
                color: 'text.primary',
                '&.Mui-focusVisible': {
                  outline: G.ring,
                  outlineStyle: 'solid',
                  outlineColor: 'primary.main',
                  outlineOffset: -G.ring,
                },
              }}
            >
              <Typography
                variant="caption"
                component="span"
                sx={{ display: 'flex', gap: 1, lineHeight: `${String(G.strip)}px` }}
              >
                <Typography variant="inherit" component="span" noWrap>
                  r{p.round} · {p.result}
                </Typography>
                {k === 0 && older > 0 && (
                  <Typography variant="inherit" component="span" sx={{ flexShrink: 0 }}>
                    +{older} older
                  </Typography>
                )}
              </Typography>
            </ButtonBase>
          ))}
        </Box>
      )}
    </>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${String(n)} ${n === 1 ? one : many}`;
const sha7 = (sha: string | null) => (sha === null ? '?' : sha.slice(0, 7));

/** The card mark for what orch ran on the repository at a step, or null when it ran nothing. */
function repoMark(r: FlowRepository, id: NodeId): { count: number; name: string } | null {
  const n =
    id === 'verify'
      ? r.verify.runs.length
      : id === 'ci'
        ? r.ci.reads.length
        : id === 'pr'
          ? r.pr.pushes.length + (r.pr.prUrl === null ? 0 : 1)
          : id === 'merge' && r.merge !== null
            ? 1
            : 0;
  if (n === 0) return null;
  const name =
    id === 'verify'
      ? `orch ran ${plural(n, 'verification run')} on the repository`
      : id === 'ci'
        ? `orch read GitHub's checks ${plural(n, 'time')}`
        : id === 'pr'
          ? `orch pushed the branch ${plural(r.pr.pushes.length, 'time')}${r.pr.prUrl === null ? '' : ' and opened the PR'}`
          : 'orch merged the PR';
  return { count: n, name };
}

/** A card's details: what orch ran on the repository there, apart from the agents' passes. */
function RepoActivity({
  id,
  jobId,
  repository: r,
}: {
  id: NodeId;
  jobId: string;
  repository: FlowRepository;
}) {
  const headingId = useId();
  const prLink = (url: string | null) =>
    url !== null && (
      <Typography variant="body2">
        <Link href={url}>Pull request</Link>
      </Typography>
    );
  let body: ReactNode = null;
  if (id === 'verify' && r.verify.runs.length > 0) {
    body = (
      <Box component="ul" sx={{ m: 0, pl: 3 }}>
        {r.verify.runs.map((run) => (
          <Typography component="li" variant="body2" key={run.id} data-testid="repo-run">
            <Link href={jobHref(jobId, 'Verification')}>Run {run.id}</Link> · {run.status} at{' '}
            {sha7(run.head)} · {localTime(run.at)}
            {run.worktree === null ? '' : ` · in ${run.worktree}`}
          </Typography>
        ))}
      </Box>
    );
  } else if (id === 'ci' && r.ci.reads.length > 0) {
    body = (
      <>
        {r.ci.reads.map((read) => (
          <Box key={read.eventId} data-testid="repo-ci-read">
            <Typography variant="body2">
              Checks at {sha7(read.head)} · {localTime(read.at)}
            </Typography>
            <Box component="ul" sx={{ m: 0, pl: 3 }}>
              {read.checks.map((c, i) => (
                <Typography component="li" variant="body2" key={`${c.name}-${String(i)}`}>
                  {c.name} · {c.status}
                  {c.conclusion === '' ? '' : ` · ${c.conclusion}`}
                </Typography>
              ))}
            </Box>
          </Box>
        ))}
        {prLink(r.ci.prUrl)}
      </>
    );
  } else if (id === 'pr' && (r.pr.pushes.length > 0 || r.pr.prUrl !== null)) {
    body = (
      <>
        {r.pr.branch !== null && <Typography variant="body2">Branch {r.pr.branch}</Typography>}
        {r.pr.pushes.map((p) => (
          <Typography variant="body2" key={p.eventId}>
            Pushed {sha7(p.head)} · {localTime(p.at)}
          </Typography>
        ))}
        {prLink(r.pr.prUrl)}
      </>
    );
  } else if (id === 'merge' && r.merge !== null) {
    body = (
      <Typography variant="body2">
        Merged {sha7(r.merge.head)}
        {r.merge.mergeCommit === null ? '' : ` as ${sha7(r.merge.mergeCommit)}`} ·{' '}
        {localTime(r.merge.at)}
      </Typography>
    );
  }
  if (body === null) return null;
  return (
    <Box component="section" aria-labelledby={headingId} sx={{ my: 1 }}>
      <Typography variant="subtitle2" component="h4" id={headingId}>
        On the repository
      </Typography>
      {body}
    </Box>
  );
}

/** A card or a line whose details show under the map. */
type Picked = { kind: 'node'; id: NodeId } | { kind: 'edge'; id: string };

/** The map, its controls, and the details of the card or line picked, for one flow model. */
export function FlowGraphView({
  flow,
  onAt,
}: {
  flow: TicketFlow;
  /** Show the map at an event id, or null for now. */
  onAt: (at: number | null) => void;
}) {
  const theme = useTheme();
  const P = (theme.vars ?? theme).palette;
  const [picked, setPicked] = useState<Picked | null>(null);
  // The line hovered or focused: highlighted over the one picked.
  const [hot, setHot] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // The control that opened the details, focused again when they close.
  const opener = useRef<HTMLElement | SVGElement | null>(null);
  // The React Flow instance and the box it fills, for panning a focused line into view.
  const instance = useRef<ReactFlowInstance | null>(null);
  const mapBox = useRef<HTMLDivElement>(null);
  const { graph, steps, jobId } = flow;
  const M = steps.length;
  const position = flow.at === null ? M - 1 : steps.findIndex((s) => s.id === flow.at);
  const step = steps[position];

  const pick = useCallback((p: Picked, from: Element | null = document.activeElement) => {
    opener.current = from instanceof HTMLElement || from instanceof SVGElement ? from : null;
    setPicked(p);
  }, []);
  const onPick = useCallback(
    (id: NodeId) => {
      pick({ kind: 'node', id });
    },
    [pick],
  );
  useEffect(() => {
    if (picked !== null) heading.current?.focus();
  }, [picked]);
  useEffect(() => {
    // While a Play from the end waits for its first event, the map still shows now.
    if (!playing || flow.at === null) return;
    const t = setTimeout(() => {
      const next = steps[position + 1];
      if (next) onAt(next.id);
      else {
        setPlaying(false);
        onAt(null);
      }
    }, G.playMs);
    return () => {
      clearTimeout(t);
    };
  }, [playing, position, steps, flow.at, onAt]);

  const actorColour = (a: Actor) => P.flow[a];
  const title = useCallback(
    (id: NodeId) => graph.nodes.find((n) => n.id === id)?.title ?? id,
    [graph],
  );
  const active = hot ?? (picked?.kind === 'edge' ? picked.id : null);
  const lit = graph.edges.find((e) => e.id === active);
  const loops = graph.edges.flatMap((e) => {
    const loop = LOOPS[e.id];
    return loop ? [{ e, loop }] : [];
  });
  const nodes = useMemo(
    (): Node[] => [
      {
        id: 'grid',
        type: 'grid',
        position: { x: 0, y: 0 },
        width: G.width,
        height: G.height,
        measured: { width: G.width, height: G.height },
        zIndex: -1,
        data: { reviewers: graph.nodes.some((n) => n.id.startsWith('review-')) },
        // undefined removes React Flow's default aria-roledescription.
        domAttributes: { 'aria-hidden': true, 'aria-roledescription': undefined },
      },
      ...graph.nodes.map((n): Node => {
        const at = placeOf(n.id);
        return {
          id: n.id,
          type: 'card',
          position: { x: at.x, y: at.y },
          width: at.w,
          height: at.h,
          // Known sizes, so the fit and the lines need no measuring.
          measured: { width: at.w, height: at.h },
          handles: [...HANDLES],
          data: {
            node: n,
            colour: P.flow[n.actor],
            dimmed: lit !== undefined && n.id !== lit.from && n.id !== lit.to,
            waiting: n.id === graph.current ? flow.waiting : null,
            mark: repoMark(flow.repository, n.id),
            onPick,
          },
          // undefined removes React Flow's default aria-roledescription.
          domAttributes: { 'aria-roledescription': undefined },
        };
      }),
    ],
    [graph, P, onPick, lit, flow.waiting, flow.repository],
  );
  const unreached = useMemo(
    () => new Set(graph.nodes.filter((n) => n.state === 'not-reached').map((n) => n.id)),
    [graph],
  );
  const edges = useMemo((): Edge[] => {
    // Untaken lines under taken ones, the last taken on top.
    const rank = { untaken: 0, taken: 1, last: 2 } as const;
    return [...graph.edges]
      .sort((a, b) => rank[edgeState(a)] - rank[edgeState(b)])
      .map((e) => ({
        id: e.id,
        source: e.from,
        target: e.to,
        type: 'route',
        data: {
          edge: e,
          dim: lit !== undefined && lit.id !== e.id,
          faded: unreached.has(e.to),
        },
        // React Flow's edge element is the line's button. Its name holds the drawn label
        // verbatim, `×N` included (axe label-content-name-mismatch).
        ariaRole: 'button',
        ariaLabel: `From ${title(e.from)} to ${title(e.to)}${e.label === '' ? '' : `: ${edgeText(e)}`}, ${
          e.count === 0
            ? 'not taken'
            : e.count === 1
              ? 'taken once'
              : `taken ${String(e.count)} times`
        }${e.last ? ', taken last' : ''}${unreached.has(e.to) ? ', into a step not reached yet' : ''}`,
        // Last, so these replace React Flow's own: focusable without being selectable, no
        // roledescription, and no description of a selection the map does not offer.
        domAttributes: {
          tabIndex: 0,
          'aria-roledescription': undefined,
          'aria-describedby': undefined,
          onKeyDown: (ev: KeyboardEvent<SVGGElement>) => {
            if (ev.key !== 'Enter' && ev.key !== ' ') return;
            ev.preventDefault();
            pick({ kind: 'edge', id: e.id }, ev.currentTarget);
          },
          onFocus: () => {
            setHot(e.id);
            // Pan the whole route into view, as a focused card does.
            const f = instance.current;
            const box = mapBox.current;
            if (!f || !box) return;
            const pts = route(e);
            const xs = pts.map((p) => p[0]);
            const ys = pts.map((p) => p[1]);
            const [x, y] = [Math.min(...xs), Math.min(...ys)];
            const [w, h] = [Math.max(...xs) - x, Math.max(...ys) - y];
            panInto(f, { x, y, w, h }, box.offsetWidth, box.offsetHeight);
          },
          onBlur: () => {
            setHot(null);
          },
        },
      }));
  }, [graph, lit, title, pick, unreached]);
  const node = picked?.kind === 'node' ? graph.nodes.find((n) => n.id === picked.id) : undefined;
  const edge = picked?.kind === 'edge' ? graph.edges.find((e) => e.id === picked.id) : undefined;
  const edgeLoop = edge && LOOPS[edge.id];
  const close = () => {
    setPicked(null);
    opener.current?.focus();
  };
  const caption = step
    ? `Step ${String(position + 1)} of ${String(M)} · ${localTime(step.at)} · ${step.label}`
    : 'No events yet.';

  return (
    <ReactFlowProvider>
      <Box>
        <Box
          role="region"
          aria-label="Factory map"
          sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}
        >
          {/* The grid's own aspect ratio, so the width alone decides the fit. */}
          <Box
            style={{ aspectRatio: `${String(G.width)} / ${String(G.height)}` }}
            sx={{
              width: '100%',
              // The library's credit link is grey on grey (2.8:1); ours meets 4.5:1 in both schemes.
              '& .react-flow__attribution': { bgcolor: 'background.paper' },
              '& .react-flow__attribution a': { color: 'text.secondary' },
              '& .react-flow__edge': { cursor: 'pointer' },
              '& [data-ring]': { visibility: 'hidden' },
              '& .react-flow__edge:focus-visible [data-ring]': { visibility: 'visible' },
            }}
            data-testid="flow-graph"
            ref={mapBox}
          >
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onEdgeClick={(ev, e) => {
                pick({ kind: 'edge', id: e.id }, ev.currentTarget);
              }}
              onEdgeMouseEnter={(_, e) => {
                setHot(e.id);
              }}
              onEdgeMouseLeave={() => {
                setHot(null);
              }}
              // Once, when the map opens; later data never moves the viewport.
              onInit={(f) => {
                instance.current = f;
                void fit(f);
              }}
              // No zoom a person can reach (fit, Zoom out, pinch) puts a strip below 24 CSS px.
              minZoom={MIN_ZOOM}
              maxZoom={2}
              nodesDraggable={false}
              nodesConnectable={false}
              nodesFocusable={false}
              edgesFocusable={false}
              elementsSelectable={false}
              // A plain wheel scrolls the page; Ctrl+wheel or a pinch zooms, a drag pans.
              zoomOnScroll={false}
              preventScrolling={false}
              zoomOnDoubleClick={false}
              disableKeyboardA11y
              // Not a colour: lets the page's paper show through React Flow's own background.
              style={{ background: 'transparent' }}
            />
          </Box>
        </Box>
        {loops.length > 0 && (
          <Stack
            component="ul"
            aria-label="Send-back loops"
            direction="row"
            spacing={2}
            useFlexGap
            sx={{ flexWrap: 'wrap', listStyle: 'none', p: 0, m: 0, mt: 1 }}
          >
            {loops.map(({ e, loop }) => {
              const y = G.legend.height / 2;
              return (
                <Box
                  component="li"
                  key={e.id}
                  data-legend={loop}
                  sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
                >
                  <svg width={G.legend.width} height={G.legend.height} aria-hidden="true">
                    <line
                      x1={0}
                      y1={y}
                      x2={G.legend.width}
                      y2={y}
                      style={{
                        stroke: P.flow[loop],
                        strokeWidth: G.stroke.taken,
                        strokeDasharray: G.loopDash[loop],
                      }}
                    />
                  </svg>
                  <Typography variant="body2">
                    {e.label}: {title(e.from)} → {title(e.to)}
                  </Typography>
                </Box>
              );
            })}
          </Stack>
        )}
        <Stack
          direction="row"
          spacing={1}
          useFlexGap
          sx={{ alignItems: 'center', mt: 1, flexWrap: 'wrap' }}
        >
          <Button
            variant="contained"
            disabled={M < 2}
            onClick={() => {
              if (playing) {
                setPlaying(false);
                return;
              }
              const first = steps[0];
              if (position >= M - 1 && first) onAt(first.id);
              setPlaying(true);
            }}
          >
            {playing ? 'Pause' : 'Play'}
          </Button>
          <Button
            variant="outlined"
            aria-label="Previous event"
            {...atEnd(position <= 0)}
            onClick={() => {
              const s = steps[position - 1];
              if (s) onAt(s.id);
            }}
          >
            ‹
          </Button>
          <Typography variant="body2" aria-hidden="true">
            Event
          </Typography>
          <Slider
            aria-label="Event"
            min={0}
            max={Math.max(0, M - 1)}
            step={1}
            disabled={M === 0}
            value={Math.max(0, position)}
            getAriaValueText={(v) => `${String(v + 1)} of ${String(M)}`}
            onChange={(_, v) => {
              const s = steps[v];
              if (s) onAt(s.id);
            }}
            sx={{ flex: 1, minWidth: theme.spacing(16) }}
          />
          <Button
            variant="outlined"
            aria-label="Next event"
            {...atEnd(position >= M - 1)}
            onClick={() => {
              const s = steps[position + 1];
              if (s) onAt(s.id);
            }}
          >
            ›
          </Button>
          <Button
            variant="outlined"
            {...atEnd(flow.at === null)}
            onClick={() => {
              setPlaying(false);
              onAt(null);
            }}
          >
            Now
          </Button>
          <Zoom />
        </Stack>
        {/* The map's one live region: always mounted, so every change of step is announced, and
          silent while Play runs so a screen reader does not read the whole run. A polite region,
          not a status role, so the page's own status notices stay the only ones. */}
        <Typography
          variant="body2"
          aria-live={playing ? 'off' : 'polite'}
          aria-atomic="true"
          sx={{ mt: 1 }}
        >
          {caption}
        </Typography>
        {(node ?? edge) && (
          <Box
            component="section"
            aria-labelledby="flow-details-heading"
            sx={{ mt: 1, p: 1, border: 1, borderColor: 'divider', borderRadius: 1 }}
          >
            {node && (
              <>
                <Typography
                  variant="caption"
                  component="p"
                  sx={{ ...flowActorText, color: actorColour(node.actor) }}
                >
                  {ACTOR_NAME[node.actor]}
                </Typography>
                <Typography
                  variant="subtitle2"
                  component="h3"
                  id="flow-details-heading"
                  tabIndex={-1}
                  ref={heading}
                >
                  {node.title}
                </Typography>
                <Typography variant="body2">
                  {node.does} · {node.produces}
                </Typography>
                {node.id === graph.current && flow.waiting !== null && (
                  <Typography variant="body2" sx={{ fontWeight: weight.bold }}>
                    {flow.waiting}
                  </Typography>
                )}
                {node.passes.length === 0 && (
                  <Typography variant="body2" color="text.secondary">
                    Not reached yet.
                  </Typography>
                )}
                {node.passes.map((p) => (
                  <Typography key={p.round} variant="body2">
                    Round {p.round}: {p.result} · {localTime(p.startedAt)} →{' '}
                    {p.endedAt === null ? 'now' : localTime(p.endedAt)}
                  </Typography>
                ))}
                {jobId !== null && (
                  <RepoActivity id={node.id} jobId={jobId} repository={flow.repository} />
                )}
                {jobId !== null && (
                  <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap' }}>
                    {TABS_OF(node.id).map((tab) => (
                      <Link
                        key={tab}
                        variant="body2"
                        href={jobHref(jobId, tab, node.passes.at(-1)?.round)}
                      >
                        {tab}
                      </Link>
                    ))}
                  </Stack>
                )}
              </>
            )}
            {edge && (
              <>
                <Typography
                  variant="subtitle2"
                  component="h3"
                  id="flow-details-heading"
                  tabIndex={-1}
                  ref={heading}
                >
                  {title(edge.from)} → {title(edge.to)}
                </Typography>
                {edge.label !== '' && (
                  <Typography variant="body2">Handover: {edge.label}</Typography>
                )}
                {edge.passes.length === 0 && (
                  <Typography variant="body2" color="text.secondary">
                    Not taken yet.
                  </Typography>
                )}
                {edge.passes.map((p) => (
                  <Box key={p.eventId} data-testid="edge-pass" sx={{ mb: 1 }}>
                    <Typography variant="body2">
                      Round {p.round} · {localTime(p.at)} · {p.event}
                      {p.why === null ? '' : ` · sent back: ${p.why}`}
                    </Typography>
                    {/* Each pass links to its own round's verdict, where a tab opens one. */}
                    {jobId !== null && edgeLoop && loopLinks(jobId, edgeLoop, p.round)}
                  </Box>
                ))}
                {jobId !== null && edgeLoop && loopLinks(jobId, edgeLoop)}
              </>
            )}
            <Button variant="outlined" onClick={close} sx={{ mt: 1 }}>
              Close details
            </Button>
          </Box>
        )}
      </Box>
    </ReactFlowProvider>
  );
}

/** The map's section: its heading, a failed refresh, and the map once it has loaded. */
function MapSection({
  data,
  error,
  onAt,
  empty,
  children,
}: {
  data: TicketFlow | null;
  error: unknown;
  onAt: (at: number | null) => void;
  /** Said when the flow has no job. */
  empty?: string;
  children?: ReactNode;
}) {
  return (
    <Box component="section" sx={{ mt: 2 }}>
      <Typography variant="subtitle1" component="h2">
        Factory map
      </Typography>
      {error !== null && error !== undefined && (
        <Typography variant="body2" color="error" role="alert">
          The map could not refresh: {failureText(error)}
        </Typography>
      )}
      {empty !== undefined && data?.jobId === null && (
        <Typography variant="body2" color="text.secondary">
          {empty}
        </Typography>
      )}
      {children}
      {/* A new job is a new map: its own fit, nothing picked. */}
      {data && <FlowGraphView key={data.jobId} flow={data} onAt={onAt} />}
    </Box>
  );
}

/**
 * The ticket page's map, polled with the page's interval; a moment in the past holds until Now.
 * With several jobs, a switcher draws one of them, the newest first.
 */
export function TicketFlowGraph({ ticketId, refreshMs }: { ticketId: number; refreshMs: number }) {
  const [at, setAt] = useState<number | null>(null);
  // null: the newest job, whichever it is when the poll answers.
  const [job, setJob] = useState<string | null>(null);
  const fetcher = useCallback(() => fetchTicketFlow(ticketId, at, job), [ticketId, at, job]);
  const { data, error } = usePolled(fetcher, refreshMs);
  const jobs = data?.jobs ?? [];
  const i = data?.jobId == null ? -1 : jobs.indexOf(data.jobId);
  const go = (to: string | undefined) => {
    if (to === undefined) return;
    setAt(null);
    setJob(to);
  };
  return (
    <MapSection data={data} error={error} onAt={setAt} empty="No job has run for this ticket yet.">
      {jobs.length > 1 && i >= 0 && (
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', my: 1 }}>
          <Button
            variant="outlined"
            aria-label="Previous job"
            {...atEnd(i === 0)}
            onClick={() => {
              go(jobs[i - 1]);
            }}
          >
            ‹
          </Button>
          <Typography variant="body2" aria-live="polite" data-testid="job-of">
            Job {i + 1} of {jobs.length}
          </Typography>
          <Button
            variant="outlined"
            aria-label="Next job"
            {...atEnd(i === jobs.length - 1)}
            onClick={() => {
              go(jobs[i + 1]);
            }}
          >
            ›
          </Button>
          <Typography variant="body2" color="text.secondary">
            {data?.jobId}
          </Typography>
        </Stack>
      )}
    </MapSection>
  );
}

/** The job page's map: the same view, from `GET /api/jobs/<id>/flow`. */
export function JobFlowGraph({ jobId, refreshMs }: { jobId: string; refreshMs: number }) {
  const [at, setAt] = useState<number | null>(null);
  const fetcher = useCallback(() => fetchJobFlow(jobId, at), [jobId, at]);
  const { data, error } = usePolled(fetcher, refreshMs);
  return <MapSection data={data} error={error} onAt={setAt} />;
}
