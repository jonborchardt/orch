/**
 * The reference installation (ticket 0390): a dated snapshot of the author's own orch
 * installation, taken once with the read-only commands below and never read from this
 * installation. The Tour shows it beside, and labelled apart from, this installation's live
 * results. To update it, rerun every command at one moment, replace the figures and `takenAt`
 * together, and do the same in `docs/tour.md` (its "Reference snapshot" section, which also holds
 * the counting rule of the event walk).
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
  takenAt: '2026-12-07 07:30 UTC',
  source:
    "The author's orch installation: its local SQLite record and the orch repository on GitHub",
  figures: [
    {
      label: 'Verified tickets delivered',
      short: 'tickets delivered by a verified merge',
      value: 292,
      population: "Tickets of every repository in the author's record",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Distinct tickets whose pull request orch merged at the exact commit it verified ' +
        '(delivered.tickets).',
      command: METRICS,
    },
    {
      label: 'Unattended completion',
      short: 'controller-run jobs merged unattended',
      value: 235,
      denominator: 279,
      population: "Finished jobs the controller ran, every repository in the author's record",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Finished controller-run jobs the controller merged with no intervention by a person, ' +
        'out of all finished controller-run jobs.',
      command: METRICS,
    },
    {
      label: 'Exact-head merges',
      short: 'merges at the exact commit orch verified',
      value: 299,
      denominator: 300,
      population: "Recorded merges of the author's completed jobs, every repository",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Recorded merges whose merged head is the exact commit orch verified, out of all ' +
        'recorded merges.',
      command: EVENTS,
    },
    {
      label: 'Merged-tree matches since tree comparison began',
      short: 'merged trees identical to the verified tree',
      since: '2026-12-01',
      value: 75,
      denominator: 75,
      population: 'Recorded merges whose evidence compares the merged tree with the verified tree',
      window: '2026-12-01 (first comparison) to 2026-12-07',
      definition:
        'Recorded merges whose merged tree equals the tree orch verified, out of recorded merges ' +
        'that compared the two.',
      command: EVENTS,
    },
    {
      label: 'orch PRs merged from factory jobs',
      short: "orch's own pull requests merged from factory jobs",
      since: '2026-11-23',
      value: 193,
      denominator: 196,
      population: 'Pull requests of the orch repository merged on or after 2026-11-23',
      window: '2026-11-23 to 2026-12-07',
      definition:
        'Merged pull requests of jonborchardt/orch whose head branch starts with factory/job-, ' +
        'out of all merged since 2026-11-23.',
      command: PRS,
    },
  ] satisfies ReferenceFigure[],
} as const;
