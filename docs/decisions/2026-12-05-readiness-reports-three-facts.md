# Readiness reports each fact, and an unproven local test run is unknown

Ticket 0370. Refines
[2026-11-25-readiness-grade-is-advice](2026-11-25-readiness-grade-is-advice.md).

The grade's local-tests fact was true when a required check's id or an argument contained the
substring "test" or "check", so a policy of `typecheck`, `lint`, `format:check`, and `build`
earned credit for running tests although none of them does. The grade printed a letter and a
count, so a reader could not see which fact carried it.

The rule now (`localTests` in `src/core/readiness.ts`):

- yes: the ready trusted policy has a required check whose id or an argument has `test` or
  `tests` as a whole token (split on non-alphanumerics, case-insensitive);
- unknown: it has required checks and none matches, `check` included;
- no: there is no ready trusted policy, or it has no required check.

A name can show that a check runs tests and can never show that it does not, so a non-match is
unknown rather than no. Unknown is never credit, for this fact as for GitHub's. The match is still
a name heuristic: a check named `test` that runs none earns the credit. Runner names (`vitest`,
`pytest`), `package.json` scripts, and baseline results are not read.

`gradeReadiness` returns a `report`: one entry per fact (local tests, required checks, up to
date, protection) with its state, `yes`, `no`, or `unknown`. `orch init --check` prints one line
each under the grade, the Merge dialog shows them, and the JSON surfaces carry them. Labels and
states are built once in `core/readiness.ts`; the web client renders them and repeats no rule.
The GitHub facts still come from `branchRuleFacts`, unchanged; no `gh` call was added.

Under `authority: "ci"` the suite runs only in CI, so local tests is expected to be unknown or no
there; required checks, on the line beside it, is the fact that covers it. `orch init
--from-package-json` proposes `check` in place of `test`, so a fresh proposal reads unknown until
a required check is named or invokes `test`.

Readiness still gates nothing: no exit code, status, transition, or merge decision reads it, and
it stays apart from the required-checks guard of
[2026-12-05-ci-authority-needs-required-checks](2026-12-05-ci-authority-needs-required-checks.md).
