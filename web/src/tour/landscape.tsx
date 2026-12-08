/**
 * The Landscape group (ticket 0394): the operating models orch sits among, the orchestration
 * systems compared on 2026-12-06, and the coding agents and merge automation beside them. Every
 * statement about another tool restates `docs/landscape.md` with its basis label, named in each
 * slide. Each slide is cut to what fits a 1280x720 screen without scrolling (ticket 0396); what
 * was cut is in `docs/tour.md`, "Detail kept off the slides".
 */
import { Box, TableCell, TableRow, Typography } from '@mui/material';

import { measure } from '../theme.ts';
import { Bridge, Columns, Grid, Lead, Panel } from './diagram.tsx';
import type { TourSlide } from './slides.ts';
import { SourceNote } from './SourceNote.tsx';

/** The study every competitor statement on these slides comes from. */
const SOURCE = 'docs/landscape.md';

// --- Landscape ---

/** The one of ticket 0394's eight dimensions that carries the slide's point. */
const STOPS = 'What stops an inadequately verified change from merging';

/**
 * One row per operating model: its example in `docs/landscape.md` (a "By category" row or a named
 * comparison) and what that page says stops a wrong merge there. The basis labels are in the
 * slide's source note.
 */
const MODELS: [model: string, example: string, stops: string][] = [
  [
    'Interactive coding assistants',
    'Claude Code',
    'GitHub branch rules and a required Claude Approvals check',
  ],
  [
    'Autonomous task-to-PR agents',
    'cloud agents',
    "the host's branch rules; several merge on green through the host's auto-merge",
  ],
  ['Worktree and agent-session managers', 'worktree GUIs', 'human review'],
  ['Dependency-aware work trackers', 'Beads', 'not applicable: it does not merge'],
  ['Multi-agent factories and orchestrators', 'Gas Town', "the merging agent's judgement"],
  ['Specification frameworks', 'spec frameworks', 'human review'],
  [
    'Review and attestation systems',
    'review bots',
    'nothing by themselves unless made a required check',
  ],
  [
    'Merge and integration automation',
    'merge queues',
    'the queue tests the integration candidate before landing',
  ],
  ['orch', 'this repository', 'mergeDecision: exact-head merge, current base, verified evidence'],
];

function Models() {
  return (
    <Grid name="Operating models compared" columns={['Operating model', 'Example', STOPS]} stack>
      {MODELS.map(([model, example, stops]) => (
        <TableRow key={model} role="row" data-model={model}>
          <TableCell component="th" scope="row" role="rowheader">
            {model}
          </TableCell>
          <TableCell role="cell">{example}</TableCell>
          <TableCell role="cell">{stops}</TableCell>
        </TableRow>
      ))}
    </Grid>
  );
}

// --- Alternatives ---

/**
 * `docs/landscape.md`'s Matrix, row for row, cut to the one column the items above do not say:
 * what enforces delivery. Each row ends with the basis label of that tool's entry, all read
 * 2026-12-06.
 */
const MATRIX_COLUMNS = ['Tool', 'What enforces delivery', 'Basis'];
const MATRIX: [tool: string, enforces: string, basis: string][] = [
  [
    'Beads',
    'not applicable: it records work state; gates can wait on a PR or CI run',
    'demonstrated',
  ],
  [
    'Gas Town',
    'agents following written procedures; Go transports and proves a few steps',
    'demonstrated',
  ],
  [
    'AO',
    "the app's code for feedback routing and the merge check; the person for the decision",
    'demonstrated and documented',
  ],
  [
    'Gas City',
    'the formula graph and step checks the Go dispatcher executes',
    'demonstrated and documented',
  ],
  [
    'Claude Code',
    'the agent and the person; hooks block tool calls; GitHub rules plus a Claude Approvals policy check',
    'documented',
  ],
  [
    'OpenHands software factory',
    "GitHub statuses on the exact head plus the watchdog's code",
    'demonstrated and documented',
  ],
  [
    'Factory (Droid)',
    "the orchestrator agent, autonomy tiers on commands, the provider's branch rules",
    'documented',
  ],
  ['Tessl Factory', "declarative loops and the person's review", 'documented'],
  ['Mastra Factory', 'board phases and rules, and the person', 'documented and demonstrated'],
  [
    'orch',
    'TypeScript transitions and gates, verification orch runs, mergeDecision, the post-merge tree check',
    'demonstrated, this repository',
  ],
];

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

function Matrix() {
  return (
    <Grid name="Orchestration systems compared" columns={MATRIX_COLUMNS} stack>
      {MATRIX.map(([tool, ...cells]) => (
        <TableRow key={tool} role="row" data-tool={tool}>
          <TableCell component="th" scope="row" role="rowheader">
            {tool}
          </TableCell>
          {cells.map((cell, i) => (
            <TableCell key={MATRIX_COLUMNS[i + 1]} role="cell">
              {cell}
            </TableCell>
          ))}
        </TableRow>
      ))}
    </Grid>
  );
}

// --- Assurance alternatives ---

/** The four merge assurances, in the ticket's order, each with who provides it and its basis. */
const ASSURANCES: [assurance: string, who: string][] = [
  [
    '1. Pinning a delivered head to successful verification',
    'orch; AO and the OpenHands watchdog also pin the head (demonstrated)',
  ],
  [
    '2. Requiring an up-to-date branch',
    "GitHub's up-to-date rule; then orch's receipt says prevented (documented)",
  ],
  [
    '3. Verifying an integration candidate before merging',
    'A merge queue: it tests the PR merged with the latest base (documented)',
  ],
  [
    '4. Comparing the resulting tree after merging',
    "orch's detected: the merged tree compared with the verified tree (demonstrated)",
  ],
];

/** The nine parts of the combination (docs/landscape.md, Conclusion). */
const COMBINATION = [
  'a persistent dependency-aware backlog',
  'autonomous progression',
  'a code-enforced workflow',
  'explicitly bound evidence',
  'verification orch runs itself',
  'recorded review and approval rationale',
  'exact-head delivery',
  'a confirmed merge outcome',
  'inspectable local history',
];

export const LANDSCAPE: TourSlide[] = [
  {
    id: 'landscape',
    title:
      "orch didn't invent queues, agents, review or auto-merge. What it adds is integrating them " +
      'into one code-gated, traceable delivery lifecycle.',
    takeaway: 'Nine operating models, and what holds each to delivery:',
    body: (
      <>
        <Models />
        <SourceNote>
          {SOURCE}. Documented, 2026-12-06: Claude Code, cloud agents, merge queues. Demonstrated:
          Beads and Gas Town, 2026-12-06; orch, this repository. Claimed, 2026-11-24: the other
          three.
        </SourceNote>
      </>
    ),
  },
  {
    id: 'alternatives',
    title: 'Others favour breadth and concurrency. orch holds merge eligibility in code.',
    takeaway: 'The orchestration systems compared on 2026-12-06:',
    body: (
      <>
        <Columns count={3}>
          {DIFFERENCES.map(([tool, text]) => (
            <Panel key={tool}>
              <Typography data-compare={tool}>
                <strong>{tool}</strong> {text}
              </Typography>
            </Panel>
          ))}
        </Columns>
        <Matrix />
        <SourceNote>
          {SOURCE}, &quot;Named comparisons, 2026-12-06&quot;. Nothing was run.
        </SourceNote>
      </>
    ),
  },
  {
    id: 'assurance-alternatives',
    title:
      "Auto-merge isn't the differentiator, and a merge queue's pre-merge integration check is " +
      "stronger than orch's.",
    body: (
      <>
        <Columns count={2}>
          <Box>
            <Typography sx={{ mb: 2, maxWidth: measure }} data-line="agents">
              Claude Code, GitHub Copilot coding agent and Devin can each merge through GitHub
              auto-merge with nobody acting (documented). For Cursor cloud agents that was not found
              in the documentation read, which does not mean it cannot (unverified).
            </Typography>
            <Typography sx={{ maxWidth: measure }} data-line="advantages">
              <strong>Their real advantages:</strong> concurrency · cloud execution · team use ·
              agent choice · zero setup · enterprise governance · pre-merge integration testing (a
              merge queue).
            </Typography>
          </Box>
          <Typography sx={{ maxWidth: measure }} data-line="combination">
            <strong>What orch combines:</strong> {COMBINATION.join(' · ')}. Of the nine systems
            compared on 2026-12-06, none read combines all nine.
          </Typography>
        </Columns>
        <Lead>
          <strong>A merge queue gives stronger pre-merge integration assurance than orch.</strong>
        </Lead>
        <Grid name="The four merge assurances" columns={['Merge assurance', 'Who provides it']}>
          {ASSURANCES.map(([assurance, who]) => (
            <TableRow key={assurance} data-assurance={assurance}>
              <TableCell component="th" scope="row">
                {assurance}
              </TableCell>
              <TableCell>{who}</TableCell>
            </TableRow>
          ))}
        </Grid>
        <Bridge>Next: exactly where orch&apos;s own guarantees end.</Bridge>
        <SourceNote>
          {SOURCE}, &quot;The finding&quot;, the two &quot;Adjacent&quot; sections and
          &quot;Conclusion&quot;, read 2026-12-06.
        </SourceNote>
      </>
    ),
  },
];
