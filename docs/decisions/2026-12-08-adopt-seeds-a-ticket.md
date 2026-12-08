# A ticket can carry a person's code as a seed branch

**Decision.** `orch ticket adopt` (behind the `/adopt` skill) commits everything in the person's checkout,
tracked and untracked but not ignored, onto a new branch `orch/seed/<timestamp>-<slug>`. It pushes the branch
to origin and switches back to the branch the person was on. Only after the push succeeds does it file a ticket
that records the seed branch and commit. Without `--yes` it prints the files and changes nothing. A job created
for that ticket starts its branch at the seed, using the same start-point rule a re-land uses (decision
2026-11-24-reland-starts-from-the-superseded-branch). If the seed cannot be found, worktree creation fails; the
job never falls back to the base. No stage is skipped. The spec is written from the ticket body. Build treats the
seed as a draft to merge, complete, test, and verify, and everything after that reviews it as new code. When a
merge completes the ticket, orch deletes the seed branch. A dropped ticket keeps it.

**Exception.** This is the one command that writes into a person's checkout: it creates a branch, commits, and
switches back. It runs only on an explicit `--yes`, never deletes work (the switch back happens only after the
push succeeded, so the changes are on origin), and never force-pushes.

**Why.** Code a person started by hand could only reach orch as prose, so the factory re-implemented it and the
work was lost; the re-land lesson (ticket 0135) is the same. A Git branch rather than a patch in the ticket body
carries binary files, any size of change, and a real three-way merge when the base moves. The ticket still
holds everything it needs because it names the exact commit. Starting at build with no spec was rejected:
reviewers and the approver check against a spec, and build.md is the executed evidence the delivery gates bind
to. A person's own diff never stands in for either.
