/**
 * The Boundaries and use group: the slides carried over from ticket 0348 until ticket 0390's
 * series replaces them. The results slide's body is `Results`, which the shell keeps mounted so
 * that it reads only once.
 */
import { RESULTS_TITLE } from '../Results.tsx';
import type { IconName } from '../tourIcons.tsx';
import {
  across,
  Card,
  Cards,
  Chain,
  Diagram,
  Lead,
  Line,
  Point,
  Points,
  said,
  STEP,
  TALL,
  type BoxSpec,
} from './diagram.tsx';
import type { TourSlide } from './slides.ts';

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

export const BOUNDARIES: TourSlide[] = [
  {
    id: 'day-to-day',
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
  { id: 'results', title: RESULTS_TITLE, body: null },
  {
    id: 'non-goals',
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
    id: 'next',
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
