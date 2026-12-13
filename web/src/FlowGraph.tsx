/**
 * The ticket page's factory map (ticket 0494): the server's flow graph of the ticket's newest job
 * drawn with React Flow, a details panel for the card clicked, and an event scrubber. Everything
 * shown is what `/api/tickets/<id>/flow` computed; this module only lays it out.
 */
import '@xyflow/react/dist/style.css';

import { Box, Button, ButtonBase, Link, Slider, Stack, Typography, useTheme } from '@mui/material';
import { type Edge, Handle, type Node, type NodeProps, Position, ReactFlow } from '@xyflow/react';
import { useCallback, useState } from 'react';

import type { FlowPass, FlowStation, StationId, TicketFlow } from '../../src/server/types.ts';
import { fetchTicketFlow, failureText } from './api.ts';
import { duration, usePolled } from './polled.tsx';
import { jobHref, type TabName } from './tabs.ts';
import { flowLayout as L, readableScale, weight } from './theme.ts';

const readable = readableScale('body2');

/** The job tabs with more about a station's passes. */
const TABS_OF: Record<StationId, readonly TabName[]> = {
  spec: ['Spec', 'Session'],
  challenge: ['Spec', 'Artifacts'],
  build: ['Build', 'Verification', 'Session'],
  simplify: ['Build', 'Artifacts'],
  review: ['Reviews', 'Findings'],
  approve: ['Decision', 'Session'],
  pr: ['PR', 'Git'],
  ci: ['PR', 'Verification'],
  merge: ['PR', 'Git'],
};

interface Picked {
  station: StationId;
  pass: number;
}
// Node data must be an index-signature record for React Flow.
interface StationData extends Record<string, unknown> {
  station: FlowStation;
  current: boolean;
  /** The pass index drawn on top. */
  front: number;
  picked: number | null;
  onPick: (station: StationId, pass: number) => void;
}
interface GhostData extends Record<string, unknown> {
  label: string;
}

const hidden = { opacity: 0 };
function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Left} id="in" isConnectable={false} style={hidden} />
      <Handle
        type="source"
        position={Position.Right}
        id="out"
        isConnectable={false}
        style={hidden}
      />
      <Handle type="source" position={Position.Top} id="up" isConnectable={false} style={hidden} />
      <Handle
        type="target"
        position={Position.Top}
        id="up-in"
        isConnectable={false}
        style={hidden}
      />
      <Handle
        type="source"
        position={Position.Bottom}
        id="down"
        isConnectable={false}
        style={hidden}
      />
      <Handle
        type="target"
        position={Position.Bottom}
        id="down-in"
        isConnectable={false}
        style={hidden}
      />
    </>
  );
}

const card = { width: L.cardWidth, height: L.cardHeight, p: 0.75, borderRadius: 1 } as const;

/** The marks that say more than the pass's own result. */
const markText = (p: FlowPass) =>
  p.marks
    .map((m) => m.label)
    .filter((l) => l !== p.label)
    .join(', ');

function StationNode({ data }: NodeProps<Node<StationData, 'station'>>) {
  const { station: s, current, front, picked, onPick } = data;
  const n = s.passes.length;
  const span = L.stack * Math.max(0, n - 1);
  if (n === 0) {
    return (
      <Box
        sx={{
          ...card,
          border: 1,
          borderStyle: 'dashed',
          borderColor: current ? 'primary.main' : 'text.secondary',
          color: 'text.secondary',
          bgcolor: 'background.paper',
        }}
      >
        <Handles />
        <Typography variant="body2" sx={{ fontWeight: weight.semibold }}>
          {s.label}
        </Typography>
        <Typography variant="body2">{current ? 'next' : 'not reached'}</Typography>
      </Box>
    );
  }
  // Stacking rank: the front pass on top, the others under it newest first.
  const rank = (i: number) => (i === front ? n - 1 : i < front ? i : i - 1);
  // The live pass is the newest, wherever a click has put it in the stack.
  const live = current ? n - 1 : -1;
  return (
    <Box sx={{ position: 'relative', width: L.cardWidth + span, height: L.cardHeight + span }}>
      <Handles />
      {s.passes.map((p, i) => {
        const r = rank(i);
        const now = i === live;
        const marked = p.marks.length > 0;
        return (
          // DOM order stays by pass, so focus stays on a card brought to the front.
          <ButtonBase
            key={p.round}
            className="nodrag nopan"
            aria-pressed={picked === i}
            aria-current={now ? 'step' : undefined}
            onClick={() => {
              onPick(s.id, i);
            }}
            sx={{
              ...card,
              position: 'absolute',
              left: (n - 1 - r) * L.stack,
              top: (n - 1 - r) * L.stack,
              zIndex: r,
              display: 'block',
              textAlign: 'left',
              // React Flow makes a node that is neither draggable nor selectable inert; a card is not.
              pointerEvents: 'all',
              border: now ? 2 : 1,
              borderColor: now ? 'primary.main' : marked ? 'error.main' : 'text.primary',
              bgcolor: 'background.paper',
              boxShadow: now ? 3 : 0,
              color: 'text.primary',
              outlineOffset: 2,
              '&.Mui-focusVisible': {
                // Above the whole stack, so a buried pass shows its label and full focus ring.
                zIndex: n,
                outline: 2,
                outlineColor: 'primary.main',
                outlineStyle: 'solid',
              },
            }}
          >
            <Typography variant="body2" component="span" sx={{ fontWeight: weight.semibold }}>
              {s.label} r{p.round}
            </Typography>
            {/* Spaces between the lines, so the card's name reads as words. */}{' '}
            <Typography
              variant="body2"
              component="span"
              color={marked ? 'error' : undefined}
              sx={{ display: 'block' }}
              noWrap
              title={p.label}
            >
              {p.label}
            </Typography>{' '}
            {markText(p) !== '' && (
              <Typography
                variant="body2"
                component="span"
                color="error"
                noWrap
                title={markText(p)}
                sx={{ display: 'block' }}
              >
                {markText(p)}
              </Typography>
            )}
          </ButtonBase>
        );
      })}
    </Box>
  );
}

function GhostNode({ data }: NodeProps<Node<GhostData, 'ghost'>>) {
  return (
    <Box
      sx={{
        ...card,
        height: 'auto',
        border: 1,
        borderStyle: 'dashed',
        borderColor: 'text.secondary',
        color: 'text.secondary',
        bgcolor: 'background.paper',
      }}
    >
      <Handles />
      <Typography variant="body2">{data.label}</Typography>
    </Box>
  );
}

const nodeTypes = { station: StationNode, ghost: GhostNode };

/** The main path: solid into a station the job reached, dashed and fainter into the rest. */
export function mainEdges(
  stations: readonly FlowStation[],
  stroke: { reached: string; faded: string },
): Edge[] {
  return stations.slice(1).map((s, i) => ({
    id: `main-${s.id}`,
    source: stations[i]?.id ?? '',
    target: s.id,
    sourceHandle: 'out',
    targetHandle: 'in',
    style:
      s.state === 'not-reached'
        ? { stroke: stroke.faded, strokeDasharray: L.dash }
        : { stroke: stroke.reached },
  }));
}

/** The graph, details, and scrubber for one flow model. */
export function FlowGraphView({
  flow,
  onAt,
}: {
  flow: TicketFlow;
  /** Scrub to an event id, or null for now. */
  onAt: (at: number | null) => void;
}) {
  const theme = useTheme();
  const palette = (theme.vars ?? theme).palette;
  const [front, setFront] = useState<Partial<Record<StationId, number>>>({});
  const [picked, setPicked] = useState<Picked | null>(null);
  const { graph, steps, jobId } = flow;
  const onPick = useCallback((station: StationId, pass: number) => {
    setFront((f) => ({ ...f, [station]: pass }));
    setPicked({ station, pass });
  }, []);

  const x = (i: number) => i * (L.cardWidth + L.gap);
  const index = (id: string) => graph.stations.findIndex((s) => s.id === id);
  const nodes: Node[] = graph.stations.map((s, i) => ({
    id: s.id,
    type: 'station',
    position: { x: x(i), y: 0 },
    draggable: false,
    data: {
      station: s,
      current: s.id === graph.current,
      front: Math.min(front[s.id] ?? s.passes.length - 1, s.passes.length - 1),
      picked: picked?.station === s.id ? picked.pass : null,
      onPick,
    } satisfies StationData,
  }));
  const line = { stroke: palette.text.secondary };
  const label = {
    labelStyle: { fill: palette.text.primary, fontSize: theme.typography.body2.fontSize },
    labelBgStyle: { fill: palette.background.paper },
  };
  const edges = mainEdges(graph.stations, {
    reached: palette.text.primary,
    faded: palette.text.secondary,
  });
  graph.loops.forEach((l, i) => {
    edges.push({
      id: `loop-${String(i)}`,
      source: l.from,
      target: l.to,
      sourceHandle: 'up',
      targetHandle: 'up-in',
      label: l.label,
      style: { stroke: palette.error.main },
      ...label,
    });
  });
  // Ghost hints, only from the current station.
  const at = graph.current;
  const outcomes = graph.next.filter((h) => index(h.to) < 0);
  graph.next.forEach((h, i) => {
    if (at === null) return;
    const j = index(h.to);
    const ghost = j < 0;
    const k = outcomes.indexOf(h);
    if (ghost) {
      nodes.push({
        id: `ghost-${h.to}`,
        type: 'ghost',
        position: {
          x: x(index(at)) + (k - (outcomes.length - 1) / 2) * (L.cardWidth + L.stack * 2),
          y: L.ghostDrop,
        },
        draggable: false,
        data: { label: h.label } satisfies GhostData,
      });
    }
    const forward = !ghost && j > index(at);
    edges.push({
      id: `hint-${String(i)}`,
      source: at,
      target: ghost ? `ghost-${h.to}` : h.to,
      sourceHandle: forward ? 'out' : 'down',
      targetHandle: forward ? 'in' : ghost ? 'up-in' : 'down-in',
      // The main path already says where `next` goes.
      label: ghost || h.label === 'next' ? undefined : h.label,
      style: { ...line, strokeDasharray: L.dash },
      ...label,
    });
  });

  const station = picked ? graph.stations.find((s) => s.id === picked.station) : undefined;
  const pass = picked && station ? station.passes[picked.pass] : undefined;
  const position = flow.at === null ? steps.length - 1 : steps.findIndex((s) => s.id === flow.at);
  const step = steps[position];

  return (
    <Box>
      <Box
        sx={{
          height: L.height,
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          // The library's credit link is grey on grey (2.8:1); ours meets 4.5:1 in both schemes.
          '& .react-flow__attribution': { bgcolor: 'background.paper' },
          '& .react-flow__attribution a': { color: 'text.secondary' },
        }}
        data-testid="flow-graph"
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          // Never smaller than its text stays readable; a wider map pans.
          fitViewOptions={{ minZoom: readable }}
          minZoom={readable}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          zoomOnScroll={false}
          preventScrolling={false}
        />
      </Box>
      {station && pass && (
        <Box component="section" aria-label="Pass details" sx={{ mt: 1 }}>
          <Typography variant="subtitle2" component="h3">
            {station.label} round {pass.round}
          </Typography>
          <Typography variant="body2">
            Role: {station.role} · Result: {pass.label} · Findings (blocking):{' '}
            {pass.findings === null ? 'n/a' : String(pass.findings)} · Duration:{' '}
            {pass.endedAt === null
              ? 'in progress'
              : duration(Date.parse(pass.endedAt) - Date.parse(pass.startedAt))}
          </Typography>
          {pass.marks.map((m) => (
            <Typography key={m.eventId} variant="body2" color="error">
              {m.label} ({m.at})
            </Typography>
          ))}
          {jobId !== null && (
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
              {TABS_OF[station.id].map((tab) => (
                <Link key={tab} variant="body2" href={jobHref(jobId, tab, pass.round)}>
                  {tab}
                </Link>
              ))}
            </Stack>
          )}
        </Box>
      )}
      {steps.length > 0 && (
        <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', mt: 1 }}>
          <Slider
            aria-label="Event in the job's history"
            min={0}
            max={Math.max(0, steps.length - 1)}
            step={1}
            value={Math.max(0, position)}
            getAriaValueText={(v) => steps[v]?.label ?? ''}
            valueLabelDisplay="auto"
            valueLabelFormat={(v) => steps[v]?.label ?? ''}
            onChange={(_, v) => {
              const s = steps[v];
              if (s) onAt(s.id);
            }}
            sx={{ flex: 1 }}
          />
          <Button
            variant="outlined"
            disabled={flow.at === null}
            onClick={() => {
              onAt(null);
            }}
          >
            Now
          </Button>
        </Stack>
      )}
      {/* A job with no history yet has no moment to name. */}
      {step && (
        <Typography variant="body2" color="text.secondary" role="status">
          {flow.at === null ? 'Live' : 'At'}: {step.label} · {step.at}
        </Typography>
      )}
    </Box>
  );
}

/** The ticket page's map, polled with the page's interval; scrubbing holds until Now. */
export function TicketFlowGraph({ ticketId, refreshMs }: { ticketId: number; refreshMs: number }) {
  const [at, setAt] = useState<number | null>(null);
  const fetcher = useCallback(() => fetchTicketFlow(ticketId, at), [ticketId, at]);
  const { data, error } = usePolled(fetcher, refreshMs);
  return (
    <Box component="section" aria-label="Factory map" sx={{ mt: 2 }}>
      <Typography variant="subtitle1" component="h2">
        Factory map
      </Typography>
      {error !== null && (
        <Typography variant="body2" color="error" role="status">
          The map could not refresh: {failureText(error)}
        </Typography>
      )}
      {data?.jobId === null && (
        <Typography variant="body2" color="text.secondary">
          No job has run for this ticket yet.
        </Typography>
      )}
      {data && <FlowGraphView flow={data} onAt={setAt} />}
    </Box>
  );
}
