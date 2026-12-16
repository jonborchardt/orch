/**
 * The Landscape slides (ticket 0394), placed and grouped by `REGISTRY` in `slides.ts`: where different tools put the delivery decision, and how the
 * orchestration systems compared on 2026-12-06 coordinate agents and govern delivery, each with a
 * sparkline of the phases it handles against orch. Every statement about another tool restates
 * `docs/landscape.md`.
 */
import { Box, Link, TableCell, TableRow, Typography } from '@mui/material';

import { measure } from '../theme.ts';
import { Columns, Grid, Panel } from './diagram.tsx';
import type { TourSlide } from './slides.ts';

// --- Alternatives ---

/**
 * At most two sentences per tool, opening with its name: what it is strong at, then how orch
 * differs. Beads and Gas Town, the two an executive is likeliest to know, come first.
 */
const DIFFERENCES: [tool: string, text: string][] = [
  [
    'Beads',
    'shares work state between people and machines and needs no factory; orch took its dependency-aware ticket model from it. Beads is a work-state system; orch is a delivery control plane that closes a ticket only on a verified merge.',
  ],
  [
    'Gas Town',
    'runs many agents under a daemon, and an agent decides the merge; orch runs one Claude child and never merges past a failing check. Daemon and concurrency breadth against code-held merge eligibility is a different architectural choice, not a lesser one.',
  ],
  [
    'AO',
    'orchestrates sessions: many agents and agent types, a live board, mobile control, and exact-head merges a person asks for. orch enforces a lifecycle: the stages before the merge are code an agent cannot skip, so the merge can run without a person.',
  ],
  [
    'Gas City',
    'is a platform for building factories: concurrent, crash-surviving, with step checks its Go dispatcher runs. With Gas City you build the factory and choose its gates; in orch they are fixed, and orch merges itself.',
  ],
  [
    'Claude Code',
    'gives parallel sessions locally and in the cloud with zero setup and first-party support; the host merges. orch uses it as its worker and adds what sits outside the session: stages decided in code, verification orch runs, its own exact-head merge.',
  ],
  [
    'OpenHands software factory',
    'runs concurrent developer agents with any agent and model, and a deterministic watchdog merges the exact head on a current base. orch executes the verification itself and pins it to a commit, rather than reading a status a review automation reports.',
  ],
  [
    'Factory (Droid)',
    'runs hosted orchestrator agents at scale on cloud computers, with enterprise controls; in its CVE remediation the merge-after-approval rule is an instruction. In orch, the rule that a merge needs verified evidence is code.',
  ],
  [
    'Tessl Factory',
    'runs hosted loops from a labelled issue to a PR with no local setup and a separate reviewer app; a person merges. orch continues past the PR to a verified merge, with stages and evidence gates in code.',
  ],
  [
    'Mastra Factory',
    "moves issues through board phases to a reviewed PR, with team boards and integrations; the agent moves its own card and a person merges. In orch no agent moves a ticket to its next stage: the controller does, after code validated the stage's artifact.",
  ],
];

const LANDSCAPE_URL = 'https://github.com/jonborchardt/orch/blob/main/docs/landscape.md';

function AnalysisLink() {
  return (
    <Typography sx={{ my: 2 }}>
      <Link
        href={LANDSCAPE_URL}
        target="_blank"
        rel="noopener"
        aria-label="Landscape analysis (opens in a new tab)"
      >
        Landscape analysis
      </Link>
    </Typography>
  );
}

/** A table of rows whose first cell names the row. */
function Rows({ name, columns, rows }: { name: string; columns: string[]; rows: string[][] }) {
  return (
    <Grid name={name} columns={columns} stack>
      {rows.map(([head, ...cells]) => (
        <TableRow key={head} role="row">
          <TableCell component="th" scope="row" role="rowheader">
            {head}
          </TableCell>
          {cells.map((cell, i) => (
            <TableCell key={columns[i + 1]} role="cell">
              {cell}
            </TableCell>
          ))}
        </TableRow>
      ))}
    </Grid>
  );
}

// --- Phase sparklines ---

/** The phases every sparkline plots, left to right. */
const PHASES = [
  'track work',
  'refine spec',
  'build',
  'review and open PR',
  'verify',
  'merge and close',
];

/**
 * How much of each phase a tool handles, 0 to 1: qualitative judgments read from its paragraph in
 * `DIFFERENCES`, not measurements. orch's line is the same under every tool.
 */
const ORCH_SHAPE = [0.8, 0.9, 0.75, 0.95, 1, 0.95];
const SHAPES: Record<string, number[]> = {
  // Shared, dependency-aware work state; no factory. Can wait on a PR or CI run.
  Beads: [1, 0.1, 0, 0, 0.15, 0],
  // Many agents under a daemon; written procedures; an agent decides the merge.
  'Gas Town': [0.6, 0.5, 1, 0.6, 0.4, 0.6],
  // Many sessions and agent types, a live board; exact-head merges a person asks for.
  AO: [0.55, 0.3, 1, 0.65, 0.6, 0.5],
  // A platform to build factories: concurrent, crash-surviving, step checks it runs.
  'Gas City': [0.5, 0.5, 0.95, 0.6, 0.8, 0.5],
  // Parallel sessions locally and in the cloud; the host merges.
  'Claude Code': [0.1, 0.4, 1, 0.6, 0.3, 0.2],
  // Concurrent developer agents; a watchdog merges the exact head on a current base.
  'OpenHands software factory': [0.3, 0.3, 1, 0.7, 0.7, 1],
  // Hosted agents at scale; merge-after-approval is an instruction.
  'Factory (Droid)': [0.4, 0.5, 1, 0.7, 0.5, 0.6],
  // Hosted issue-to-PR loops with a separate reviewer; a person merges.
  'Tessl Factory': [0.4, 0.6, 0.8, 0.85, 0.4, 0.1],
  // Team boards move issues to a reviewed PR; a person merges.
  'Mastra Factory': [0.85, 0.6, 0.8, 0.85, 0.3, 0.1],
};

/** A plot area in a drawing's units: phases from `left` to `right`, 1 at `top`, 0 at `bottom`. */
interface Plot {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
/** A shape's points in `plot`, one per phase. */
const pointsOf = (shape: number[], plot: Plot) =>
  shape
    .map((v, i) => {
      const x = plot.left + (i * (plot.right - plot.left)) / (shape.length - 1);
      const y = plot.bottom - v * (plot.bottom - plot.top);
      return `${String(x)},${String(y)}`;
    })
    .join(' ');

/** The sparkline's units. */
const SPARK = { w: 100, h: 24 };
const SPARK_PLOT: Plot = { left: 5, right: 95, top: 3, bottom: 21 };

/** The two line styles: orch solid in the primary colour, the tool dashed in the secondary. */
function SparkLine({ points, orch }: { points: string; orch: boolean }) {
  return (
    <Box component="g" sx={{ color: orch ? 'primary.main' : 'secondary.main' }}>
      <polyline
        points={points}
        fill="none"
        stroke="currentColor"
        strokeWidth={orch ? 2 : 2.5}
        strokeDasharray={orch ? undefined : '5 3'}
        vectorEffect="non-scaling-stroke"
      />
    </Box>
  );
}

/** How a tool's line stands against orch's at each phase, in words. */
function compared(tool: string, shape: number[]): string {
  const at = PHASES.map((phase, i) => {
    const d = (shape[i] ?? 0) - (ORCH_SHAPE[i] ?? 0);
    return `${phase}: ${Math.abs(d) < 0.1 ? 'about the same' : d > 0 ? `${tool} more` : 'orch more'}`;
  });
  return `${tool} against orch, by phase. ${at.join('; ')}.`;
}

function Sparkline({ tool }: { tool: string }) {
  const shape = SHAPES[tool];
  if (shape === undefined) return null;
  return (
    <Box
      component="svg"
      role="img"
      aria-label={compared(tool, shape)}
      data-chart="sparkline"
      viewBox={`0 0 ${String(SPARK.w)} ${String(SPARK.h)}`}
      preserveAspectRatio="none"
      sx={{ display: 'block', width: '100%', height: (t) => t.spacing(5), mt: 1 }}
    >
      <SparkLine points={pointsOf(ORCH_SHAPE, SPARK_PLOT)} orch />
      <SparkLine points={pointsOf(shape, SPARK_PLOT)} orch={false} />
    </Box>
  );
}

/** A short sample of one line style, for the key. */
function KeyLine({ orch }: { orch: boolean }) {
  return (
    <Box
      component="svg"
      aria-hidden
      viewBox="0 0 24 6"
      sx={{ width: (t) => t.spacing(4), height: (t) => t.spacing(1), mr: 1 }}
    >
      <SparkLine points="0,3 24,3" orch={orch} />
    </Box>
  );
}

/** The one key for every sparkline: colours and styles, phase order, and what height means. */
function SparkKey() {
  return (
    <Box sx={{ my: 1 }}>
      <Typography
        component="p"
        sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 3 }}
      >
        <span>
          <KeyLine orch />
          orch
        </span>
        <span>
          <KeyLine orch={false} />
          the tool on each card
        </span>
      </Typography>
      <SparkExample />
      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: measure }}>
        Each card&apos;s line reads the same way, left to right. Heights are a judgment from the
        card&apos;s paragraph, not a measurement.
      </Typography>
    </Box>
  );
}

/** The phase labels under the example, broken to fit their column. */
const PHASE_LINES = [
  ['track', 'work'],
  ['refine', 'spec'],
  ['build'],
  ['review and', 'open PR'],
  ['verify'],
  ['merge and', 'close'],
];
/** A made-up tool for the example: strong at build, little at merge. */
const EXAMPLE_SHAPE = [0.3, 0.5, 1, 0.6, 0.4, 0.15];
/** The example's drawing: its plot, `top` (more) to `bottom` (less), and its size. */
const EX = { w: 380, h: 92, left: 64, right: 344, top: 8, bottom: 44 };
const exX = (i: number) => EX.left + (i * (EX.right - EX.left)) / (PHASES.length - 1);

/** One sparkline drawn large, with its phases named under it and which way is more. */
function SparkExample() {
  return (
    <Box
      component="svg"
      role="img"
      data-chart="sparkline"
      aria-label={`How to read a sparkline. Left to right: ${PHASES.join(', ')}. Higher means the tool handles more of that phase. In this example the tool's dashed line is above orch's at build and below it elsewhere.`}
      viewBox={`0 0 ${String(EX.w)} ${String(EX.h)}`}
      sx={{
        display: 'block',
        width: '100%',
        maxWidth: measure,
        my: 1,
        color: 'text.primary',
        fill: 'currentColor',
        typography: 'body2',
      }}
    >
      <text x={EX.left - 14} y={EX.top + 4} textAnchor="end">
        more ↑
      </text>
      <text x={EX.left - 14} y={EX.bottom} textAnchor="end">
        less ↓
      </text>
      <line
        x1={EX.left - 8}
        y1={EX.top}
        x2={EX.left - 8}
        y2={EX.bottom}
        stroke="currentColor"
        strokeOpacity={0.4}
      />
      <SparkLine points={pointsOf(ORCH_SHAPE, EX)} orch />
      <SparkLine points={pointsOf(EXAMPLE_SHAPE, EX)} orch={false} />
      {PHASE_LINES.map((lines, i) => (
        <text key={lines.join(' ')} x={exX(i)} y={EX.bottom + 18} textAnchor="middle">
          {lines.map((line, j) => (
            <tspan key={line} x={exX(i)} dy={j === 0 ? 0 : 14}>
              {line}
            </tspan>
          ))}
        </text>
      ))}
    </Box>
  );
}

const DECISION_ROWS: string[][] = [
  [
    'Claude Code',
    'Coding sessions and implementation',
    "GitHub rules and the repository's configured checks",
  ],
  [
    'Task-to-PR agents',
    'Taking a task through to a PR',
    'Host branch rules and the configured review or auto-merge policy',
  ],
  ['Beads', 'Dependency-aware work tracking', 'The delivery system that consumes the work'],
  [
    'Gas Town',
    'Many concurrent agents under a daemon',
    'Agents follow written procedures and a merging agent makes the decision',
  ],
  [
    'GitHub merge queue',
    'Testing a proposed integration',
    'Required checks on the integration candidate',
  ],
  [
    'orch',
    'Running and recording the ticket-to-merge workflow',
    'orch checks the required evidence and verified PR head, then confirms the merge outcome',
  ],
];

const COORDINATION_ROWS: string[][] = [
  [
    'Beads',
    'Shared, dependency-aware work tracking',
    'A separate delivery system handles merge. Beads can track dependencies on PRs and CI runs.',
  ],
  [
    'Gas Town',
    'Many concurrent agents under a daemon',
    'Agents follow written procedures and a merging agent makes the decision.',
  ],
  [
    'AO',
    'Concurrent sessions across agent types',
    'A person requests the merge and AO checks the exact PR head.',
  ],
  [
    'Gas City',
    'Configurable factories with concurrent execution and crash recovery',
    'The factory author defines the gates and the dispatcher runs the step checks.',
  ],
  [
    'Claude Code',
    'Local and cloud coding sessions',
    'Hooks can restrict tool calls. GitHub rules and configured checks govern merge.',
  ],
  [
    'OpenHands software factory',
    'Concurrent developer agents across models',
    'A watchdog checks GitHub statuses and merges the exact head on a current base.',
  ],
  [
    'Factory (Droid)',
    'Hosted agents with configurable autonomy and enterprise controls',
    'Command permissions and branch rules constrain delivery. The CVE workflow directs the agent to merge after approval.',
  ],
  [
    'Tessl Factory',
    'Hosted issue-to-PR loops with separate review',
    'A person makes the merge decision.',
  ],
  [
    'Mastra Factory',
    'Issues moving through team board phases to a reviewed PR',
    'Board rules guide progression and a person merges.',
  ],
  [
    'orch',
    'A local ticket backlog and the workflow through verified merge',
    'orch validates the required evidence at each stage, runs verification directly or uses GitHub CI under repository policy, and checks the merge outcome.',
  ],
];

export const LANDSCAPE: TourSlide[] = [
  {
    id: 'landscape',
    title: 'Where different tools put the delivery decision',
    body: (
      <>
        <Rows
          name="Where different tools put the delivery decision"
          columns={['Tool or operating model', 'What it handles', 'What governs merge']}
          rows={DECISION_ROWS}
        />
        <Typography sx={{ my: 2, maxWidth: measure }} data-line="combines">
          orch combines a persistent backlog, agent work, verification, review, and delivery in one
          workflow. The delivery record shows what allowed a change to advance.
        </Typography>
        <AnalysisLink />
      </>
    ),
  },
  {
    id: 'alternatives',
    title: 'How other tools coordinate agents and govern delivery',
    body: (
      <>
        <SparkKey />
        <Columns count={3}>
          {DIFFERENCES.map(([tool, text]) => (
            <Panel key={tool}>
              <Typography data-compare={tool}>
                <strong>{tool}</strong> {text}
              </Typography>
              <Sparkline tool={tool} />
            </Panel>
          ))}
        </Columns>
        <Rows
          name="How other tools coordinate agents and govern delivery"
          columns={['Tool', 'What it coordinates', 'How delivery is governed']}
          rows={COORDINATION_ROWS}
        />
        <Typography sx={{ my: 2, maxWidth: measure }} data-line="design-choice">
          <strong>The design choice in orch:</strong> The controller advances work after checking
          the evidence each stage requires. That gives it enough information to merge eligible
          changes unattended and leave a record of why they advanced. The exception is a
          repository's own review check: when it asks for a person, the change waits for Merge on
          the dashboard.
        </Typography>
        <AnalysisLink />
      </>
    ),
  },
];
