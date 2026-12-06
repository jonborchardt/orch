/**
 * Tour (ticket 0348, `#/tour`): a guided walkthrough of orch for an audience, one section per
 * screen. It explains and never operates: static text and one static diagram per section, and
 * nothing that names a repository, job, ticket, or person. One section, "Results so far"
 * (`Results.tsx`, ticket 0349), draws aggregate charts read from `/api` when it is first shown
 * instead of a diagram; everything else reads nothing. Every list item and every box of a diagram
 * carries an icon from `tourIcons.tsx` (ticket 0360). The roles, gates, comparison, non-goals,
 * and next steps are prose (web/ cannot import `src/core`): `docs/workflow.md`,
 * `docs/completion.md`, `docs/landscape.md`, `docs/ci-overlap-report.md`, and
 * `docs/decisions/2026-11-24-positioning-and-non-goals.md` are the sources to keep it true to.
 * Dates and the measured figures are shown as text; no ticket key is (ticket 0389).
 */
import { Box, Button, Stack, Typography } from '@mui/material';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import type { StepId } from '../../src/server/types.ts';
import { STAGES } from './format.ts';
import { Results, RESULTS_TITLE } from './Results.tsx';
import { DrawnIcon, Icon, type IconName } from './tourIcons.tsx';

/** A diagram: an image named by its `<title>` and described, in full, by its `<desc>`. */
function Diagram({
  name,
  desc,
  height,
  children,
}: {
  name: string;
  desc: string;
  height: number;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <Box
      component="svg"
      role="img"
      viewBox={`0 0 800 ${String(height)}`}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-desc`}
      // Text and strokes take the scheme's text colour. The type scales with the drawing: every
      // diagram is 800 units wide, so a label is the prose size on a projector and
      // body size in a narrow window.
      sx={{
        display: 'block',
        width: '100%',
        maxHeight: '45vh',
        my: 2,
        color: 'text.primary',
        fill: 'currentColor',
        typography: 'body1',
      }}
    >
      <title id={`${id}-name`}>{name}</title>
      <desc id={`${id}-desc`}>{desc}</desc>
      {children}
    </Box>
  );
}

interface BoxSpec {
  x: number;
  y: number;
  w: number;
  h: number;
  icon: IconName;
  title?: string;
  lines?: string[];
  dashed?: boolean;
  /** Caption lines a size down, for a box too narrow for the diagram's own type. */
  small?: boolean;
}

/**
 * A box with its icon, a title, and caption lines under it; dashed marks a person's decision.
 * In a box of one row the icon sits left of the text, which centres in the rest; in a taller one
 * it takes the left end of the first row and the text keeps the whole width.
 */
function Card({ x, y, w, h, icon, title, lines = [], dashed = false, small = false }: BoxSpec) {
  const rows = (title === undefined ? 0 : 1) + lines.length;
  const rowY = (row: number) => y + (h * (row + 1)) / (rows + 1);
  const size = Math.min(18, h - 12);
  const mid = x + (w + (rows === 1 ? size + 8 : 0)) / 2;
  return (
    <Box
      component="g"
      textAnchor="middle"
      dominantBaseline="central"
      sx={small ? { typography: 'body2' } : undefined}
    >
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill="none"
        stroke="currentColor"
        strokeDasharray={dashed ? '6 4' : undefined}
      />
      <DrawnIcon name={icon} x={x + 6} y={rowY(0) - size / 2} size={size} />
      {title !== undefined && (
        <Box component="text" x={mid} y={rowY(0)} sx={{ typography: 'subtitle1' }}>
          {title}
        </Box>
      )}
      {lines.map((line, i) => (
        <text key={line} x={mid} y={rowY(i + (title === undefined ? 0 : 1))}>
          {line}
        </text>
      ))}
    </Box>
  );
}

function Line({ from, to }: { from: [number, number]; to: [number, number] }) {
  return <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="currentColor" />;
}

/** An arrowhead pointing right, its tip at `x`, `y`. */
function Arrow({ x, y }: { x: number; y: number }) {
  return <path d={`M ${String(x)} ${String(y)} l -6 -4 v 8 z`} />;
}

/** Every label a box draws, as its diagram's description reads it. */
const said = (box: BoxSpec) =>
  [...(box.title === undefined ? [] : [box.title]), ...(box.lines ?? [])].join(' ');

/** Boxes of one size in a row, `pitch` apart. */
const across = (
  at: { x: number; y: number; w: number; h: number; pitch: number },
  boxes: Omit<BoxSpec, 'x' | 'y' | 'w' | 'h'>[],
): BoxSpec[] => boxes.map((b, i) => ({ ...b, x: at.x + i * at.pitch, y: at.y, w: at.w, h: at.h }));

function Cards({ boxes }: { boxes: BoxSpec[] }) {
  return (
    <>
      {boxes.map((b) => (
        <Card key={said(b)} {...b} />
      ))}
    </>
  );
}

/** A row of boxes, each joined to the next by an arrow. */
function Chain({ boxes }: { boxes: BoxSpec[] }) {
  return (
    <>
      {boxes.slice(1).map((b, i) => {
        const from = boxes[i];
        const y = b.y + b.h / 2;
        // A dashed edge breaks under an arrow tip, so stop short of it.
        const x = b.dashed ? b.x - 4 : b.x;
        return (
          from && (
            <g key={said(b)}>
              <Line from={[from.x + from.w, y]} to={[x, y]} />
              <Arrow x={x} y={y} />
            </g>
          )
        );
      })}
      <Cards boxes={boxes} />
    </>
  );
}

// --- Architecture ---

const PARTS = [
  { name: 'CLI', icon: 'terminal', does: 'orch: every command and gate', x: 5, y: 5 },
  { name: 'Controller', icon: 'loop', does: 'orch start: works the queue', x: 285, y: 5 },
  { name: 'Claude Code', icon: 'sparkle', does: 'agents write and review', x: 565, y: 5 },
  { name: 'Dashboard', icon: 'monitor', does: 'orch ui: watch and decide', x: 5, y: 145 },
  { name: 'SQLite', icon: 'database', does: 'the one local record', x: 285, y: 145 },
  { name: 'Git', icon: 'branch', does: 'its own branch for each job', x: 565, y: 75 },
  { name: 'GitHub', icon: 'cloud', does: 'pull request, checks, merge', x: 565, y: 145 },
] as const;
const LINKS: [from: [number, number], to: [number, number]][] = [
  [
    [235, 32],
    [285, 32],
  ], // CLI starts the controller
  [
    [120, 60],
    [285, 158],
  ], // CLI records in SQLite
  [
    [235, 172],
    [285, 172],
  ], // Dashboard reads SQLite
  [
    [400, 60],
    [400, 145],
  ], // Controller reads and records
  [
    [515, 32],
    [565, 32],
  ], // Controller starts Claude Code
  [
    [515, 45],
    [565, 102],
  ], // Controller works in Git
  [
    [500, 60],
    [565, 172],
  ], // Controller delivers to GitHub
];

function Architecture() {
  return (
    <Diagram
      name="The seven parts of orch"
      desc={
        `${PARTS.map((p) => `${p.name} (${p.does})`).join('; ')}. ` +
        'The CLI starts the controller; the CLI, the controller, and the dashboard share the ' +
        'SQLite record; the controller starts Claude Code, works in Git, and delivers to GitHub.'
      }
      height={205}
    >
      {LINKS.map(([from, to]) => (
        <Line key={`${String(from)}-${String(to)}`} from={from} to={to} />
      ))}
      {PARTS.map((p) => (
        <Card
          key={p.name}
          x={p.x}
          y={p.y}
          w={230}
          h={55}
          icon={p.icon}
          title={p.name}
          lines={[p.does]}
        />
      ))}
    </Diagram>
  );
}

// --- Stage flow ---

/** What orch requires before a job leaves each stage (the stage table of docs/workflow.md). */
const GATES: Record<Exclude<StepId, 'done'>, string[]> = {
  spec: ['the spec passes', 'its challenge'],
  build: ['checks pass', 'for the commit'],
  simplify: ['still clean', 'and verified'],
  review: ['no blocking', 'findings'],
  approve: ['approved at', 'this commit'],
  pr: ['only clean', 'base merges'],
  ci: ['CI passes for', 'that exact commit'],
};
/** One icon per stage, the same wherever the stage is drawn. */
const STAGE_ICON: Record<keyof typeof GATES, IconName> = {
  spec: 'doc',
  build: 'code',
  simplify: 'scissors',
  review: 'magnifier',
  approve: 'checkCircle',
  pr: 'pullRequest',
  ci: 'play',
};
const MERGED = { label: 'Merged', icon: 'merge' } as const;
const FLOW: { label: string; icon: IconName; gate: string[] }[] = [
  ...(Object.keys(GATES) as (keyof typeof GATES)[]).map((id) => ({
    label: STAGES[id],
    icon: STAGE_ICON[id],
    gate: GATES[id],
  })),
  { ...MERGED, gate: [] },
];
const NEEDS_HUMAN = 'Needs human: any stage can stop for a person';
const PERSON_MERGE = 'A person clicks Merge where auto-merge is off';
/** Two rows of four, so a label keeps its size: the flow turns back under the first row. */
const STEP = { perRow: 4, pitch: 200, w: 176, h: 66, x: 12, y: 5, rowPitch: 80 };

function StageFlow() {
  const x = (i: number) => STEP.x + (i % STEP.perRow) * STEP.pitch;
  const y = (i: number) => STEP.y + Math.floor(i / STEP.perRow) * STEP.rowPitch;
  const mid = (i: number) => y(i) + STEP.h / 2;
  const turn = (STEP.rowPitch - STEP.h) / 2;
  const below = y(FLOW.length - 1) + STEP.rowPitch;
  return (
    <Diagram
      name="The stages from ticket to merged change"
      desc={
        `${FLOW.map((s) => (s.gate.length ? `${s.label} (gate: ${s.gate.join(' ')})` : s.label)).join(', then ')}. ` +
        `${NEEDS_HUMAN}. ${PERSON_MERGE}.`
      }
      height={below + 35}
    >
      {FLOW.map((s, i) => (
        <g key={s.label}>
          <Card
            x={x(i)}
            y={y(i)}
            w={STEP.w}
            h={STEP.h}
            icon={s.icon}
            title={s.label}
            lines={s.gate}
          />
          {i > 0 && (
            <>
              {i % STEP.perRow > 0 ? (
                <Line from={[x(i - 1) + STEP.w, mid(i)]} to={[x(i), mid(i)]} />
              ) : (
                // From the end of one row, round to the start of the next.
                <path
                  d={
                    `M ${String(x(i - 1) + STEP.w)} ${String(mid(i - 1))} h ${String(turn)} ` +
                    `V ${String(y(i) - turn)} H ${String(x(i) - turn)} V ${String(mid(i))} H ${String(x(i))}`
                  }
                  fill="none"
                  stroke="currentColor"
                />
              )}
              <Arrow x={x(i)} y={mid(i)} />
            </>
          )}
        </g>
      ))}
      {/* Each under the stages it is about: any of them, and the last two. */}
      <Card
        x={x(0)}
        y={below}
        w={x(1) + STEP.w - x(0)}
        h={30}
        icon="person"
        lines={[NEEDS_HUMAN]}
        dashed
      />
      <Card
        x={x(2)}
        y={below}
        w={x(3) + STEP.w - x(2)}
        h={30}
        icon="pointer"
        lines={[PERSON_MERGE]}
        dashed
      />
    </Diagram>
  );
}

// --- Roles ---

/** The roles of `ROLES` in src/core/roles.ts, under the stage each acts in. */
const ROLE_STAGES: {
  stage: keyof typeof GATES;
  x: number;
  w: number;
  roles: [label: string, icon: IconName][];
}[] = [
  {
    stage: 'spec',
    x: 5,
    w: 128,
    roles: [
      ['spec-writer', 'pencil'],
      ['spec-challenger', 'question'],
    ],
  },
  {
    stage: 'build',
    x: 139,
    w: 173,
    roles: [
      ['builder', 'hammer'],
      ['fast-builder (fast jobs)', 'bolt'],
    ],
  },
  { stage: 'simplify', x: 318, w: 95, roles: [['simplifier', 'funnel']] },
  {
    stage: 'review',
    x: 419,
    w: 270,
    roles: [
      ['security', 'shield'],
      ['correctness', 'check'],
      ['code-quality', 'star'],
      ['ui-design (UI)', 'layout'],
      ['ux (UI)', 'pointer'],
      ['accessibility (UI)', 'accessibility'],
    ],
  },
  { stage: 'approve', x: 695, w: 100, roles: [['approver', 'award']] },
];
/** Roles stack three deep, then start another stack beside it. */
const ROLE = { top: 5, head: 32, row: 28, gap: 10, deep: 3 };

function Roles() {
  const rowY = (r: number) => ROLE.top + ROLE.head + ROLE.gap + r * (ROLE.row + ROLE.gap);
  return (
    <Diagram
      name="The roles and the stage each acts in"
      desc={`${ROLE_STAGES.map((c) => `${STAGES[c.stage]}: ${c.roles.map(([role]) => role).join(', ')}`).join('; ')}.`}
      height={rowY(ROLE.deep)}
    >
      {ROLE_STAGES.map((c) => {
        const stacks = Math.ceil(c.roles.length / ROLE.deep);
        const w = (c.w - (stacks - 1) * ROLE.gap) / stacks;
        return (
          <g key={c.stage}>
            <Card
              x={c.x}
              y={ROLE.top}
              w={c.w}
              h={ROLE.head}
              icon={STAGE_ICON[c.stage]}
              title={STAGES[c.stage]}
            />
            {c.roles.map(([role, icon], i) => {
              const x = c.x + Math.floor(i / ROLE.deep) * (w + ROLE.gap);
              const r = i % ROLE.deep;
              return (
                <g key={role}>
                  <Line from={[x + w / 2, rowY(r) - ROLE.gap]} to={[x + w / 2, rowY(r)]} />
                  <Card x={x} y={rowY(r)} w={w} h={ROLE.row} icon={icon} lines={[role]} small />
                </g>
              );
            })}
          </g>
        );
      })}
    </Diagram>
  );
}

// --- The problem ---

/** Each box as wide as its step is long: writing is the narrow one. */
const PROBLEM: BoxSpec[] = [
  { x: 5, y: 5, w: 185, h: 55, icon: 'sparkle', title: 'An agent writes', lines: ['minutes'] },
  {
    x: 220,
    y: 5,
    w: 385,
    h: 55,
    icon: 'hourglass',
    title: 'A person checks that it is right',
    lines: ['hours'],
  },
  { x: 635, y: 5, w: 160, h: 55, icon: MERGED.icon, title: MERGED.label, lines: ['only then'] },
];

function Problem() {
  return (
    <Diagram
      name="Minutes to write, hours to check"
      desc={`${PROBLEM.map(said).join(', then ')}. The person's attention is the limit.`}
      height={65}
    >
      <Chain boxes={PROBLEM} />
    </Diagram>
  );
}

// --- The record ---

const RECORD_WRITE = across({ x: 5, y: 5, w: 250, h: 50, pitch: 270 }, [
  { icon: 'checkCircle', title: 'An accepted change', lines: ['a gate let it through'] },
  { icon: 'pencil', title: 'One event appended', lines: ['in the same transaction'] },
  { icon: 'database', title: 'One local SQLite file', lines: ['nothing is sent anywhere'] },
]);
const RECORD_KINDS: [label: string, icon: IconName][] = [
  ['Stage events', 'list'],
  ['Registered artifacts', 'layers'],
  ['Verification runs', 'check'],
  ['Review verdicts', 'magnifier'],
  ['CI results', 'play'],
  ['Merge evidence', 'merge'],
  ['Controller actions', 'loop'],
  ['Ticket history', 'clock'],
];
const RECORD_ROWS = [0, 4].map((from, row) =>
  across(
    { x: 5, y: 67 + row * 34, w: 190, h: 28, pitch: 200 },
    RECORD_KINDS.slice(from, from + 4).map(([label, icon]) => ({ icon, lines: [label] })),
  ),
);
const RECORD_READ: BoxSpec = {
  x: 5,
  y: 141,
  w: 790,
  h: 30,
  icon: 'lock',
  lines: ["Each gate decision is recomputed from this record, never from an agent's claim"],
};

function Record() {
  return (
    <Diagram
      name="What orch records, and what reads it"
      desc={
        `${RECORD_WRITE.map(said).join(', then ')}. ` +
        `In the record: ${RECORD_KINDS.map(([label]) => label).join(', ')}. ${said(RECORD_READ)}.`
      }
      height={176}
    >
      <Line from={[670, 55]} to={[670, 67]} />
      <Line from={[300, 129]} to={[300, 141]} />
      <Chain boxes={RECORD_WRITE} />
      <Cards boxes={[...RECORD_ROWS.flat(), RECORD_READ]} />
    </Diagram>
  );
}

// --- The proofs ---

const PROOFS = across({ x: 5, y: 5, w: 150, h: 50, pitch: 160 }, [
  { icon: 'check', title: 'Verification', lines: ['run by orch itself'] },
  { icon: STAGE_ICON.review, title: STAGES.review, lines: ['verdicts recorded'] },
  { icon: STAGE_ICON.approve, title: 'Approval', lines: ['separate approver'] },
  { icon: STAGE_ICON.ci, title: STAGES.ci, lines: ['passes on GitHub'] },
  { icon: MERGED.icon, title: MERGED.label, lines: ['then read back'] },
]);
const COMMIT: BoxSpec = {
  x: 5,
  y: 70,
  w: 790,
  h: 30,
  icon: 'commit',
  lines: ['One exact commit: every proof is pinned to it'],
};

function Proofs() {
  return (
    <Diagram
      name="Five proofs, one commit"
      desc={`${PROOFS.map(said).join('; ')}. ${said(COMMIT)}.`}
      height={105}
    >
      {PROOFS.map((b) => (
        <Line key={said(b)} from={[b.x + b.w / 2, b.y + b.h]} to={[b.x + b.w / 2, COMMIT.y]} />
      ))}
      <Cards boxes={[...PROOFS, COMMIT]} />
    </Diagram>
  );
}

/** A box of a title and two lines, tall enough that no two of its rows touch. */
const TALL = 78;

// --- How it differs ---

/** One box per kind of tool, with what stops a wrong merge there (docs/landscape.md). */
const KIND_BOXES: Omit<BoxSpec, 'x' | 'y' | 'w' | 'h'>[] = [
  {
    icon: 'cloud',
    title: 'Cloud agents',
    lines: ['branch protection, and a person', 'reviewing the pull request'],
  },
  { icon: 'sparkle', title: "Claude Code's own features", lines: ['human review'] },
  { icon: 'layout', title: 'Worktree GUIs', lines: ['human review'] },
  { icon: 'doc', title: 'Spec frameworks', lines: ['human review'] },
  {
    icon: 'chat',
    title: 'Review bots',
    lines: ['nothing by themselves: a person', 'acts on their comments'],
  },
  {
    icon: 'merge',
    title: 'Merge queues',
    lines: ['the queue tests the merged result,', 'but writes no code'],
  },
];
/** Two to a row, three rows. */
const KINDS = [0, 1, 2].flatMap((row) =>
  across(
    { x: 5, y: 5 + row * (TALL + 8), w: 390, h: TALL, pitch: 400 },
    KIND_BOXES.slice(row * 2, row * 2 + 2),
  ),
);
const ORCH: BoxSpec = {
  x: 5,
  y: 5 + 3 * (TALL + 8),
  w: 790,
  h: 66,
  icon: 'lock',
  title: 'orch',
  lines: [
    'enforced in code: it runs the checks itself, pins them to one commit, and merges only that commit',
  ],
};

function Differs() {
  return (
    <Diagram
      name="What stops a wrong merge, by kind of tool"
      desc={`${[...KINDS, ORCH].map((b) => `${b.title ?? ''}: ${(b.lines ?? []).join(' ')}`).join('; ')}.`}
      height={ORCH.y + ORCH.h + 5}
    >
      <Cards boxes={[...KINDS, ORCH]} />
    </Diagram>
  );
}

// --- Day to day ---

const DAY: BoxSpec[] = [
  ...across({ x: STEP.x, y: 5, w: STEP.w, h: TALL, pitch: STEP.pitch }, [
    { icon: 'list', title: 'File tickets', lines: ['a title and criteria,', 'one local queue'] },
    { icon: 'terminal', title: 'orch start', lines: ['the controller works', 'the queue'] },
    { icon: 'monitor', title: 'Dashboard', lines: ['the queue, each stage,', 'its evidence'] },
  ]),
  // As tall as the drawing: a stop's brief and answers, and evidence to accept.
  {
    x: STEP.x + 3 * STEP.pitch,
    y: 5,
    w: STEP.w,
    h: 120,
    icon: 'bell',
    title: 'Needs you',
    lines: ['a stop: a brief,', 'one-click answers;', 'evidence to accept', 'before it merges'],
    dashed: true,
  },
];
const REST: BoxSpec = {
  x: STEP.x,
  y: 95,
  w: 2 * STEP.pitch + STEP.w,
  h: 30,
  icon: 'arrow',
  lines: ['Everything else proceeds without you'],
};

function Day() {
  return (
    <Diagram
      name="A day with orch"
      desc={`${DAY.map(said).join(', then ')}. ${said(REST)}.`}
      height={130}
    >
      <Chain boxes={DAY} />
      <Card {...REST} />
    </Diagram>
  );
}

// --- The boundary ---

const NON_GOALS: [label: string, icon: IconName][] = [
  ['Uncoordinated parallelism', 'parallel'],
  ['Live steering', 'chat'],
  ['Cloud or daemon', 'cloud'],
  ['Team sync', 'people'],
  ['More AI-judged reviewers', 'sparkle'],
  ['Gate-skipping flags', 'flag'],
];
const KEPT: [label: string, icon: IconName][] = [
  ['One person', 'person'],
  ['One machine', 'laptop'],
  ['Every gate, every time', 'lock'],
];
const KEPT_HEAD: BoxSpec = { x: 5, y: 5, w: 250, h: 30, icon: 'checkCircle', title: 'Kept' };
const OUT_HEAD: BoxSpec = {
  x: 285,
  y: 5,
  w: 510,
  h: 30,
  icon: 'ban',
  title: 'Left out on purpose',
};
/** Rows under the two headings: one column of what is kept, two of what is left out. */
const BOUNDARY: BoxSpec[] = [
  ...KEPT.map(([label, icon], i) => ({
    x: 5,
    y: 45 + i * 35,
    w: 250,
    h: 28,
    icon,
    lines: [label],
  })),
  ...NON_GOALS.map(([label, icon], i) => ({
    x: 285 + (i % 2) * 260,
    y: 45 + Math.floor(i / 2) * 35,
    w: 250,
    h: 28,
    icon,
    lines: [label],
  })),
];

function Boundary() {
  const list = (items: [string, IconName][]) => items.map(([label]) => label).join(', ');
  return (
    <Diagram
      name="What orch keeps, and what it leaves out"
      desc={`${said(KEPT_HEAD)}: ${list(KEPT)}. ${said(OUT_HEAD)}: ${list(NON_GOALS)}.`}
      height={148}
    >
      <Line from={[270, 5]} to={[270, 143]} />
      <Cards boxes={[KEPT_HEAD, OUT_HEAD, ...BOUNDARY]} />
    </Diagram>
  );
}

// --- What is next ---

const NEXT_ROW = { x: 5, w: 250, h: TALL, pitch: 270 };
const IN_PLACE = across({ ...NEXT_ROW, y: 5 }, [
  {
    icon: 'bars',
    title: 'Measured: CI overlap',
    lines: ['off by default because', 'quality fell (provisional)'],
  },
  { icon: 'ban', title: 'Rejected', lines: ['two builders at once'] },
  {
    icon: 'doc',
    title: 'Written and reviewed',
    lines: ['the definition of finished,', 'eight dimensions'],
  },
]);
const NEXT_STEPS = across({ ...NEXT_ROW, y: 13 + TALL }, [
  { icon: 'loop', title: 'Next: learn', lines: ['each stop to a cause,', 'then corrective work'] },
  { icon: 'clock', title: 'Next: measure', lines: ['queue liveness,', 'recovery cost'] },
  { icon: 'branch', title: 'Next: onboard', lines: ['a second repository', 'from the docs alone'] },
]);
const ALWAYS: BoxSpec = {
  x: 5,
  y: 21 + 2 * TALL,
  w: 790,
  h: 30,
  icon: 'lock',
  lines: ['Always: the fit test, and every gate kept'],
};

function Next() {
  return (
    <Diagram
      name="What is in place, and what is next"
      desc={
        `In place: ${IN_PLACE.map(said).join('; ')}. ` +
        `${NEXT_STEPS.map(said).join('; ')}. ${said(ALWAYS)}.`
      }
      height={ALWAYS.y + ALWAYS.h + 5}
    >
      <Cards boxes={[...IN_PLACE, ...NEXT_STEPS, ALWAYS]} />
    </Diagram>
  );
}

// --- Sections ---

function Points({ children }: { children: ReactNode }) {
  return (
    <Box
      component="ul"
      sx={{
        typography: 'h5',
        listStyle: 'none',
        m: 0,
        pl: 0,
        '& li': { display: 'flex', gap: 1.5, mb: 1.5 },
        // The icon sits on the item's first line.
        '& li > svg': { mt: 0.5 },
      }}
    >
      {children}
    </Box>
  );
}

/** A list item: its icon in place of the bullet. */
function Point({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <li>
      <Icon name={icon} />
      <span>{children}</span>
    </li>
  );
}

function Lead({ children }: { children: ReactNode }) {
  return (
    <Typography variant="h5" component="p" sx={{ mb: 2 }}>
      {children}
    </Typography>
  );
}

const SECTIONS: { title: string; body: ReactNode }[] = [
  {
    title: 'The problem',
    body: (
      <>
        <Problem />
        <Points>
          <Point icon="clock">
            An AI coding agent can write a change in minutes. Knowing whether that change is right
            still takes a person hours.
          </Point>
          <Point icon="person">
            Watching an agent work is supervision, not delegation: the person&apos;s attention
            becomes the limit.
          </Point>
          <Point icon="chat">
            An agent that says the tests pass has made a claim, not given evidence. A quick skim is
            thin cover for work nobody watched.
          </Point>
          <Point icon="target">
            The aim: hand over a backlog, come back to merged work, and be able to see why each
            merge was allowed.
          </Point>
        </Points>
      </>
    ),
  },
  {
    title: 'Unattended, not unchecked: what orch is',
    body: (
      <>
        <Lead>
          orch drains a backlog of tickets to merged changes without supervision, and every step
          that decides whether the work is right is enforced by code, never by an agent&apos;s word.
        </Lead>
        <Architecture />
        <Lead>
          It all runs on one person&apos;s machine: no server, and nothing left running after a
          command exits.
        </Lead>
      </>
    ),
  },
  {
    title: 'How a ticket becomes a merged change',
    body: (
      <>
        <Lead>
          Every ticket takes the same seven stages. Each stage names its gate: what orch requires
          before the work may move on. A commit is one exact version of the code, and each gate
          judges one commit; CI, the automated checks on GitHub, is the last of them.
        </Lead>
        <StageFlow />
        <Points>
          <Point icon="undo">
            A failed gate sends the work back a bounded number of times, then asks a person.
          </Point>
          <Point icon="person">
            A person is needed only when the work stops for a decision, or for the Merge click where
            automatic merging is not enabled.
          </Point>
        </Points>
      </>
    ),
  },
  {
    title: 'The roles and their models',
    body: (
      <>
        <Roles />
        <Points>
          <Point icon="sparkle">
            Each role is a separate agent with one job; reviewers marked (UI) run only when a change
            touches what users see.
          </Point>
          <Point icon="sliders">
            Each role has a default model. A settings file can give a role another model, or a pool
            of models to draw from.
          </Point>
          <Point icon="dice">
            The draw is made by orch, never by an agent, once per job, and stays fixed.
          </Point>
        </Points>
      </>
    ),
  },
  {
    title: 'What orch records, and why',
    body: (
      <>
        <Record />
        <Points>
          <Point icon="pencil">
            Every accepted change appends an event to the job&apos;s history, in the same
            transaction as the change itself.
          </Point>
          <Point icon="layers">
            Recorded: stage events, registered artifacts with their hash and commit, verification
            runs with their logs, review verdicts, CI results per commit, merge evidence, what the
            controller did, and ticket history.
          </Point>
          <Point icon="lock">
            Each gate decision is recomputed from that record, never from an agent&apos;s claim: the
            record is why a step was allowed.
          </Point>
          <Point icon="database">
            The record is one local SQLite file, and nothing is sent anywhere.
          </Point>
          <Point icon="magnifier">
            Read it in a job&apos;s Events and Artifacts tabs, or with orch job events and orch
            metrics.
          </Point>
        </Points>
      </>
    ),
  },
  {
    title: 'The gates and the evidence',
    body: (
      <>
        <Proofs />
        <Points>
          <Point icon="check">
            Verification is executed, not claimed: orch runs the repository&apos;s own checks itself
            and pins the result to one exact commit.
          </Point>
          <Point icon={STAGE_ICON.review}>
            Review verdicts are recorded against that commit; a blocking finding sends the work
            back.
          </Point>
          <Point icon={STAGE_ICON.approve}>
            Approval comes from a separate approver, for the current commit, with the verification
            still valid.
          </Point>
          <Point icon={STAGE_ICON.ci}>
            CI must pass on GitHub for the exact commit that was approved.
          </Point>
          <Point icon={MERGED.icon}>
            The merge happens only at that verified commit, and counts only once a second read
            confirms it.
          </Point>
        </Points>
      </>
    ),
  },
  {
    title: 'How it differs from other AI coding tools',
    body: (
      <>
        <Lead>
          Many tools write code with AI agents. Where they differ most is what stops a wrong change
          from being merged. Branch protection is a GitHub rule that blocks a merge until checks
          pass and a person approves; review bots comment on a pull request; merge queues test each
          change on the latest base before merging it.
        </Lead>
        <Differs />
        <Points>
          <Point icon="scale">
            The finding: other tools buy autonomy by leaving assurance to branch protection and
            human review. orch enforces it in code.
          </Point>
          <Point icon="cloud">
            Cloud agents, for example Copilot coding agent, Devin and Cursor, run one task up to a
            pull request; branch protection and a person reviewing it decide the merge.
          </Point>
          <Point icon="ban">
            What orch gives up for that: one person, one machine, about one ticket at a time, Claude
            Code and GitHub only.
          </Point>
          <Point icon="magnifier">
            Source: survey of about 45 tools, 2026-11-24; claimed, not verified, for other tools.
          </Point>
        </Points>
      </>
    ),
  },
  {
    title: 'Day to day',
    body: (
      <>
        <Day />
        <Points>
          <Point icon="list">
            File tickets: a title and acceptance criteria, into one local queue.
          </Point>
          <Point icon="terminal">
            Run orch start in a terminal. The controller takes the next ready ticket, runs it
            through every stage, and moves on to the next.
          </Point>
          <Point icon="monitor">
            Open the dashboard to see the queue, each job&apos;s stage, and its evidence.
          </Point>
          <Point icon="bell">
            Answer the &quot;needs you&quot; items on Home: a decision the work stopped for, or a
            merge left to a person. A stop comes with a brief and one-click answers. A ticket can
            also ask a person to accept evidence before it merges: a screenshot, video, document or
            question.
          </Point>
          <Point icon="arrow">Everything else proceeds without you.</Point>
        </Points>
      </>
    ),
  },
  // Its body is `Results`, which the page keeps mounted so that it reads only once.
  { title: RESULTS_TITLE, body: null },
  {
    title: 'What it deliberately does not do',
    body: (
      <>
        <Boundary />
        <Points>
          <Point icon="parallel">
            Uncoordinated parallelism: one controller per repository. Overlap, a second ticket
            starting while the first waits for CI, was measured and is kept opt-in and off by
            default because quality fell (provisional, small samples), and two builders at once was
            rejected.
          </Point>
          <Point icon="chat">Live steering: orch never messages a running session.</Point>
          <Point icon="cloud">
            Cloud or daemon: nothing is hosted, and nothing runs after the command exits.
          </Point>
          <Point icon="people">
            Team sync: the queue is one person&apos;s, local and single-user.
          </Point>
          <Point icon="sparkle">
            More AI-judged reviewers: another opinion is not evidence; prove it in code instead.
          </Point>
          <Point icon="flag">
            Gate-skipping flags: no option bypasses a gate, for speed or otherwise.
          </Point>
        </Points>
        <Lead>
          Known limits: one machine and one person, Claude Code and GitHub only, and it still stops
          for a person when a decision is not its own to make.
        </Lead>
      </>
    ),
  },
  {
    title: 'What is next',
    body: (
      <>
        <Lead>
          In place: CI overlap, a second ticket starting while the first waits for CI, was measured
          on real work. It stays off by default because quality fell, a provisional result on small
          samples.
        </Lead>
        <Next />
        <Points>
          <Point icon="bars">
            One ticket at a time, then with overlap: tickets per active hour 0.50 one at a time,
            0.74 with overlap. Counted in jobs, 27 one at a time and 25 or 26 with overlap:
            corrective tickets, fixes to work already merged, 0 of 27 one at a time, 3 of 25 with
            overlap; unattended completion fell from 25 of 27 one at a time to 22 of 26 with
            overlap; jobs with a blocking finding 4 of 27 one at a time, 7 of 25 with overlap.
          </Point>
          <Point icon="ban">Two builders at once was rejected.</Point>
          <Point icon="doc">
            In place: a written definition of finished with eight dimensions, and the first review
            against it.
          </Point>
          <Point icon="loop">
            Next: orch learns from its own interventions. Attributing each stop for a person to a
            cause has started; filing corrective work for recurring, preventable stops comes next.
          </Point>
          <Point icon="clock">Next: measure queue liveness and recovery cost.</Point>
          <Point icon="branch">
            Next: onboard a second repository using only the documentation.
          </Point>
        </Points>
        <Lead>The test for new work: it is taken on only when it does at least one of these.</Lead>
        <Points>
          <Point icon="check">
            Proves more: more of what a merge rests on is executed or checked by code.
          </Point>
          <Point icon="bell">
            Interrupts less: a person is needed for fewer decisions, or less often.
          </Point>
          <Point icon="receipt">
            Shows the receipt: the evidence behind a step or a merge is easier to see.
          </Point>
          <Point icon="inbox">Lowers intake friction: getting work into the queue is easier.</Point>
          <Point icon="arrow">
            Delivers more: more verified work per hour, measured, and never by running a gate less.
          </Point>
        </Points>
      </>
    ),
  },
];

const LAST = SECTIONS.length - 1;

export function TourPage() {
  const [index, setIndex] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const section = SECTIONS[index];

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (step === 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      // The arrows belong to a text field while it has focus, and to Help while it is open.
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
      if (document.querySelector('[role="dialog"]')) return;
      setIndex((n) => Math.min(LAST, Math.max(0, n + step)));
    };
    window.addEventListener('keydown', on);
    return () => {
      window.removeEventListener('keydown', on);
    };
  }, []);

  // Focus stays on the button that was pressed; when there is none (an arrow key from the page,
  // or a button that just became disabled), it goes to the section's heading, never to the body.
  // Only on a section change: opening the page leaves focus where the browser put it.
  const focused = useRef(index);
  useEffect(() => {
    if (focused.current === index) return;
    focused.current = index;
    const active = document.activeElement;
    if (
      active === null ||
      active === document.body ||
      (active instanceof HTMLButtonElement && active.disabled)
    ) {
      heading.current?.focus();
    }
  }, [index]);

  if (section === undefined) return null;
  return (
    <Box sx={{ p: 2 }}>
      <Stack direction="row" spacing={2} useFlexGap sx={{ alignItems: 'center', mb: 2 }}>
        <Typography variant="h6" component="h1">
          Tour
        </Typography>
        <Button
          variant="outlined"
          size="large"
          disabled={index === 0}
          onClick={() => {
            setIndex(index - 1);
          }}
        >
          Previous
        </Button>
        <Button
          variant="contained"
          size="large"
          disabled={index === LAST}
          onClick={() => {
            setIndex(index + 1);
          }}
        >
          Next
        </Button>
        <Typography role="status" color="text.secondary">
          {String(index + 1)} of {String(SECTIONS.length)}: {section.title}
        </Typography>
      </Stack>
      <Box component="section" aria-labelledby="tour-section">
        <Typography
          id="tour-section"
          ref={heading}
          tabIndex={-1}
          variant="h4"
          component="h2"
          gutterBottom
          // As wide as its text, so the focus ring it takes after a section change hugs the title.
          sx={{ width: 'fit-content' }}
        >
          {section.title}
        </Typography>
        {section.body}
        <Results shown={section.title === RESULTS_TITLE} />
      </Box>
    </Box>
  );
}
