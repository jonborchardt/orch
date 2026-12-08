/**
 * The slides of this module (ticket 0392): what changes when delivery is handed off, what orch is,
 * and what it has already delivered; `REGISTRY` in `slides.ts` places and groups them.
 * `already-operating` states the author's own figures in plain words.
 */
import { Box, Typography } from '@mui/material';

import { measure } from '../theme.ts';
import type { IconName } from '../tourIcons.tsx';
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
import { Treatment, type TreatmentKind } from './semantics.tsx';
import type { TourSlide } from './slides.ts';

// --- Beyond coding ---

/** Three operating models: what you hand off, and what you still do. */
const HANDOFFS: { name: string; handOff: string; still: string }[] = [
  {
    name: 'AI-assisted coding',
    handOff: 'Parts of implementation',
    still: 'Guide the session, check the changes, and deliver them',
  },
  {
    name: 'Task-to-PR agent',
    handOff: 'Implementation and PR creation',
    still: 'Set the rules for review, verification, and merge',
  },
  {
    name: 'orch',
    handOff: 'Running the delivery workflow from backlog through verified merge',
    still: 'Define the work, set repository policy, and handle decisions that need you',
  },
];

function Handoffs() {
  return (
    <Columns count={HANDOFFS.length}>
      {HANDOFFS.map((m) => (
        <Panel key={m.name}>
          <Typography variant="h6" component="h3" gutterBottom>
            {m.name}
          </Typography>
          <Typography data-model={m.name}>
            You hand off: <strong>{m.handOff}</strong>.
          </Typography>
          <Typography color="text.secondary" sx={{ mt: 1 }}>
            You still: {m.still}.
          </Typography>
        </Panel>
      ))}
    </Columns>
  );
}

// --- What orch is ---

const LOCAL = 'Local: your machine';
const EXTERNAL = 'Outside your machine: Anthropic and GitHub';

/** A box of the system drawing, by name: local boxes above the boundary, external below. */
const SYSTEM = {
  tickets: {
    x: 15,
    y: 40,
    w: 230,
    h: 60,
    icon: 'inbox',
    title: 'Tickets and policy',
    lines: ['written by a person'],
  },
  control: {
    x: 285,
    y: 40,
    w: 250,
    h: 60,
    icon: 'lock',
    title: 'Local orch controller',
    lines: ['gates, verification, record'],
    treatment: 'codeGate',
  },
  worktree: { x: 575, y: 40, w: 210, h: 60, icon: 'branch', title: 'Isolated Git worktree' },
  person: {
    x: 15,
    y: 135,
    w: 150,
    h: 50,
    icon: 'person',
    title: 'Human decision',
    dashed: true,
    treatment: 'humanDecision',
  },
  github: {
    x: 40,
    y: 250,
    w: 340,
    h: 60,
    icon: 'merge',
    title: 'GitHub PR, CI, and merge',
    lines: ['External: GitHub'],
  },
  claude: {
    x: 400,
    y: 250,
    w: 340,
    h: 60,
    icon: 'sparkle',
    title: 'Claude Code',
    lines: ['External: Anthropic'],
    treatment: 'agentJudgment',
  },
} satisfies Record<string, BoxSpec>;

type Part = keyof typeof SYSTEM;
/** The arrows: who acts on what, the label as drawn, and where it is drawn. */
const ARROWS: {
  from: Part;
  to: Part;
  label: string[];
  points: [number, number][];
  /** Where the label is drawn; none for an arrow too short to carry one. */
  at?: [number, number];
  anchor?: 'middle' | 'end';
  /** The way out to a person: dashed. */
  person?: boolean;
}[] = [
  {
    from: 'tickets',
    to: 'control',
    label: [],
    points: [
      [245, 70],
      [285, 70],
    ],
  },
  {
    from: 'control',
    to: 'worktree',
    label: ['one per job'],
    points: [
      [535, 70],
      [575, 70],
    ],
    at: [555, 28],
    anchor: 'middle',
  },
  {
    from: 'control',
    to: 'person',
    label: ['budget spent or', 'a decision needed'],
    points: [
      [285, 92],
      [265, 92],
      [265, 160],
      [165, 160],
    ],
    at: [90, 108],
    anchor: 'middle',
    person: true,
  },
  {
    from: 'control',
    to: 'github',
    label: ['opens the PR,', 'reads CI,', 'merges'],
    points: [
      [300, 100],
      [300, 250],
    ],
    at: [308, 125],
  },
  {
    from: 'control',
    to: 'claude',
    label: [
      'launches a session per job',
      'and per rework; state changes',
      'only through orch commands',
    ],
    points: [
      [460, 100],
      [460, 250],
    ],
    at: [468, 125],
  },
  {
    from: 'claude',
    to: 'worktree',
    label: ['works in it'],
    points: [
      [700, 250],
      [700, 100],
    ],
    at: [708, 140],
  },
];

function System() {
  const boxes = Object.values(SYSTEM);
  return (
    <Diagram
      name="The local orch controller, the worker it calls, and what leaves the machine"
      desc={
        `${boxes.map(said).join('; ')}. ` +
        `${ARROWS.map((a) => `${SYSTEM[a.from].title} to ${SYSTEM[a.to].title}${a.label.length > 0 ? `: ${a.label.join(' ')}` : ''}`).join('; ')}. ` +
        `A boundary separates the two sides. ${LOCAL}: tickets and policy, the controller, the ` +
        `worktrees, and the human decision. ${EXTERNAL}: Claude Code and GitHub.`
      }
      height={350}
    >
      <path d="M 2 2 H 798 V 205 H 2 Z" fill="none" stroke="currentColor" strokeDasharray="2 4" />
      <Label x={10} y={15} lines={[LOCAL]} />
      <Label x={10} y={335} lines={[EXTERNAL]} />
      {ARROWS.map((a) => (
        <g key={`${a.from}-${a.to}`}>
          <Flow
            points={a.points}
            dashed={a.person === true}
            tone={a.person === true ? 'warning' : undefined}
          />
          {a.at && <Label x={a.at[0]} y={a.at[1]} lines={a.label} anchor={a.anchor ?? 'start'} />}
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

/** The record said plainly. The figures are the author's, typed here, not read from a snapshot. */
function Operating() {
  return (
    <>
      <Lead>
        Real work on my own repositories, start to finish. Most tickets went from ticket to merge
        without me touching them: merged at the verified commit, with no escalation, no stop and no
        action by anyone.
      </Lead>
      <Panel>
        <Typography variant="h5" component="p">
          340 real tickets across 5 repositories in the last month, 85% unattended.
        </Typography>
      </Panel>
    </>
  );
}

export const WHY: TourSlide[] = [
  {
    id: 'beyond-coding',
    title: 'Writing code got faster. Getting it safely merged still takes work.',
    takeaway:
      'The goal is to deliver more changes without spending proportionally more time ' +
      'supervising, inspecting, and coordinating the work.',
    body: (
      <>
        <Handoffs />
        <Typography sx={{ my: 2, maxWidth: measure }}>
          This tour follows a change through orch, shows the evidence it leaves behind, and explains
          what its checks can guarantee.
        </Typography>
      </>
    ),
  },
  {
    id: 'what-orch-is',
    title: 'orch is a local control plane for software delivery',
    takeaway:
      'You give orch a backlog of tickets and a repository policy. It picks eligible work, ' +
      'coordinates Claude Code in an isolated Git worktree, and checks the evidence required to ' +
      'advance. Where automatic merging is enabled, orch can merge the verified change through ' +
      'GitHub and close the ticket.',
    body: (
      <>
        <System />
        <Decides />
        <Typography sx={{ my: 2, maxWidth: measure }} data-line="boundary">
          The controller and its records stay on your machine. Claude Code sends code to Anthropic,
          and GitHub handles PRs and CI. orch has no hosted service or telemetry.
        </Typography>
      </>
    ),
  },
  {
    id: 'already-operating',
    title: 'Not a demo',
    body: <Operating />,
  },
];
