/**
 * The How group (ticket 0392): the lifecycle of a full job with what orch requires at each step,
 * what agents judge against what code enforces, and what the record holds for every change.
 * `what-it-records` links each row to one real change of the author's installation, shown only
 * where that job exists (`useExampleJob`); the pull request link is the Tour's one link out.
 */
import {
  Link,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import type { ReactNode } from 'react';

import { STAGES } from '../format.ts';
import { jobHref } from '../tabs.ts';
import { EXAMPLE_JOB, useExampleJob } from '../tourReads.tsx';
import {
  Card,
  Columns,
  Diagram,
  Flow,
  Label,
  Lead,
  Panel,
  said,
  STAGE_ICON,
  type BoxSpec,
} from './diagram.tsx';
import { Treatment, type TreatmentKind } from './semantics.tsx';
import type { TourSlide } from './slides.ts';

// --- How it works ---

/** The three kinds of step, each with its treatment and the words every box of it carries. */
const KINDS = {
  agent: { treatment: 'agentJudgment', line: 'agent work', legend: 'Implementation: agent work' },
  orchRun: {
    treatment: 'executedEvidence',
    line: 'executed by orch',
    legend: 'Verification: executed, not claimed',
  },
  ciRun: {
    treatment: 'executedEvidence',
    line: 'executed on GitHub',
    legend: 'Verification: executed, not claimed',
  },
  gate: {
    treatment: 'codeGate',
    line: 'integration gate',
    legend: 'Integration: code-enforced gate',
  },
} as const satisfies Record<string, { treatment: TreatmentKind; line: string; legend: string }>;

/** Four boxes to a row; the path runs right, back left along the second row, then right again. */
const GRID = { x: 12, pitch: 200, w: 176, h: 60, rows: [40, 146, 252] };
const at = (col: number, row: number) => ({
  x: GRID.x + col * GRID.pitch,
  y: GRID.rows[row] ?? 0,
  w: GRID.w,
  h: GRID.h,
});
const step = (
  col: number,
  row: number,
  title: string,
  icon: BoxSpec['icon'],
  kind: keyof typeof KINDS,
): BoxSpec => ({
  ...at(col, row),
  icon,
  title,
  lines: [KINDS[kind].line],
  treatment: KINDS[kind].treatment,
});

/** The main path of a full job, in order. Verify is orch's own run, not a stage. */
const PATH: BoxSpec[] = [
  { ...at(0, 0), icon: 'inbox', title: 'Ticket', lines: ['from the backlog'] },
  step(1, 0, STAGES.spec, STAGE_ICON.spec, 'agent'),
  step(2, 0, 'Spec challenge', 'question', 'agent'),
  step(3, 0, STAGES.build, STAGE_ICON.build, 'agent'),
  step(3, 1, 'Verify', 'terminal', 'orchRun'),
  step(2, 1, STAGES.simplify, STAGE_ICON.simplify, 'agent'),
  step(1, 1, STAGES.review, STAGE_ICON.review, 'agent'),
  step(0, 1, STAGES.approve, STAGE_ICON.approve, 'agent'),
  step(0, 2, STAGES.pr, STAGE_ICON.pr, 'gate'),
  step(1, 2, STAGES.ci, STAGE_ICON.ci, 'ciRun'),
  step(2, 2, 'Verified merge', 'merge', 'gate'),
];
const PERSON: BoxSpec = {
  ...at(3, 2),
  icon: 'person',
  title: 'A person decides',
  lines: ['human decision'],
  dashed: true,
  treatment: 'humanDecision',
};

/** From the middle of one box's edge to the next box's facing edge. */
function leg(from: BoxSpec, to: BoxSpec): [number, number][] {
  if (from.y !== to.y) {
    const x = from.x + from.w / 2;
    return [
      [x, from.y + from.h],
      [x, to.y],
    ];
  }
  const y = from.y + from.h / 2;
  return from.x < to.x
    ? [
        [from.x + from.w, y],
        [to.x, y],
      ]
    : [
        [from.x, y],
        [to.x + to.w, y],
      ];
}

/** The rework arrows, each said in words, and the one way out to a person. */
const REWORK: {
  label: string;
  points: [number, number][];
  at: [number, number];
}[] = [
  {
    label: 'rework: changes requested',
    points: [
      [500, 40],
      [500, 24],
      [300, 24],
      [300, 40],
    ],
    at: [400, 12],
  },
  {
    label: 'rework: blocking findings',
    points: [
      [340, 146],
      [340, 126],
      [652, 126],
      [652, 100],
    ],
    at: [496, 114],
  },
  {
    label: 'rework: scope gap',
    points: [
      [100, 146],
      [100, 126],
      [260, 126],
      [260, 100],
    ],
    at: [180, 114],
  },
  {
    label: 'rework: CI failed, one re-run, then repair',
    points: [
      [300, 312],
      [300, 328],
      [796, 328],
      [796, 70],
      [788, 70],
    ],
    at: [548, 342],
  },
];
const EXIT = 'any stage: budget spent or a decision needed';

function Lifecycle() {
  return (
    <Diagram
      name="The lifecycle of a full job, from ticket to verified merge"
      desc={
        `${PATH.map((b) => `${b.title ?? ''} (${(b.lines ?? []).join(' ')})`).join(', then ')}. ` +
        'Sent back: Spec challenge to Spec (rework: changes requested); Review to Build ' +
        '(rework: blocking findings); Approve to Spec (rework: scope gap); CI to Build ' +
        '(rework: CI failed, one re-run, then repair). ' +
        `${said(PERSON)}: ${EXIT}.`
      }
      height={356}
    >
      {PATH.slice(1).map((b, i) => {
        const from = PATH[i];
        return from && <Flow key={said(b)} points={leg(from, b)} />;
      })}
      {REWORK.map((r) => (
        <g key={r.label}>
          <Flow points={r.points} tone="error" />
          <Label x={r.at[0]} y={r.at[1]} lines={[r.label]} anchor="middle" />
        </g>
      ))}
      <Flow
        points={[
          [700, 206],
          [700, 248],
        ]}
        dashed
        tone="warning"
      />
      <Label x={692} y={228} lines={[EXIT]} anchor="end" />
      {[...PATH, PERSON].map((b) => (
        <Card key={said(b)} {...b} small />
      ))}
    </Diagram>
  );
}

function Legend() {
  const kinds = [...new Map(Object.values(KINDS).map((k) => [k.treatment, k.legend]))];
  return (
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 2 }}>
      {kinds.map(([treatment, legend]) => (
        <Treatment key={treatment} kind={treatment} label={legend} />
      ))}
      <Treatment kind="blocking" label="Rework: sent back" />
      <Treatment kind="humanDecision" label="A person decides" />
    </Stack>
  );
}

/** Per step: what is produced, by whom, and what orch requires before the work moves on. */
const STEPS: [step: string, produces: string, by: string, requires: string][] = [
  [
    STAGES.spec,
    'the specification and its challenge',
    'spec writer, spec challenger',
    "a passing challenge verdict bound to the spec's content hash",
  ],
  [
    STAGES.build,
    'commits and a build report',
    'builder',
    'a passing verification run orch executed itself, bound to the commit, its tree and the policy fingerprint',
  ],
  [
    STAGES.simplify,
    'a simplification review and what was done with it',
    'simplifier, builder',
    'both reports registered against a clean commit with a valid verification run',
  ],
  [
    STAGES.review,
    'one review per reviewer and the consolidated findings',
    'security, correctness and code-quality reviewers',
    'every required verdict bound to one commit, which only clean base merges may follow; no blocking finding',
  ],
  [
    STAGES.approve,
    'the decision, with its rationale and checklist',
    'approver',
    'an approval bound to that commit, which only clean base merges may follow; verification still valid',
  ],
  [
    STAGES.pr,
    'the pushed branch and a draft pull request',
    'orch',
    'only clean base merges since the approval; the verification policy unchanged',
  ],
  [
    STAGES.ci,
    "GitHub's verdict on the pull request's checks",
    'GitHub',
    'the checks passed for the delivered head',
  ],
  [
    'Verified merge',
    'the merge record and a receipt on the pull request',
    'orch',
    'the merged head is the verified commit; a second read confirms the merge',
  ],
];
const STEP_COLUMNS = ['Step', 'Produces', 'By', 'orch requires before progress'];

/** A table whose cells wrap anywhere to fit a narrow screen; the `whole` column never breaks. */
function Grid({
  name,
  columns,
  whole,
  children,
}: {
  name: string;
  columns: string[];
  whole?: string;
  children: ReactNode;
}) {
  return (
    <TableContainer sx={{ my: 2 }}>
      <Table size="small" aria-label={name} sx={{ '& td, & th': { overflowWrap: 'anywhere' } }}>
        <TableHead>
          <TableRow>
            {columns.map((c) => (
              <TableCell key={c} sx={c === whole ? { whiteSpace: 'nowrap' } : undefined}>
                {c}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>{children}</TableBody>
      </Table>
    </TableContainer>
  );
}

function Steps() {
  return (
    <Grid name="What each step produces and requires" columns={STEP_COLUMNS}>
      {STEPS.map(([name, ...cells]) => (
        <TableRow key={name}>
          <TableCell component="th" scope="row">
            {name}
          </TableCell>
          {cells.map((cell) => (
            <TableCell key={cell}>{cell}</TableCell>
          ))}
        </TableRow>
      ))}
    </Grid>
  );
}

// --- More than a prompt ---

const AUTHORITY: { who: string; kind: TreatmentKind; does: string[] }[] = [
  {
    who: 'Agent judgment',
    kind: 'agentJudgment',
    does: [
      'proposes a specification',
      'writes code',
      'reviews',
      'raises findings',
      'explains decisions',
      'recommends approval',
    ],
  },
  {
    who: 'orch enforcement',
    kind: 'codeGate',
    does: [
      'checks legal transitions',
      'requires registered artifacts',
      'validates evidence identity and validity',
      'requires recorded verdicts and finding answers',
      'executes repository verification',
      'refuses disallowed delivery',
      'confirms the merge outcome',
    ],
  },
  {
    who: 'Human authority',
    kind: 'humanDecision',
    does: [
      'defines intent',
      'authorizes policy changes',
      'accepts requested evidence',
      'resolves exceptions',
      'sets the assurance policy',
    ],
  },
];

/** Three things an agent cannot do: what it would try, and the one sentence of why not. */
const CANNOT: [attempt: string, why: string][] = [
  [
    'Say the tests passed',
    'completing a build requires a passing verification run that orch executed itself at that exact commit',
  ],
  [
    'Change code after review or approval',
    'reviews and approval are tied to the commit they examined, and any new commit other than a clean merge of the base invalidates them, so the work has to be reviewed and approved again',
  ],
  [
    'Loosen its own checks',
    'the policy is read from the merge base, so editing factory.json on the branch changes nothing that runs, and approval is refused until a person accepts the change',
  ],
];

function Authority() {
  return (
    <>
      <Columns count={AUTHORITY.length}>
        {AUTHORITY.map((a) => (
          <Panel key={a.who}>
            <Typography component="h3" sx={{ mb: 1 }}>
              <Treatment kind={a.kind} label={a.who} />
            </Typography>
            <Typography data-authority={a.who}>{a.does.join(' · ')}</Typography>
          </Panel>
        ))}
      </Columns>
      <Typography variant="h5" component="h3" sx={{ mt: 3 }}>
        Three things an agent cannot do
      </Typography>
      <Columns count={CANNOT.length}>
        {CANNOT.map(([attempt, why], i) => (
          <Panel key={attempt}>
            <Typography data-cannot={String(i + 1)}>
              <strong>
                {String(i + 1)}. {attempt}:
              </strong>{' '}
              {why}.
            </Typography>
          </Panel>
        ))}
      </Columns>
    </>
  );
}

// --- What it records ---

/** The one real change behind the "example" links, on the author's installation. */
export const EXAMPLE = {
  ticket: '#/tickets/355',
  decided: 'job-7dbd59f9',
  pr: 'https://github.com/jonborchardt/orch/pull/281',
  later: '#/tickets/366',
} as const;

/** The questions an executive asks, what is recorded for each, and where the example is. */
const RECORD: [question: string, recorded: string, example: string][] = [
  [
    'What was asked for?',
    'the ticket as it stood when the work started, its acceptance criteria, and whether a person or an agent filed it',
    EXAMPLE.ticket,
  ],
  [
    'Why this work, now?',
    'dependencies, rank and priority, and the queue rule that picked it',
    '#/tickets',
  ],
  [
    'Who worked on it?',
    'each role and the model drawn for it, fixed for the job',
    jobHref(EXAMPLE_JOB, 'Events'),
  ],
  [
    'What was planned, and who challenged it?',
    "the specification, the challenger's verdict and objections, and how each was answered",
    jobHref(EXAMPLE_JOB, 'Spec'),
  ],
  [
    'What changed?',
    'every commit, with every artifact, review and check tied to the commit it describes',
    jobHref(EXAMPLE_JOB, 'Git'),
  ],
  [
    'What was actually run?',
    'each check orch executed, with its command, exit code, duration, log, commit and policy; CI results for each commit',
    jobHref(EXAMPLE_JOB, 'Verification'),
  ],
  [
    'What did reviewers object to?',
    "each reviewer's findings and verdict in every round, and the builder's answer to every blocking finding",
    jobHref(EXAMPLE_JOB, 'Findings'),
  ],
  [
    'Why was it approved?',
    "the approver's rationale and a checklist of the ticket's acceptance criteria",
    jobHref(EXAMPLE_JOB, 'Decision'),
  ],
  [
    'What did a person decide?',
    'every stop with its reason, the choices offered and the one taken, and policy changes a person accepted',
    jobHref(EXAMPLE.decided, 'Events'),
  ],
  [
    'Was the merged code the checked code?',
    'the verified commit, the merge commit, both trees and whether they match, and a receipt on the pull request',
    EXAMPLE.pr,
  ],
  [
    'What happened afterwards?',
    'later fixes linked back to the change they correct, and follow-up work linked to the job that filed it',
    EXAMPLE.later,
  ],
];
const RECORD_COLUMNS = ['Question', 'What is recorded', 'Example'];

/** How far each part of the record can be trusted: four classes, each said in words. */
const CLASSES: { name: string; kind: TreatmentKind; holds: string }[] = [
  {
    name: 'Recorded',
    kind: 'executedEvidence',
    holds: 'written when it happened: verdicts, checks, decisions, the merge',
  },
  {
    name: 'Reconstructable',
    kind: 'codeGate',
    holds:
      'derived from the record and Git: what changed between review rounds, whether a check still holds',
  },
  {
    name: 'Inferred',
    kind: 'inferred',
    holds: 'which earlier change caused a later defect, from git blame; not confirmed',
  },
  {
    name: 'Not captured',
    kind: 'unavailable',
    holds:
      "a model's reasoning, old versions of a rewritten specification, and which model actually ran",
  },
];

function Records() {
  // Dashboard links only where this installation has the example job; the PR link always.
  const here = useExampleJob();
  return (
    <>
      <Grid name="What orch records for every change" columns={RECORD_COLUMNS} whole="Example">
        {RECORD.map(([question, recorded, example]) => (
          <TableRow key={question}>
            <TableCell component="th" scope="row">
              {question}
            </TableCell>
            <TableCell>{recorded}</TableCell>
            <TableCell sx={{ whiteSpace: 'nowrap' }}>
              {(here || example === EXAMPLE.pr) && (
                <Link
                  href={example}
                  aria-label={`example: ${question}${example === EXAMPLE.pr ? ' (pull request on GitHub, opens in a new tab)' : ''}`}
                  {...(example === EXAMPLE.pr && { target: '_blank', rel: 'noopener' })}
                >
                  example
                </Link>
              )}
            </TableCell>
          </TableRow>
        ))}
      </Grid>
      <Columns count={CLASSES.length}>
        {CLASSES.map((c) => (
          <Panel key={c.name}>
            <Typography component="h3" sx={{ mb: 1 }}>
              <Treatment kind={c.kind} label={c.name} />
            </Typography>
            <Typography data-class={c.name}>{c.holds}</Typography>
          </Panel>
        ))}
      </Columns>
      <Lead>
        The record is traceable: it is local and readable in the dashboard, and it can be
        cross-checked against Git and GitHub. It is not signed or tamper-proof.
      </Lead>
    </>
  );
}

export const HOW: TourSlide[] = [
  {
    id: 'how-it-works',
    title: 'Every step produces evidence, and orch checks that evidence before the work moves on.',
    takeaway: 'A normal full job:',
    body: (
      <>
        <Lifecycle />
        <Legend />
        <Steps />
        <Typography sx={{ my: 2 }} data-line="variants">
          Not every ticket takes this path. Verification is local-authoritative, as drawn, or
          CI-authoritative, which runs pr and ci before review and is what orch&apos;s own
          repository uses. A fast job runs only build, pr and ci. UI reviewers join when a changed
          file matches a pattern and are not required by the gate. A ticket can list acceptance
          items: evidence a person accepts before the merge.
        </Typography>
      </>
    ),
  },
  {
    id: 'more-than-a-prompt',
    title: 'Agents make judgments. Code enforces the required evidence and progression rules.',
    body: (
      <>
        <Authority />
        <Typography sx={{ my: 2 }} data-line="installed">
          The gates are the installed orch, not the job&apos;s branch, so they are enforced even
          while orch builds a newer version of itself.
        </Typography>
        <Lead>
          Code doesn&apos;t decide whether the software is correct. It decides whether the required
          judgments and checks exist, are bound to the right commit, and weren&apos;t skipped. In a
          full job, a deleted test is flagged for the reviewers, not refused.
        </Lead>
      </>
    ),
  },
  {
    id: 'what-it-records',
    title: 'Every change leaves a record you can follow from the request to the merged code.',
    takeaway: 'For each change, orch keeps:',
    body: <Records />,
  },
];
