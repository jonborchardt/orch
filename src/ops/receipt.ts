/**
 * A job's merge receipt: one human-readable summary of the evidence orch already recorded (the
 * verified commit and its checks, review verdicts, budgets used, sensitive-path labels, human
 * decisions, and the merge). Read-only over existing rows and Git objects; it decides nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  ACCEPTANCE_EVENTS,
  type AcceptanceDecision,
  type AcceptanceEntry,
  decisionsOf,
} from '../core/acceptance.ts';
import { jobArtifactDir } from '../core/paths.ts';
import { type DiffSize, humanReviewMarkdown, plural } from '../core/pr-body.ts';
import { type DrawnModels, drawnModelsOf, ROLES } from '../core/roles.ts';
import {
  classifyChanges,
  COVERAGE_HEADING,
  coverageItems,
  coverageLine,
  coverageReasons,
  type SensitiveChange,
} from '../core/sensitive.ts';
import type { SkippedRun } from '../core/verification.ts';
import type { MergeAssurance } from '../core/workflow.ts';
import { changesBetween, diffSizeBetween } from '../git/worktree.ts';
import { listArtifacts } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes } from '../storage/events.ts';
import { acceptanceEntries, listReviews, mergeEvidence, recordedMerge } from '../storage/jobs.ts';
import type { Job, VerificationRun } from '../storage/schema.ts';
import { listChecks, listRuns } from '../storage/verification.ts';
import { mergedHead } from './merge-view.ts';
import { ghCwd } from './repo.ts';
import { humanReviewFor, testCountItems, testScan } from './verify.ts';

export interface Receipt {
  jobId: string;
  /** `job.ciHead`, else the head of the newest passing verification run. */
  verifiedHead: string | null;
  /**
   * `skipLine` when `verifiedHead` was delivered without a local run of its own (`baseMergeSkip`)
   * and no passed run is recorded at it since (`shownSkip`); `checks` are then those of the run it
   * names. Null otherwise.
   */
  skipped: string | null;
  checks: { id: string; status: string; durationMs: number | null }[];
  /**
   * The job's `models.drawn` event, only the roles that ran on the job (`ranRoles`): each role's
   * model and `sameAsAuthor`; null if not recorded.
   */
  models: DrawnModels | null;
  /**
   * `model` and `sameAsAuthor` are null when the row did not record them (legacy jobs).
   * `carriedFromRound` and `carriedFromHead` name the round and head a carried PASS was given at
   * (no reviewer ran for the row); both null for a run review.
   */
  reviews: {
    round: number;
    reviewer: string;
    verdict: string | null;
    model: string | null;
    sameAsAuthor: boolean | null;
    carriedFromRound: number | null;
    carriedFromHead: string | null;
  }[];
  round: number;
  maxRounds: number;
  ciRepairs: number;
  maxCiRepairs: number;
  ciReruns: number;
  /** The change's size against its merge base; null when Git could not answer. */
  diff: DiffSize | null;
  /** Null when the merge base or the verified commit could not be read from Git. */
  sensitive: SensitiveChange[] | null;
  /**
   * Disabled, removed, or deleted tests at the verified commit, each with the reason decision.md
   * gave (null for a job that recorded none); null when Git could not answer.
   */
  coverage: { item: string; reason: string | null }[] | null;
  decisions: string[];
  /**
   * The job's acceptance items with their state at the merged head (the verified head before a
   * merge), and every decision a person recorded on them, oldest first; null for a job without
   * items. An item not `accepted` on a merged job was merged past, on GitHub.
   */
  acceptance: {
    items: Pick<AcceptanceEntry, 'id' | 'kind' | 'instruction' | 'state'>[];
    decisions: AcceptanceDecision[];
  } | null;
  /**
   * The answer of the repository's `humanReview` command recorded for `verifiedHead`
   * (`humanReviewFor`); null when the policy declares no command.
   */
  humanReview: { required: boolean; reason: string } | null;
  /** The recorded merge evidence; a field an older event did not record is null. */
  merge: {
    head: string | null;
    mergeCommit: string | null;
    verified: boolean | null;
    verifiedHead: string | null;
    verifiedTree: string | null;
    baseSha: string | null;
    mergedTree: string | null;
    treeMatches: boolean | null;
    assurance: MergeAssurance | null;
  } | null;
}

const DECISION_EVENTS = [
  'job.blocked',
  'job.resumed',
  'policy.authorized',
  'job.completed',
  'job.cancelled',
];

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const short = (v: unknown): string => str(v)?.slice(0, 7) ?? 'unknown';

/** Each escalation with the human answer that followed it, and every other human decision. */
function decisions(store: Store, id: string): string[] {
  const out: string[] = [];
  let open: number | null = null; // index in `out` of an escalation not answered yet
  for (const e of eventsOfTypes(store.db, id, DECISION_EVENTS).reverse()) {
    const p = e.payload;
    const by = e.actor ?? 'unknown';
    if (e.type === 'job.blocked') {
      out.push(`Blocked in ${str(p['from']) ?? '?'}: ${str(p['reason']) ?? 'no reason recorded'}`);
      open = out.length - 1;
    } else if (e.type === 'job.resumed' && str(p['to']) && open !== null) {
      out[open] = `${out[open] ?? ''}; resumed to ${String(p['to'])} by ${by}`;
      open = null;
    } else if (e.type === 'policy.authorized') {
      out.push(`Verification policy at ${short(p['head'])} authorized by ${by}`);
    } else if (e.type === 'job.completed' && p['acceptedByHuman'] === true) {
      out.push(
        `Delivery accepted by ${by}: ${str(p['reason']) ?? 'no reason recorded'} (CI ${str(p['ciStatus']) ?? 'not observed'})`,
      );
    } else if (e.type === 'job.completed' && p['mergedByHuman'] === true) {
      out.push(`PR merged by a human before CI finished (CI ${str(p['ciStatus']) ?? 'unknown'})`);
    } else if (e.type === 'job.cancelled') {
      out.push(
        `Cancelled by ${by} in ${str(p['stage']) ?? '?'}: ${str(p['reason']) ?? 'no reason recorded'}`,
      );
    }
  }
  return out;
}

/**
 * The `verification.skipped` evidence `orch gh push` recorded for `head`: the head was delivered
 * without a local run of its own (`baseMergeSkip`), on the run for `fromHead`. Null otherwise.
 */
export function skippedRunFor(store: Store, jobId: string, head: string | null): SkippedRun | null {
  if (head === null) return null;
  const p = eventsOfTypes(store.db, jobId, ['verification.skipped']).find(
    (e) => e.payload['head'] === head,
  )?.payload;
  if (!p) return null;
  const integration = p['integration'];
  const run = p['run'];
  const fromHead = str(p['fromHead']);
  const baseSha = str(p['baseSha']);
  return typeof integration === 'number' && typeof run === 'number' && fromHead && baseSha
    ? { integration, run, fromHead, head, baseSha }
    : null;
}

/**
 * The skip the receipt and the job page show: `skip` while no passed run is recorded at its head
 * (a later run at that head makes "no local run at the integrated head" false). Null otherwise.
 */
export function shownSkip(
  skip: SkippedRun | null,
  runs: readonly Pick<VerificationRun, 'head' | 'status'>[],
): SkippedRun | null {
  return skip && !runs.some((r) => r.status === 'passed' && r.head === skip.head) ? skip : null;
}

/**
 * The one line the receipt and the job page show for a head delivered through a skip: the local
 * run with its id and head, and what CI said for the integrated head itself.
 */
export function skipLine(
  job: Pick<Job, 'ciHead' | 'ciStatus'>,
  s: SkippedRun,
  markdown = true,
): string {
  const status = job.ciHead === s.head ? job.ciStatus : null;
  // Null: no verdict was read for this head (before the push, or before the first CI read).
  const ci =
    status === 'passing'
      ? 'passed'
      : status === null
        ? 'has no result yet'
        : `has not passed (${status === 'none' ? 'no checks reported' : status})`;
  const sha = (h: string): string => (markdown ? `\`${h.slice(0, 7)}\`` : h.slice(0, 7));
  return (
    `Local verification run #${String(s.run)} at ${sha(s.fromHead)}, before a clean ` +
    `merge of the base (${sha(s.baseSha)}) that touched none of the job's files; no ` +
    `local run at the integrated head ${sha(s.head)}, where GitHub CI ${ci}.`
  );
}

/**
 * The drawn roles with evidence of work on the job, in the draw's order: a registered artifact, a
 * review row, or (the fast builder) the job's mode. A role drawn but never run is left out.
 */
function ranRoles(
  drawn: DrawnModels,
  job: Pick<Job, 'mode'>,
  artifacts: readonly string[],
  reviewers: ReadonlySet<string>,
): DrawnModels {
  const has = (re: RegExp): boolean => artifacts.some((p) => re.test(p));
  const fast = job.mode === 'fast';
  const ran = (name: string): boolean => {
    switch (ROLES.find((r) => r.name === name)?.kind) {
      case 'spec':
        return has(/^spec\.md$/);
      case 'spec-challenge':
        return has(/^spec-review-\d+\.md$/);
      case 'build':
        return !fast && has(/^build\.md$/);
      case 'fast-build':
        return fast;
      case 'simplify':
        return has(/^round-\d+\/simplify-review\.md$/);
      case 'review':
        return reviewers.has(name);
      case 'approve':
        return has(/^decision\.md$/);
      default:
        return false;
    }
  };
  return Object.fromEntries(Object.entries(drawn).filter(([name]) => ran(name)));
}

/**
 * The job's verified head (`job.ciHead`, else the newest passed run's head) and the run that
 * stands for it, from `runs` (newest first) and the skip event only: no Git. The one rule behind
 * the receipt and the job page's Verification line.
 */
export function verifiedRun(
  store: Store,
  job: Pick<Job, 'id' | 'ciHead'>,
  runs: readonly VerificationRun[],
) {
  const verifiedHead = job.ciHead ?? runs.find((r) => r.status === 'passed')?.head ?? null;
  const skip = skippedRunFor(store, job.id, verifiedHead);
  // A head delivered through a skip has no run of its own: the run for the head before the merge.
  const atHead = runs.filter((r) => r.head === verifiedHead);
  const run =
    atHead.find((r) => r.status === 'passed') ?? atHead[0] ?? runs.find((r) => r.id === skip?.run);
  return { verifiedHead, skip, atHead, run };
}

/** What `humanReviewStatus` returns. */
export interface HumanReviewStatus {
  /** The policy the job was verified under declares the `humanReview` command. */
  declared: boolean;
  required: boolean;
  /** The command's own words, untrusted: plain text only. Null when not declared. */
  reason: string | null;
  /** The head the answer was recorded for; null without an answer. */
  head: string | null;
  /** An answer exists and the current head is another commit. */
  stale: boolean;
  /** The command's log, relative to the job's artifact directory. */
  log: string | null;
}

/**
 * The review check's answer as every reading surface shows it: for the job's verified head
 * (`verifiedRun`), and stale when `currentHead` is another commit than the answer's. Read from
 * recorded events only; the merge gate reads the same helper (`humanReviewFor`).
 */
export function humanReviewStatus(
  store: Store,
  job: Job,
  currentHead: string | null,
): HumanReviewStatus {
  const { verifiedHead } = verifiedRun(store, job, listRuns(store.db, job.id));
  const fact = humanReviewFor(store, job, ghCwd(job), verifiedHead);
  if (!fact) {
    return { declared: false, required: false, reason: null, head: null, stale: false, log: null };
  }
  const stale = fact.head !== null && currentHead !== null && currentHead !== fact.head;
  return { declared: true, ...fact, stale };
}

export function buildReceipt(store: Store, job: Job): Receipt {
  const { verifiedHead, skip, atHead, run } = verifiedRun(
    store,
    job,
    listRuns(store.db, job.id), // newest first
  );
  // The merge base recorded with the verified commit's baseline run, as ops/merge-view.ts reads
  // it; after a skipped run's clean base merge it is the base tip that merge brought in.
  const base =
    atHead.find((r) => r.policySource === 'baseline')?.policyHead ?? skip?.baseSha ?? null;
  const changes = verifiedHead && base ? changesBetween(job.repoPath, base, verifiedHead) : null;
  const sensitive = changes ? classifyChanges(changes) : null;
  const scan =
    changes && verifiedHead && base
      ? testScan(job.repoPath, base, verifiedHead, changes)
      : undefined;
  const decision = join(jobArtifactDir(job.id, store.paths), 'decision.md');
  const coverage =
    sensitive && scan
      ? coverageReasons(
          [
            ...coverageItems(sensitive, scan),
            ...testCountItems(
              store,
              job,
              run && { run, checks: listChecks(store.db, run.id) },
              base,
              job.repoPath,
            ),
          ],
          existsSync(decision) ? readFileSync(decision, 'utf8') : '',
        )
      : null;
  const evidence = job.prState === 'merged' ? mergeEvidence(store.db, job.id) : null;
  const mergeCommit = str(evidence?.['mergeCommit']);
  const rec = mergeCommit ? recordedMerge(store.db, job.id, mergeCommit) : null;
  const merged = job.prState === 'merged' ? mergedHead(store, job.id) : null;
  const items = acceptanceEntries(store.db, job, merged ?? verifiedHead);
  const reviews = listReviews(store.db, job.id);
  const drawn = drawnModelsOf(eventsOfTypes(store.db, job.id, ['models.drawn']));
  const review = humanReviewFor(store, job, ghCwd(job), verifiedHead);
  const shown = shownSkip(skip, atHead);
  return {
    jobId: job.id,
    verifiedHead,
    skipped: shown && skipLine(job, shown),
    checks: run
      ? listChecks(store.db, run.id).map((c) => ({
          id: c.checkId,
          status: c.status,
          durationMs: c.durationMs,
        }))
      : [],
    models:
      drawn &&
      ranRoles(
        drawn,
        job,
        listArtifacts(store.db, job.id).map((a) => a.path),
        new Set(reviews.map((r) => r.reviewer)),
      ),
    reviews: reviews
      .map((r) => ({
        round: r.round,
        reviewer: r.reviewer,
        verdict: r.verdict,
        model: r.model,
        sameAsAuthor: r.sameAsAuthor,
        carriedFromRound: r.carriedFromRound,
        carriedFromHead:
          r.carriedFromRound === null
            ? null
            : (reviews.find((x) => x.round === r.carriedFromRound && x.reviewer === r.reviewer)
                ?.head ?? null),
      }))
      .sort((a, b) => a.round - b.round),
    round: job.round,
    maxRounds: job.maxRounds,
    ciRepairs: job.ciRepairs,
    maxCiRepairs: job.maxCiRepairs,
    ciReruns: eventsOfTypes(store.db, job.id, ['ci.rerun']).filter((e) => e.payload['ok'] === true)
      .length,
    diff: verifiedHead && base ? diffSizeBetween(job.repoPath, base, verifiedHead) : null,
    sensitive,
    coverage,
    humanReview: review && { required: review.required, reason: review.reason },
    decisions: decisions(store, job.id),
    acceptance:
      items.length === 0
        ? null
        : {
            items: items.map(({ id, kind, instruction, state }) => ({
              id,
              kind,
              instruction,
              state,
            })),
            decisions: decisionsOf(eventsOfTypes(store.db, job.id, ACCEPTANCE_EVENTS)),
          },
    merge:
      job.prState === 'merged'
        ? {
            head: merged,
            mergeCommit,
            verified: rec?.verified ?? null,
            verifiedHead: str(evidence?.['verifiedHead']),
            verifiedTree: rec?.verifiedTree ?? null,
            baseSha: rec?.baseSha ?? null,
            mergedTree: rec?.mergedTree ?? null,
            treeMatches: rec?.treeMatches ?? null,
            assurance: rec?.assurance ?? null,
          }
        : null,
  };
}

const seconds = (ms: number | null) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)} s`);
const code = (v: string | null) => (v ? `\`${v}\`` : 'unknown');
const yesNo = (v: boolean | null) => (v === null ? 'unknown' : v ? 'yes' : 'no');

/** The one sentence on which protection applied to a recorded merge. */
const ASSURANCE: Record<MergeAssurance | 'none', string> = {
  prevented:
    'Assurance prevented: the base branch required an up-to-date head, so the merged tree was the checked one.',
  detected:
    'Assurance detected: nothing prevented the base from moving before the merge, so the merged tree was compared with the verified one after it.',
  none: 'Assurance not recorded: this merge was recorded before orch compared trees.',
};
/** "opus, same as author: no"; the flag is left out for roles without an author. */
const modelText = (model: string | null, same: boolean | null | undefined) =>
  (model ?? 'model not recorded') +
  (same === undefined
    ? ''
    : `, same as author: ${same === null ? 'not recorded' : same ? 'yes' : 'no'}`);

/**
 * The receipt in one line, from the same recorded facts (never parsed from the Markdown):
 * "Merge receipt: verified `602e1ef`, 4 checks passed, 3 review rounds, merged as `75ef908`".
 */
export function receiptSummary(r: Receipt): string {
  const sha = (v: string): string => `\`${v.slice(0, 7)}\``;
  const passed = r.checks.filter((c) => c.status === 'passed').length;
  const total = r.checks.length;
  return [
    `Merge receipt: ${r.verifiedHead ? `verified ${sha(r.verifiedHead)}` : 'no verified commit'}`,
    (passed === total ? plural(total, 'check') : `${String(passed)} of ${plural(total, 'check')}`) +
      ' passed',
    plural(new Set(r.reviews.map((x) => x.round)).size, 'review round'),
    ...(r.merge ? [r.merge.mergeCommit ? `merged as ${sha(r.merge.mergeCommit)}` : 'merged'] : []),
  ].join(', ');
}

export function receiptMarkdown(r: Receipt): string {
  const rounds = [...new Set(r.reviews.map((x) => x.round))];
  const m = r.merge;
  const merge = m
    ? [
        `Merged head ${code(m.head)}, merge commit ${code(m.mergeCommit)}, verified: ${yesNo(m.verified)}`,
        '',
        `- Verified head: ${code(m.verifiedHead ?? r.verifiedHead)}, tree ${code(m.verifiedTree)}`,
        `- Merge commit: ${code(m.mergeCommit)}, base ${code(m.baseSha)}, tree ${code(m.mergedTree)}`,
        `- Trees match: ${yesNo(m.treeMatches)}`,
        '',
        ASSURANCE[m.assurance ?? 'none'],
      ].join('\n')
    : 'Not merged.';
  const sensitive =
    r.sensitive === null
      ? 'unknown (the merge base or the verified commit is not available)'
      : r.sensitive.length === 0
        ? 'none'
        : r.sensitive.map((s) => `\`${s.path}\` (${s.kind})`).join(', ');
  return [
    '## Merge receipt',
    '',
    `- Job: ${r.jobId}`,
    `- Verified commit: ${code(r.verifiedHead)}`,
    `- Review rounds ${String(r.round)}/${String(r.maxRounds)}, CI repairs ` +
      `${String(r.ciRepairs)}/${String(r.maxCiRepairs)}, CI re-runs ${String(r.ciReruns)}`,
    `- Sensitive changes: ${sensitive}`,
    `- Human review: ${humanReviewMarkdown(r.humanReview)}`,
    '',
    `### ${COVERAGE_HEADING}`,
    '',
    ...(r.coverage === null
      ? ['Unknown (the merge base or the verified commit is not available).']
      : r.coverage.length === 0
        ? ['None.']
        : r.coverage.map((c) => coverageLine(c.item, c.reason ?? 'no reason recorded'))),
    '',
    '### Verification checks',
    '',
    ...(r.skipped ? [r.skipped, ''] : []),
    ...(r.checks.length
      ? r.checks.map((c) => `- ${c.id}: ${c.status}, ${seconds(c.durationMs)}`)
      : ['No verification run recorded for this commit.']),
    '',
    '### Reviews',
    '',
    ...(rounds.length
      ? rounds.map(
          (n) =>
            `- Round ${String(n)}: ` +
            r.reviews
              .filter((x) => x.round === n)
              .map(
                (x) =>
                  `${x.reviewer} ${x.verdict ?? 'pending'} (` +
                  (x.carriedFromRound === null
                    ? modelText(x.model, x.sameAsAuthor)
                    : `carried from round ${String(x.carriedFromRound)} at ${x.carriedFromHead?.slice(0, 7) ?? 'an unrecorded head'}`) +
                  ')',
              )
              .join(', '),
        )
      : ['None.']),
    '',
    '### Models',
    '',
    ...(r.models === null
      ? ['Not recorded.']
      : Object.keys(r.models).length === 0
        ? ['None.']
        : Object.entries(r.models).map(
            ([role, m]) => `- ${role}: ${modelText(m.model, m.sameAsAuthor)}`,
          )),
    '',
    '### Human decisions',
    '',
    ...(r.decisions.length ? r.decisions.map((d) => `- ${d}`) : ['None.']),
    '',
    ...(r.acceptance === null
      ? []
      : [
          '### Acceptance',
          '',
          ...r.acceptance.items.map(
            (i) => `- ${i.id} (${i.kind}) ${i.state} at this head: ${i.instruction}`,
          ),
          '',
          ...(r.acceptance.decisions.length
            ? r.acceptance.decisions.map((d) => {
                const kind = r.acceptance?.items.find((i) => i.id === d.item)?.kind ?? '?';
                return (
                  `- ${d.item} (${kind}) ${d.decision}ed by ${d.actor ?? 'unknown'} at ${d.at}: ` +
                  `evidence ${code(d.digest.slice(0, 12))}, head ${code(d.head?.slice(0, 7) ?? null)}` +
                  (d.answer === null ? '' : `; own answer: ${d.answer}`) +
                  (d.note === null ? '' : `; note: ${d.note}`)
                );
              })
            : ['No decision recorded.']),
          '',
        ]),
    '### Merge',
    '',
    merge,
    '',
  ].join('\n');
}
