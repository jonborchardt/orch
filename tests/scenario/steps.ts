/**
 * What a session does in a stage, as vocabulary operations, for history.test.ts and
 * multi.test.ts (ticket 0297). Storage-level only: the Git gates are tests/drive.ts's.
 */
import { REQUIRED_REVIEWERS } from '../../src/core/workflow.ts';
import type { TransitionOptions } from '../../src/storage/jobs.ts';
import { TREE_MATCHES } from '../helpers.ts';
import type { Scenario } from './ops.ts';

export const PR = 'https://github.com/acme/alpha/pull/1';
/** What ops/gates.ts passes under `verification.authority: "ci"`. */
export const CI = { authority: 'ci' } as const;
type Gate = Pick<TransitionOptions, 'authority' | 'approved'>;

/** An approving decision.md that records `lines` under `## Ticket checklist`. */
export const decision = (...lines: string[]): string =>
  `# Decision\n\n## Rationale\nok\n\n## Ticket checklist\n${lines.join('\n')}\n\nDECISION: APPROVE\n`;

/** One stage as its session runs it: start, register what the stage requires, complete. */
export function stage(s: Scenario, id: string, ...artifacts: string[]) {
  s.start(id);
  for (const rel of artifacts) s.artifact(id, rel);
  return s.complete(id);
}

/** spec, then build and simplify for `head` (`gate` decides where simplify leads). */
export function toSimplified(s: Scenario, id: string, head: string, gate: Gate = {}) {
  stage(s, id, 'spec.md', 'spec-review-1.md');
  s.start(id);
  s.artifact(id, 'build.md', undefined, { head });
  s.complete(id);
  s.start(id);
  s.artifact(id, 'round-1/simplify-review.md');
  s.artifact(id, 'round-1/simplify.md', undefined, { head });
  return s.complete(id, gate);
}

/** A review round whose verdict passes for `head`, completed. */
export function passReview(s: Scenario, id: string, head: string, gate: Gate = {}) {
  s.start(id);
  for (const reviewer of REQUIRED_REVIEWERS) s.review(id, reviewer, head);
  s.artifact(id, 'round-1/consolidated.md');
  return s.complete(id, gate);
}

/** A full job from spec to approve under local authority. */
export function toApprove(s: Scenario, id: string, head: string) {
  toSimplified(s, id, head);
  return passReview(s, id, head);
}

/** An approval whose decision.md records `checklist` lines (none: the plain fixture). */
export function approve(s: Scenario, id: string, ...checklist: string[]) {
  s.start(id);
  s.artifact(
    id,
    'decision.md',
    undefined,
    checklist.length ? { text: decision(...checklist) } : {},
  );
  return s.complete(id);
}

/** The pr stage with a recorded PR (`gate` decides whether it needs an approval). */
export function pr(s: Scenario, id: string, gate: Gate = {}) {
  s.start(id);
  s.artifact(id, 'pr.md');
  s.recordPr(id, PR);
  return s.complete(id, gate);
}

/** The ci stage: GitHub's passing verdict for `head`. */
export function ci(s: Scenario, id: string, head: string, gate: Gate = {}) {
  s.start(id);
  s.recordCi(id, 'passing', head);
  return s.complete(id, gate);
}

/**
 * A full job for ticket `t` to approve at `head`; `account` runs before approval, which records
 * `lines`; then delivered and merged at `head`.
 */
export function deliverFull(
  s: Scenario,
  t: number,
  head: string,
  lines: string[],
  account: (id: string) => void = () => undefined,
) {
  const id = s.createJob(t);
  s.claim(id);
  toApprove(s, id, head);
  account(id);
  approve(s, id, ...lines);
  pr(s, id);
  ci(s, id, head);
  return { id, merged: merge(s, id, head) };
}

/** The verified merge of `head`, as `mergeJob` records it, by the job's session. */
export function merge(s: Scenario, id: string, head: string) {
  s.claim(id);
  const merged = s.recordMerge(id, {
    head,
    mergeCommit: 'f'.repeat(40),
    verified: true,
    reason: null,
    ...TREE_MATCHES,
  });
  s.release(id);
  return merged;
}
