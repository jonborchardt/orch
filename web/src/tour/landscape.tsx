/**
 * The Landscape group (ticket 0394): the operating models orch sits among, the orchestration
 * systems compared on 2026-12-06, and the coding agents and merge automation beside them. Every
 * statement about another tool restates `docs/landscape.md` with its basis label, named in each
 * slide; a cell that page does not state is a dash that reads "not covered", never a guess.
 */
import { Box, TableCell, TableRow, Typography } from '@mui/material';

import { measure, visuallyHidden } from '../theme.ts';
import { Bridge, Columns, Grid, Lead, Panel } from './diagram.tsx';
import type { TourSlide } from './slides.ts';
import { SourceNote } from './SourceNote.tsx';

/** The study every competitor statement on these slides comes from. */
const SOURCE = 'docs/landscape.md';
/** A cell `docs/landscape.md` gives no statement for: a dash to the eye, these words to a reader. */
const NOT_COVERED = 'not covered';

// --- Landscape ---

/**
 * The four of ticket 0394's eight dimensions that carry the slide's point, who holds a change to
 * delivery: a slide read from across a room has room for no more.
 */
const DIMENSIONS = [
  'Who coordinates',
  'What enforces progression',
  'What counts as delivery',
  'What stops an inadequately verified change from merging',
];

/**
 * One row per operating model: its example in `docs/landscape.md` (a "By category" row or a named
 * comparison) with that statement's basis label and read date, then one cell per dimension.
 */
const MODELS: {
  model: string;
  example: string;
  basis: string;
  cells: [string, string, string, string];
}[] = [
  {
    model: 'Interactive coding assistants',
    example: "Claude Code's own features",
    basis: 'documented, 2026-12-06',
    cells: [
      'the agent and the person in the session, or a lead agent',
      'the agent and the person; hooks can block a tool call',
      'usually a PR ready for review',
      'GitHub branch rules and a required Claude Approvals check',
    ],
  },
  {
    model: 'Autonomous task-to-PR agents',
    example: 'cloud agents',
    basis: 'claimed, 2026-11-24',
    cells: [
      'the agent, from a task prompt',
      NOT_COVERED,
      'a PR; with auto-merge on, the merge',
      "the host's branch rules (required checks, reviews if configured); several merge on green through the host's auto-merge",
    ],
  },
  {
    model: 'Worktree and agent-session managers',
    example: 'worktree GUIs',
    basis: 'claimed, 2026-11-24',
    cells: [
      'the person, choosing what each session does',
      NOT_COVERED,
      NOT_COVERED,
      'human review',
    ],
  },
  {
    model: 'Dependency-aware work trackers',
    example: 'Beads',
    basis: 'demonstrated, 2026-12-06',
    cells: [
      'any number of agents claim ready work',
      'the dependency graph decides readiness; the agent decides the rest',
      "an issue closed, at the agent's call",
      'not applicable: it does not merge',
    ],
  },
  {
    model: 'Multi-agent factories and orchestrators',
    example: 'Gas Town',
    basis: 'demonstrated, 2026-12-06',
    cells: [
      'agents, from written procedures',
      'agents following procedures',
      'a merged branch proved by a post-merge check',
      "the merging agent's judgement; it may merge past a failure it judges pre-existing",
    ],
  },
  {
    model: 'Specification frameworks',
    example: 'spec frameworks',
    basis: 'claimed, 2026-11-24',
    cells: ['a written procedure the agent follows', NOT_COVERED, NOT_COVERED, 'human review'],
  },
  {
    model: 'Review and attestation systems',
    example: 'review bots',
    basis: 'claimed, 2026-11-24',
    cells: [
      'not applicable: they comment on PRs others open',
      NOT_COVERED,
      NOT_COVERED,
      'nothing by themselves unless made a required check; some approve low-risk PRs by policy',
    ],
  },
  {
    model: 'Merge and integration automation',
    example: 'merge queues',
    basis: 'documented, 2026-12-06',
    cells: [
      'not applicable: they order merges, they do not write code',
      NOT_COVERED,
      NOT_COVERED,
      'the queue tests the integration candidate before landing',
    ],
  },
  {
    model: 'orch',
    example: 'this repository',
    basis: 'demonstrated, this repository',
    cells: [
      'code: the controller and TypeScript transitions',
      'TypeScript transitions and gates',
      'a verified merge that closes the ticket',
      'mergeDecision: exact-head merge, current base, verified evidence; the merged tree compared after it',
    ],
  },
];

function Models() {
  return (
    <Grid name="Operating models compared" columns={['Operating model', ...DIMENSIONS]} stack>
      {MODELS.map((m) => (
        <TableRow key={m.model} role="row" data-model={m.model}>
          <TableCell component="th" scope="row" role="rowheader">
            {m.model}
            {m.model !== 'orch' && (
              <Typography variant="body2" color="text.secondary">
                example: {m.example}{' '}
                <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
                  ({m.basis})
                </Box>
              </Typography>
            )}
          </TableCell>
          {m.cells.map((cell, i) => (
            <TableCell key={DIMENSIONS[i]} role="cell">
              {cell === NOT_COVERED ? (
                <>
                  <span aria-hidden="true">—</span>
                  <Box component="span" sx={visuallyHidden}>
                    {NOT_COVERED}
                  </Box>
                </>
              ) : (
                cell
              )}
            </TableCell>
          ))}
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

/** The four coding-agent products, each with how its merge happens and that statement's basis. */
const AGENTS: { name: string; does: string; merge: string }[] = [
  {
    name: 'Claude Code',
    does: 'Cloud threads open PRs; auto-fix and PR Steward push fixes for failing checks and review comments. Zero setup, first party, parallel cloud execution.',
    merge:
      'Claude Code does not merge itself; the host merges. With GitHub auto-merge and a Claude Approvals policy that does not ask for a person, a change can merge without anyone acting (documented, [CC6] [CC10]).',
  },
  {
    name: 'GitHub Copilot coding agent',
    does: 'Works in a session on GitHub Actions or a cloud sandbox and opens a PR. Native to GitHub, with team scale and governance.',
    merge:
      'Agent Merge fixes failed workflows and conflicts; combined with GitHub auto-merge, GitHub merges the PR as soon as all requirements are met (documented, [GH2]).',
  },
  {
    name: 'Devin',
    does: "Works in its own VM, runs tests and opens PRs, under the repository's branch rules like any engineer.",
    merge:
      'Stacked PRs land bottom-up through a stack merge or GitHub auto-merge, with Devin watching CI on every layer (documented, [DV2]).',
  },
  {
    name: 'Cursor cloud agents',
    does: 'Run in VMs in parallel, produce merge-ready PRs and fix CI failures on the PRs they create; an approval agent can approve low-risk PRs within a risk threshold.',
    merge:
      'Automatic merging by the agent itself was not found in the documentation read (unverified, [CU1] [CU2] [CU3]); not found does not mean it cannot.',
  },
];

/** The four merge assurances, in the ticket's order, each with who provides it. */
const ASSURANCES: [assurance: string, who: string][] = [
  [
    '1. Pinning a delivered head to successful verification',
    "orch: it merges only the commit its verification and GitHub's checks passed on (demonstrated). AO and the OpenHands watchdog also pin the head (demonstrated).",
  ],
  [
    '2. Requiring an up-to-date branch',
    "GitHub's up-to-date rule, strict required checks (documented, [GH3]). On such a repository orch's receipt says prevented.",
  ],
  [
    '3. Verifying an integration candidate before merging',
    'A merge queue: it builds the PR merged with the latest base and the PRs ahead of it, and runs the checks on that candidate before landing (documented, [GH4]).',
  ],
  [
    '4. Comparing the resulting tree after merging',
    "orch's detected: without the up-to-date rule, orch compares the merged tree with the verified tree and records a mismatch as an unverified merge (demonstrated).",
  ],
];

/** The widest a paragraph of the assurance slide runs. */
const PROSE = { maxWidth: measure, mb: 2 };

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

function Agents() {
  return (
    <Columns count={AGENTS.length}>
      {AGENTS.map((a) => (
        <Panel key={a.name}>
          <Typography variant="h6" component="h3" sx={{ mb: 1 }}>
            {a.name}
          </Typography>
          <Typography data-agent={a.name}>{a.does}</Typography>
          <Typography sx={{ mt: 1 }} data-merge={a.name}>
            <strong>Merge:</strong> {a.merge}
          </Typography>
        </Panel>
      ))}
    </Columns>
  );
}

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
        <Typography color="text.secondary" sx={{ maxWidth: measure }} data-line="legend">
          — {NOT_COVERED}: {SOURCE} states nothing here, which says nothing about the tools.
        </Typography>
        <SourceNote>
          {SOURCE}, &quot;By category&quot; and &quot;Named comparisons&quot;. The last column for
          cloud agents and review bots&apos; approvals: documented, 2026-12-06; attestation projects
          were not re-read on 2026-12-06. orch: demonstrated, this repository.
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
        <Agents />
        <Columns count={2}>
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
          <Box sx={{ my: 2 }}>
            <Lead>
              <strong>
                A merge queue gives stronger pre-merge integration assurance than orch
              </strong>
              : it tests the combination before it lands.
            </Lead>
            <Typography sx={PROSE} data-line="combination">
              <strong>What orch combines:</strong> {COMBINATION.join(' · ')}. Among the nine systems
              compared on 2026-12-06, the closest on parts are OpenHands software factory, Gas City
              and AO; none read combines all nine.
            </Typography>
            <Typography sx={PROSE} data-line="advantages">
              <strong>Their real advantages:</strong> concurrency · cloud execution · team use ·
              agent choice · zero setup · enterprise governance · pre-merge integration testing (a
              merge queue).
            </Typography>
          </Box>
        </Columns>
        <Bridge>Next: exactly where orch&apos;s own guarantees end.</Bridge>
        <SourceNote>
          {SOURCE}, &quot;Adjacent: task-to-PR coding agents&quot;, &quot;Adjacent: merge queues and
          the four merge assurances&quot;, &quot;Claude Code&apos;s own orchestration&quot; and
          &quot;Conclusion&quot;, read 2026-12-06. Claude Code: documented. GitHub Copilot coding
          agent: documented. Devin: documented. Cursor cloud agents: documented and unverified.
          GitHub&apos;s up-to-date rule: documented. Merge queue: GitHub Merge Queue and Mergify,
          documented. AO: demonstrated. OpenHands watchdog: demonstrated. Gas City: demonstrated.
          orch: demonstrated, this repository.
        </SourceNote>
      </>
    ),
  },
];
