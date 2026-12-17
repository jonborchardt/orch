/**
 * The slides of this module (ticket 0392), placed and grouped by `REGISTRY` in `slides.ts`: the lifecycle of a full job in four sections, what agents judge
 * against the rules orch enforces, and the questions the record answers for every change.
 * `what-it-records` links each row to one real change of the author's installation, shown only
 * where that job exists (`useExampleJob`); the pull request link is shown everywhere.
 */
import { Box, Link, Stack, TableCell, TableRow, Typography } from '@mui/material';

import { STAGES } from '../format.ts';
import { jobHref } from '../tabs.ts';
import { measure } from '../theme.ts';
import { EXAMPLE_JOB, useExampleJob } from '../tourReads.tsx';
import {
  Card,
  Columns,
  Diagram,
  Flow,
  Grid,
  Label,
  Panel,
  said,
  STAGE_ICON,
  type BoxSpec,
} from './diagram.tsx';
import { Treatment, type TreatmentKind } from './semantics.tsx';
import type { TourSlide } from './slides.ts';

// --- How it works ---

/** The kinds of step, each with its treatment and the words every box of it carries. */
const KINDS = {
  agent: { treatment: 'agentJudgment', line: 'agent work' },
  orchRun: { treatment: 'executedEvidence', line: 'executed by orch' },
  ciRun: { treatment: 'executedEvidence', line: 'executed on GitHub' },
  gate: { treatment: 'codeGate', line: 'integration gate' },
} as const satisfies Record<string, { treatment: TreatmentKind; line: string }>;

/** Four columns and four rows, one row per section; the path steps down between sections. */
const at = (col: number, row: number) => ({ x: 12 + col * 200, y: 40 + row * 100, w: 176, h: 56 });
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

/** The main path of a full job, in order: across, down, back, down, across. */
const PATH: BoxSpec[] = [
  { ...at(0, 0), icon: 'inbox', title: 'Ticket', lines: ['from the backlog'] },
  step(1, 0, STAGES.spec, STAGE_ICON.spec, 'agent'),
  step(2, 0, 'Spec challenge', 'question', 'agent'),
  step(2, 1, STAGES.build, STAGE_ICON.build, 'agent'),
  step(3, 1, 'Verify', 'terminal', 'orchRun'),
  step(3, 2, STAGES.simplify, STAGE_ICON.simplify, 'agent'),
  step(2, 2, STAGES.review, STAGE_ICON.review, 'agent'),
  step(1, 2, STAGES.approve, STAGE_ICON.approve, 'agent'),
  step(1, 3, STAGES.pr, STAGE_ICON.pr, 'gate'),
  step(2, 3, STAGES.ci, STAGE_ICON.ci, 'ciRun'),
  step(3, 3, 'Verified merge', 'merge', 'gate'),
];
const PERSON: BoxSpec = {
  ...at(0, 1),
  icon: 'person',
  title: 'Human decision',
  lines: ['a person decides'],
  dashed: true,
  treatment: 'humanDecision',
};

/** The four sections: a frame around each row's boxes and its name above it. */
const SECTIONS: {
  name: string;
  frame: [x: number, y: number, w: number];
  at: [number, number];
  anchor: 'start' | 'end';
}[] = [
  { name: 'Specify', frame: [8, 36, 584], at: [12, 22], anchor: 'start' },
  { name: 'Build and verify', frame: [408, 136, 384], at: [788, 124], anchor: 'end' },
  { name: 'Review', frame: [208, 236, 584], at: [788, 224], anchor: 'end' },
  { name: 'Deliver', frame: [208, 336, 584], at: [788, 324], anchor: 'end' },
];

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

/** The one rework drawn inside the sections: review back to build. */
const REVIEW_REWORK = ['Blocking review finding →', 'builder responds → review again'];
/** The other ways back, drawn around the four sections: over the top and under the bottom. */
const OTHER_REWORK: { label: string; points: [number, number][]; at: [number, number] }[] = [
  {
    label: 'rework: changes requested',
    points: [
      [500, 40],
      [500, 28],
      [300, 28],
      [300, 40],
    ],
    at: [400, 16],
  },
  {
    label: 'rework: CI failed, one re-run, then repair',
    points: [
      [520, 396],
      [520, 406],
      [797, 406],
      [797, 108],
      [560, 108],
      [560, 140],
    ],
    at: [640, 420],
  },
];
const EXIT = ['any stage: retry budget spent', 'or a decision is needed'];

function Lifecycle() {
  return (
    <Diagram
      name="The lifecycle of a full job in four sections, from ticket to verified merge"
      desc={
        `${SECTIONS.map((s) => s.name).join(', then ')}. ` +
        `${PATH.map((b) => `${b.title ?? ''} (${(b.lines ?? []).join(' ')})`).join(', then ')}. ` +
        `Sent back: Review to Build (${REVIEW_REWORK.join(' ')}); Spec challenge to Spec ` +
        `(${OTHER_REWORK[0]?.label ?? ''}); CI to Build (${OTHER_REWORK[1]?.label ?? ''}). ` +
        `${said(PERSON)}: ${EXIT.join(' ')}.`
      }
      height={430}
      capped={false}
    >
      {OTHER_REWORK.map((r) => (
        <g key={r.label}>
          <Flow points={r.points} tone="error" />
          <Label x={r.at[0]} y={r.at[1]} lines={[r.label]} anchor="middle" />
        </g>
      ))}
      {SECTIONS.map((s) => (
        <g key={s.name}>
          {/* A path, not a rect: a rect in a diagram is a box with an icon. */}
          <path
            d={`M ${String(s.frame[0])} ${String(s.frame[1])} h ${String(s.frame[2])} v 64 h ${String(-s.frame[2])} Z`}
            fill="none"
            stroke="currentColor"
            strokeOpacity={0.3}
          />
          <Box
            component="text"
            x={s.at[0]}
            y={s.at[1]}
            textAnchor={s.anchor}
            dominantBaseline="central"
            sx={{ typography: 'subtitle1' }}
          >
            {s.name}
          </Box>
        </g>
      ))}
      {PATH.slice(1).map((b, i) => {
        const from = PATH[i];
        return from && <Flow key={said(b)} points={leg(from, b)} />;
      })}
      <Flow
        points={[
          [500, 240],
          [500, 196],
        ]}
        tone="error"
      />
      <Label x={490} y={210} lines={REVIEW_REWORK} anchor="end" />
      <Flow
        points={[
          [396, 152],
          [192, 152],
        ]}
        dashed
        tone="warning"
      />
      <Label x={296} y={168} lines={EXIT} anchor="middle" />
      {[...PATH, PERSON].map((b) => (
        <Card key={said(b)} {...b} small />
      ))}
    </Diagram>
  );
}

function Legend() {
  return (
    <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 2 }}>
      <Treatment kind="agentJudgment" label="Agent work" />
      <Treatment kind="executedEvidence" label="Executed check" />
      <Treatment kind="codeGate" label="Code-enforced gate" />
      <Treatment kind="blocking" label="Rework: sent back" />
      <Treatment kind="humanDecision" label="Human decision" />
    </Stack>
  );
}

// --- More than a prompt ---

const AUTHORITY: { who: string; kind: TreatmentKind; does: string }[] = [
  {
    who: 'Agents',
    kind: 'agentJudgment',
    does: 'Propose the spec, write code, raise findings, and recommend approval.',
  },
  {
    who: 'orch',
    kind: 'codeGate',
    does: 'Checks that the required evidence exists, applies to the right commit, and permits the next step.',
  },
  {
    who: 'People',
    kind: 'humanDecision',
    does: "Set intent and policy, accept policy changes, resolve exceptions, and merge a change the repository's review check holds for a person.",
  },
];

const RULES: [rule: string, how: string][] = [
  [
    'Verification must run.',
    'In a full job with local verification, orch requires a passing check it executed at the exact commit being verified.',
  ],
  [
    'Review applies to a commit.',
    'A new code commit invalidates review and approval, so the change goes back through both. A clean merge of the base is an exception.',
  ],
  [
    'Policy changes require human acceptance.',
    "orch reads policy from the merge base. Editing factory.json on the job branch leaves that job's checks in place and prevents approval until a person accepts the policy change.",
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
            <Typography data-authority={a.who}>{a.does}</Typography>
          </Panel>
        ))}
      </Columns>
      <Typography variant="h5" component="h3" sx={{ mt: 3, mb: 1 }}>
        Three rules orch enforces
      </Typography>
      <Columns count={RULES.length}>
        {RULES.map(([rule, how], i) => (
          <Panel key={rule}>
            <Typography data-rule={String(i + 1)}>
              <strong>
                {String(i + 1)}. {rule}
              </strong>{' '}
              {how}
            </Typography>
          </Panel>
        ))}
      </Columns>
    </>
  );
}

// --- What it records ---

/** The one real change behind the "example" links, on the author's installation. */
const EXAMPLE = {
  ticket: '#/tickets/355',
  decided: 'job-7dbd59f9',
  pr: 'https://github.com/jonborchardt/orch/pull/281',
  later: '#/tickets/366',
} as const;

/** The questions the record answers, where to look for each, and where the example is. */
const RECORD: [question: string, where: string, example: string][] = [
  [
    'What was asked for?',
    'The ticket as it stood when the work started, its acceptance criteria, and whether a person or an agent filed it',
    EXAMPLE.ticket,
  ],
  [
    'Why this work, now?',
    'Dependencies, rank and priority, and the queue rule that picked it',
    '#/tickets',
  ],
  [
    'Who worked on it?',
    'Each role and the model drawn for it, fixed for the job',
    jobHref(EXAMPLE_JOB, 'Events'),
  ],
  [
    'What was planned, and who challenged it?',
    "The specification, the challenger's verdict and objections, and how each was answered",
    jobHref(EXAMPLE_JOB, 'Spec'),
  ],
  [
    'What changed?',
    'Every commit, with every artifact, review and check tied to the commit it describes',
    jobHref(EXAMPLE_JOB, 'Git'),
  ],
  [
    'What was actually run?',
    'Each check orch executed, with its command, exit code, duration, log, commit and policy; CI results for each commit',
    jobHref(EXAMPLE_JOB, 'Verification'),
  ],
  [
    'What did reviewers object to?',
    "Each reviewer's findings and verdict in every round, and the builder's answer to every blocking finding",
    jobHref(EXAMPLE_JOB, 'Findings'),
  ],
  [
    'Why was it approved?',
    "The approver's rationale and a checklist of the ticket's acceptance criteria",
    jobHref(EXAMPLE_JOB, 'Decision'),
  ],
  [
    'What did a person decide?',
    'Every stop with its reason, the choices offered and the one taken, and policy changes a person accepted',
    jobHref(EXAMPLE.decided, 'Events'),
  ],
  [
    'Was the merged code the checked code?',
    'The verified commit, the merge commit, both trees and whether they match, and a receipt on the pull request',
    EXAMPLE.pr,
  ],
  [
    'What happened afterwards?',
    'Later fixes linked back to the change they correct, and follow-up work linked to the job that filed it',
    EXAMPLE.later,
  ],
];

function Records() {
  // Dashboard links only where this installation has the example job; the PR link always.
  const here = useExampleJob();
  return (
    <>
      <Grid
        name="Tracing a merged change back to the ticket"
        columns={['Question', 'Where to look', 'Example']}
        whole="Example"
      >
        {RECORD.map(([question, where, example]) => (
          <TableRow key={question}>
            <TableCell component="th" scope="row">
              {question}
            </TableCell>
            <TableCell>{where}</TableCell>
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
      <Typography sx={{ my: 2, maxWidth: measure }} data-line="record">
        The dashboard records the model assigned to each role. It has no independent confirmation of
        the model that ran. You can cross-check the local record against Git and GitHub. The record
        is unsigned.
      </Typography>
    </>
  );
}

export const HOW: TourSlide[] = [
  {
    id: 'how-it-works',
    title: 'A full job moves forward when each stage meets its requirements',
    body: (
      <>
        <Lifecycle />
        <Legend />
        <Typography sx={{ my: 2, maxWidth: measure }} data-line="variants">
          A fast job uses Build, PR, and CI. With CI-authoritative verification, the PR and CI run
          before review. With preReviewChecks, only the named fast checks must pass before review
          and the full suite runs after approval.
        </Typography>
      </>
    ),
  },
  {
    id: 'more-than-a-prompt',
    title: 'Agents make judgments. orch enforces the rules for moving forward.',
    body: (
      <>
        <Authority />
        <Typography sx={{ my: 2, maxWidth: measure }} data-line="installed">
          The installed version of orch enforces these rules, including when orch is building a
          newer version of itself.
        </Typography>
      </>
    ),
  },
  {
    id: 'what-it-records',
    title: 'You can trace a merged change back to the ticket',
    body: <Records />,
  },
];
