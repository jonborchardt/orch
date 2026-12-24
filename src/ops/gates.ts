/**
 * Git-aware gates in front of storage mutations. Evidence about code (build.md, simplify.md,
 * review verdicts, decision.md) is accepted only from a clean worktree and is recorded with the
 * HEAD it describes; a stage completes only while HEAD is still that commit. Storage alone cannot know Git, so the
 * CLI routes these three mutations through here.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { acceptanceFile, isAcceptancePath } from '../core/acceptance.ts';
import { ACCESSIBILITY_HEADING, needsAccessibilitySection } from '../core/artifact-rules.ts';
import { NotFoundError, ValidationError, WorkflowError } from '../core/errors.ts';
import {
  attributedFindings,
  checkAnswers,
  checkConsolidated,
  type FindingAnswer,
} from '../core/findings.ts';
import { jobArtifactDir } from '../core/paths.ts';
import { type CarryDecision, carryDecision, carrySource } from '../core/review-carry.ts';
import { reviewersForFiles, ROLES } from '../core/roles.ts';
import { baseRef, blobAt, hashFile } from '../git/repo.ts';
import { tryGit } from '../git/run.ts';
import { containsRef, editedMerges, parseNameStatus } from '../git/worktree.ts';
import {
  buildReport,
  COVERAGE_HEADING,
  coverageLine,
  coverageReasons,
  policyScriptPaths,
  sensitiveSummary,
} from '../core/sensitive.ts';
import {
  CHECKLIST_DELIMITER,
  deferredItems,
  inapplicableItems,
  openChecklist,
  ticketKey,
  unaccountedItems,
  uncheckedItems,
} from '../core/tickets.ts';
import { type Authority, authorityOf, type SkippedRun } from '../core/verification.ts';
import {
  type Action,
  approvalEvidence,
  approvalName,
  ciCarriesThroughIntegration,
  requiredArtifact,
  type ReviewedHeadFacts,
  reviewArtifact,
  reviewedHeadRefusal,
  reviewSourceArtifact,
} from '../core/workflow.ts';
import { findArtifact, listArtifacts, validateArtifact } from '../storage/artifacts.ts';
import type { Store } from '../storage/client.ts';
import { eventsOfTypes } from '../storage/events.ts';
import {
  acceptanceItems,
  type Auth,
  authorize,
  checkResync,
  getJob,
  listReviews,
  recordEvent,
  recordReview,
  type RegisterOptions,
  registerArtifact,
  resyncArtifact as resync,
  type ReviewInput,
  transitionJob,
  type TransitionOptions,
} from '../storage/jobs.ts';
import type { Artifact, Job, Review, Ticket } from '../storage/schema.ts';
import { getTicket, listTicketEvents } from '../storage/tickets.ts';
import { listIntegrations } from '../storage/verification.ts';
// A cycle with factory.ts (which imports this module): `loadConfig` is used only inside a
// function body.
import { loadConfig } from './factory.ts';
import { withLease } from './lease.ts';

import {
  effectivePolicy,
  latestValidRun,
  sensitiveReport,
  testCountItems,
  testScan,
  verificationStatus,
} from './verify.ts';
import { requireClean, type Tree, worktreeOf } from './tree.ts';

/** Artifacts that describe the code and therefore need a committed, clean worktree. */
const CODE_EVIDENCE = /^(build\.md|decision\.md|round-\d+\/simplify\.md)$/;
/** Artifacts that must name every sensitive change in the diff. */
const SUMMARIES = /^(round-\d+\/consolidated\.md|pr\.md)$/;

/** Consolidations and PR bodies must carry a "Sensitive changes" section naming each path. */
function requireSensitiveSection(store: Store, job: Job, info: Tree, rel: string): void {
  const report = sensitiveReport(info, effectivePolicy(job, info));
  const lines = sensitiveSummary(report);
  if (lines.length === 0) return;
  const text = readFileSync(join(jobArtifactDir(job.id, store.paths), ...rel.split('/')), 'utf8');
  if (!/^#{1,6}\s*Sensitive changes\b/im.test(text)) {
    throw new ValidationError(
      `${rel} needs a "Sensitive changes" section covering: ${lines.join('; ')}`,
    );
  }
  const missing = report.changes.map((c) => c.path).filter((p) => !text.includes(p));
  if (missing.length > 0) {
    throw new ValidationError(
      `${rel}: the Sensitive changes section does not mention ${missing.join(', ')}`,
    );
  }
}

/**
 * A full job whose plan runs the accessibility reviewer registers build.md only with the
 * builder's measurable checks under ACCESSIBILITY_HEADING. The reviewers come from the rule
 * `planJob` uses, on the committed diff and the user's `uiPatterns`; the per-call `--ui|--no-ui`
 * of `orch factory next` is not stored, so it is not seen here
 * (decision 2026-12-12-build-carries-accessibility-checks).
 */
function requireBuildHeadings(store: Store, job: Job, info: Tree): void {
  if (job.mode !== 'full') return;
  const { reviewers } = reviewersForFiles(ROLES, info.changedFiles, loadConfig(store).uiPatterns);
  const file = join(jobArtifactDir(job.id, store.paths), 'build.md');
  // A missing file is registerArtifact's to refuse.
  if (!existsSync(file)) return;
  const names = reviewers.map((r) => r.name);
  if (!needsAccessibilitySection(readFileSync(file, 'utf8'), names)) return;
  throw new ValidationError(
    `build.md needs a "${ACCESSIBILITY_HEADING}" section: this job's diff renders UI, so the ` +
      'accessibility reviewer runs. Record under it the axe or Playwright accessibility scan ' +
      '(when the project has one), the contrast ratio of every added or changed colour pair ' +
      '(4.5:1 text, 3:1 non-text), the accessible name of every added control (distinct where ' +
      'it repeats), and where keyboard focus lands after each added action; write a check that ' +
      'does not apply as not applicable, with why.',
  );
}

/**
 * A full job that disables or removes tests completes review and approve only when the round's
 * consolidated.md (review) or an APPROVE decision.md (approve) justifies each one under
 * `Test coverage changes`, with a non-empty reason. Items are recomputed for HEAD; whether a
 * reason is good is the reviewers' call, not this check's.
 */
function requireCoverageAccounted(store: Store, job: Job, info: Tree): void {
  if (job.mode !== 'full') return;
  const rel = job.stage === 'review' ? `round-${String(job.round)}/consolidated.md` : 'decision.md';
  const artifact = findArtifact(store.db, job.id, rel);
  // Without the artifact (or an APPROVE decision) transitionJob refuses the completion on its own.
  if (!artifact || (job.stage === 'approve' && artifact.marker !== 'approve')) return;
  const eff = effectivePolicy(job, info);
  const items = [
    ...sensitiveReport(info, eff).coverage,
    ...testCountItems(store, job, latestValidRun(store, job, info), eff.mergeBase, info.path),
  ];
  if (items.length === 0) return;
  const text = readFileSync(join(jobArtifactDir(job.id, store.paths), ...rel.split('/')), 'utf8');
  const missing = coverageReasons(items, text)
    .filter((e) => e.reason === null)
    .map((e) => e.item);
  if (missing.length === 0) return;
  throw new ValidationError(
    `${rel} does not justify test coverage change(s): ${missing.map((m) => `"${m}"`).join(', ')}. ` +
      `Add under a "## ${COVERAGE_HEADING}" heading the line(s) to copy: ` +
      `${missing.map((m) => coverageLine(m)).join(' | ')}, with a non-empty reason, register it ` +
      'with --replace, and complete again.',
  );
}

/** Evidence about code needs the job's worktree; without one there is nothing it can describe. */
function requireWorktree(job: Job, what: string): Tree {
  const info = worktreeOf(job);
  if (!info) {
    throw new ValidationError(
      `${what} needs the job worktree; run orch worktree create ${job.id} first.`,
    );
  }
  return info;
}

/**
 * Refuse unless the latest verification run is evidence for HEAD under the effective policy.
 * `delivery` (only `requireDeliverable` passes it) also accepts a head the opted-in base-merge
 * rule does not ask a run for (`baseMergeSkip`, decision
 * 2026-12-10-ci-proves-clean-disjoint-base-merge); build, simplify, and approve never do.
 * Returns the skip it accepted in place of a run for HEAD, else null.
 */
function requireVerified(
  store: Store,
  job: Job,
  info: Tree,
  what: string,
  eff = effectivePolicy(job, info),
  delivery = false,
): SkippedRun | null {
  const status = verificationStatus(store, job, info, eff);
  if (status.valid) return null;
  if (delivery && status.skip) return status.skip;
  // An opted-in repository is told why the clean-base-merge rule still asks for the run.
  const why =
    delivery && status.skipRefused ? ` base-merge-ci did not apply: ${status.skipRefused}.` : '';
  throw new ValidationError(
    `No valid verification run for HEAD ${info.head.slice(0, 7)} (${what}): ${status.reason ?? 'none'}. Run orch verify ${job.id}.${why}`,
  );
}

/** Refuse while the worktree's factory.json differs from the effective policy without a human's say. */
function requireAuthorizedPolicy(
  job: Job,
  info: Tree,
  what: string,
  eff = effectivePolicy(job, info),
): void {
  if (eff.diff) {
    throw new ValidationError(
      `${what} is refused: the worktree's factory.json changes the verification policy ` +
        `(added: ${eff.diff.added.join(', ') || 'none'}; removed: ${eff.diff.removed.join(', ') || 'none'}; ` +
        `modified: ${eff.diff.modified.join(', ') || 'none'}` +
        (eff.diff.authority ? `; authority: ${eff.diff.authority}` : '') +
        (eff.candidateError ? `; ${eff.candidateError}` : '') +
        '). ' +
        'A human must accept it (dashboard: accept-policy) or the change must be reverted.',
    );
  }
}

/** Sensitive kinds no fast job may change: they decide what the checks run and see. */
const FAST_REFUSED_KINDS: readonly string[] = ['policy', 'ci', 'test-config', 'deps'];

/**
 * A fast build delivers without review, so its diff may not touch what the evidence rests on: the
 * policy (or a file it runs), CI, test configuration, dependency manifests, or tests it disables
 * or removes, and the policy may not drift. Such a change needs the full workflow: escalate.
 * Renames are split into delete + add, so a file renamed out of its classification is still seen
 * at its old path. Checked when the build completes and again at every delivery.
 */
function requireFastScope(job: Job, info: Tree, what: string): void {
  let changes = info.changes;
  if (info.baseRef) {
    const out = tryGit(
      info.path,
      'diff',
      '--name-status',
      '--no-renames',
      `${info.baseRef}...HEAD`,
    );
    // Fail closed: when Git cannot answer, the scope is unknown, so the fast job is refused.
    if (out === undefined) {
      throw new ValidationError(
        `${what} (fast job) is refused: the fast-scope diff against ${info.baseRef} could not be read. ` +
          `Escalate (orch job transition ${job.id} escalate --reason "...") or repair the worktree.`,
      );
    }
    changes = parseNameStatus(out);
  }
  const report = sensitiveReport({ ...info, changes }, effectivePolicy(job, info));
  const found = [
    ...report.changes
      .filter(
        (c) =>
          FAST_REFUSED_KINDS.includes(c.kind) || (c.kind === 'tests' && c.status === 'deleted'),
      )
      .map((c) => `${c.path} (${c.kind}, ${c.status})`),
    ...report.scan.disabled.map((d) => `${d.path}: disabled test: ${d.line}`),
    ...report.scan.removedTests.map((r) => `${r.path}: ${String(r.removed)} test(s) removed`),
    ...(report.policy?.changed ? ['the verification policy changed'] : []),
  ];
  if (found.length === 0) return;
  throw new ValidationError(
    `${what} (fast job) is refused: the change is riskier than fast mode allows (${found.join('; ')}). ` +
      `Escalate (orch job transition ${job.id} escalate --reason "..."), or cancel the job, ` +
      'which reopens the ticket, and run it again in full mode.',
  );
}

/**
 * `orch job artifact resync`: bring a finished job's registered row back in line with its file
 * (ticket 0364). Refusals and an unchanged file write nothing; a change takes a short lease.
 */
export function resyncArtifact(
  store: Store,
  id: string,
  relPath: string,
  input: { session: string; force?: boolean | undefined },
): Artifact {
  const { existing, checked } = checkResync(store.db, store, id, relPath);
  if (existing.sha256 === checked.sha256) return existing;
  return withLease(
    store,
    getJob(store.db, id),
    input.session,
    input.force,
    (token) => resync(store, id, relPath, { token }),
    'session',
  );
}

/**
 * Authorize, then run a gated command; an exit-1 refusal (`ValidationError`, `WorkflowError`) is
 * recorded as `gate.refused` under the caller's lease, in its own transaction since the refused one
 * rolled back, and rethrown unchanged. Evidence only: nothing decides from it (decision
 * 2026-12-08-gate-refusals-on-the-job). A failed event write never replaces the refusal.
 */
function recordingRefusal<T>(
  store: Store,
  id: string,
  auth: Auth,
  command: 'artifact add' | 'review record' | 'transition complete',
  body: (job: Job) => T,
): T {
  const job = authorize(store, id, auth);
  try {
    return body(job);
  } catch (err) {
    if (err instanceof ValidationError || err instanceof WorkflowError) {
      try {
        recordEvent(store, id, auth, 'gate.refused', {
          command,
          stage: job.stage,
          message: err.message,
        });
      } catch {
        // The refusal is what the command reports, not the failed record of it.
      }
    }
    throw err;
  }
}

/** `orch job artifact add`: register with the worktree HEAD; code evidence needs a clean tree. */
export function addArtifact(
  store: Store,
  id: string,
  relPath: string,
  opts: RegisterOptions,
): Artifact {
  return recordingRefusal(store, id, opts, 'artifact add', (job) =>
    register(store, job, relPath, opts),
  );
}

function register(store: Store, job: Job, relPath: string, opts: RegisterOptions): Artifact {
  const id = job.id;
  const rel = relPath.split('\\').join('/');
  let info: Tree | null;
  if (isAcceptancePath(rel)) {
    // Evidence a person accepts describes one commit, like the code evidence.
    info = requireWorktree(job, rel);
    requireClean(info, `${rel} must describe a committed state.`);
    requireDocumentCopy(store, job, info, rel);
  } else if (CODE_EVIDENCE.test(rel)) {
    info = requireWorktree(job, rel);
    requireClean(info, `${rel} must describe a committed state.`);
    if (rel === 'build.md') requireBuildHeadings(store, job, info);
  } else if (SUMMARIES.test(rel)) {
    info = worktreeOf(job);
    if (info?.baseRef) requireSensitiveSection(store, job, info, rel);
  } else {
    // Other artifacts just note the HEAD when there is one; a missing worktree is not their problem.
    try {
      info = worktreeOf(job);
    } catch {
      info = null;
    }
  }
  const answers = requireAttribution(store, job, rel);
  return registerArtifact(store, id, relPath, {
    ...opts,
    head: info?.head ?? null,
    ...(answers ? { answers } : {}),
  });
}

/**
 * A `document` item's file is the target as it is at HEAD, byte for byte: orch compares the two
 * blob ids, so what the person reads is what would merge. Other kinds and unknown items are
 * `registerArtifact`'s to judge.
 */
function requireDocumentCopy(store: Store, job: Job, info: Tree, rel: string): void {
  const id = acceptanceFile(rel)?.id;
  const item = acceptanceItems(store.db, job.id).find((i) => i.id === id);
  if (item?.kind !== 'document' || item.target === null) return;
  const atHead = blobAt(info.path, 'HEAD', item.target);
  if (atHead === undefined) {
    throw new ValidationError(
      `${rel}: ${item.target} is not a file at HEAD ${info.head.slice(0, 7)}, so there is no document to copy.`,
    );
  }
  let copy: string;
  try {
    copy = hashFile(info.path, join(jobArtifactDir(job.id, store.paths), rel));
  } catch {
    return; // a missing file is validateArtifact's refusal
  }
  if (copy !== atHead) {
    throw new ValidationError(
      `${rel} differs from ${item.target} at HEAD ${info.head.slice(0, 7)}; copy the committed file again, byte for byte.`,
    );
  }
}

/**
 * Blocking findings are attributed (decision 2026-11-25-attributed-findings): the current round's
 * consolidated.md tags each `[BLOCKING]` line with reviewers that recorded a review this round, and
 * the next build.md answers each of them once. Applies at registration only; a build after a
 * BLOCKING: 0, legacy (untagged), or missing consolidation needs no answers. Returns build.md's
 * checked answers when the rule applied.
 */
function requireAttribution(store: Store, job: Job, rel: string): FindingAnswer[] | undefined {
  const consolidated = `round-${String(job.round)}/consolidated.md`;
  const dir = jobArtifactDir(job.id, store.paths);
  // validateArtifact first: structure, marker, and confinement before the text is read.
  if (rel === consolidated && job.stage === 'review') {
    validateArtifact(dir, rel);
    const reviewed = listReviews(store.db, job.id).filter((r) => r.round === job.round);
    const findings = checkConsolidated(
      job.round,
      readFileSync(join(dir, ...rel.split('/')), 'utf8'),
      reviewed.map((r) => r.reviewer),
    );
    // A carried verdict is the previous round's PASS: it raised nothing in this round.
    const carried = reviewed.filter((r) => r.carriedFromRound !== null).map((r) => r.reviewer);
    const tagged = [
      ...new Set(findings.flatMap((f) => f.reviewers).filter((r) => carried.includes(r))),
    ];
    if (tagged.length > 0) {
      throw new ValidationError(
        `${rel}: reviewers tag names ${tagged.join(', ')}, whose verdict this round is carried ` +
          'from an earlier round; a finding of this round names a reviewer that ran in it',
      );
    }
    return undefined;
  }
  if (rel !== 'build.md' || job.stage !== 'build') return undefined;
  const registered = findArtifact(store.db, job.id, consolidated);
  if (!registered || registered.marker === '0') return undefined;
  // The findings are the registered ones: a consolidation edited since cannot change the answers due.
  if (validateArtifact(dir, consolidated).sha256 !== registered.sha256) {
    throw new ValidationError(
      `${consolidated} changed on disk since it was registered; restore it before registering build.md.`,
    );
  }
  const text = readFileSync(join(dir, ...consolidated.split('/')), 'utf8');
  const findings = attributedFindings(job.round, text);
  if (!findings || findings.length === 0) return undefined;
  validateArtifact(dir, rel);
  return checkAnswers(findings, readFileSync(join(dir, 'build.md'), 'utf8'));
}

/** The registered artifact's text, or null when it is not registered or changed on disk since. */
function registeredText(store: Store, jobId: string, rel: string): string | null {
  const registered = findArtifact(store.db, jobId, rel);
  if (!registered) return null;
  const dir = jobArtifactDir(jobId, store.paths);
  try {
    if (validateArtifact(dir, rel).sha256 !== registered.sha256) return null;
    return readFileSync(join(dir, ...rel.split('/')), 'utf8');
  } catch {
    return null;
  }
}

/**
 * The carry rule for the job's current review round at the worktree HEAD: the facts
 * `carryDecision` (core/review-carry.ts) needs, read from Git, the registered artifacts, and the
 * job's events. Read-only; shared by the plan and `review record --carry`, which recomputes it.
 */
export function carryFor(store: Store, job: Job, info: Tree): CarryDecision {
  const rows = listReviews(store.db, job.id);
  const source = carrySource(job.round, rows);
  if (!source.ok) return { reason: source.reason, changesBy: null, carried: [] };
  if (job.stage !== 'review' || info.dirty.length > 0) {
    const reason = 'the job is not in review with a clean worktree';
    return { reason, changesBy: source.changesBy, carried: [] };
  }
  const { fromRound, fromHead, changesBy } = source;
  const completed = eventsOfTypes(store.db, job.id, ['stage.completed']).find(
    (e) => e.payload['stage'] === 'review' && e.payload['round'] === fromRound,
  );
  const consolidated = registeredText(store, job.id, `round-${String(fromRound)}/consolidated.md`);
  const out = tryGit(info.path, 'diff', '--name-status', '--no-renames', fromHead, 'HEAD');
  let changes = out === undefined ? null : parseNameStatus(out);
  let sensitive: string[] = [];
  // Fail closed: a diff or a policy that cannot be read carries nobody.
  const scan = changes ? testScan(info.path, fromHead, 'HEAD', changes) : undefined;
  let scripts: string[] | null = null;
  try {
    scripts = policyScriptPaths(effectivePolicy(job, info).policy.commands);
  } catch {
    // An unreadable policy is the plan's and the gates' to report.
  }
  if (!scan || !scripts) changes = null;
  if (changes && scan && scripts) {
    const report = buildReport(changes, scan, null, false, scripts);
    if (report.needsReview) {
      sensitive = [
        ...new Set([
          ...report.changes.map((c) => c.path),
          ...report.scan.disabled.map((d) => d.path),
          ...report.scan.removedTests.map((r) => r.path),
        ]),
      ];
    }
  }
  return carryDecision({
    round: job.round,
    reviews: rows,
    completed: completed
      ? { proceededAtLimit: completed.payload['proceededAtLimit'] === true }
      : null,
    findings: consolidated === null ? null : attributedFindings(fromRound, consolidated),
    reviewText: registeredText(store, job.id, reviewArtifact(fromRound, changesBy)),
    ancestor: containsRef(info.path, fromHead, 'HEAD'),
    changed: changes?.map((c) => c.path) ?? null,
    sensitive,
    specRegisteredAt:
      eventsOfTypes(store.db, job.id, [
        'artifact.registered',
        'artifact.replaced',
        'artifact.resynced',
      ]).find((e) => e.payload['path'] === 'spec.md')?.createdAt ?? null,
  });
}

/**
 * `orch job review record`: a verdict is recorded against a clean worktree's HEAD. With `carry`
 * the row is the previous round's PASS, recorded only when the carry rule holds at HEAD.
 */
export function recordVerdict(
  store: Store,
  id: string,
  input: Omit<ReviewInput, 'carry' | 'head'> & { carry?: boolean | undefined },
): Review {
  return recordingRefusal(store, id, input, 'review record', (job) => {
    const { carry, ...rest } = input;
    if (!carry) {
      const info = input.verdict ? worktreeOf(job) : null;
      if (info) requireClean(info, 'a review verdict must describe a committed state.');
      return recordReview(store, id, { ...rest, head: info?.head ?? null });
    }
    if (job.stage !== 'review' || job.status !== 'running') {
      throw new ValidationError('Reviews can only be recorded while the review stage is running.');
    }
    const info = requireWorktree(job, 'review record --carry');
    requireClean(info, 'a carried verdict must describe a committed state.');
    const decision = carryFor(store, job, info);
    const hit = decision.carried.find((c) => c.reviewer === input.reviewer);
    if (!hit) {
      throw new ValidationError(
        `Cannot carry ${input.reviewer}'s verdict into round ${String(job.round)}: ` +
          (decision.reason ??
            (decision.changesBy === input.reviewer
              ? `${input.reviewer} asked for the changes and reviews the fix itself`
              : `${input.reviewer} has no PASS of its own from round ${String(job.round - 1)}, or already recorded a verdict this round`)) +
          '. Run the reviewer.',
      );
    }
    return recordReview(store, id, {
      ...rest,
      head: info.head,
      carry: { fromRound: hit.fromRound, fromHead: hit.fromHead },
    });
  });
}

/** HEAD the current stage's evidence was recorded against; undefined when the stage has none. */
function evidenceHead(
  job: Job,
  artifacts: Artifact[],
  reviews: Review[],
): { what: string; head: string | null } | undefined {
  const required = requiredArtifact(job.stage, job.round);
  switch (job.stage) {
    case 'build':
    case 'simplify':
    case 'approve': {
      const a = artifacts.find((x) => x.path === required);
      return a ? { what: a.path, head: a.head } : undefined;
    }
    case 'review': {
      const r = reviews.find((x) => x.round === job.round && x.verdict !== null);
      return r ? { what: `round ${String(job.round)} verdicts`, head: r.head } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * HEAD is the approved commit or builds on it: the approval (`approvalEvidence`: decision.md
 * APPROVE, or build.md for a fast job) is recorded against a commit, HEAD contains that commit,
 * and every commit since then that is not already on the base is a merge whose result matches one
 * of its parents (a clean base integration, no edits inside the merge). A rewind or a divergence
 * has nothing in approved..HEAD, so containment is checked first.
 */
function requireApproved(store: Store, job: Job, tree: Tree, what: string): void {
  const { path, head } = tree;
  const back =
    job.mode === 'fast'
      ? 'Rework the build and complete build again, or escalate.'
      : 'Return the job to review.';
  const decision = approvalEvidence(job.mode, listArtifacts(store.db, job.id));
  if (!decision?.head) {
    throw new ValidationError(
      `No ${approvalName(job.mode)} recorded against a commit; ${what} is refused.`,
    );
  }
  if (decision.head === head) return;
  const facts = followFacts(path, decision.head, head, job.baseBranch);
  if (!facts) {
    throw new ValidationError(
      `HEAD ${head.slice(0, 7)} does not contain the approved commit ${decision.head.slice(0, 7)}; ` +
        `${what} is refused. ${back}`,
    );
  }
  if (facts.ownCommits === undefined || facts.ownCommits.length > 0) {
    throw new ValidationError(
      `HEAD ${head.slice(0, 7)} has commits that were not approved (approved: ${decision.head.slice(0, 7)}); ` +
        `only base integration merges may follow an approval, so ${what} is refused. ${back}`,
    );
  }
  const edited = facts.editedMerges;
  if (edited.length > 0) {
    const list = edited.map((m) => `${m.sha.slice(0, 7)}: ${m.files.join(', ')}`).join('; ');
    throw new ValidationError(
      `Merge commit(s) since the approval contain edits that match neither parent (${list}); ` +
        'conflict resolutions are new code. ' +
        (job.mode === 'fast' ? back : 'Rework, re-review, and re-approve first.'),
    );
  }
}

/**
 * What lies between `from` and `to` that is not on the base, for `requireApproved` and
 * `reviewedHeadRefusal`; undefined when `to` does not contain `from`.
 */
function followFacts(
  path: string,
  from: string,
  to: string,
  baseBranch: string,
): ReviewedHeadFacts | undefined {
  if (!containsRef(path, from, to)) return undefined;
  const base = baseRef(path, baseBranch);
  const range = [`${from}..${to}`, ...(base ? [`^${base}`] : [])];
  // Fail closed: undefined (Git could not answer) refuses.
  const own = tryGit(path, 'rev-list', '--no-merges', ...range);
  return {
    ownCommits: own === undefined ? undefined : own.split(/\r?\n/).filter(Boolean),
    editedMerges: editedMerges(path, from, to, base),
  };
}

/** Whether `requireApproved` holds for HEAD. */
function approvalHolds(store: Store, job: Job, tree: Tree): boolean {
  try {
    requireApproved(store, job, tree, 'delivery');
    return true;
  } catch (err) {
    if (err instanceof ValidationError) return false;
    throw err;
  }
}

/**
 * Delivery (push, PR creation, completing pr or ci) needs a clean HEAD that is the approved
 * commit (plus clean base merges), verified under an authorized policy; `what` names the
 * operation in the refusal. Every delivery path calls this, so the approval binds what is
 * pushed and what counts as delivered alike. `preReview` (only from `deliveryGate`) drops the
 * approval check for the pre-review pass under `ci`; everything else still holds.
 */
export function requireDeliverable(
  store: Store,
  job: Job,
  tree: Tree,
  what = `completing ${job.stage}`,
  preReview = false,
): SkippedRun | null {
  requireClean(tree, `${what} must describe a committed state.`);
  if (!preReview) requireApproved(store, job, tree, what);
  // A fast job has no reviewer behind the build gate; a resume past it must not skip its check.
  if (job.mode === 'fast') requireFastScope(job, tree, what);
  // GitHub's verdict counts only for the commit it was read for.
  if (job.stage === 'ci' && job.ciHead !== tree.head) {
    throw new ValidationError(
      `CI was last observed for ${job.ciHead?.slice(0, 7) ?? 'no commit'} but HEAD is ` +
        `${tree.head.slice(0, 7)}; run orch gh ci ${job.id} again.`,
    );
  }
  const eff = effectivePolicy(job, tree);
  const skip = requireVerified(store, job, tree, what, eff, true);
  requireAuthorizedPolicy(job, tree, what, eff);
  return skip;
}

export interface DeliveryPass {
  authority: Authority;
  /** The approval holds for HEAD; false only for the pre-review pass under `ci`. */
  approved: boolean;
  /** The run accepted in place of one for HEAD (`baseMergeSkip`); null when a run is valid for HEAD. */
  skip: SkippedRun | null;
}

/**
 * The gate of push, `pr create`, pr complete and ci complete. Under `ci`, while no approval holds
 * for HEAD, this is the pre-review pass: `requireDeliverable` without the approval check (clean,
 * verified at HEAD, authorized policy, and in ci a verdict for HEAD). Otherwise it is
 * `requireDeliverable` itself (decision 2026-11-22-ci-authoritative-verification).
 */
export function deliveryGate(
  store: Store,
  job: Job,
  tree: Tree,
  what = `completing ${job.stage}`,
): DeliveryPass {
  const preReview = isPreReview(store, job, tree);
  const skip = requireDeliverable(store, job, tree, what, preReview);
  return {
    skip,
    authority: preReview ? 'ci' : authorityOf(effectivePolicy(job, tree).policy),
    approved: !preReview,
  };
}

/**
 * Whether this job is in the pre-review pass (`ci` authority, no approval for HEAD). A fast job
 * has no review, so it never is: its delivery always needs build.md's HEAD to hold.
 */
export function isPreReview(store: Store, job: Job, tree: Tree): boolean {
  return (
    job.mode === 'full' &&
    authorityOf(effectivePolicy(job, tree).policy) === 'ci' &&
    !approvalHolds(store, job, tree)
  );
}

/**
 * Whether this pass must take the PR out of draft before ci: an approved pass of a repository whose
 * policy declares `preReviewChecks` (decision 2026-12-16-two-tier-github-ci).
 */
export function readiesBeforeCi(pass: DeliveryPass, job: Job, tree: Tree): boolean {
  return pass.approved && Boolean(effectivePolicy(job, tree).policy.preReviewChecks);
}

/** Under `ci`, review and approval judge only a commit GitHub CI passed. */
function requireCiPassed(store: Store, job: Job, tree: Tree, what: string): void {
  if (job.ciStatus === 'passing' && job.ciHead === tree.head) return;
  // One recorded clean base merge since the CI-passed head: the pr/ci pass after approval checks it.
  if (ciCarriesThroughIntegration(job, tree.head, listIntegrations(store.db, job.id))) return;
  throw new ValidationError(
    `${what} is refused: the repository makes GitHub CI the test gate (verification.authority "ci"), ` +
      `and CI is ${job.ciStatus ?? 'not observed'} for ${job.ciHead?.slice(0, 7) ?? 'no commit'}, ` +
      `not passing for HEAD ${tree.head.slice(0, 7)}. Run a pr/ci pass for HEAD first ` +
      `(a human: orch factory resume ${job.id} --to pr).`,
  );
}

/** `requireDeliverable`'s refusal as text, or null when delivery is allowed. */
export function deliverableRefusal(store: Store, job: Job, tree: Tree): string | null {
  try {
    requireDeliverable(store, job, tree);
    return null;
  } catch (err) {
    if (err instanceof ValidationError) return err.message;
    throw err;
  }
}

/**
 * Complete the ci stage. Only `orch gh ci` calls this, in the same run that read GitHub for the
 * PR head, so a stored verdict is never reused after the PR moved, was closed, or its checks were
 * rerun (decision 53). `mergedByHuman` is passed only when that run saw the job's own PR merged at
 * the worktree HEAD before CI passed.
 */
export function completeCi(store: Store, id: string, auth: TransitionOptions): Job {
  const job = authorize(store, id, auth);
  const pass = deliveryGate(store, job, requireWorktree(job, 'completing ci'));
  return transitionJob(store, id, 'complete', { ...auth, ...pass });
}

/**
 * Approval accounts for the linked ticket's checklist: every unchecked box is ticked in the ticket
 * (`orch ticket edit`) or decision.md records it as not delivered, with the reason, under
 * `## Ticket checklist` (decision 2026-11-21-approval-accounts-for-the-ticket-checklist).
 */
function requireChecklistAccounted(store: Store, job: Job): void {
  if (job.ticketId === null) return;
  const ticket = getTicket(store.db, job.ticketId);
  const decision = findArtifact(store.db, job.id, 'decision.md');
  // Without an APPROVE decision transitionJob refuses the completion on its own.
  if (decision?.marker !== 'approve') return;
  const text = readFileSync(join(jobArtifactDir(job.id, store.paths), 'decision.md'), 'utf8');
  const key = ticketKey(job.ticketId);
  const missing = openChecklist(ticket).length === 0 ? [] : unaccountedItems(ticket.body, text);
  if (missing.length === 0) {
    requireDeferralsApplied(store, ticket, text);
    requireInapplicableRemoved(store, ticket, text);
    return;
  }
  throw new ValidationError(
    `Ticket ${key} has unchecked checklist item(s) that decision.md does not account for: ` +
      `${missing.map((m) => `"${m}"`).join(', ')}. For each one, either tick it with ` +
      `orch ticket edit ${key} --body-file - (delivered), or add under ## Ticket checklist in ` +
      `decision.md the line to copy: ${missing.map((m) => `- [ ] ${m}${CHECKLIST_DELIMITER}<reason>`).join(' | ')} ` +
      '(not delivered), register it with --replace, and complete again.',
  );
}

/** The text of every note on a ticket. */
function ticketNotes(store: Store, ticketId: number): string[] {
  return listTicketEvents(store.db, ticketId)
    .filter((e) => e.type === 'ticket.note')
    .map((e) => (typeof e.payload['text'] === 'string' ? e.payload['text'] : ''));
}

/**
 * A box decision.md defers to a follow-up (`- [ ] <item> — deferred to <id>`) has left the ticket:
 * it is no longer an unchecked box in the body, the follow-up is another active ticket, and a note
 * names it (decision 2026-11-22-deferred-box-leaves-the-ticket).
 */
function requireDeferralsApplied(store: Store, ticket: Ticket, decision: string): void {
  const key = ticketKey(ticket.id);
  const unchecked = new Set(uncheckedItems(ticket.body));
  let notes: string[] | undefined;
  for (const { item, to } of deferredItems(decision)) {
    const next = ticketKey(to);
    if (to === ticket.id) {
      throw new ValidationError(
        `"${item}" is deferred to ${next}, which is this ticket; fix the line in decision.md.`,
      );
    }
    let follow: Ticket | undefined;
    try {
      follow = getTicket(store.db, to);
    } catch (err) {
      if (!(err instanceof NotFoundError)) throw err;
    }
    if (!follow || (follow.status !== 'open' && follow.status !== 'in-progress')) {
      throw new ValidationError(
        `"${item}" is deferred to ${next}, which ${follow ? `is ${follow.status}` : 'does not exist'}; ` +
          `file the follow-up with orch ticket add, or fix the line in decision.md's ## Ticket ` +
          `checklist, register it with --replace, and complete again.`,
      );
    }
    if (unchecked.has(item)) {
      throw new ValidationError(
        `"${item}" is deferred to ${next} but is still an unchecked box in ticket ${key}; remove ` +
          `it or rewrite it as plain text with orch ticket edit ${key} --body-file -, then ` +
          `orch ticket note ${key} "${item}: deferred to ${next}", and complete again.`,
      );
    }
    notes ??= ticketNotes(store, ticket.id);
    if (!notes.some((n) => n.includes(next))) {
      throw new ValidationError(
        `"${item}" is deferred to ${next} but no note on ticket ${key} names ${next}; run ` +
          `orch ticket note ${key} "${item}: deferred to ${next}" and complete again.`,
      );
    }
  }
}

/**
 * A box decision.md says does not apply (`- [ ] <item> — does not apply: <why>`) has left the
 * ticket: it is no longer an unchecked box in the body and a note records it (decision
 * 2026-11-23-inapplicable-box-leaves-the-ticket).
 */
function requireInapplicableRemoved(store: Store, ticket: Ticket, decision: string): void {
  const key = ticketKey(ticket.id);
  const unchecked = new Set(uncheckedItems(ticket.body));
  let notes: string[] | undefined;
  for (const { item, why } of inapplicableItems(decision)) {
    const command = `orch ticket note ${key} "${item}: does not apply: ${why}"`;
    if (unchecked.has(item)) {
      throw new ValidationError(
        `"${item}" does not apply but is still an unchecked box in ticket ${key}; remove it or ` +
          `rewrite it as plain text with orch ticket edit ${key} --body-file -, then ` +
          `${command}, and complete again.`,
      );
    }
    notes ??= ticketNotes(store, ticket.id);
    if (!notes.some((n) => n.includes(`${item}: does not apply`))) {
      throw new ValidationError(
        `"${item}" does not apply but no note on ticket ${key} records it; run ${command} and ` +
          'complete again.',
      );
    }
  }
}

/** `orch job transition`: `complete` is refused when the worktree moved past its evidence. */
export function transitionGuarded(
  store: Store,
  id: string,
  action: Action,
  opts: TransitionOptions,
): Job {
  if (action === 'complete') {
    return recordingRefusal(store, id, opts, 'transition complete', (job) =>
      completeGuarded(store, job, opts),
    );
  }
  return transitionJob(store, id, action, opts);
}

/** `transitionGuarded`'s `complete`, after `authorize`. */
function completeGuarded(store: Store, job: Job, opts: TransitionOptions): Job {
  const id = job.id;
  const action: Action = 'complete';
  if (job.stage === 'ci') {
    throw new ValidationError(
      `The ci stage is completed by orch gh ci ${id}, which re-reads GitHub for the PR head; ` +
        'a stored verdict cannot complete it.',
    );
  }
  const evidence = evidenceHead(job, listArtifacts(store.db, id), listReviews(store.db, id));
  if (evidence) {
    const info = requireWorktree(job, `completing ${job.stage}`);
    requireClean(info, `completing ${job.stage} must describe a committed state.`);
    if (!evidence.head) {
      throw new ValidationError(
        `${evidence.what} were recorded without a worktree commit; record them again.`,
      );
    }
    if (evidence.head !== info.head) {
      throw new ValidationError(
        `HEAD is ${info.head.slice(0, 7)} but ${evidence.what} describe ${evidence.head.slice(0, 7)}; ` +
          'the implementation changed since that evidence was collected. Record it again.',
      );
    }
    if (job.stage === 'review') {
      // Reviewers judge the commit this round's simplify pass left (or, when the round has no
      // simplify.md, the latest registered build or simplify head), plus clean base merges
      // since; a later commit of the job's own was never built against the spec.
      const source = reviewSourceArtifact(listArtifacts(store.db, id), job.round);
      const built = source?.head ?? null;
      const refusal = reviewedHeadRefusal(
        job.round,
        source?.path ?? 'build.md',
        built,
        evidence.head,
        built && built !== evidence.head
          ? followFacts(info.path, built, evidence.head, job.baseBranch)
          : undefined,
      );
      if (refusal) throw new ValidationError(refusal);
    }
    if (job.stage === 'build' || job.stage === 'simplify' || job.stage === 'approve') {
      requireVerified(store, job, info, `completing ${job.stage}`);
    }
    if (job.stage === 'build' && job.mode === 'fast') {
      requireFastScope(job, info, 'completing build');
    }
    if (job.stage === 'approve') requireAuthorizedPolicy(job, info, 'completing approve');
    if (job.stage === 'review' || job.stage === 'approve') {
      requireCoverageAccounted(store, job, info);
    }
  }
  if (job.stage === 'approve') requireChecklistAccounted(store, job);
  if (job.stage === 'pr') {
    const tree = requireWorktree(job, 'completing pr');
    const pass = deliveryGate(store, job, tree);
    // Two-tier CI: the full suite runs only on a non-draft PR, so an approved pass leaves pr with
    // the PR ready (decision 2026-12-16-two-tier-github-ci).
    if (job.prState !== 'ready' && readiesBeforeCi(pass, job, tree)) {
      throw new ValidationError(
        `completing pr is refused: the policy declares verification.preReviewChecks, so the ` +
          `approved PR must be ready for review before ci (the full suite runs only on a ` +
          `non-draft PR), and it is ${job.prState ?? 'not recorded'}. Run orch gh pr create ` +
          `${id} --body-file <pr.md> again to retry marking it ready.`,
      );
    }
    // The head the job's acceptance items must be produced for (`transition`'s pr rule).
    return transitionJob(store, id, action, {
      ...opts,
      authority: pass.authority,
      head: tree.head,
    });
  }
  if (job.stage === 'simplify' || job.stage === 'review' || job.stage === 'approve') {
    // The authority decides where simplify leads, and whether review and approve need CI first.
    // Without a worktree or a base the stage's own evidence checks refuse; local is assumed.
    let info: Tree | null = null;
    let authority: Authority | undefined;
    try {
      info = worktreeOf(job);
      authority = info ? authorityOf(effectivePolicy(job, info).policy) : undefined;
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
    }
    if (info && authority === 'ci' && job.stage !== 'simplify') {
      requireCiPassed(store, job, info, `completing ${job.stage}`);
    }
    return transitionJob(store, id, action, { ...opts, authority });
  }
  return transitionJob(store, id, action, opts);
}
