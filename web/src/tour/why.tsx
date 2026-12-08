/**
 * The Why group (ticket 0392): what changes when delivery is delegated, what orch is, and what it
 * has already delivered. `already-operating` shows the reference snapshot's figures under the
 * author's first-person headline, and this installation's own in one labelled box.
 */
import { Alert, Box, Typography } from '@mui/material';
import { useId } from 'react';

import type { Metrics } from '../../../src/server/types.ts';
import { elapsed } from '../format.ts';
import { measure } from '../theme.ts';
import type { IconName } from '../tourIcons.tsx';
import { useLiveMetrics } from '../tourReads.tsx';
import {
  Card,
  Columns,
  Diagram,
  Flow,
  Label,
  Lead,
  Panel,
  Point,
  Points,
  said,
  type BoxSpec,
} from './diagram.tsx';
import { MetricTile, MIN_SAMPLE } from './MetricTile.tsx';
import { REFERENCE } from './reference.ts';
import { Treatment, type TreatmentKind } from './semantics.tsx';
import type { TourSlide } from './slides.ts';

// --- Beyond coding ---

/** Three operating models: the steps in order, the last one in bold, and where attention goes. */
const MODELS: { name: string; steps: string[]; attention: string }[] = [
  {
    name: 'AI-assisted coding',
    steps: [
      'A person directs',
      'the agent writes',
      'the person checks and iterates',
      'the person delivers',
    ],
    attention: 'all of it',
  },
  {
    name: 'Autonomous coding agent',
    steps: [
      'A person assigns a task',
      'the agent implements',
      'a PR or automated delivery follows',
      'assurance depends on the surrounding process',
    ],
    attention: 'every PR, to read it or to trust it',
  },
  {
    name: 'orch',
    steps: [
      'A person provides a backlog',
      'the factory specifies, builds, challenges, verifies, reviews and integrates',
      'the person handles exceptions',
    ],
    attention: 'exceptions only',
  },
];

function Models() {
  return (
    <Columns count={MODELS.length}>
      {MODELS.map((m) => (
        <Panel key={m.name}>
          <Typography variant="h5" component="h3" gutterBottom>
            {m.name}
          </Typography>
          <Typography variant="h6" component="p" data-model={m.name}>
            {m.steps.slice(0, -1).join(', then ')}, then <strong>{m.steps.at(-1)}</strong>.
          </Typography>
          <Typography color="text.secondary" sx={{ mt: 1 }}>
            Human attention: {m.attention}.
          </Typography>
        </Panel>
      ))}
    </Columns>
  );
}

// --- What orch is ---

/** A box of the system drawing, by name. Local boxes sit inside the boundary. */
const SYSTEM = {
  exceptions: {
    x: 8,
    y: 30,
    w: 230,
    h: 56,
    icon: 'person',
    title: 'Exception handling',
    lines: ['a person decides'],
    dashed: true,
    treatment: 'humanDecision',
  },
  intent: {
    x: 270,
    y: 30,
    w: 260,
    h: 56,
    icon: 'inbox',
    title: 'Intent and backlog',
    lines: ['a person: tickets and policy'],
  },
  worktrees: {
    x: 545,
    y: 30,
    w: 250,
    h: 56,
    icon: 'branch',
    title: 'Git worktrees',
    lines: ['one isolated branch per job'],
  },
  control: {
    x: 270,
    y: 135,
    w: 260,
    h: 80,
    icon: 'lock',
    title: 'orch control plane',
    lines: ['queue, gates, verification,', 'merge rule, record, dashboard'],
    treatment: 'codeGate',
  },
  checks: {
    x: 545,
    y: 255,
    w: 250,
    h: 70,
    icon: 'check',
    title: 'Verification and GitHub CI',
    lines: ["orch's run is local; CI is external"],
  },
  claude: {
    x: 8,
    y: 340,
    w: 230,
    h: 56,
    icon: 'sparkle',
    title: 'Claude Code execution',
    lines: ['External: Anthropic'],
    treatment: 'agentJudgment',
  },
  merge: {
    x: 300,
    y: 340,
    w: 260,
    h: 56,
    icon: 'merge',
    title: 'Verified merge and evidence',
    lines: ['External: GitHub'],
  },
} satisfies Record<string, BoxSpec>;

/** The y of the boundary: local above it, external below; the checks box sits across it. */
const EDGE = 290;
const LOCAL = 'Local: your machine';
const EXTERNAL = ['Outside your machine:', 'Anthropic and GitHub'];

type Part = keyof typeof SYSTEM;
/** The labelled arrows: who acts on what, the label as drawn, and where it is drawn. */
const ARROWS: {
  from: Part;
  to: Part;
  label: string[];
  points: [number, number][];
  at: [number, number];
  anchor?: 'middle' | 'end';
  feedback?: 'rework' | 'person';
}[] = [
  {
    from: 'intent',
    to: 'control',
    label: ['tickets and decisions'],
    points: [
      [400, 86],
      [400, 135],
    ],
    at: [408, 110],
  },
  {
    from: 'control',
    to: 'claude',
    label: ['launches one session per job'],
    points: [
      [270, 165],
      [60, 165],
      [60, 340],
    ],
    at: [165, 153],
    anchor: 'middle',
  },
  {
    from: 'claude',
    to: 'control',
    label: ['every state', 'change is an', 'orch command'],
    points: [
      [180, 340],
      [180, 195],
      [270, 195],
    ],
    at: [120, 228],
    anchor: 'middle',
  },
  {
    from: 'control',
    to: 'worktrees',
    label: ['creates one', 'per job'],
    points: [
      [530, 160],
      [670, 160],
      [670, 86],
    ],
    at: [678, 115],
  },
  {
    from: 'control',
    to: 'checks',
    label: ['runs the checks,', 'reads CI'],
    points: [
      [530, 195],
      [670, 195],
      [670, 255],
    ],
    at: [678, 217],
  },
  {
    from: 'control',
    to: 'merge',
    label: ['read verdict for the exact head;', 'merge that head'],
    points: [
      [400, 215],
      [400, 340],
    ],
    at: [408, 234],
  },
  {
    from: 'control',
    to: 'claude',
    label: ['rework'],
    points: [
      [285, 215],
      [285, 368],
      [238, 368],
    ],
    at: [277, 268],
    anchor: 'end',
    feedback: 'rework',
  },
  {
    from: 'control',
    to: 'exceptions',
    label: ['budget spent or a decision needed'],
    points: [
      [285, 135],
      [285, 106],
      [123, 106],
      [123, 90],
    ],
    at: [277, 120],
    anchor: 'end',
    feedback: 'person',
  },
];

function System() {
  const boxes = Object.values(SYSTEM);
  return (
    <Diagram
      name="orch's control plane, what it coordinates, and what leaves the machine"
      desc={
        `${boxes.map((b) => `${b.title} (${b.lines.join(' ')})`).join('; ')}. ` +
        `${ARROWS.map((a) => `${SYSTEM[a.from].title} to ${SYSTEM[a.to].title}: ${a.label.join(' ')}`).join('; ')}. ` +
        `A boundary separates the two sides. ${LOCAL}: ` +
        'exception handling, intent and backlog, Git worktrees, the control plane, and the ' +
        `verification run. ${EXTERNAL.join(' ')}: Claude Code execution, GitHub CI, and the ` +
        'verified merge.'
      }
      height={400}
    >
      {/* The boundary: dotted, open where the checks box sits across it. */}
      <path
        d={`M ${String(SYSTEM.checks.x)} ${String(EDGE)} H 2 V 2 H 798 V ${String(EDGE)} H ${String(SYSTEM.checks.x + SYSTEM.checks.w)}`}
        fill="none"
        stroke="currentColor"
        strokeDasharray="2 4"
      />
      <Label x={10} y={15} lines={[LOCAL]} />
      <Label x={580} y={360} lines={EXTERNAL} />
      {ARROWS.map((a) => (
        <g key={a.label.join(' ')}>
          <Flow
            points={a.points}
            dashed={a.feedback === 'person'}
            tone={a.feedback && (a.feedback === 'rework' ? 'error' : 'warning')}
          />
          <Label x={a.at[0]} y={a.at[1]} lines={a.label} anchor={a.anchor ?? 'start'} />
        </g>
      ))}
      {boxes.map((b) => (
        <Card key={said(b)} {...b} small />
      ))}
    </Diagram>
  );
}

/** Who decides what: the two lists under the drawing. */
const DECIDES: {
  who: string;
  kind: TreatmentKind;
  items: [text: string, icon: IconName][];
}[] = [
  {
    who: 'orch decides',
    kind: 'codeGate',
    items: [
      ['which work is eligible', 'list'],
      ['which operations are allowed', 'lock'],
      ['what evidence is required', 'receipt'],
      ['when work is repeated', 'undo'],
      ['when a person is needed', 'person'],
      ['whether delivery may proceed', 'merge'],
    ],
  },
  {
    who: 'Agents decide',
    kind: 'agentJudgment',
    items: [
      ['the proposed specification', 'doc'],
      ['the implementation', 'code'],
      ['review findings', 'magnifier'],
      ['approval recommendations and other judgments', 'scale'],
    ],
  },
];

function Decides() {
  return (
    <Columns count={DECIDES.length}>
      {DECIDES.map((d) => (
        <Box key={d.who} component="section" aria-label={d.who}>
          <Box sx={{ mb: 1 }}>
            <Treatment kind={d.kind} label={d.who} />
          </Box>
          <Points dense>
            {d.items.map(([text, icon]) => (
              <Point key={text} icon={icon}>
                {text}
              </Point>
            ))}
          </Points>
        </Box>
      ))}
    </Columns>
  );
}

// --- Already operating ---

/** This installation's three live values, each with its own unavailable state. */
function LiveTiles({ metrics }: { metrics: Partial<Metrics> }) {
  const time = metrics.timeToMerge;
  const median = time?.medianMs ?? null;
  const p90 = time?.p90Ms ?? null;
  const figure =
    median === null || p90 === null ? undefined : `Median ${elapsed(median)}, P90 ${elapsed(p90)}`;
  return (
    <Columns count={3}>
      <MetricTile
        compact
        label="Tickets delivered by a verified merge"
        value={metrics.delivered?.tickets}
      />
      <MetricTile
        compact
        label="Controller-run jobs merged unattended"
        value={metrics.unattended?.n}
        denominator={metrics.unattended === undefined ? undefined : metrics.unattended.of}
      />
      <MetricTile
        compact
        label="Time from job start to merge"
        // A sample at the minimum with no median is a field the reply should have had.
        value={time !== undefined && time.n >= MIN_SAMPLE && figure === undefined ? null : time?.n}
        figure={figure}
        period={
          "From the job's creation to its verified merge" +
          (figure === undefined ? '' : `, ${(time?.n ?? 0).toLocaleString()} jobs`)
        }
      />
    </Columns>
  );
}

function Operating() {
  const live = useLiveMetrics();
  const id = useId();
  return (
    <>
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, 1fr)', lg: 'repeat(5, 1fr)' },
          gap: 2,
          my: 2,
        }}
      >
        {REFERENCE.figures.map((f) => (
          <MetricTile
            key={f.label}
            compact
            label={f.short}
            value={f.value}
            denominator={'denominator' in f ? f.denominator : undefined}
            period={'since' in f ? `since ${f.since}` : undefined}
          />
        ))}
      </Box>
      <Lead>
        Unattended means merged at the verified commit with no escalation, no stop and no action by
        anyone. Writing the tickets is not counted.
      </Lead>
      <Box
        component="section"
        aria-labelledby={id}
        sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2, mt: 3 }}
      >
        <Typography id={id} variant="h6" component="h3">
          This installation
        </Typography>
        {live === null ? (
          <Typography role="status">Loading this installation&apos;s results.</Typography>
        ) : 'error' in live ? (
          <Alert severity="error">{live.error}</Alert>
        ) : (
          <LiveTiles metrics={live.value} />
        )}
      </Box>
    </>
  );
}

export const WHY: TourSlide[] = [
  {
    id: 'beyond-coding',
    title: 'Writing code is no longer the bottleneck. Getting it delivered safely is.',
    takeaway:
      'The goal is more delivery capacity without a matching rise in the human effort to ' +
      'supervise, inspect and coordinate.',
    body: (
      <>
        <Models />
        <Typography variant="h5" component="h3" sx={{ mt: 3, mb: 1 }}>
          What this Tour will show
        </Typography>
        <Points>
          <Point icon="arrow">How orch delivers a change.</Point>
          <Point icon="lock">What it enforces, and what it has already delivered.</Point>
          <Point icon="scale">
            How it differs from systems you already know, and where its guarantees end.
          </Point>
        </Points>
      </>
    ),
  },
  {
    id: 'what-orch-is',
    title:
      'orch is a local software factory: a control plane that turns a ticket backlog into ' +
      'verified, merged changes.',
    takeaway:
      'It works through tickets, coordinates Claude Code agents, enforces a delivery workflow, ' +
      'and delivers through GitHub, including the merge and closing the ticket where merging is ' +
      'enabled for the repository.',
    body: (
      <>
        <System />
        <Decides />
        <Typography sx={{ my: 2, maxWidth: measure }} data-line="boundary">
          The orchestration and the record stay on your machine. The code goes to Anthropic through
          Claude Code, and the PR to GitHub. orch has no hosted service and no telemetry.
        </Typography>
        <Lead>Unattended, not unchecked.</Lead>
      </>
    ),
  },
  {
    id: 'already-operating',
    title:
      "I've been using it on my own projects for about a month, including to build orch itself.",
    body: <Operating />,
  },
];
