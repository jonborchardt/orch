/** The How group: the slides carried over from ticket 0348 until ticket 0390's series replaces them. */
import type { StepId } from '../../../src/server/types.ts';
import { STAGES } from '../format.ts';
import type { IconName } from '../tourIcons.tsx';
import {
  across,
  Arrow,
  Card,
  Cards,
  Chain,
  Diagram,
  Lead,
  Line,
  MERGED,
  Point,
  Points,
  said,
  STAGE_ICON,
  STEP,
  type BoxSpec,
} from './diagram.tsx';
import type { TourSlide } from './slides.ts';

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

export const HOW: TourSlide[] = [
  {
    id: 'stage-flow',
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
    id: 'roles',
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
    id: 'records',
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
    id: 'gates',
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
];
