import {
  Box,
  Button,
  Chip,
  Link,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableRow,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import { useId, useState } from 'react';

import type {
  BoardRow,
  Progress,
  StepId,
  StepState,
  TicketStatus,
  Timeline,
} from '../../src/server/types.ts';
import { ago, localTime } from './format.ts';
import { type DetailTab, type TabName, stepTab } from './tabs.ts';
import { textSize, visuallyHidden, weight } from './theme.ts';

/** Glyph and words per step state, so colour is never the only cue. */
/** A flow node's state: a step state, or `skipped` for a stage a fast job never visits. */
type FlowState = StepState | 'skipped';

const STEP: Record<FlowState, { glyph: string; words: string }> = {
  done: { glyph: '✓', words: 'done' },
  current: { glyph: '▶', words: 'current' },
  stopped: { glyph: '■', words: 'stopped' },
  'not-started': { glyph: '○', words: 'not started' },
  skipped: { glyph: '⊘', words: 'skipped' },
};

/** Step colours as CSS variables that follow the active light or dark scheme. */
function useStepColor(): Record<FlowState, string> {
  // `theme.palette` is the light scheme only; `theme.vars` holds the scheme-following variables.
  const theme = useTheme();
  const palette = (theme.vars ?? theme).palette;
  return {
    done: palette.success.main,
    current: palette.primary.main,
    stopped: palette.error.main,
    'not-started': palette.text.secondary,
    skipped: palette.text.disabled,
  };
}

const stepText = (s: Progress['steps'][number]) => `${s.label}: ${STEP[s.state].words}`;

type Challenge = NonNullable<Progress['specChallenge']>;
/** The spec challenge's verdict as a step state (for its glyph and colour) and in words. */
const CHALLENGE: Record<Challenge['verdict'], { state: StepState; words: string }> = {
  pending: { state: 'current', words: 'pending' },
  changes: { state: 'stopped', words: 'changes requested' },
  pass: { state: 'done', words: 'passed' },
};

/** The Spec step's text in the strip, with the spec challenge after it when there is one. */
function stripText(s: Progress['steps'][number], challenge: Progress['specChallenge']): string {
  if (s.id !== 'spec' || !challenge) return stepText(s);
  const after = challenge.revised ? ' after a revision' : '';
  return `${stepText(s)}, spec challenge ${CHALLENGE[challenge.verdict].words}${after}`;
}

/**
 * The workflow at a glance: eight glyphs in order, then where the job is ("CI, needs human").
 * Focusable, with every step's state in its accessible name and its tooltip.
 */
export function ProgressStrip({ progress }: { progress: Progress }) {
  const color = useStepColor();
  // Plain spans, not one styled component per glyph: the board renders a strip on every row.
  return (
    <Tooltip
      describeChild
      title={progress.steps.map((s) => (
        <div key={s.id}>
          {STEP[s.state].glyph} {stripText(s, progress.specChallenge)}
        </div>
      ))}
    >
      <span
        role="img"
        tabIndex={0}
        aria-label={`Progress: ${progress.label}. ${progress.steps.map((s) => stripText(s, progress.specChallenge)).join(', ')}`}
        style={{ whiteSpace: 'nowrap', cursor: 'help', fontSize: textSize.progress }}
      >
        <span aria-hidden style={{ letterSpacing: '0.1em', marginRight: '0.4em' }}>
          {progress.steps.map((s) => (
            <span
              key={s.id}
              data-step={s.id}
              data-step-state={s.state}
              style={{
                color: color[s.state],
                fontWeight: s.state === 'done' ? weight.regular : weight.bold,
              }}
            >
              {STEP[s.state].glyph}
            </span>
          ))}
        </span>
        <span aria-hidden>{progress.label}</span>
      </span>
    </Tooltip>
  );
}

/** `-` before the first review round, then `N / M`; the tooltip names the round and the maximum. */
export function RoundIndicator({
  round,
  maxRounds,
  chip,
}: {
  round: number;
  maxRounds: number;
  chip?: boolean;
}) {
  const count = `${String(round)} / ${String(maxRounds)}`;
  const title =
    round === 0
      ? `No review round yet (at most ${String(maxRounds)})`
      : `Review round ${String(round)} of at most ${String(maxRounds)}`;
  // The words are hidden text, not aria-label (prohibited on a generic span or a plain chip).
  return (
    <Tooltip title={title} describeChild>
      {chip ? (
        <Chip
          tabIndex={0}
          data-testid="round"
          label={
            <>
              {round === 0 ? 'Round: none' : `Round ${count}`}
              <span style={visuallyHidden}>. {title}</span>
            </>
          }
        />
      ) : (
        <span tabIndex={0} data-testid="round">
          <span aria-hidden>{round === 0 ? '-' : count}</span>
          <span style={visuallyHidden}>{title}</span>
        </span>
      )}
    </Tooltip>
  );
}

/** Relative time; the tooltip is the local date and time with zone, `datetime` the ISO value. */
export function When({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={localTime(iso)}>
      {ago(iso)}
    </time>
  );
}

/**
 * The detail's Progress section: every step with its state and known times, then the timeline.
 * An entry whose step maps to an available tab (`stepTab`) is a link to it. The timeline sits
 * behind a "Timeline: N steps" control, closed at first when the job is `finished`.
 */
export function ProgressSection({
  progress,
  timeline,
  tabs,
  onOpen,
  finished,
}: {
  progress: Progress;
  timeline: Timeline;
  tabs: readonly DetailTab[];
  onOpen: (tab: TabName) => void;
  finished: boolean;
}) {
  const color = useStepColor();
  const [open, setOpen] = useState(!finished);
  const tableId = useId();
  const count = timeline.entries.length;
  const challenge = progress.specChallenge;
  const last = (id: string, kind: string) =>
    timeline.entries.findLast((e) => e.step === id && e.kind === kind)?.at;
  return (
    <Stack spacing={1} data-testid="progress-section">
      <Typography variant="subtitle1" component="h2">
        Progress
      </Typography>
      <Box component="ol" aria-label="Workflow steps" sx={{ m: 0, pl: 3 }}>
        {progress.steps.map((s) => {
          const started = last(s.id, 'started');
          const completed = last(s.id, 'completed');
          const [verb, iso] =
            s.state === 'not-started'
              ? ['completed earlier', completed]
              : s.state === 'done'
                ? ['completed', completed]
                : ['started', started];
          return (
            <li key={s.id} data-step={s.id} data-step-state={s.state}>
              <Box component="span" aria-hidden sx={{ color: color[s.state], mr: 0.5 }}>
                {STEP[s.state].glyph}
              </Box>
              {stepText(s)}
              {s.state === 'stopped' && ` (${progress.label})`}
              {iso && (
                <Typography component="span" variant="body2" color="text.secondary">
                  {' '}
                  — {verb} <When iso={iso} />
                </Typography>
              )}
              {s.id === 'spec' && challenge && (
                <Box component="ul" sx={{ m: 0, pl: 3, listStyle: 'none' }}>
                  <li
                    data-testid="spec-challenge"
                    data-step-state={CHALLENGE[challenge.verdict].state}
                  >
                    <Box
                      component="span"
                      aria-hidden
                      sx={{ color: color[CHALLENGE[challenge.verdict].state], mr: 0.5 }}
                    >
                      {STEP[CHALLENGE[challenge.verdict].state].glyph}
                    </Box>
                    Spec challenge: {CHALLENGE[challenge.verdict].words}
                    {challenge.revised && ' (spec revised)'}
                  </li>
                </Box>
              )}
            </li>
          );
        })}
      </Box>
      <Typography variant="subtitle2" component="h3">
        {count === 0 ? (
          'Timeline'
        ) : (
          <Button
            aria-expanded={open}
            aria-controls={tableId}
            sx={{ px: 0, typography: 'subtitle2' }}
            onClick={() => {
              setOpen((o) => !o);
            }}
          >
            Timeline: {count} step{count === 1 ? '' : 's'}
          </Button>
        )}
      </Typography>
      {count === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No stage has started yet.
        </Typography>
      ) : (
        <Table aria-label="Timeline" id={tableId} sx={open ? undefined : { display: 'none' }}>
          <TableBody>
            {timeline.entries.map((e, i) => {
              const tab = stepTab(tabs, e.step);
              return (
                <TableRow key={i} data-kind={e.kind}>
                  <TableCell sx={{ whiteSpace: 'nowrap', width: '1%' }}>
                    <When iso={e.at} />
                  </TableCell>
                  <TableCell>
                    {tab ? (
                      <Link
                        component="button"
                        type="button"
                        variant="body2"
                        aria-label={`Open ${tab} tab: ${e.label}`}
                        onClick={() => {
                          onOpen(tab);
                        }}
                        sx={{ textAlign: 'left' }}
                      >
                        {e.label}
                      </Link>
                    ) : (
                      e.label
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </Stack>
  );
}

/**
 * The ticket flow's nodes, in order, following the flowchart in docs/workflow.md. Presentation
 * only: `step` maps a server `StepId` to its node, `edge` is the loop that leaves the node,
 * `count` what to add to that edge once the loop has been taken, and `full` marks a node a fast
 * job never visits.
 */
const FLOW: readonly {
  label: string;
  step?: StepId;
  edge?: string;
  count?: (row: BoardRow) => string;
  full?: true;
}[] = [
  { label: 'Queued' },
  { label: 'Spec', step: 'spec', full: true },
  { label: 'Spec challenge', edge: 'Spec challenge CHANGES → Spec', full: true },
  { label: 'Build', step: 'build' },
  { label: 'Simplify', step: 'simplify', full: true },
  {
    label: 'Review',
    step: 'review',
    edge: 'Review rework → Build',
    count: (row) =>
      row.round > 1 ? `, round ${String(row.round)} of ${String(row.maxRounds)}` : '',
    full: true,
  },
  { label: 'Approve', step: 'approve', edge: 'Approve rework → Build or Spec', full: true },
  { label: 'PR', step: 'pr' },
  {
    label: 'CI',
    step: 'ci',
    edge: 'CI repair → Build',
    count: (row) =>
      row.ci.repairs > 0
        ? `, repairs ${String(row.ci.repairs)} of ${String(row.ci.maxRepairs)}`
        : '',
  },
  { label: 'Merge' },
  { label: 'Done', step: 'done' },
];
const flowIndex = (label: string) => FLOW.findIndex((n) => n.label === label);

/** The highlighted node with its state and words, or `at: -1` and what to say instead. */
function flowPosition(
  status: TicketStatus,
  stateLabel: string,
  job: BoardRow | undefined,
): { at: number; state: FlowState; words: string } {
  if (status === 'done') return { at: flowIndex('Done'), state: 'done', words: stateLabel };
  if (status === 'dropped' || status === 'duplicate') {
    const what = status === 'dropped' ? 'dropped' : 'a duplicate';
    return { at: -1, state: 'not-started', words: `No current step: the ticket is ${what}.` };
  }
  if (!job) return { at: flowIndex('Queued'), state: 'current', words: stateLabel };
  const { steps, position, label } = job.progress;
  const step = steps[position];
  if (step) {
    return {
      at: FLOW.findIndex((n) => n.step === step.id),
      state: step.state,
      words: step.state === 'stopped' ? `stopped (${label})` : STEP[step.state].words,
    };
  }
  if (position === steps.length) {
    return { at: flowIndex('Merge'), state: 'current', words: stateLabel };
  }
  return { at: -1, state: 'not-started', words: label };
}

/** The one line a closed ticket's Flow folds to (the ticket page opens it to the diagram). */
export function closedFlowLine(status: TicketStatus, stateLabel: string): string {
  return status === 'done'
    ? 'Flow: all stages done'
    : flowPosition(status, stateLabel, undefined).words;
}

/**
 * The ticket's pipeline as an ordered list with its current step highlighted
 * (`aria-current="step"`). `stateLabel` is `ticketState(...).label`, `job` the ticket's board row;
 * an open ticket is back in the queue, so its last job says nothing about it. `folded`: the
 * caller already shows the "no current step" sentence, so it is not repeated here.
 */
export function TicketFlow({
  status,
  stateLabel,
  job,
  folded = false,
}: {
  status: TicketStatus;
  stateLabel: string;
  job: BoardRow | undefined;
  folded?: boolean;
}) {
  const color = useStepColor();
  const row = status === 'open' ? undefined : job;
  const { at, state, words } = flowPosition(status, stateLabel, row);
  return (
    <>
      {at === -1 && !folded && <Typography color="text.secondary">{words}</Typography>}
      <Box
        component="ol"
        aria-label="Ticket flow"
        sx={{ m: 0, p: 0, listStyle: 'none', overflowWrap: 'anywhere' }}
      >
        {FLOW.map((n, i) => {
          const here = i === at;
          const s: FlowState =
            row?.mode === 'fast' && n.full
              ? 'skipped'
              : here
                ? state
                : i < at
                  ? 'done'
                  : 'not-started';
          return (
            <li key={n.label} aria-current={here ? 'step' : undefined} data-flow-state={s}>
              {i > 0 && (
                <Box aria-hidden sx={{ color: 'text.secondary', pl: 1 }}>
                  ↓
                </Box>
              )}
              <Box
                sx={{
                  display: 'inline-block',
                  border: here ? 2 : 1,
                  borderColor: here ? color[s] : 'divider',
                  borderRadius: 1,
                  px: 1,
                  py: 0.5,
                  fontWeight: here ? weight.bold : weight.regular,
                }}
              >
                <Box component="span" aria-hidden sx={{ color: color[s], mr: 0.5 }}>
                  {STEP[s].glyph}
                </Box>
                {n.label}: {here ? words : STEP[s].words}
                {n.edge && s !== 'skipped' && (
                  <Typography variant="body2" color="text.secondary">
                    {n.edge}
                    {row && n.count?.(row)}
                  </Typography>
                )}
              </Box>
            </li>
          );
        })}
      </Box>
    </>
  );
}
