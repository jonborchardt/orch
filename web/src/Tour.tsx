/**
 * Tour (ticket 0348, `#/tour`): a guided walkthrough of orch for an audience, one section per
 * screen. It explains and never operates: static text and three static diagrams, nothing read
 * from `/api`, and nothing that names a repository, job, ticket, or person. The roles, gates,
 * and non-goals are prose (web/ cannot import `src/core`): `docs/workflow.md` and
 * `docs/decisions/2026-11-24-positioning-and-non-goals.md` are the sources to keep it true to.
 */
import { Box, Button, Stack, Typography } from '@mui/material';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import type { StepId } from '../../src/server/types.ts';
import { STAGES } from './Help.tsx';

/** A diagram: an image named by its `<title>` and described, in full, by its `<desc>`. */
function Diagram({
  id,
  name,
  desc,
  width,
  height,
  children,
}: {
  id: string;
  name: string;
  desc: string;
  width: number;
  height: number;
  children: ReactNode;
}) {
  return (
    <Box
      component="svg"
      role="img"
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      aria-labelledby={`${id}-name`}
      aria-describedby={`${id}-desc`}
      // Text and strokes take the scheme's text colour; the type scales with the drawing.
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
  { name: 'CLI', does: 'orch: every command and gate', x: 20, y: 20 },
  { name: 'Controller', does: 'orch start: works the queue', x: 380, y: 20 },
  { name: 'Claude Code', does: 'agents write and review', x: 740, y: 20 },
  { name: 'Dashboard', does: 'orch ui: watch and decide', x: 20, y: 220 },
  { name: 'SQLite', does: 'the one local record', x: 380, y: 220 },
  { name: 'Git', does: 'a branch and worktree per job', x: 740, y: 120 },
  { name: 'GitHub', does: 'pull request, CI, merge', x: 740, y: 220 },
] as const;
const PART = { w: 240, h: 60 };
const LINKS: [from: [number, number], to: [number, number]][] = [
  [
    [260, 50],
    [380, 50],
  ], // CLI starts the controller
  [
    [140, 80],
    [380, 235],
  ], // CLI records in SQLite
  [
    [260, 250],
    [380, 250],
  ], // Dashboard reads SQLite
  [
    [500, 80],
    [500, 220],
  ], // Controller reads and records
  [
    [620, 50],
    [740, 50],
  ], // Controller starts Claude Code
  [
    [620, 65],
    [740, 150],
  ], // Controller works in Git
  [
    [600, 80],
    [740, 250],
  ], // Controller delivers to GitHub
];

function Architecture() {
  return (
    <Diagram
      id="tour-architecture"
      name="The seven parts of orch"
      desc={
        `${PARTS.map((p) => `${p.name} (${p.does})`).join('; ')}. ` +
        'The CLI starts the controller; the CLI, the controller, and the dashboard share the ' +
        'SQLite record; the controller starts Claude Code, works in Git, and delivers to GitHub.'
      }
      width={1000}
      height={300}
    >
      {LINKS.map(([from, to]) => (
        <Line key={`${String(from)}-${String(to)}`} from={from} to={to} />
      ))}
      {PARTS.map((p) => (
        <Card key={p.name} x={p.x} y={p.y} {...PART} title={p.name} lines={[p.does]} />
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
  ci: ['CI passes for', 'the exact head'],
};
const FLOW = [
  ...(Object.keys(GATES) as (keyof typeof GATES)[]).map((id) => ({
    label: STAGES[id],
    gate: GATES[id],
  })),
  { label: 'Merged', gate: [] },
];
const NEEDS_HUMAN = 'Needs human: any stage can stop and wait for a person to decide';
const PERSON_MERGE = ['A person clicks Merge', 'where auto-merge is off'];
const STEP = { pitch: 125, w: 110, h: 44, x: 7.5, y: 10 };

function StageFlow() {
  const x = (i: number) => STEP.x + i * STEP.pitch;
  const mid = STEP.y + STEP.h / 2;
  return (
    <Diagram
      id="tour-stages"
      name="The stages from ticket to merged change"
      desc={
        `${FLOW.map((s) => (s.gate.length ? `${s.label} (gate: ${s.gate.join(' ')})` : s.label)).join(', then ')}. ` +
        `${NEEDS_HUMAN}. ${PERSON_MERGE.join(' ')}.`
      }
      width={1000}
      height={190}
    >
      {FLOW.map((s, i) => (
        <g key={s.label}>
          <Card x={x(i)} y={STEP.y} w={STEP.w} h={STEP.h} title={s.label} />
          {i > 0 && (
            <>
              <Line from={[x(i - 1) + STEP.w, mid]} to={[x(i), mid]} />
              <path d={`M ${String(x(i))} ${String(mid)} l -6 -4 v 8 z`} />
            </>
          )}
          {s.gate.map((line, row) => (
            <text key={line} x={x(i) + STEP.w / 2} y={78 + row * 20} textAnchor="middle">
              {line}
            </text>
          ))}
        </g>
      ))}
      <Card x={x(0)} y={120} w={x(5) + STEP.w - x(0)} h={56} lines={[NEEDS_HUMAN]} dashed />
      <Card x={x(6)} y={120} w={x(7) + STEP.w - x(6)} h={56} lines={PERSON_MERGE} dashed />
    </Diagram>
  );
}

// --- Roles ---

/** The roles of `ROLES` in src/core/roles.ts, under the stage each acts in. */
const ROLE_STAGES: { stage: Exclude<StepId, 'done'>; roles: string[] }[] = [
  { stage: 'spec', roles: ['spec-writer', 'spec-challenger'] },
  { stage: 'build', roles: ['builder', 'fast-builder (fast jobs)'] },
  { stage: 'simplify', roles: ['simplifier'] },
  {
    stage: 'review',
    roles: [
      'security',
      'correctness',
      'code-quality',
      'ui-design (UI)',
      'ux (UI)',
      'accessibility (UI)',
    ],
  },
  { stage: 'approve', roles: ['approver'] },
];
const ROLE = { pitch: 200, w: 180, x: 10, top: 10, head: 40, rowPitch: 40, row: 30 };

function Roles() {
  const rowY = (r: number) => ROLE.top + ROLE.head + 20 + r * ROLE.rowPitch;
  return (
    <Diagram
      id="tour-roles"
      name="The roles and the stage each acts in"
      desc={`${ROLE_STAGES.map((c) => `${STAGES[c.stage]}: ${c.roles.join(', ')}`).join('; ')}.`}
      width={1000}
      height={310}
    >
      {ROLE_STAGES.map((c, i) => {
        const x = ROLE.x + i * ROLE.pitch;
        return (
          <g key={c.stage}>
            <Card x={x} y={ROLE.top} w={ROLE.w} h={ROLE.head} title={STAGES[c.stage]} />
            {c.roles.map((role, r) => (
              <g key={role}>
                <Line
                  from={[x + ROLE.w / 2, r === 0 ? ROLE.top + ROLE.head : rowY(r - 1) + ROLE.row]}
                  to={[x + ROLE.w / 2, rowY(r)]}
                />
                <Card x={x} y={rowY(r)} w={ROLE.w} h={ROLE.row} lines={[role]} />
              </g>
            ))}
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
          Every ticket takes the same seven stages. Under each stage is its gate: what orch requires
          before the work may move on.
        </Lead>
        <StageFlow />
        <Points>
          <li>A failed gate sends the work back a bounded number of times, then asks a person.</li>
          <li>
            A person is needed at two points only: a decision an agent escalated, and the Merge
            click where automatic merging is not enabled.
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
        <li>CI must pass for the exact head that was approved.</li>
        <li>
          The merge happens only at the verified head, and counts only once a second read confirms
          it.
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
          Answer the &quot;needs you&quot; items on Home: a decision an agent escalated, a merge
          left to a person, a policy change to accept.
        </li>
        <li>Everything else proceeds without you.</li>
      </Points>
    ),
  },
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

export function TourPage() {
  const [index, setIndex] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const last = SECTIONS.length - 1;
  const section = SECTIONS[index];

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (step === 0 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      // The arrows belong to a text field while it has focus, and to Help while it is open.
      if (e.target instanceof Element && e.target.closest('input, textarea, select')) return;
      if (document.querySelector('[role="dialog"]')) return;
      setIndex((n) => Math.min(last, Math.max(0, n + step)));
    };
    window.addEventListener('keydown', on);
    return () => {
      window.removeEventListener('keydown', on);
    };
  }, [last]);

  // Focus stays on the button that was pressed; when there is none (an arrow key from the page,
  // or a button that just became disabled), it goes to the section's heading, never to the body.
  useEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body || (active as HTMLButtonElement).disabled) {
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
          disabled={index === last}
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
          // Focused by script only (never a tab stop), so it takes no focus ring.
          sx={{ outline: 'none' }}
        >
          {section.title}
        </Typography>
        {section.body}
      </Box>
    </Box>
  );
}
