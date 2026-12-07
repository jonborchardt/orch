/**
 * The reference installation (ticket 0390): a dated snapshot of the author's own orch
 * installation, taken once with the read-only commands below and never read from this
 * installation. The Tour shows it beside, and labelled apart from, this installation's live
 * results. To update it, rerun every command at one moment, replace the figures and `takenAt`
 * together, and do the same in `docs/tour.md` (its "Reference snapshot" section, which also holds
 * the counting rule of the event walk). Later tickets add their own dated blocks.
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
}

const METRICS = 'orch metrics --json';
const PRS =
  'gh pr list --repo jonborchardt/orch --state merged --search "merged:>=2026-11-23" ' +
  '--limit 1000 --json headRefName ' +
  `--jq '[.[] | select(.headRefName | startswith("factory/job-"))] | length'`;
const EVENTS =
  'orch job list --json, then orch job events <id> --limit 100000 --json for each completed job';

export const REFERENCE = {
  /** When the commands ran, UTC. */
  takenAt: '2026-12-07 06:22 UTC',
  source:
    "The author's orch installation: its local SQLite record and the orch repository on GitHub",
  figures: [
    {
      label: 'Verified tickets delivered',
      value: 291,
      population: "Tickets of every repository in the author's record",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Distinct tickets whose pull request orch merged at the exact commit it verified ' +
        '(delivered.tickets).',
      command: METRICS,
    },
    {
      label: 'Unattended completion',
      value: 235,
      denominator: 278,
      population: "Finished jobs the controller ran, every repository in the author's record",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Finished controller-run jobs the controller merged with no intervention by a person, ' +
        'out of all finished controller-run jobs.',
      command: METRICS,
    },
    {
      label: 'Exact-head merges',
      value: 298,
      denominator: 299,
      population: "Recorded merges of the author's completed jobs, every repository",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Recorded merges whose merged head is the exact commit orch verified, out of all ' +
        'recorded merges.',
      command: EVENTS,
    },
    {
      label: 'Merged-tree matches since tree comparison began',
      value: 74,
      denominator: 74,
      population: 'Recorded merges whose evidence compares the merged tree with the verified tree',
      window: '2026-12-01 (first comparison) to 2026-12-07',
      definition:
        'Recorded merges whose merged tree equals the tree orch verified, out of recorded merges ' +
        'that compared the two.',
      command: EVENTS,
    },
    {
      label: 'orch PRs merged from factory jobs',
      value: 192,
      population: 'Merged pull requests of the orch repository whose branch a factory job made',
      window: '2026-11-23 to 2026-12-07',
      definition:
        'Pull requests of jonborchardt/orch merged on or after 2026-11-23 whose head branch ' +
        'starts with factory/job-.',
      command: PRS,
    },
  ] satisfies ReferenceFigure[],
} as const;
