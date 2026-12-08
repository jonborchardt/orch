# A check can declare a success pattern and a skip pattern

Ticket 0040. Extends [2026-12-03-test-counts-per-check](2026-12-03-test-counts-per-check.md).

**Decision.** A `verification.commands[]` entry in `factory.json` may carry `successPattern` and
`skipPattern`: JavaScript regular expression sources (non-empty, one line, at most 200
characters) compiled with the `u` flag only. `parseCheck` in `src/core/verification.ts` rejects
anything else as a policy `ValidationError`, so a bad pattern never reaches a run. `runCheck` in
`src/ops/verify.ts` matches each line of the saved stdout and stderr (`countMatchingLines` in
`src/core/flake.ts`, the cleaning `parseTestSummary` uses). An exit 0 with no line matching
`successPattern` is the check status `pattern-missing`, a failed required check like any other
non-`passed` status, with a line in the log saying so. With no parsed Vitest or Playwright
summary, the count of lines matching `skipPattern` is `testsSkipped`, so `testCountItems`
compares it with the base run; passed and failed stay null. Both keys join a check's canonical
form only when set, so every existing policy keeps its fingerprint.

**Why.** For any other runner exit 0 was the whole evidence: a wrapper that swallowed its status
passed, and skipped tests were invisible. Two optional keys prove more without parsing each
runner's summary.

**Limits.** Node's regex engine backtracks; a catastrophic pattern could stall orch itself. The
pattern comes from the merge-base policy or one a person accepted (the trust already given to its
commands), its length is capped, each line is matched alone, and output is capped at 256 KiB per
stream; no linear-engine dependency. Truncation can drop the success line, which fails closed.
Scrubbing runs first, so a pattern aimed at secret-looking text does not match. Removing or
loosening a `successPattern` shows as `modified`, not `weakened`; any policy change already needs
a person's acceptance. The patterns are not accepted on `verification.regression`, and no
passed or failed count is read from a pattern.
