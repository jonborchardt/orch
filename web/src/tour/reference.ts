/**
 * The reference installation (ticket 0390): a dated snapshot of the author's own orch
 * installation, taken once with the commands below and never read from this installation. The
 * Tour shows it beside, and labelled apart from, this installation's live results. To update it,
 * rerun every command at one moment, replace the figures and `takenAt` together, and do the same in
 * `docs/tour.md` (its "Reference snapshot" section). Later tickets add their own dated blocks.
 */

export interface ReferenceFigure {
  label: string;
  value: number;
  /** The count `value` is out of, when it has one. */
  denominator?: number;
  population: string;
  window: string;
  definition: string;
  /** The read-only command that printed it, verbatim. */
  command: string;
}

const METRICS = 'orch metrics --json';
const PRS =
  'gh pr list --repo jonborchardt/orch --state merged --search "merged:>=2026-11-23" ' +
  '--limit 1000 --json headRefName ' +
  `--jq '[.[] | select(.headRefName | startswith("factory/job-"))] | length'`;

export const REFERENCE = {
  /** When the commands ran, UTC. */
  takenAt: '2026-12-07 04:11 UTC',
  source:
    "The author's orch installation: its local SQLite record and the orch repository on GitHub",
  figures: [
    {
      label: 'Verified tickets delivered',
      value: 290,
      population: "Tickets of every repository in the author's record",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Distinct tickets of completed jobs whose pull request orch merged at the exact commit it ' +
        'verified (a pr.merged event with ok, a merge commit, verified true, and a ticket): ' +
        'delivered.tickets.',
      command: METRICS,
    },
    {
      label: 'Unattended completion',
      value: 235,
      denominator: 279,
      population: "Finished jobs the controller ran, every repository in the author's record",
      window: 'Whole record, to 2026-12-07',
      definition:
        'Finished controller-run jobs with a recorded merge (a pr.merged event with ok and a ' +
        'merge commit) by the controller and no intervention by a person, out of all finished ' +
        'controller-run jobs: unattended.n of unattended.of.',
      command: METRICS,
    },
    {
      label: 'orch PRs merged from factory jobs',
      value: 191,
      population: 'Merged pull requests of the orch repository whose branch a factory job made',
      window: '2026-11-23 to 2026-12-07',
      definition:
        'Pull requests of github.com/jonborchardt/orch merged on or after 2026-11-23 whose head ' +
        'branch starts with factory/job-, as GitHub lists them.',
      command: PRS,
    },
  ] satisfies ReferenceFigure[],
} as const;
