/**
 * Tour (ticket 0348, `#/tour`): a guided walkthrough of orch for an audience, one section per
 * screen. It explains and never operates: static text and three static diagrams, and nothing
 * that names a repository, job, ticket, or person. One section, "Results so far" (`Results.tsx`,
 * ticket 0349), draws aggregate charts read from `/api` when it is first shown; everything else
 * reads nothing. The roles, gates, and non-goals are prose (web/ cannot import `src/core`):
 * `docs/workflow.md` and `docs/decisions/2026-11-24-positioning-and-non-goals.md` are the sources
 * to keep it true to.
 */
import { Box, Button, Stack, Typography } from '@mui/material';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

import type { StepId } from '../../src/server/types.ts';
import { STAGES } from './Help.tsx';
import { Results, RESULTS_TITLE } from './Results.tsx';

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

/** A box with a title and caption lines under it; dashed marks a person's decision. */
function Card({
  x,
  y,
  w,
  h,
  title,
  lines = [],
  dashed = false,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  title?: string;
  lines?: string[];
  dashed?: boolean;
}) {
  const rows = (title === undefined ? 0 : 1) + lines.length;
  const rowY = (row: number) => y + (h * (row + 1)) / (rows + 1);
  return (
    <g textAnchor="middle" dominantBaseline="central">
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        fill="none"
        stroke="currentColor"
        strokeDasharray={dashed ? '6 4' : undefined}
      />
      {title !== undefined && (
        <Box component="text" x={x + w / 2} y={rowY(0)} sx={{ typography: 'subtitle1' }}>
          {title}
        </Box>
      )}
      {lines.map((line, i) => (
        <text key={line} x={x + w / 2} y={rowY(i + (title === undefined ? 0 : 1))}>
          {line}
        </text>
      ))}
    </g>
  );
}

function Line({ from, to }: { from: [number, number]; to: [number, number] }) {
  return <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} stroke="currentColor" />;
}

// --- Architecture ---

const PARTS = [
  { name: 'CLI', does: 'orch: every command and gate', x: 5, y: 5 },
  { name: 'Controller', does: 'orch start: works the queue', x: 285, y: 5 },
  { name: 'Claude Code', does: 'agents write and review', x: 565, y: 5 },
  { name: 'Dashboard', does: 'orch ui: watch and decide', x: 5, y: 145 },
  { name: 'SQLite', does: 'the one local record', x: 285, y: 145 },
  { name: 'Git', does: 'its own branch for each job', x: 565, y: 75 },
  { name: 'GitHub', does: 'pull request, CI checks, merge', x: 565, y: 145 },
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
        <Card key={p.name} x={p.x} y={p.y} w={230} h={55} title={p.name} lines={[p.does]} />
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
const FLOW = [
  ...(Object.keys(GATES) as (keyof typeof GATES)[]).map((id) => ({
    label: STAGES[id],
    gate: GATES[id],
  })),
  { label: 'Merged', gate: [] },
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
          <Card x={x(i)} y={y(i)} w={STEP.w} h={STEP.h} title={s.label} lines={s.gate} />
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
              <path d={`M ${String(x(i))} ${String(mid(i))} l -6 -4 v 8 z`} />
            </>
          )}
        </g>
      ))}
      {/* Each under the stages it is about: any of them, and the last two. */}
      <Card x={x(0)} y={below} w={x(1) + STEP.w - x(0)} h={30} lines={[NEEDS_HUMAN]} dashed />
      <Card x={x(2)} y={below} w={x(3) + STEP.w - x(2)} h={30} lines={[PERSON_MERGE]} dashed />
    </Diagram>
  );
}

// --- Roles ---

/** The roles of `ROLES` in src/core/roles.ts, under the stage each acts in. */
const ROLE_STAGES: { stage: Exclude<StepId, 'done'>; x: number; w: number; roles: string[] }[] = [
  { stage: 'spec', x: 5, w: 130, roles: ['spec-writer', 'spec-challenger'] },
  { stage: 'build', x: 145, w: 185, roles: ['builder', 'fast-builder (fast jobs)'] },
  { stage: 'simplify', x: 340, w: 90, roles: ['simplifier'] },
  {
    stage: 'review',
    x: 440,
    w: 260,
    roles: [
      'security',
      'correctness',
      'code-quality',
      'ui-design (UI)',
      'ux (UI)',
      'accessibility (UI)',
    ],
  },
  { stage: 'approve', x: 710, w: 85, roles: ['approver'] },
];
/** Roles stack three deep, then start another stack beside it. */
const ROLE = { top: 5, head: 32, row: 28, gap: 10, deep: 3 };

function Roles() {
  const rowY = (r: number) => ROLE.top + ROLE.head + ROLE.gap + r * (ROLE.row + ROLE.gap);
  return (
    <Diagram
      name="The roles and the stage each acts in"
      desc={`${ROLE_STAGES.map((c) => `${STAGES[c.stage]}: ${c.roles.join(', ')}`).join('; ')}.`}
      height={rowY(ROLE.deep)}
    >
      {ROLE_STAGES.map((c) => {
        const stacks = Math.ceil(c.roles.length / ROLE.deep);
        const w = (c.w - (stacks - 1) * ROLE.gap) / stacks;
        return (
          <g key={c.stage}>
            <Card x={c.x} y={ROLE.top} w={c.w} h={ROLE.head} title={STAGES[c.stage]} />
            {c.roles.map((role, i) => {
              const x = c.x + Math.floor(i / ROLE.deep) * (w + ROLE.gap);
              const r = i % ROLE.deep;
              return (
                <g key={role}>
                  <Line from={[x + w / 2, rowY(r) - ROLE.gap]} to={[x + w / 2, rowY(r)]} />
                  <Card x={x} y={rowY(r)} w={w} h={ROLE.row} lines={[role]} />
                </g>
              );
            })}
          </g>
        );
      })}
    </Diagram>
  );
}

// --- Sections ---

function Points({ children }: { children: ReactNode }) {
  return (
    <Box component="ul" sx={{ typography: 'h5', m: 0, pl: 4, '& li': { mb: 1.5 } }}>
      {children}
    </Box>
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
      <Points>
        <li>
          An AI coding agent can write a change in minutes. Knowing whether that change is right
          still takes a person hours.
        </li>
        <li>
          Watching an agent work is supervision, not delegation: the person&apos;s attention becomes
          the limit.
        </li>
        <li>
          An agent that says the tests pass has made a claim, not given evidence. A quick skim is
          thin cover for work nobody watched.
        </li>
        <li>
          The aim: hand over a backlog, come back to merged work, and be able to see why each merge
          was allowed.
        </li>
      </Points>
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
          before the work may move on.
        </Lead>
        <StageFlow />
        <Points>
          <li>A failed gate sends the work back a bounded number of times, then asks a person.</li>
          <li>
            A person is needed only when the work stops for a decision, or for the Merge click where
            automatic merging is not enabled.
          </li>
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
          <li>
            Each role is a separate agent with one job; reviewers marked (UI) run only when a change
            touches what users see.
          </li>
          <li>
            Each role has a default model. A settings file can give a role another model, or a pool
            of models to draw from.
          </li>
          <li>The draw is made by orch, never by an agent, once per job, and stays fixed.</li>
        </Points>
      </>
    ),
  },
  {
    title: 'The gates and the evidence',
    body: (
      <Points>
        <li>
          Verification is executed, not claimed: orch runs the repository&apos;s own checks itself
          and pins the result to one exact commit.
        </li>
        <li>
          Review verdicts are recorded against that commit; a blocking finding sends the work back.
        </li>
        <li>
          Approval comes from a separate approver, for the current commit, with the verification
          still valid.
        </li>
        <li>
          CI, the automated checks on GitHub, must pass for the exact commit that was approved.
        </li>
        <li>
          The merge happens only at that verified commit, and counts only once a second read
          confirms it.
        </li>
      </Points>
    ),
  },
  {
    title: 'Day to day',
    body: (
      <Points>
        <li>File tickets: a title and acceptance criteria, into one local queue.</li>
        <li>
          Run orch start in a terminal. The controller takes the next ready ticket, runs it through
          every stage, and moves on to the next.
        </li>
        <li>Open the dashboard to see the queue, each job&apos;s stage, and its evidence.</li>
        <li>
          Answer the &quot;needs you&quot; items on Home: a decision the work stopped for, such as a
          policy change to accept, or a merge left to a person.
        </li>
        <li>Everything else proceeds without you.</li>
      </Points>
    ),
  },
  // Its body is `Results`, which the page keeps mounted so that it reads only once.
  { title: RESULTS_TITLE, body: null },
  {
    title: 'What it deliberately does not do',
    body: (
      <>
        <Points>
          <li>
            Uncoordinated parallelism: one controller per repository; more work in flight is added
            only in measured steps that keep every gate.
          </li>
          <li>Live steering: orch never messages a running session.</li>
          <li>Cloud or daemon: nothing is hosted, and nothing runs after the command exits.</li>
          <li>Team sync: the queue is one person&apos;s, local and single-user.</li>
          <li>
            More AI-judged reviewers: another opinion is not evidence; prove it in code instead.
          </li>
          <li>Gate-skipping flags: no option bypasses a gate, for speed or otherwise.</li>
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
        <Lead>New work is taken on only when it does at least one of these.</Lead>
        <Points>
          <li>Proves more: more of what a merge rests on is executed or checked by code.</li>
          <li>Interrupts less: a person is needed for fewer decisions, or less often.</li>
          <li>Shows the receipt: the evidence behind a step or a merge is easier to see.</li>
          <li>Lowers intake friction: getting work into the queue is easier.</li>
          <li>
            Delivers more: more verified work per hour, measured, and never by running a gate less.
          </li>
          <li>
            Measured parallelism: more than one ticket of a repository in flight, one measured step
            at a time, with every gate kept.
          </li>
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
