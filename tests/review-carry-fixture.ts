/**
 * A driven job whose review round 1 ends with code-quality at CHANGES over one named file, then is
 * fixed: review round 2, running (ticket 0621). Shared by the review-carry test files.
 */
import { recordVerdict } from '../src/ops/gates.ts';
import type { Store } from '../src/storage/client.ts';
import { getJob } from '../src/storage/jobs.ts';
import {
  add,
  consolidated,
  type Ctx,
  go,
  simplify,
  start,
  toReview,
  verdict,
  verify,
} from './drive.ts';
import { answeredBuild, commitFile, writeArtifact } from './helpers.ts';

export const FILE = 'src/export.ts';

/** A code-quality review naming `names` (each as `<path>:<line>`) under Findings. */
export const reviewText = (names: readonly string[], marker = 'CHANGES'): string =>
  `# Review\n\n## Findings\n${names.map((n, i) => `${String(i + 1)}. [MAJOR] ${n}:1 — wrong → fix`).join('\n') || 'none'}\n\nVERDICT: ${marker}\n`;

/** Record code-quality's CHANGES for the current round with a review that names `names`. */
export function objects(store: Store, c: Ctx, names: readonly string[] = [FILE]): void {
  const rel = `round-${String(getJob(store.db, c.id).round)}/review-code-quality.md`;
  writeArtifact(c.dir, rel, reviewText(names));
  recordVerdict(store, c.id, { token: c.token, reviewer: 'code-quality', verdict: 'changes' });
}

/** A consolidation whose one blocking finding is tagged with `reviewers`. */
export function blames(store: Store, c: Ctx, reviewers = 'code-quality'): string {
  return consolidated(store, c, '1').replace('(reviewers: security)', `(reviewers: ${reviewers})`);
}

/** Build the fix (one commit per file of `fix`), verify, answer 1.1, simplify: review pending. */
export function rework(store: Store, c: Ctx, fix: readonly string[], finding = '1.1'): void {
  go(store, c, 'start');
  const round = String(getJob(store.db, c.id).round);
  for (const f of fix) commitFile(c.wt, f, `// fixed in round ${round}: ${f}\n`, `fix ${f}`);
  verify(store, c);
  add(store, c, 'build.md', answeredBuild(finding), true);
  go(store, c, 'complete');
  simplify(store, c);
}

export interface Round2 {
  /** Round 1's other verdicts; default both PASS. */
  security?: 'PASS' | 'CHANGES';
  /** Files the code-quality review names; default the built file. */
  names?: readonly string[];
  /** The `(reviewers: ...)` tag of round 1's blocking finding. */
  tag?: string;
  /** Files the fix commits; default the built file. */
  fix?: readonly string[];
}

/** Round 1 sent back by code-quality, fixed: the job is in review round 2, running. */
export function toRound2(store: Store, clone: string, o: Round2 = {}): Ctx {
  const c = start(store, clone);
  toReview(store, c, FILE);
  go(store, c, 'start');
  verdict(store, c, 'security', o.security ?? 'PASS');
  verdict(store, c, 'correctness');
  objects(store, c, o.names);
  add(store, c, 'round-1/consolidated.md', blames(store, c, o.tag));
  go(store, c, 'complete');
  rework(store, c, o.fix ?? [FILE]);
  go(store, c, 'start');
  return c;
}

export const carry = (store: Store, c: Ctx, reviewer: string) =>
  recordVerdict(store, c.id, { token: c.token, reviewer, carry: true });
