/** The Why group: the slides carried over from ticket 0348 until ticket 0390's series replaces them. */
import {
  Diagram,
  Card,
  Chain,
  Lead,
  Line,
  MERGED,
  Point,
  Points,
  said,
  type BoxSpec,
} from './diagram.tsx';
import type { TourSlide } from './slides.ts';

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

export const WHY: TourSlide[] = [
  {
    id: 'problem',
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
    id: 'orch-is',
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
];
