/**
 * The carry rule (decision 2026-12-24-carried-review-verdicts): a review round sent back by
 * exactly one reviewer, whose fix stays within the files that reviewer named, runs only that
 * reviewer again; the others' PASS verdicts are carried forward as rows of the new round. Pure:
 * `ops/gates.ts` gathers the Git, artifact, and event facts and is the only caller that records.
 */
import { type Finding, section } from './findings.ts';

export interface CarryReview {
  round: number;
  reviewer: string;
  verdict: 'pass' | 'changes' | null;
  head: string | null;
  carriedFromRound: number | null;
  completedAt: string | null;
}

/** The round a carry would come from: the one reviewer that asked for changes, and its head. */
export type CarrySource =
  | { ok: true; fromRound: number; changesBy: string; fromHead: string }
  | { ok: false; reason: string };

/**
 * Conditions on the previous round's rows alone (part of 1, and the no-chains half of 3), so the
 * caller knows whose review file and which diff to read.
 */
export function carrySource(round: number, reviews: readonly CarryReview[]): CarrySource {
  const fromRound = round - 1;
  const no = (reason: string): CarrySource => ({ ok: false, reason });
  const rows = reviews.filter((r) => r.round === fromRound);
  if (fromRound < 1 || rows.length === 0) return no('there is no earlier review round');
  if (rows.some((r) => r.carriedFromRound !== null)) {
    return no(
      `round ${String(fromRound)} carried verdicts itself; a round after a carried round runs every reviewer`,
    );
  }
  const changes = rows.filter((r) => r.verdict === 'changes');
  const [only] = changes;
  if (changes.length !== 1 || !only) {
    return no(
      `round ${String(fromRound)} had ${String(changes.length)} reviewers asking for changes, not exactly one`,
    );
  }
  if (only.head === null) return no(`round ${String(fromRound)} recorded no head`);
  return { ok: true, fromRound, changesBy: only.reviewer, fromHead: only.head };
}

export interface CarryFacts {
  /** The current round (N + 1). */
  round: number;
  /** Every review row of the job. */
  reviews: readonly CarryReview[];
  /** Round N's review completion; null when the round did not complete. */
  completed: { proceededAtLimit: boolean } | null;
  /** `attributedFindings` of round N's registered consolidated.md; null when not fully attributed. */
  findings: readonly Finding[] | null;
  /** Round N's registered `review-<R>.md`; null when it is missing or changed since registration. */
  reviewText: string | null;
  /** Whether round N's head is an ancestor of HEAD. */
  ancestor: boolean;
  /** Paths of `git diff --name-only H HEAD`, forward slashes; null when Git could not answer. */
  changed: readonly string[] | null;
  /** The changed paths `core/sensitive.ts` labels as needing review. */
  sensitive: readonly string[];
  /** When spec.md was last registered, replaced, or resynced. */
  specRegisteredAt: string | null;
}

export interface Carried {
  reviewer: string;
  fromRound: number;
  fromHead: string;
}

export interface CarryDecision {
  /** Why nobody is carried this round; null when the round-level conditions hold. */
  reason: string | null;
  /** The reviewer whose CHANGES started the round; null when there is no single one. */
  changesBy: string | null;
  carried: Carried[];
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether `text` names `path` (repository-relative, forward slashes), case-sensitively: preceded
 * by a line start, whitespace, a backtick, `(`, `[` or a quote, and followed by a line end,
 * whitespace, a backtick, `)`, `]`, `,`, `;`, a quote, or `:<line>`.
 */
export function namesPath(text: string, path: string): boolean {
  return new RegExp(`(?:^|[\\s\`(\\["'])${escapeRe(path)}(?:$|[\\s\`)\\],;"']|:\\d)`, 'm').test(
    text,
  );
}

/** The lines under a review's `## Findings` heading. */
export function findingsText(review: string): string {
  return section(review, /^#{1,6}\s*Findings\b/i).join('\n');
}

/** The carry rule for one round; see the module comment and the decision record. */
export function carryDecision(f: CarryFacts): CarryDecision {
  const source = carrySource(f.round, f.reviews);
  if (!source.ok) return { reason: source.reason, changesBy: null, carried: [] };
  const { fromRound, changesBy, fromHead } = source;
  const n = String(fromRound);
  const no = (reason: string): CarryDecision => ({ reason, changesBy, carried: [] });
  if (!f.completed) return no(`round ${n} did not complete its review`);
  if (f.completed.proceededAtLimit) return no(`round ${n} proceeded at the round limit`);
  if (!f.findings) return no(`round-${n}/consolidated.md is not fully attributed`);
  const others = [
    ...new Set(f.findings.flatMap((x) => x.reviewers).filter((r) => r !== changesBy)),
  ];
  if (others.length > 0) {
    return no(
      `a blocking finding of round ${n} names ${others.join(', ')}, not ${changesBy} alone`,
    );
  }
  if (!f.ancestor)
    return no(`round ${n}'s head ${fromHead.slice(0, 7)} is not an ancestor of HEAD`);
  if (f.changed === null) return no(`the diff since ${fromHead.slice(0, 7)} could not be read`);
  if (f.reviewText === null) {
    return no(`round-${n}/review-${changesBy}.md is missing or changed since it was registered`);
  }
  const named = findingsText(f.reviewText);
  const unnamed = f.changed.filter((p) => !namesPath(named, p));
  if (unnamed.length > 0) {
    return no(
      `the fix touches ${unnamed.join(', ')}, which round-${n}/review-${changesBy}.md does not name under Findings`,
    );
  }
  if (f.sensitive.length > 0) return no(`the fix touches sensitive ${f.sensitive.join(', ')}`);
  const passes = f.reviews.filter(
    (r) =>
      r.round === fromRound &&
      r.reviewer !== changesBy &&
      r.verdict === 'pass' &&
      r.head === fromHead,
  );
  // A tie counts as registered later: no carry.
  const at = f.specRegisteredAt;
  if (at !== null && passes.some((r) => r.completedAt === null || at >= r.completedAt)) {
    return no(`spec.md was registered after round ${n}'s verdicts`);
  }
  // A reviewer that already ran this round keeps its own verdict.
  const ran = (name: string) =>
    f.reviews.some(
      (r) =>
        r.round === f.round &&
        r.reviewer === name &&
        r.verdict !== null &&
        r.carriedFromRound === null,
    );
  return {
    reason: null,
    changesBy,
    carried: passes
      .filter((r) => !ran(r.reviewer))
      .map((r) => ({ reviewer: r.reviewer, fromRound, fromHead })),
  };
}
