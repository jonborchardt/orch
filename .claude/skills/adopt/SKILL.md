---
name: adopt
description: Use when the user types "/adopt ..." or asks to hand the changes in this checkout to orch (adopt this work, let orch or the factory finish, test, review and merge what I started) as a ticket that carries the code.
---

# adopt

`/adopt` hands the changes in this checkout to orch as a ticket that carries its code. `orch ticket adopt`
commits everything in the checkout that is not ignored (tracked and untracked) onto a new seed branch
`orch/seed/<timestamp>-<slug>`, pushes it to origin, files a ticket that records the branch and its commit,
and switches the checkout back to the branch it was on, clean. When orch later works the ticket
(`orch do <id>`, `orch start`), the job's branch starts at the seed and the full workflow carries the change
forward: nothing is skipped, and the seed is reviewed as new code.

You call `orch` only: no `git` command of your own, no file written into the repository. Every command
takes `--json`; read that, never the text. Run it from inside the checkout that holds the changes.

## Steps

1. **Write the body** from the session and the changed files: what the person set out to do, what is
   already done in the checkout, and what is left. The spec is later written from this body, not from the
   diff, so it must say everything the finished change has to do.

   ```markdown
   ## What

   One paragraph: the change as a whole. Then one box per thing the finished change must do, including
   what the seed already does (the job verifies it) and what is still missing:

   - [ ] ...

   ## Why it matters / what it blocks

   One or two lines. Omit the section when it adds nothing.

   ## How to check

   The commands or clicks that show it works.
   ```

   The title is one line. No personal data (names, emails, credentials) in a ticket.

2. **Classify** exactly as the `log-todo` skill does: `orch ticket area list --json` for the areas, then
   `--type` (`bug|feature|chore`), `--area`, `--priority` (P1 fix now, P2 next, P3 someday; P0, P4 and P5
   only when the user says so), `--effort` (in days of 24 hours; `0.075` when unsure), `--depends-on` and
   `--related` by id, and `--classified user` when the user gave any of area, priority or effort, else
   `auto`.

3. **Dry run.** Run it without `--yes`, the body on stdin (the values are examples):

   ```sh
   orch ticket adopt "<title>" --type feature --area web --priority P2 --effort 0.075 \
     --classified auto --body-file - --json <<'EOF'
   ## What
   ...
   EOF
   ```

   It changes nothing and answers with `files` (the `git status --porcelain` lines it would commit),
   `commitsAhead` (commits already on the branch that the seed carries as they are), `branch` (where the
   checkout returns to) and `seedBranch`. Exit 1 is a refusal and says why: not a checkout with an origin,
   a detached HEAD, a merge, rebase or cherry-pick in progress, or nothing to seed. Tell the user and stop.

4. **Show the list and ask.** Show the user every line of `files`, the seed branch name, and the title.
   Flag every path that looks like a secret or does not belong in a commit: `.env` and `.env.*`, private
   keys (`*.pem`, `*.key`, `id_rsa`, `*.p12`, `*.pfx`), `credentials*`, `secrets*`, `*.keystore`, token or
   password files, large binaries or build output. A pushed secret cannot be taken back. Ask: "Commit and
   push these N files as the seed of this ticket?" When `files` is empty (only `commitsAhead` is above
   zero), ask instead: "Push the N commits ahead of the base as the seed of this ticket?" If the user
   wants a file left out, they remove it or add it to `.gitignore` first; then run the dry run again.
   Never continue without a yes.

5. **Adopt.** Run the same command with `--yes` added. The answer is the filed ticket: its `key`,
   `seedBranch` and `seedSha`. When `likelyDuplicates` is non-empty, say which tickets it may duplicate.
   Reply with one line: `NNNN  title  seed <seedBranch>`, and that the checkout is back on its branch
   and `orch do NNNN` works the ticket.

   Exit 1 after `--yes` files no ticket, but one case: when the message says the ticket was filed, only
   the switch back failed; the ticket and its pushed seed exist, the checkout is on the seed branch, and
   the message names the `git switch` to run. When the message says the checkout is on the seed branch
   and no ticket was filed, the commit, the push or the filing failed: the work is there, and the
   message names the commands to retry or to undo it. Otherwise it was a refusal (the state changed
   since the dry run) and nothing changed. Show the user that message whole; do not run those commands
   yourself.

## Common mistakes

- Running with `--yes` first. The dry run and the user's yes always come before it.
- Writing the body as a description of the diff. It says what the finished change must do.
- Committing, stashing, or switching branches yourself. `orch ticket adopt` does every Git step.
- Adopting again after a failure without undoing the first attempt as its message says.
- Editing the seed branch afterwards. The ticket names one commit; the job starts there.
