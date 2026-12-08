# /review-local runs the simplifier and reviewers without orch

**Decision.** `skills/review-local/SKILL.md` (`/review-local`) runs `factory-simplifier` and the
six reviewer agents over a checkout's uncommitted changes (`git diff HEAD` plus untracked files
that are not ignored), applies their findings in the person's own session, reviews a second time,
and reports a table. It is the one skill that calls no `orch` command: it reads `git diff` and
edits the working tree. There is no job, no ticket, and no database row; reviews go to a temporary
directory outside the repository, nothing is committed, and follow-ups are reported, never filed.
Each of those agents carries one paragraph saying how to work with no job: the diff and the stated
intent stand in for `spec.md` and `build.md`, the review goes to the path in the prompt, and
follow-ups are listed in the review instead of filed.

**Exception.** Every other skill only calls `orch`, so its rules are enforced in TypeScript. This
one has nothing to enforce against: the two-round limit, "nothing committed", and the agent
selection live only in its prose. It records no evidence and passes no gate, so a mistake costs the
person's working tree only, which they review before committing.

**Why.** The factory's simplifier and reviewers were reachable only through a job, so work built by
hand had to run each agent by hand and pass it the context. One command gives that work the same
review bar a job gets. It is also a cheap way to try out a change to an agent's prose on a real diff
without running a job.

**web-platform.** The ticket listed `factory-reviewer-web-platform`; that reviewer was retired by
decision 2026-11-24-drop-web-platform-reviewer, so the skill runs the six that exist and treats
`web-platform` as an unknown name.
