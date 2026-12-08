/**
 * The Landscape group (ticket 0394): the operating models orch sits among, the orchestration
 * systems compared on 2026-12-06, and the coding agents and merge automation beside them. Every
 * statement about another tool restates `docs/landscape.md` with its basis label, named in each
 * slide's source note; a cell that page does not state reads "not covered", never a guess.
 */
import { TableCell, TableRow, Typography } from '@mui/material';

import { Columns, Grid, Lead, Panel } from './diagram.tsx';
import type { TourSlide } from './slides.ts';
import { SourceNote } from './SourceNote.tsx';

/** The study every competitor statement on these slides comes from. */
const SOURCE = 'docs/landscape.md';
/** A cell `docs/landscape.md` gives no statement for; 2026-12-07 is the latest reading that looked. */
const NOT_COVERED = 'not covered by the 2026-12-07 reading';

// --- Landscape ---

/** The eight dimensions the operating models are compared on, as ticket 0394 names them. */
const DIMENSIONS = [
  'What work is delegated',
  'Who coordinates',
  'Unit of work',
  'Expected supervision',
  'What enforces progression',
  'What counts as delivery',
  'What evidence is kept',
  'What stops an inadequately verified change from merging',
];

/**
 * One row per operating model: its example in `docs/landscape.md` (a "By category" row or a named
 * comparison), then one cell per dimension. The cells ticket 0401 filled restate that page's
 * "Operating-model cells, 2026-12-07" and name the products they were read from.
 */
const MODELS: {
  model: string;
  example: string;
  cells: [string, string, string, string, string, string, string, string];
}[] = [
  {
    model: 'Interactive coding assistants',
    example: "Claude Code's own features",
    cells: [
      'sessions, cloud threads, scheduled tasks, PR watches',
      'the agent and the person in the session, or a lead agent',
      'a task, in a session or a cloud thread',
      'the person supervising',
      'the agent and the person; hooks can block a tool call',
      'usually a PR ready for review',
      'session logs, project memory, the Approvals comment with reasons',
      'GitHub branch rules and a required Claude Approvals check',
    ],
  },
  {
    model: 'Autonomous task-to-PR agents',
    example: 'cloud agents',
    cells: [
      'one task, up to a PR, and with auto-merge on, up to the merge',
      'the agent, from a task prompt',
      'one task',
      'none while the task runs, then a person reviews the PR; Devin asks only on a substantive decision, and teammates can steer a running Cursor agent',
      "the agent inside the task; around it the host's rulesets and branch protections, and hooks that run commands during the agent's work (Copilot, Cursor)",
      'a PR; with auto-merge on, the merge',
      "Copilot's session logs, which do not replace review and testing; screenshots, videos, logs and a run transcript from Cursor's agents; Devin's PR, and a link to the session when a PR comment started it",
      "the host's branch rules (required checks, reviews if configured); several merge on green through the host's auto-merge",
    ],
  },
  {
    model: 'Worktree and agent-session managers',
    example: 'worktree GUIs',
    cells: [
      'several sessions side by side',
      'the person, choosing what each session does',
      'a session',
      'each session watched by the person',
      'AO: code sends failed checks, review comments and merge conflicts to the owning session; the orchestrating agent is steered by its prompt, and the merge check is code',
      'AO: a merged PR, merged when asked and only at the exact head named; a ready PR raises a notification, not a merge',
      'AO: a local SQLite store of sessions, PRs, checks, comments, reviews and a change log',
      'human review',
    ],
  },
  {
    model: 'Dependency-aware work trackers',
    example: 'Beads',
    cells: [
      'not applicable: it runs no agents; it records work state',
      'any number of agents claim ready work',
      'an issue in a persistent dependency graph',
      'none to choose the next work: the graph decides; a person only where a human gate parks a step',
      'the dependency graph decides readiness; the agent decides the rest',
      "an issue closed, at the agent's call",
      'an events history of every change, version-controlled',
      'not applicable: it does not merge',
    ],
  },
  {
    model: 'Multi-agent factories and orchestrators',
    example: 'Gas Town',
    cells: [
      'the whole delivery, merge included',
      'agents, from written procedures',
      'a bead (a work item); convoys bundle beads',
      'work keeps going without a person or a terminal',
      'agents following procedures',
      'a merged branch proved by a post-merge check',
      'the bead ledger and mail',
      "the merging agent's judgement; it may merge past a failure it judges pre-existing",
    ],
  },
  {
    model: 'Specification frameworks',
    example: 'spec frameworks',
    cells: [
      'the steps of one feature, as long as the agent keeps to the procedure',
      'a written procedure the agent follows',
      'one feature',
      NOT_COVERED,
      NOT_COVERED,
      NOT_COVERED,
      NOT_COVERED,
      'human review',
    ],
  },
  {
    model: 'Review and attestation systems',
    example: 'review bots',
    cells: [
      'a review of every PR',
      'not applicable: they comment on PRs others open',
      'a PR someone else opened',
      'a person still reviews, unless a policy lets the reviewer approve low-risk PRs or a watchdog merges on its statuses',
      'nothing in the reviewer itself; the host, where its check is made required',
      'a review on the PR (comments, a check, an approving review where allowed), not a merge',
      'what the review leaves on the PR: comments with reasons, a check, exact-head statuses',
      'nothing by themselves unless made a required check; some approve low-risk PRs by policy',
    ],
  },
  {
    model: 'Merge and integration automation',
    example: 'merge queues',
    cells: [
      'merging approved PRs',
      'not applicable: they order merges, they do not write code',
      'a PR, tested with the latest base and the PRs ahead of it',
      'someone or something queues the PR, then nobody acts',
      "the queue's own rules: order, required checks on the combined changes, removal on failure",
      'the PR merged into the base branch after the checks passed on the combined changes',
      "the queue's reports on the PR: why it was removed, what a held PR waits on",
      'the queue tests the integration candidate before landing',
    ],
  },
  {
    model: 'orch',
    example: 'this repository',
    cells: [
      'a backlog, from ticket to merge',
      'code: the controller and TypeScript transitions',
      'a ticket',
      'a person answers stops and exceptions',
      'TypeScript transitions and gates',
      'a verified merge that closes the ticket',
      'a per-change record bound to commits, and a receipt on the PR',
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
                example: {m.example}
              </Typography>
            )}
          </TableCell>
          {m.cells.map((cell, i) => (
            <TableCell key={DIMENSIONS[i]} role="cell">
              {cell}
            </TableCell>
          ))}
        </TableRow>
      ))}
    </Grid>
  );
}

// --- Alternatives ---

/** `docs/landscape.md`'s Matrix, row for row, shortened without changing its meaning. */
const MATRIX_COLUMNS = [
  'Tool',
  'Primary operating model',
  'Coordination and autonomy',
  'What enforces delivery',
  'Distinctive strength or trade-off',
];
const MATRIX: [
  tool: string,
  model: string,
  coordination: string,
  enforces: string,
  trade: string,
][] = [
  [
    'Beads',
    'a dependency-aware work graph agents read and write',
    'any number of agents claim ready work; no delivery of its own',
    'not applicable: it records work state; gates can wait on a PR or CI run',
    'shared, distributed, version-controlled work state; deliberately not a factory',
  ],
  [
    'Gas Town',
    'a town of long-lived agents under a daemon',
    'many agents at once, restarted and nudged; merges by an agent',
    'agents following written procedures; Go transports and proves a few steps',
    'breadth: concurrency, persistent coordination, self-restart; the merge is a judgement',
  ],
  [
    'AO',
    'a desktop app supervising a fleet of agent sessions, one worktree each',
    'an orchestrating agent spawns workers; CI and review feedback routed back; a person merges',
    "the app's code for feedback routing and the merge check; the person for the decision",
    'many agents and about 35 CLIs, live board, mobile; no enforced stages',
  ],
  [
    'Gas City',
    'a platform for building factories: formulas run as graphs over beads',
    'an out-of-session orchestrator fans ready steps to pools of agents; publishes a PR only when authorized',
    'the formula graph and step checks the Go dispatcher executes',
    'configurable, concurrent, crash-surviving; you assemble the factory and its gates',
  ],
  [
    'Claude Code',
    'Claude sessions locally and in the cloud: teams, projects, scheduled tasks',
    'lead agents and threads in parallel; auto-fix and PR Steward push fixes; the host merges',
    'the agent and the person; hooks block tool calls; GitHub rules plus a Claude Approvals policy check',
    'zero setup, first party, cloud scale, team policy; no enforced lifecycle',
  ],
  [
    'OpenHands software factory',
    'four independent scheduled automations: triage, developer, reviewer, watchdog',
    'concurrent developer agents; a deterministic watchdog merges',
    "GitHub statuses on the exact head plus the watchdog's code",
    "issue to merge with a code-run merge and a current-base rule; review evidence is an agent's status",
  ],
  [
    'Factory (Droid)',
    'hosted orchestrator agents: Missions, Workstreams, automations',
    'an orchestrator delegates to Droid agents; auto-fix on by default; auto-merge per PR',
    "the orchestrator agent, autonomy tiers on commands, the provider's branch rules",
    'scale, cloud computers, integrations; its merge-after-approval rule is an instruction',
  ],
  [
    'Tessl Factory',
    'hosted loops that turn a labelled issue into a PR and shepherd it',
    'event loops run agents; a separate reviewer app; a person merges',
    "declarative loops and the person's review",
    'zero local setup and a separate review identity; delivery stops at the PR',
  ],
  [
    'Mastra Factory',
    'a self-hosted or hosted board: issues move through phases to a reviewed PR',
    'an agent per phase moves its own card; plans wait for a person; a person merges',
    'board phases and rules, and the person',
    'team boards and integrations; the agent moves the card and has a merge tool',
  ],
  [
    'orch',
    'a local foreground controller draining one queue through code-gated stages',
    'one Claude Code child; one ticket per repository at a time (two with CI overlap); merges if opted in',
    'TypeScript transitions and gates, verification orch runs, mergeDecision, the post-merge tree check',
    'evidence and predictability; gives up concurrency, teams, other agents and hosts',
  ],
];

/** One sentence or two per tool, opening with its name: the difference that matters. */
const DIFFERENCES: [tool: string, text: string][] = [
  [
    'Beads',
    'is a dependency-aware work tracker for agents, shared between people and machines, with many integrations and use without any factory. orch shares its ideas and took its dependency-aware ticket model from it, as concepts and no code: blocking dependencies, computed readiness, refused cycles, an atomic claim, agent-discovered work. The scope differs: Beads is a work-state system; orch is a delivery control plane that adds stages, executed verification, review, and a merge that closes the ticket only on proof. Beads does not try to be a software factory.',
  ],
  [
    'Gas Town',
    'runs many long-lived agents at once under a daemon that restarts them, and an agent, the Refinery, merges; for a failure it judges pre-existing, it files a bug and merges. orch keeps one controller and one Claude child, holds merge eligibility in code, and never merges past a failing check. Daemon and concurrency breadth against code-held merge eligibility is a different architectural choice, not a lesser one.',
  ],
  [
    'AO',
    '(agent-orchestrator, now Orchestrator.inc) orchestrates sessions: many agents and agent types, a live board, mobile control, cloud workers. It makes exact-head merges a person asks for, with the head and its checks read fresh from GitHub. orch enforces a lifecycle: the stages before the merge are code an agent cannot skip, so the merge can run without a person.',
  ],
  [
    'Gas City',
    'is a platform for building factories, the closest design here to code-run gates: its Go dispatcher runs each step check. It is concurrent and survives crashes; its default pack publishes a PR only when authorized and has no merge step. With Gas City you build the factory and choose its gates; in orch they are fixed, and it merges itself.',
  ],
  [
    'Claude Code',
    '(its own features) gives parallel sessions locally and in the cloud with zero setup, first-party support and team policies; the host merges. orch uses Claude Code as its worker and adds what sits outside the session: stages decided in code, verification orch runs, recorded review and approval, its own exact-head merge. They compose rather than compete.',
  ],
  [
    'OpenHands software factory',
    "runs concurrent developer agents with any agent and model, and a deterministic watchdog merges the exact head on a current base: the closest system here to orch's merge rule. orch executes the verification itself and pins it to a commit, rather than reading a status a review automation reports, and gates the stages before the merge in code.",
  ],
  [
    'Factory (Droid)',
    'runs hosted orchestrator agents at scale on cloud computers, with many integrations and enterprise controls; auto-merge is per PR, and in its CVE remediation the rule to merge only after a person selects Merge PR is an instruction it does not enforce. In orch, the rule that a merge needs verified evidence is code.',
  ],
  [
    'Tessl Factory',
    'runs hosted loops from a labelled issue to a PR with no local setup and a separate reviewer app; a person merges. orch continues past the PR to a verified merge, with stages and evidence gates in code.',
  ],
  [
    'Mastra Factory',
    "moves issues through board phases to a reviewed PR, with team boards and integrations; the agent moves its own card, a person makes the merge decision, and agents also have a merge tool. In orch no agent moves a ticket to its next stage: the controller does, after code validated the stage's artifact.",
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
    takeaway: 'Nine operating models, on eight dimensions:',
    body: (
      <>
        <Models />
        <Lead>
          orch did not invent ticket queues, autonomous agents, review, verification or auto-merge:
          each exists in a system compared here. Its difference is integrating them into a locally
          controlled, code-gated, traceable delivery lifecycle.
        </Lead>
        <SourceNote>
          {SOURCE}, &quot;By category&quot;, &quot;Named comparisons&quot; and &quot;Operating-model
          cells, 2026-12-07&quot;; each model through its example. Interactive coding assistants:
          Claude Code&apos;s own features, documented, 2026-12-06. Autonomous task-to-PR agents:
          cloud agents, claimed, 2026-11-24; merge column documented, 2026-12-06; supervision,
          progression and evidence from GitHub Copilot coding agent, Devin and Cursor cloud agents,
          documented, 2026-12-07. Worktree and agent-session managers: worktree GUIs, claimed,
          2026-11-24; progression, delivery and evidence describe AO only, demonstrated, 2026-12-07.
          Dependency-aware work trackers: Beads, demonstrated, 2026-12-06; supervision demonstrated,
          2026-12-07. Multi-agent factories and orchestrators: Gas Town, demonstrated, 2026-12-06.
          Specification frameworks: spec frameworks, claimed, 2026-11-24; no specification framework
          is named in {SOURCE}, so none was read on 2026-12-07. Review and attestation systems:
          review bots, claimed, 2026-11-24; approvals documented, 2026-12-06; supervision,
          progression, delivery and evidence from Claude Code Review and Claude Approvals,
          Cursor&apos;s approval agent, Tessl Review and OpenHands&apos; reviewer automation,
          documented, 2026-12-07; the attestation projects could not be identified on 2026-12-07 and
          were not read. Merge and integration automation: merge queues, documented, 2026-12-06;
          supervision, progression, delivery and evidence from GitHub Merge Queue and Mergify,
          documented, 2026-12-07. orch: demonstrated, this repository. A cell reading &quot;
          {NOT_COVERED}&quot; has no statement in {SOURCE}.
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
        <Matrix />
        {DIFFERENCES.map(([tool, text]) => (
          <Typography key={tool} sx={{ my: 1.5 }} data-compare={tool}>
            <strong>{tool}</strong> {text}
          </Typography>
        ))}
        <SourceNote>
          {SOURCE}, &quot;Named comparisons, 2026-12-06&quot;: its Matrix and one entry per tool,
          read 2026-12-06. Beads: demonstrated, 2026-12-06. Gas Town: demonstrated, re-read
          2026-12-06. AO: demonstrated and documented, 2026-12-06. Gas City: demonstrated and
          documented, 2026-12-06. Claude Code: documented, 2026-12-06. OpenHands software factory:
          demonstrated and documented, 2026-12-06. Factory (Droid): documented, 2026-12-06. Tessl
          Factory: documented, 2026-12-06. Mastra Factory: documented and demonstrated, 2026-12-06.
          orch: demonstrated, this repository. Nothing was run or benchmarked.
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
        <Lead>
          Automatic merging is not orch&apos;s differentiator: several systems land agent-written
          work with nobody acting at merge time.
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
        <Lead>
          <strong>A merge queue gives stronger pre-merge integration assurance than orch</strong>:
          it tests the combination before it lands, where orch either relies on GitHub&apos;s
          up-to-date rule or detects a difference afterwards.
        </Lead>
        <Typography sx={{ my: 2 }} data-line="combination">
          What orch combines: {COMBINATION.join(' · ')}. Among the nine systems compared on
          2026-12-06, the closest on parts of this are OpenHands software factory, Gas City and AO;
          none read combines all nine.
        </Typography>
        <Typography sx={{ my: 2 }} data-line="advantages">
          Their real advantages: concurrency, cloud execution, team use, agent choice, zero setup,
          enterprise governance, and, for a merge queue, pre-merge integration testing. orch&apos;s
          trade: one person, one machine, about one ticket at a time per repository, Claude Code and
          GitHub only, and assurance no stronger than the checks the repository commits.
        </Typography>
        <SourceNote>
          {SOURCE}, &quot;Adjacent: task-to-PR coding agents&quot;, &quot;Adjacent: merge queues and
          the four merge assurances&quot;, &quot;Claude Code&apos;s own orchestration&quot; and
          &quot;Conclusion&quot;, read 2026-12-06. Claude Code: documented, 2026-12-06. GitHub
          Copilot coding agent: documented, 2026-12-06. Devin: documented, 2026-12-06. Cursor cloud
          agents: documented and unverified, 2026-12-06. GitHub&apos;s up-to-date rule: documented,
          2026-12-06. Merge queue: GitHub Merge Queue and Mergify, documented, 2026-12-06. AO:
          demonstrated, 2026-12-06. OpenHands watchdog: demonstrated, 2026-12-06. Gas City:
          demonstrated, 2026-12-06. orch: demonstrated, this repository.
        </SourceNote>
      </>
    ),
  },
];
