/**
 * The reference installation (ticket 0390): a dated snapshot of the author's own orch
 * installation, taken once with the read-only commands below and never read from this
 * installation. The Tour shows it labelled as the author's snapshot. To update it, rerun every
 * command at one moment, replace the figures and `takenAt` together, and do the same in
 * `docs/tour.md` (its "Reference snapshot" section, which also holds the counting rule of the
 * event walk).
 */

export interface ReferenceFigure {
  label: string;
  value: number;
  /** The count `value` is out of, when it has one. */
  denominator?: number;
  population: string;
  window: string;
  /** One sentence of at most 140 characters; the full definition is in docs/tour.md. */
  definition: string;
  /** The read-only command that printed it, verbatim. */
  command: string;
  /** The label of the compact tile on the `already-operating` slide. */
  short: string;
  /** The day the count starts, where the number means nothing without it. */
  since?: string;
}

const METRICS = 'orch metrics --json';
const PR_LIST =
  'gh pr list --repo jonborchardt/orch --state merged --search "merged:>=2026-11-23" ' +
  '--limit 1000 --json headRefName ';
/** Two counts: the pull requests of factory jobs, then every merged pull request. */
const PRS =
  `${PR_LIST}--jq '[.[] | select(.headRefName | startswith("factory/job-"))] | length'` +
  ` && ${PR_LIST}--jq 'length'`;
const EVENTS =
  'orch job list --json, then orch job events <id> --limit 100000 --json for each completed job';

export const REFERENCE = {
  /** When the commands ran, UTC. */
  takenAt: '2026-12-08 18:44 UTC',
  source:
    "The author's orch installation: its local SQLite record and the orch repository on GitHub",
  figures: [
    {
      label: 'Verified tickets delivered',
      short: 'tickets delivered by a verified merge',
      value: 304,
      population: "Tickets of every repository in the author's record",
      window: 'Whole record, to 2026-12-08',
      definition:
        'Distinct tickets whose pull request orch merged at the exact commit it verified ' +
        '(delivered.tickets).',
      command: METRICS,
    },
    {
      label: 'Unattended completion',
      short: 'controller-run jobs merged unattended',
      value: 242,
      denominator: 291,
      population: "Finished jobs the controller ran, every repository in the author's record",
      window: 'Whole record, to 2026-12-08',
      definition:
        'Finished controller-run jobs the controller merged with no intervention by a person, ' +
        'out of all finished controller-run jobs.',
      command: METRICS,
    },
    {
      label: 'Exact-head merges',
      short: 'merges at the exact commit orch verified',
      value: 311,
      denominator: 312,
      population: "Recorded merges of the author's completed jobs, every repository",
      window: 'Whole record, to 2026-12-08',
      definition:
        'Recorded merges whose merged head is the exact commit orch verified, out of all ' +
        'recorded merges.',
      command: EVENTS,
    },
    {
      label: 'Merged-tree matches since tree comparison began',
      short: 'merged trees identical to the verified tree',
      since: '2026-12-01',
      value: 87,
      denominator: 87,
      population: 'Recorded merges whose evidence compares the merged tree with the verified tree',
      window: '2026-12-01 (first comparison) to 2026-12-08',
      definition:
        'Recorded merges whose merged tree equals the tree orch verified, out of recorded merges ' +
        'that compared the two.',
      command: EVENTS,
    },
    {
      label: 'orch PRs merged from factory jobs',
      short: "orch's own pull requests merged from factory jobs",
      since: '2026-11-23',
      value: 217,
      denominator: 221,
      population: 'Pull requests of the orch repository merged on or after 2026-11-23',
      window: '2026-11-23 to 2026-12-08',
      definition:
        'Merged pull requests of jonborchardt/orch whose head branch starts with factory/job-, ' +
        'out of all merged since 2026-11-23.',
      command: PRS,
    },
  ] satisfies ReferenceFigure[],
} as const;

/**
 * The reference installation's model comparison (ticket 0395), taken in the same sitting as
 * `REFERENCE`: the four reviewer roles that drew Sonnet or Haiku, and the builder's two models.
 * `docs/tour.md` ("Model comparison") holds the walk that printed the reviewer counts and the
 * removal, and what `/api/agents` answered for the builders.
 */
export const MODELS = {
  takenAt: REFERENCE.takenAt,
  roles: ['code-quality', 'ui-design', 'ux', 'accessibility'],
  /** The span in which these roles' reviews carry both models, UTC. */
  window: { from: '2026-11-26 10:06 UTC', to: '2026-11-28 23:14 UTC' },
  /** Reviews with a verdict in the window; an objection is a `changes` verdict. */
  reviewers: [
    { model: 'Sonnet', objections: 3, reviews: 151 },
    { model: 'Haiku', objections: 29, reviews: 162 },
  ],
  /** The last draw of Sonnet for these roles, and the first draw after it, UTC. */
  removed: { lastDraw: '2026-11-28 21:36 UTC', nextDraw: '2026-11-28 22:59 UTC' },
  /** Haiku's reviews of these roles from the last Sonnet draw to the snapshot. */
  haikuSince: { objections: 106, reviews: 552 },
  /**
   * The builder role per model, whole record: jobs drawn, and the share of those with a finished
   * verification run whose first one passed, as `/api/agents` printed it. `passed` of `verified`
   * is that rate as counts: the only fraction with `verified` at most `jobs` that equals it.
   */
  builders: [
    { model: 'Opus', jobs: 102, firstPass: 0.8725490196078431, passed: 89, verified: 102 },
    { model: 'Fable', jobs: 112, firstPass: 0.8715596330275229, passed: 95, verified: 109 },
  ],
} as const;
