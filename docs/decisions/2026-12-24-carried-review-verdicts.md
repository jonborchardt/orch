# A one-reviewer rework round carries the other reviewers' PASS forward

Ticket 0621.

`orch metrics --since 2026-12-20` over 72 finished jobs: of 125 repeat stage visits (32.4 h), 51
visits and 11.3 h had the cause `review:code-quality`. Of 16 code-quality reviews with CHANGES, in
15 it was the only reviewer that did not pass, and in 13 its review held one MAJOR finding. The
findings were real; the price of acting on one was a whole round, every reviewer included.

**The rule.** In review round `N+1`, with a clean worktree at `HEAD`, reviewer `X` does not run and
its PASS of round `N` is carried forward when all of these hold:

1. Round `N` completed with exactly one reviewer `R` at CHANGES, `R != X`, and did not proceed at
   the round limit.
2. Round `N`'s registered `consolidated.md` is fully attributed and tags every `[BLOCKING]` line
   with `R` alone.
3. `X`'s round-`N` row is a PASS at the round's head `H`, and round `N` carried nothing itself.
4. `H` is an ancestor of `HEAD`, and every path of `git diff --name-only H HEAD` is named under
   `## Findings` of round `N`'s registered `review-<R>.md`, whose bytes still match its
   registration.
5. No path of that diff is one `core/sensitive.ts` labels as needing review.
6. `spec.md` was not registered, replaced, or resynced since the round-`N` verdicts (a tie counts
   as since).

Conditions 1, 2, 4, 5 and 6, and the no-chains half of 3, are about the round: when one fails
nobody is carried and the round runs every reviewer, as before. `R` itself, a reviewer without a
PASS at `H` (a UI reviewer newly in scope), and a reviewer that already recorded a run verdict this
round are never carried while the others may be.

A path is named when it occurs in the Findings text, case-sensitively, preceded by a line start,
whitespace, a backtick, `(`, `[` or a quote, and followed by a line end, whitespace, a backtick,
`)`, `]`, `,`, `;`, a quote, or `:` and a line number. So `src/x.ts:42` and `` `src/x.ts` `` name
`src/x.ts`; `docs/README.md` does not name `README.md`, and a bare file name or a path with a
trailing full stop names nothing. A miss costs a full round, never a wrong carry.

**Where it lives.** The rule is the pure `carryDecision` in `src/core/review-carry.ts`. `carryFor`
in `src/ops/gates.ts` reads its facts (Git, the registered artifacts, the job's events); the plan's
`carried` field and `orch job review record --carry` both call it, and `--carry` recomputes it at
HEAD before anything is written. There is no flag, setting, or route that forces or disables a
carry.

**A carried verdict is a new row, bound to the new head, with its source named.** Completing review
still needs a row per required reviewer, all at one head (`verifyReviewers` is unchanged), and the
approval and delivery gates read the current round's rows. Leaving the row out would need an
exemption in each of those; pointing at the old row would bind the round to two heads. So the
carried row is a `reviews` row of round `N+1` with verdict `pass`, `head` = HEAD at recording, the
source row's artifact, model, and `sameAsAuthor`, and `carriedFromRound = N`; the head the PASS was
given at is the source row's own `head`, and the `review.recorded` event carries both
(`carriedFromRound`, `carriedFromHead`). The session cannot claim one: only orch writes the column,
after the rule held. A run verdict recorded afterwards clears the column (the reviewer ran), and
`--carry` is refused over a run verdict. Readers that count reviewer runs (the Agents read model,
`orch job usage`) skip carried rows; the plan, `orch factory status`, the merge receipt, and the
job page say `carried from round N at <head>`. A `[BLOCKING]` line of the new round may not name a
carried reviewer: it raised nothing in a round it did not run in.

**Why no chains.** A PASS carried twice would stand for code two fixes away from what the reviewer
read. One carry keeps every verdict at most one named-file fix old; the round after a carried round
runs everyone.

**Why sensitive paths are excluded.** Tests, CI, dependency manifests, and the verification policy
decide what the checks see, so a change there can invalidate a PASS given for other reasons than the
finding. Every reviewer reads such a fix.

**Why a changed spec is excluded.** A PASS is a judgement against the spec of its time. A spec
registered since then may ask for something the carried reviewer never judged.

**What is not shortened.** Build, verification at the new head, simplify, the approver, and CI run
on every round. Reviewers already run concurrently, so the carry saves the other reviewers' tokens
and the wait for the slowest of them, not the build and verification time. Skipping simplify under
a diff bound was the ticket's other example; it is left out because simplify may change code after
verification, and is to be decided once this rule's effect is read from
`orch metrics --since <merge date>` (`repeat visits:` by cause).
