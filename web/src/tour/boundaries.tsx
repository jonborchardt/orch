/**
 * The Boundaries and use group (ticket 0395): where orch's guarantees end, what a person does day
 * to day, what the recorded draws let you learn about models, and what changes for an engineering
 * leader. Every figure is the reference installation's, from `MODELS` and `REFERENCE`, labelled
 * with its date; nothing here reads this installation but `useExampleJob`, which decides whether
 * the "example" links into the author's own jobs are shown.
 */
import { Box, Link, Stack, Typography } from '@mui/material';
import { type ReactNode, useId } from 'react';

import { jobHref } from '../tabs.ts';
import type { IconName } from '../tourIcons.tsx';
import { EXAMPLE_JOB, useExampleJob } from '../tourReads.tsx';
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
import { EvidenceExcerpt } from './EvidenceExcerpt.tsx';
import { EXAMPLE } from './how.tsx';
import { RateChart } from './RateChart.tsx';
import { MODELS, REFERENCE } from './reference.ts';
import { Treatment, type TreatmentKind } from './semantics.tsx';
import type { TourSlide } from './slides.ts';

/** A numbered flow of steps; a person's decision is drawn with the `humanDecision` treatment. */
function Steps({ name, steps }: { name: string; steps: (ReactNode | { decision: string })[] }) {
  return (
    <Box
      component="ol"
      aria-label={name}
      sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, listStyle: 'none', p: 0, my: 2 }}
    >
      {steps.map((step, i) => {
        const n = String(i + 1);
        return (
          <Box component="li" key={n} data-step={n} sx={{ display: 'flex', alignItems: 'center' }}>
            {step !== null && typeof step === 'object' && 'decision' in step ? (
              <Treatment kind="humanDecision" label={`${n}. ${step.decision}`} />
            ) : (
              <Typography
                component="span"
                sx={{ border: 1, borderColor: 'divider', borderRadius: 1, px: 1.5, py: 0.5 }}
              >
                {n}. {step}
              </Typography>
            )}
          </Box>
        );
      })}
    </Box>
  );
}

/** A heading of the slide's prose, under the headline. */
function Heading({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <Typography id={id} variant="h5" component="h3" sx={{ mt: 3, mb: 1 }}>
      {children}
    </Typography>
  );
}

// --- Where guarantees end ---

const GUARANTEES: {
  who: string;
  kind: TreatmentKind;
  items: [text: ReactNode, icon: IconName][];
}[] = [
  {
    who: 'Enforced by orch',
    kind: 'codeGate',
    items: [
      ['legal progression', 'arrow'],
      ['required registered evidence', 'receipt'],
      ['verification validity', 'check'],
      ['recorded review and approval conditions', 'magnifier'],
      ['delivery eligibility', 'pullRequest'],
      ["exact-head merges on orch's merge path", 'merge'],
      ['a recorded merge confirmation and tree comparison', 'commit'],
    ],
  },
  {
    who: 'Depends on the environment',
    kind: 'inferred',
    items: [
      ['test-suite quality and coverage', 'terminal'],
      ['GitHub configuration and required checks', 'sliders'],
      ['branch protection', 'shield'],
      ['external service availability', 'cloud'],
      ["the local machine's integrity", 'laptop'],
      ["the repository's verification policy", 'doc'],
    ],
  },
  {
    who: 'Not guaranteed',
    kind: 'blocking',
    items: [
      ['absence of defects', 'target'],
      ['every agent judgment or review being right', 'sparkle'],
      ['full filesystem confinement', 'layers'],
      ['cryptographic audit integrity', 'lock'],
      ['hidden model reasoning', 'question'],
      ['full preservation of superseded artifacts', 'database'],
      ['preventing actions outside orch, such as a person merging directly on GitHub', 'person'],
      [
        <>
          preventing every merge race without GitHub&apos;s up-to-date rule (<code>detected</code>{' '}
          against <code>prevented</code>)
        </>,
        'parallel',
      ],
    ],
  },
];

function Guarantees() {
  return (
    <Columns count={GUARANTEES.length}>
      {GUARANTEES.map((g) => (
        <Box key={g.who} component="section" aria-label={g.who}>
          <Box sx={{ mb: 1 }}>
            <Treatment kind={g.kind} label={g.who} />
          </Box>
          <Points dense>
            {g.items.map(([text, icon]) => (
              <Point key={icon} icon={icon}>
                {text}
              </Point>
            ))}
          </Points>
        </Box>
      ))}
    </Columns>
  );
}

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

const PANELS: {
  name: string;
  where: string;
  links: [text: string, href: string, example: boolean][];
}[] = [
  {
    name: 'Ready backlog',
    where: 'Tickets page: ordered by dependencies, rank and priority',
    links: [['Tickets', '#/tickets', false]],
  },
  {
    name: 'Current job progress',
    where: 'Jobs page: stage timeline, live session',
    links: [['Jobs', '#/jobs', false]],
  },
  {
    name: 'Review / verification artifact',
    where: 'Reviews and Verification tabs on a job',
    links: [
      ['example: verification', jobHref(EXAMPLE_JOB, 'Verification'), true],
      ['example: findings', jobHref(EXAMPLE_JOB, 'Findings'), true],
    ],
  },
  {
    name: 'Merge receipt',
    where: 'The ticket page and the PR body',
    links: [['example: a merged ticket', EXAMPLE.ticket, true]],
  },
  {
    name: 'Escalation brief',
    where: 'The reason, plus one-click answers that are existing operations',
    links: [['example: a decision', jobHref(EXAMPLE.decided, 'Events'), true]],
  },
];

function Using() {
  // The example links point at the author's own jobs: shown only where this installation has them.
  const here = useExampleJob();
  return (
    <>
      <Steps
        name="What a person does"
        steps={[
          'Define intended work',
          'File tickets with acceptance criteria',
          <code key="start">orch start</code>,
          'Watch if you like',
          { decision: 'Resolve exceptions' },
          'Inspect delivered changes and their evidence',
        ]}
      />
      <Columns count={PANELS.length}>
        {PANELS.map((p) => (
          <Panel key={p.name}>
            <Typography variant="h6" component="h3">
              {p.name}
            </Typography>
            <Typography>{p.where}</Typography>
            {p.links
              .filter(([, , example]) => here || !example)
              .map(([text, href]) => (
                <Link key={href} href={href} sx={{ display: 'block', mt: 1 }}>
                  {text}
                </Link>
              ))}
          </Panel>
        ))}
      </Columns>
      <Typography sx={{ my: 2 }} data-line="stops">
        Not every stop is a real decision. orch still hits preventable operational stops, and most
        past stops haven&apos;t been attributed to a cause yet.
      </Typography>
      <Failures />
    </>
  );
}

// --- Delivery data ---

const [SONNET, HAIKU] = MODELS.reviewers;
const [OPUS, FABLE] = MODELS.builders;
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
const ROLES = MODELS.roles.join(', ');
const WINDOW = `${MODELS.window.from} to ${MODELS.window.to}`;

const COMMANDS = [
  `Taken ${MODELS.takenAt} with these read-only commands:`,
  '',
  '```',
  ...MODELS.commands,
  '```',
].join('\n');

function DeliveryData() {
  const id = useId();
  return (
    <>
      <Typography sx={{ my: 2 }} data-line="compared">
        What can be compared, per role and model: objection rates, blocking findings, revisions,
        finding dispositions, review duration, delivery time, rework, corrective tickets and
        interventions.
      </Typography>
      <Box
        component="section"
        aria-labelledby={id}
        data-reference
        sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2, my: 2 }}
      >
        <Typography id={id} variant="h6" component="h3">
          Reference installation
        </Typography>
        <Typography color="text.secondary">
          Not this installation: the author&apos;s own, in a snapshot taken {MODELS.takenAt}.
        </Typography>
        <Heading>Reviewer objection rate, both models in the pool</Heading>
        <Typography>
          Window: {WINDOW}, the span in which these roles&apos; reviews carry both models. Roles:{' '}
          {ROLES}. Objections out of reviews.
        </Typography>
        <RateChart
          name="Reviewer objection rate, both models in the pool"
          context={`Window ${WINDOW}. Roles: ${ROLES}. Objections of reviews (percent)`}
          noun="reviews"
          rows={MODELS.reviewers.map((r) => ({ label: r.model, n: r.objections, of: r.reviews }))}
        />
        <Typography sx={{ my: 1 }} data-line="removed">
          A person removed {SONNET.model} from those four pools (between its last draw,{' '}
          {MODELS.removed.lastDraw}, and the next draw, {MODELS.removed.nextDraw}). The draws show
          the change; no ticket records it. Since then, {HAIKU.model} alone has objected in{' '}
          {MODELS.haikuSince.objections} of {MODELS.haikuSince.reviews} reviews (
          {percent(MODELS.haikuSince.objections / MODELS.haikuSince.reviews)}), from{' '}
          {MODELS.removed.lastDraw} to {MODELS.takenAt}.
        </Typography>
        <Typography sx={{ my: 1 }} data-line="builders">
          Builders, {OPUS.model} against {FABLE.model}: first-pass verification{' '}
          {percent(OPUS.firstPass)} of {OPUS.model}&apos;s {OPUS.jobs} jobs against{' '}
          {percent(FABLE.firstPass)} of {FABLE.model}&apos;s {FABLE.jobs}, counting the jobs with a
          finished verification run, whole record to {MODELS.takenAt}.{' '}
          <strong>No change made.</strong>
        </Typography>
        <EvidenceExcerpt
          excerpt={COMMANDS}
          source="docs/tour.md, Model comparison; web/src/tour/reference.ts"
        />
      </Box>
      <Typography sx={{ my: 2 }} data-line="limits">
        This is evidence, not proof. An objection rate doesn&apos;t show which reviewer is right,
        only that Sonnet passed nearly everything. orch never changes its own models: it draws and
        records, and a person decides.
      </Typography>
      <Heading>Trying a new model is an A/B test on real work</Heading>
      <Steps
        name="Trying a new model"
        steps={[
          "Add the new model to a role's pool, beside the current one",
          'Each job draws one at random, and the draw is recorded',
          'Both work the same queue on the same days',
          'Compare their outcomes',
          { decision: 'Keep the better one, drop the worse' },
        ]}
      />
      <Typography data-line="ab">
        When a new model comes out, you don&apos;t have to take its benchmarks on trust. Put it in
        the pool beside the model you use now and let it do real tickets. For reviewers, the Agents
        page compares objections, findings the builder actually fixed, and problems that got past
        them. For builders, it compares first-pass verification, review rounds, CI repairs and
        escalations. It flags a difference only in reviewer objection rates, once each model has at
        least 20 reviews and the difference is statistically clear (|z| ≥ 1.96); builder outcomes
        are shown side by side for a person to read. Then a person keeps the better one: that is how
        Sonnet came out of the reviewer pools. Repeating this with each new release keeps the
        factory on the models that work best on your code, and the draws show when each change was
        made.
      </Typography>
    </>
  );
}

// --- What changes ---

const IMPLICATIONS: [text: string, icon: IconName][] = [
  ['Coding capacity and delivery capacity are different things.', 'scale'],
  ['Work done without continuous supervision needs explicit mechanisms for confidence.', 'lock'],
  ['Agent judgment is useful without being the sole authority.', 'sparkle'],
  ['Traceability lets you learn which models, workflows and assurance mechanisms help.', 'receipt'],
  [
    'Human attention can go to intent, architecture, exceptions and ambiguous trade-offs.',
    'person',
  ],
];

/** Verified tickets delivered: the first reference figure. */
const DELIVERED = REFERENCE.figures[0]?.value ?? 0;

const EXPLORE: [text: string, href: string][] = [
  ['Jobs', '#/jobs'],
  ['Runs', '#/runs'],
  ['Agents', '#/agents'],
  ['Repository and docs on GitHub', 'https://github.com/jonborchardt/orch'],
  ['Landscape analysis', 'https://github.com/jonborchardt/orch/blob/main/docs/landscape.md'],
];

function WhatChanges() {
  return (
    <>
      <Points>
        {IMPLICATIONS.map(([text, icon]) => (
          <Point key={icon} icon={icon}>
            {text}
          </Point>
        ))}
      </Points>
      <Heading>Where orch is today</Heading>
      <Points dense>
        <Point icon="bars">
          Substantial real delivery history: {DELIVERED.toLocaleString()} tickets delivered by a
          verified merge over its whole record (reference installation, snapshot {REFERENCE.takenAt}
          ).
        </Point>
        <Point icon="layers">An implemented control plane.</Point>
        <Point icon="shield">Explicit assurance mechanisms.</Point>
        <Point icon="bell">Ongoing work to reduce unnecessary interruptions.</Point>
        <Point icon="people">Broader repository and developer adoption still to be shown.</Point>
      </Points>
      <Lead>
        <strong>Autonomous delivery does not have to mean unaccountable delivery.</strong>
      </Lead>
      <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        <Typography component="span">Explore:</Typography>
        {EXPLORE.map(([text, href]) =>
          href.startsWith('#') ? (
            <Link key={href} href={href}>
              {text}
            </Link>
          ) : (
            <Link
              key={href}
              href={href}
              target="_blank"
              rel="noopener"
              aria-label={`${text} (opens in a new tab)`}
            >
              {text}
            </Link>
          ),
        )}
      </Stack>
    </>
  );
}

export const BOUNDARIES: TourSlide[] = [
  {
    id: 'guarantees-end',
    title: 'orch enforces the process. Correctness still rests on your tests and your environment.',
    body: (
      <>
        <Guarantees />
        <Heading>Deliberate product boundaries</Heading>
        <Typography data-line="boundaries">
          Local and single-user · Claude Code and GitHub · foreground orchestration · limited
          concurrency (one ticket, optionally two during CI) · no general agent hosting · no shared
          team tracker.
        </Typography>
      </>
    ),
  },
  {
    id: 'using-orch',
    title: "You write tickets and handle exceptions. You don't have to follow every job.",
    body: <Using />,
  },
  {
    id: 'delivery-data',
    title:
      'Recording who did what lets you judge models and process on observed delivery, not ' +
      'reputation.',
    takeaway:
      'orch draws a model per role per job (randomised by code, fixed and recorded) and records ' +
      'findings, rework, verification and outcomes.',
    body: <DeliveryData />,
  },
  {
    id: 'what-changes',
    title:
      'As implementation gets cheaper, verification, coordination and integration become the work.',
    body: <WhatChanges />,
  },
];
