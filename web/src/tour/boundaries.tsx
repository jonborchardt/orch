/**
 * The slides of this module (ticket 0395): where orch's guarantees end, what a person does to get
 * a ticket delivered, how the recorded draws changed the model pools, and what changes when
 * delivery is handed off; `REGISTRY` in `slides.ts` places and groups them. The model figures are the reference installation's, from `MODELS`,
 * labelled with their date; the dashboard links point at pages, never at one installation's items.
 */
import { Box, Link, Typography } from '@mui/material';
import type { ReactNode } from 'react';

import { measure } from '../theme.ts';
import type { IconName } from '../tourIcons.tsx';
import {
  Card,
  Columns,
  Diagram,
  Flow,
  Label,
  Lead,
  Line,
  Panel,
  Point,
  Points,
  said,
  type BoxSpec,
} from './diagram.tsx';
import { RateChart } from './RateChart.tsx';
import { MODELS } from './reference.ts';
import { Treatment } from './semantics.tsx';
import type { TourSlide } from './slides.ts';

/** A heading of the slide's prose, under the headline. */
function Heading({ children }: { children: ReactNode }) {
  return (
    <Typography variant="h5" component="h3" sx={{ mt: 3, mb: 1 }}>
      {children}
    </Typography>
  );
}

/** Panels side by side, each a heading and its content. */
function Sections({ sections }: { sections: [heading: string, content: ReactNode][] }) {
  return (
    <Columns count={sections.length}>
      {sections.map(([heading, content]) => (
        <Panel key={heading}>
          <Typography variant="h6" component="h3" gutterBottom>
            {heading}
          </Typography>
          {content}
        </Panel>
      ))}
    </Columns>
  );
}

// --- Where guarantees end ---

const GUARANTEES: { who: string; items: [text: string, icon: IconName][] }[] = [
  {
    who: 'Before merge',
    items: [
      [
        'orch checks that the required verification, review and approval evidence applies to the PR commit it is about to merge',
        'receipt',
      ],
      ['GitHub branch protection can require an up-to-date branch and additional checks', 'shield'],
      [
        "where the repository's review check in factory.json asks for a person, or has no answer for the verified commit, orch merges the change only through Merge on the dashboard",
        'person',
      ],
    ],
  },
  {
    who: 'After merge',
    items: [
      ['orch records the merge outcome', 'merge'],
      [
        'it compares the merged tree with the verified tree, and detects a mismatch after merge',
        'commit',
      ],
      [
        'a merge queue checks integration earlier: it tests the change with the latest base before the merge lands',
        'parallel',
      ],
    ],
  },
  {
    who: 'What you still own',
    items: [
      ['test coverage', 'terminal'],
      ['repository policy', 'doc'],
      ['GitHub configuration', 'sliders'],
      ['a deleted test: a full job flags it for reviewers and can still proceed', 'target'],
      ["a direct merge on GitHub, which follows GitHub's configured rules", 'person'],
    ],
  },
];

// --- Using orch ---

/** A kind of failure of docs/operations.md, in its row of the left column. */
const kind = (row: number, text: string, icon: BoxSpec['icon']): BoxSpec => ({
  x: 5,
  y: 5 + row * 42,
  w: 380,
  h: 34,
  icon,
  lines: [text],
  small: true,
});
/** The kinds retried within a budget. */
const RETRIED: BoxSpec[] = [
  kind(0, 'Review rejects the round', 'magnifier'),
  kind(1, 'CI fails', 'bolt'),
  kind(2, 'PR conflicts at merge', 'merge'),
  kind(3, 'Claude exits without moving the job', 'sparkle'),
  kind(4, 'CI pending, GitHub unreadable, merge waiting', 'hourglass'),
  kind(5, 'Controller interrupted', 'terminal'),
];
/** The one kind that goes straight to a person. */
const DECISION = kind(6, 'A decision only a person can make', 'question');
const BUDGET: BoxSpec = {
  x: 430,
  y: 99,
  w: 150,
  h: 56,
  icon: 'loop',
  lines: ['Recovered', 'within budget?'],
  small: true,
};
const CONTINUES: BoxSpec = {
  x: 615,
  y: 35,
  w: 180,
  h: 56,
  icon: 'checkCircle',
  lines: ['The factory', 'continues'],
  small: true,
  treatment: 'passing',
};
const STOPS: BoxSpec = {
  x: 615,
  y: 200,
  w: 180,
  h: 86,
  icon: 'person',
  lines: ['The ticket stops;', 'a person decides'],
  small: true,
  dashed: true,
  treatment: 'humanDecision',
};
const mid = (b: BoxSpec) => b.y + b.h / 2;
/** The vertical line the retried kinds join before their one arrow into the budget check. */
const BUS = { x: 405, top: 22, bottom: 232 };

function Failures() {
  return (
    <Diagram
      name="What happens when something goes wrong"
      desc={
        `Kinds of failure, each retried within its budget: ${RETRIED.map(said).join('; ')}. ` +
        `Then: ${said(BUDGET)} Yes: recovered within budget, so the factory continues ` +
        `(${said(CONTINUES)}). No: the ticket stops, so a person decides (${said(STOPS)}). ` +
        `${said(DECISION)}: straight to the stop.`
      }
      height={296}
    >
      {RETRIED.map((b) => (
        <Line key={said(b)} from={[b.x + b.w, mid(b)]} to={[BUS.x, mid(b)]} />
      ))}
      <Line from={[BUS.x, BUS.top]} to={[BUS.x, BUS.bottom]} />
      <Flow
        points={[
          [BUS.x, mid(BUDGET)],
          [BUDGET.x, mid(BUDGET)],
        ]}
      />
      <Flow
        points={[
          [BUDGET.x + BUDGET.w, mid(BUDGET)],
          [598, mid(BUDGET)],
          [598, mid(CONTINUES)],
          [CONTINUES.x, mid(CONTINUES)],
        ]}
      />
      <Flow
        points={[
          [598, mid(BUDGET)],
          [598, 230],
          [STOPS.x, 230],
        ]}
        dashed
        tone="warning"
      />
      <Flow
        points={[
          [DECISION.x + DECISION.w, mid(DECISION)],
          [STOPS.x, mid(DECISION)],
        ]}
        dashed
        tone="warning"
      />
      <Label x={604} y={104} lines={['Yes']} />
      <Label x={604} y={150} lines={['No']} />
      {[...RETRIED, DECISION, BUDGET, CONTINUES, STOPS].map((b) => (
        <Card key={said(b)} {...b} />
      ))}
    </Diagram>
  );
}

/** Where each part of a delivered ticket is, with a link to the page that lists it. */
const WALK: { name: string; text: string; links: [text: string, href: string][] }[] = [
  {
    name: 'Ticket and acceptance criteria',
    text: 'Tickets page: the ticket as written, its acceptance criteria, and the job that delivered it.',
    links: [['Tickets', '#/tickets']],
  },
  {
    name: 'Job verification and review',
    text: "A job's Verification and Findings tabs: each check orch ran at which commit, and every reviewer's findings by round.",
    links: [['Jobs', '#/jobs']],
  },
  {
    name: 'Merge receipt',
    text: 'The ticket page and the PR body: the verified commit, the merge commit, and whether the merged tree matched.',
    links: [['Tickets', '#/tickets']],
  },
];

function Using() {
  return (
    <>
      <Sections
        sections={[
          [
            '1. File the ticket.',
            <Typography key="file">
              Write the intended change and how I&apos;ll know it&apos;s done.
            </Typography>,
          ],
          [
            '2. Run orch start.',
            <Typography key="start">
              <code>orch start</code> picks eligible work and runs the configured workflow.
            </Typography>,
          ],
          [
            '3. Inspect the result.',
            <Typography key="inspect">
              Open the merged PR and see which commit was checked, what ran, and how the merge
              turned out.
            </Typography>,
          ],
        ]}
      />
      <Columns count={WALK.length}>
        {WALK.map((p) => (
          <Panel key={p.name}>
            <Typography variant="h6" component="h3">
              {p.name}
            </Typography>
            <Typography>{p.text}</Typography>
            {p.links.map(([text, href]) => (
              <Link key={href} href={href} sx={{ display: 'block', mt: 1 }}>
                {text}
              </Link>
            ))}
          </Panel>
        ))}
      </Columns>
      <Heading>When a job stops</Heading>
      <Typography sx={{ maxWidth: measure }} data-line="stops">
        orch shows why it stopped and which actions are available. Some stops require a judgment.
        Others are operational interruptions that still need work to make them recoverable.
      </Typography>
      <Box sx={{ border: 1, borderColor: 'warning.main', borderRadius: 1, p: 2, my: 2 }}>
        <Treatment kind="humanDecision" label="Escalation brief" />
        <Typography sx={{ mt: 1, maxWidth: measure }}>
          The reason the job stopped, plus one-click answers that are existing operations: retry the
          stage, resume at another, or close or split the ticket. Waiting stops are listed on the
          Home page.
        </Typography>
        <Link href="#/" sx={{ display: 'block', mt: 1 }}>
          Home page
        </Link>
      </Box>
      <Failures />
    </>
  );
}

// --- Delivery data ---

const [SONNET, HAIKU] = MODELS.reviewers;
/** `MODELS.roles` as the slide says them. */
const ROLES = 'Code-quality, UI design, UX and accessibility';
/** Reviewers in the order the slide compares them: the higher objection rate first. */
const REVIEWERS = [HAIKU, SONNET];

function DeliveryData() {
  return (
    <>
      <Heading>Reviewer objection rate</Heading>
      <Typography sx={{ maxWidth: measure }}>
        {ROLES} review, while both models were in the pool. Objections out of reviews.
      </Typography>
      <RateChart
        name="Reviewer objection rate"
        context={`Roles: ${ROLES}. Objections of reviews (percent)`}
        noun="reviews"
        rows={REVIEWERS.map((r) => ({ label: r.model, n: r.objections, of: r.reviews }))}
      />
      <Typography sx={{ my: 1, maxWidth: measure }} data-line="removed">
        The gap led me to remove {SONNET.model} from these reviewer pools. Objection rate measures
        how often reviewers raised issues. To judge review quality, I&apos;d look at which findings
        held up.
      </Typography>
      <Heading>Builder first-pass verification</Heading>
      <RateChart
        name="Builder first-pass verification"
        context="Builder jobs with a finished verification run whose first run passed (percent)"
        noun="jobs"
        rows={MODELS.builders.map((b) => ({ label: b.model, n: b.passed, of: b.verified }))}
      />
      <Typography sx={{ my: 1, maxWidth: measure }} data-line="builders">
        Both passed first verification at about the same rate, so I kept both in the pool.
      </Typography>
      <Heading>The pools I use now, and keep iterating</Heading>
      <Typography sx={{ maxWidth: measure }}>
        Each role draws from its pool. Adding a model to a pool is an experiment on real work; I
        take it out again when the record shows it doesn&apos;t help.
      </Typography>
      <Columns count={4}>
        {MODELS.pools.map(([role, pool]) => (
          <Typography key={role}>
            <strong>{role}</strong>: {pool}
          </Typography>
        ))}
      </Columns>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }} data-line="source">
        Source: my orch installation, snapshot {MODELS.takenAt}. Model pool changes are made by a
        person. <Link href="#/agents">Agents page</Link>
      </Typography>
    </>
  );
}

// --- What you can do ---

/** Each entry: the literal command or skill, its icon, and one line of what it gives a person. */
const CAN_DO: [entry: string, icon: IconName, line: string][] = [
  [
    '/log-todo',
    'pencil',
    'Files a ticket from your Claude session; from a terminal, orch ticket add files one and orch ticket show reads it.',
  ],
  [
    '/adopt',
    'branch',
    "Commits your checkout's changes to a seed branch, pushes it to origin, and files a ticket carrying them; its job reviews that code as new code.",
  ],
  [
    '/review-local',
    'magnifier',
    'Runs the simplifier and the reviewers over your uncommitted changes, applies their findings, and reviews a second time.',
  ],
  [
    'orch do <ticket>',
    'play',
    'Runs one ticket to its outcome; with --fast a new job has no spec, simplify, review or approval step.',
  ],
  [
    'orch start',
    'terminal',
    'Works the ready tickets in your terminal, one at a time by default; orch stop next ends it after the current ticket.',
  ],
  ['orch status', 'list', 'Shows each controller, its ticket and job, and what happens next.'],
  [
    'orch ui',
    'monitor',
    'Opens this dashboard, where a job page offers Merge, Request rework, Re-trigger CI and Cancel job, and the Repos page offers Stop next.',
  ],
  [
    'orch init --check',
    'checkCircle',
    'Says, without changing anything, whether a repository is ready for orch; --run also executes its checks.',
  ],
  ['orch doctor', 'shield', 'Checks the local environment: Node, Git, Claude Code and paths.'],
];

const reviewLocal = (
  <Box component="code" sx={{ whiteSpace: 'nowrap' }}>
    /review-local
  </Box>
);

function WhatYouCanDo() {
  return (
    <>
      <Lead>The commands and skills a person reaches for most, each with what it gives you.</Lead>
      <Points dense>
        {CAN_DO.map(([entry, icon, text]) => (
          <Point key={entry} icon={icon}>
            <code>{entry}</code>: {text}
          </Point>
        ))}
      </Points>
      <Heading>Local reviews and a job&apos;s reviews</Heading>
      <Typography sx={{ maxWidth: measure }} data-line="review-local">
        {reviewLocal} runs the same simplifier and reviewer agents a factory job runs. In a job,
        their verdicts are recorded and gate the job, against the job&apos;s spec. {reviewLocal}{' '}
        runs in your session on uncommitted changes, records nothing, gates nothing, and never
        commits.
      </Typography>
    </>
  );
}

// --- What changes ---

const REPO_URL = 'https://github.com/jonborchardt/orch';

function WhatChanges() {
  return (
    <>
      <Lead>
        As implementation gets cheaper, verification, coordination, and integration take up more of
        the work. orch gives those steps explicit rules and leaves a record of what happened.
      </Lead>
      <Typography sx={{ maxWidth: measure }}>
        Human attention can go to intent, architecture, exceptions, and ambiguous trade-offs.
      </Typography>
      <Heading>Where orch is today</Heading>
      <Typography sx={{ maxWidth: measure }}>
        I use orch on my own projects, including to build orch itself. I&apos;m still working to
        reduce unnecessary interruptions. Broader use across repositories and developers is still to
        be shown.
      </Typography>
      <Box sx={{ border: 1, borderColor: 'primary.main', borderRadius: 1, p: 2, my: 3 }}>
        <Typography variant="subtitle1" component="p">
          <strong>For our team:</strong> Which parts of our delivery workflow would we be
          comfortable handing off, and what evidence would we need?
        </Typography>
      </Box>
      <Link
        href={REPO_URL}
        target="_blank"
        rel="noopener"
        aria-label="Repository and docs on GitHub (opens in a new tab)"
      >
        Repository and docs on GitHub
      </Link>
    </>
  );
}

export const BOUNDARIES: TourSlide[] = [
  {
    id: 'guarantees-end',
    title: 'orch enforces the delivery process. Correctness still depends on your checks.',
    body: (
      <>
        <Sections
          sections={GUARANTEES.map((g) => [
            g.who,
            <Points key={g.who} dense>
              {g.items.map(([text, icon]) => (
                <Point key={icon} icon={icon}>
                  {text}
                </Point>
              ))}
            </Points>,
          ])}
        />
        <Heading>Current scope</Heading>
        <Typography sx={{ maxWidth: measure }} data-line="boundaries">
          Local, single-user orchestration for Claude Code and GitHub. orch runs in the foreground
          and by default handles one ticket and one Claude session at a time per repository (up to
          four of each, opt-in).
        </Typography>
      </>
    ),
  },
  {
    id: 'using-orch',
    title: 'What I do to get a ticket delivered',
    body: <Using />,
  },
  {
    id: 'delivery-data',
    title: 'The delivery record changed which models I use for review',
    takeaway:
      'orch randomly assigns a model from the configured pool for each role, keeps that ' +
      'assignment fixed for the job, and records the findings, rework, verification, and outcome.',
    body: <DeliveryData />,
  },
  {
    id: 'what-you-can-do',
    title: 'What you can do with orch',
    body: <WhatYouCanDo />,
  },
  {
    id: 'what-changes',
    title: 'What changes when you can hand off delivery?',
    body: <WhatChanges />,
  },
];
