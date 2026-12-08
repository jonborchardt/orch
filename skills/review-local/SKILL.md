---
name: review-local
description: Use when the user types "/review-local ..." or asks to run the factory's simplifier and reviewers over the uncommitted changes in this checkout (review my local changes, review what I built by hand), with no job and no ticket.
---

# review-local

`/review-local` runs the factory's simplifier and reviewer agents over the current changes in this
checkout, applies their findings, and reviews a second time. It is for work built by hand: there is
no job, no ticket, and nothing is recorded anywhere. You run every step yourself in this session,
on the person's working tree.

You never run an `orch` command. You read the changes with `git`, launch the agents, and edit the
working tree to apply their findings. Nothing is committed, staged for commit, pushed, or stashed.
The only writes inside the repository are the applied fixes.

## 1. Input

1. The checkout is the repository root of the current directory (`git rev-parse --show-toplevel`).
2. The changes are `git diff HEAD` (staged and unstaged edits to tracked files) plus the untracked
   files that are not ignored (`git ls-files --others --exclude-standard`). Read both.
3. When both are empty, refuse: say there is nothing to review and stop. No agent runs.
4. The intent is what the person set out to do, from their words in the request or from this
   session. When neither says it, write one or two sentences from the changes and show them in the
   report. The intent stands in for a spec: agents check the changes against it.

## 2. Choosing agents

The valid short names, in their fixed run order:

| Short name      | Agent                            |
| --------------- | -------------------------------- |
| `simplifier`    | `factory-simplifier`             |
| `code-quality`  | `factory-reviewer-code-quality`  |
| `correctness`   | `factory-reviewer-correctness`   |
| `security`      | `factory-reviewer-security`      |
| `accessibility` | `factory-reviewer-accessibility` |
| `ui-design`     | `factory-reviewer-ui-design`     |
| `ux`            | `factory-reviewer-ux`            |

- The person may name agents in any wording (`/review-local security ux`, "just correctness and
  simplify"). Only the named ones run, always in the order above, in both rounds, whatever order
  they were named in. With no names, all seven run.
- A name that matches none of these is an unknown name: stop before anything runs, say which name
  was not understood, and list the valid short names above.
- Rounds: two by default. When the person says "one round", "no rerun", or `--once`, stop after
  round 1.

## 3. The review directory

Make a new temporary directory outside the repository (under the system temp directory, for
example `review-local-<timestamp>`). Every review file goes there:
`<tmp>/round-<N>/<short name>.md`. Never write a review file, a note, or any other file into the
repository.

## 4. Launching an agent

Launch one agent at a time, in the foreground, and wait for it. Its prompt says:

- "No job": there is no job id, artifact directory, `spec.md`, `build.md`, verification run, or
  `orch` command; the changes and the intent stand in for `spec.md` and `build.md`.
- The checkout path, which is the worktree it reads.
- The diff commands: `git -C <checkout> diff HEAD` and
  `git -C <checkout> ls-files --others --exclude-standard` (read the untracked files listed).
- The intent.
- The round number, and the review file path in the temp directory, which is where it writes.
- In round 2, the path of its own round-1 review.

When the agent returns, read its review file. A missing file means the agent did not run: launch it
once more; if the file is still missing, record "Did not write a review" for that row and go on.

## 5. Round 1

1. Simplifier (when selected): run `factory-simplifier`. Apply its findings the way the factory
   builder does: apply each one that makes sense, decline the rest, and record each decline with
   its reason.
2. Then each selected reviewer, one at a time, on the updated changes. After each reviewer, apply
   its findings before the next one runs: every BLOCKING and MAJOR finding, and the MINOR ones that
   are cheap. Decline a finding that is wrong or would widen the intent, and record why.
3. A UI reviewer (`accessibility`, `ui-design`, `ux`) whose changes alter no rendered UI is not
   launched: record PASS with "no rendered UI change" for it, and do nothing else.

## 6. Round 2

Unless one round was asked for, run every selected reviewer again, in the same order, on the fixed
changes, and apply what they find the same way. The simplifier does not rerun. Round 2 is the last:
stop after it. Anything still open is listed in the report, never looped on.

## 7. Applying findings

- Fix only what a finding names, in the files it names. Never widen the change beyond the intent:
  no new feature, refactor, or file a finding did not ask for.
- Run the project's own targeted checks for what you changed (its test command for the touched
  files, its linter or type check) when the project has them, and fix what you broke.
- Never commit, stage for commit, push, stash, reset, or check out anything. The person decides what
  to keep.

## 8. Report

End with a table, one row per agent that ran, in run order, and three columns:

- **Review**: the agent's plain name (Simplifier, Code quality, Correctness, Security,
  Accessibility, UI design, UX).
- **Result**: its verdict in plain words with a count of minor findings: "Passed", "Passed, 9
  minor", "Changes requested", "Found leftovers" (simplifier findings), "No rendered UI change".
- **What I did**: the actual changes, what was declined and why, or "No changes". When round 2
  ran, the row covers both rounds and says what round 2 added ("round 2: passed").

The shape, as an example:

```
Review         Result              What I did
Simplifier     Found leftovers     Deleted the unused EvidenceExcerpt and SourceNote, cut MetricTile down to the compact tile, removed a stale /api/metrics test stub, and synced the dashboard guide
Code quality   Passed, 9 minor     Fixed 8: stale comments, over-long doc lines, outdated doc wording. Kept the test that rejects unqualified "only tool" claims
Correctness    Passed              Re-wrapped two comment lines
Accessibility  Passed              No changes
UI design      Passed, 1 minor     Added a description line under the builder chart's heading
UX             Changes requested   Fixed the walkthrough script; removed the remaining tags on slide 9, added "Snapshot as of…" on slide 3, reworded the Sonnet/Haiku line on slide 12
```

After the table come only the findings still open (each with its reviewer and why it is open) and
the follow-ups the agents listed. Follow-ups are reported to the person and never filed as tickets.
Name the temp directory that holds the reviews.
