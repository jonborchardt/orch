# Parallel tickets within a repository: reopened, gated by measurement

Superseded in part: "no behaviour changes yet" and "still with one Claude child" by `2026-12-12-n-children-reachable-opt-in.md` (built: `maxJobsInFlight` and `maxChildren` 1 to 4, opt-in, default 1).

Revises the non-goal now named "Unmeasured or uncoordinated parallelism" in
[2026-11-24-positioning-and-non-goals](2026-11-24-positioning-and-non-goals.md) and the "parallel
tickets within a repository stay out" part of
[2026-11-25-one-controller-per-repository](2026-11-25-one-controller-per-repository.md). Decided
by the user on 2026-11-28.

**Decision.** More than one job of a repository in flight at once is no longer a non-goal. It is
a goal that may be built step by step, each step justified by a measurement and none weakening a
gate. This record changes direction only. Until a ticket lands that changes the code and the rules
in `CLAUDE.md`, one controller still works one ticket at a time per repository.

What any implementation must keep:

- **One head per piece of evidence.** Verification, review, and CI evidence stay pinned to a
  commit. A job whose base moved delivers only after its branch contains the base and the checks
  passed on that head, exactly as today (`mergeDecision`, `integrateBase`).
- **Integration is serial per repository.** Merges of one repository happen one at a time, in the
  controller.
- **No gate is skipped or relaxed**, and no evidence is reused once what it was pinned to changed.
- **Single-job operation stays supported** and stays the default until a measurement says
  otherwise.
- **Foreground, one controller per repository.** No daemon and no second controller on a
  repository; concurrency is inside the one controller.

How it is approached:

1. Measure first. Stage time, verification wait, CI wait, and controller idle time become
   first-class metrics before any concurrency lands.
2. Start with the smallest mode: a second job may start while the first waits for remote CI. In
   that mode the controller still runs one Claude child at a time, because a job waiting for CI
   has no child, so machine load and usage-limit pressure do not grow.
3. Compare serial against that mode on real work before widening it. The first mode is an
   increment, not the definition of within-repository parallelism: once it has run, a bounded
   mode with two Claude builders at once is evaluated from recorded evidence (machine load,
   verification reliability, usage limits, integration churn, speculative rework) and either
   built next or declined with reasons. The first mode working does not settle that question.
4. Coordination uses deterministic inputs first: ticket dependencies, areas, files actually
   changed. An agent's prediction of what it will touch may become a scheduling hint, never a
   safety argument.
5. A base that moved because `orch` merged other verified work is expected and must not use up a
   budget meant for failures (`MAX_BASE_REOPENS` was sized for serial work). Conflicts and churn
   keep a bound.

**Why the earlier decision was right for its time, and what changed.** Serial work kept evidence
pinned to one head with no coordination to get wrong, while stranded states at feature
intersections were still the main defect. The user now wants throughput as a fit criterion
([2026-11-28-fifth-fit-criterion-throughput](2026-11-28-fifth-fit-criterion-throughput.md)).
Measured on 2026-11-28, a controller-run job spends a median of 9.5 minutes of its 59 waiting in
the `ci` stage with nothing else running in that repository, and CI is 17% of all stage time. That
is where the first mode finds idle time. It is not a bound on what concurrency can gain, in either
direction: the measure is verified tickets delivered per active factory hour, counted together
with the added integration work, repeated verification, discarded work, and interventions, and a
gain that costs assurance or code quality is not a gain.

**Direction and behaviour are separate.** This record and the fifth criterion change what `orch`
may become. They change nothing about what it does today: the supported behaviour is still the
one in `README.md` and `CLAUDE.md`, and it changes only when a ticket that implements a mode
lands, with its own decision record and documentation.

**What stays out.** Indiscriminate parallel sessions; live steering; a custom merge queue that
duplicates GitHub's; file ownership as a hard restriction; raising retry budgets without telling
expected base movement from failure.

**Note, 2026-12-03.** Where this record says one ticket at a time, a repository whose user setting `maxJobsInFlight` is 2 now has up to two in flight in its `orch start --repo`, still with one Claude child: [2026-12-03-ci-overlap-mode](2026-12-03-ci-overlap-mode.md) (ticket 0289).

**Note, 2026-12-05.** Step 3 was run: CI overlap stays opt-in with 1 as the default, and a mode with two Claude builders is declined for now, with the evidence that would reopen it: [2026-12-05-ci-overlap-stays-opt-in](2026-12-05-ci-overlap-stays-opt-in.md), from [ci-overlap-report.md](../ci-overlap-report.md) (ticket 0291).

**Note, 2026-12-10.** Where this record and its notes say one Claude child at a time and that a mode with two Claude builders is declined, that holds until the design ticket's build lands (ticket 0458); N tickets of one repository in flight, each with its own Claude child, is now a goal, judged against the same number of children over separate repositories, and no behaviour changes yet: [2026-12-10-same-repository-parallel-is-a-goal](2026-12-10-same-repository-parallel-is-a-goal.md) (ticket 0453).
