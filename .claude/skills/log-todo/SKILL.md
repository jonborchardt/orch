---
name: log-todo
description: Use when the user types "/log-todo ..." or asks to log, file, note or jot a bug, todo, idea or gap for later in this repo (not now), to mark a logged todo done or dropped, to reclassify one, to merge duplicates, or to see the todo list or index.
---

# log-todo

Todos are tickets in orch's private, global queue (`orch ticket --help`): one
SQLite database for every repository, never a file in a repository. You decide what a ticket says and
how it is classified; `orch` owns ids, storage, validation, links, order and history. Every command
takes `--json`; read that, never the text tables. You never read source code to size an item: the
areas list, the repo's instructions file and the request are enough.

Run `orch ticket` from inside the repository the todo is about (a new ticket belongs to the cwd's
repository; `--repo <path>` names another). Lists are global unless you pass `--repo .`.

## Verbs

The first word is a verb only when it is one of these **and** the rest fits the shape; otherwise the whole text is
logged ("done with the board filter" is a todo, not a close).

| verb | shape | does |
| --- | --- | --- |
| `log` (default) | any text, pasted images, paths | files one or more tickets (below) |
| `done <id>`, `drop <id>` | an id | `orch ticket done\|drop <id> --note "<why>"` |
| `start <id> ...` | one or more ids | `orch ticket start <id> --note "<why>"` each: in progress, out of the proposed order |
| `dup <id> <of>` | two ids | append `<id>`'s What to `<of>`'s What as a checklist item (`edit --body-file -`), then `orch ticket duplicate <id> --of <of> --note "<why>"` and `orch ticket note <of> "merged <id>"` |
| `reclassify <id> key=value ...` | area, priority, effort, type, depends_on, related | `orch ticket edit <id> --area/--priority/--effort/--type ... --classified user`; `orch ticket dep add\|remove <id> <other>`; `orch ticket related add\|remove <id> <other>` |
| `show [<id> \| <area>]` | nothing, an id or an area | `orch ticket show <id>`, `orch ticket list --area <a> --repo .`, or with nothing the proposed order: `orch ticket order --repo .` (plus `orch ticket list --status in-progress --repo .`); writes nothing |

`orch` records each change in the ticket's history (old and new values, the date, the note), so there
is no Notes section to maintain and no index to regenerate. Exit 1 names what was refused (an unknown
area, a dependency cycle, a closed ticket); exit 3 is no such id.

## log

1. `orch ticket area list --json`: the areas. You do not compare against the ticket list yourself:
   `orch ticket add` does (step 5).
2. Split the text into distinct todos only when it plainly holds more than one. Items that must land together are one
   todo with a checklist in What. An either/or or conditional item is one box for the decision
   ("decide whether X is intended, then fix or document it"), never one box per branch: a branch
   not taken would keep the ticket open after its merge. **Question 1** (only if the split is ambiguous): "One todo or two: X and Y?"
3. Classify each todo: `type` (`bug|feature|chore|question`; a question is a decision to make, not code), `area` (areas
   are one global list shared by every repository, read from `orch ticket area list`; choose by the general meaning of
   the name, since a description may describe another repository; an existing area whenever one fits; if none does,
   `other` or `orch ticket area add <name> --description "<d>"` first and say so),
   `priority` (P0 drop everything, P1 fix now, P2 next, P3 someday, P4 parked, P5 below parked; P0, P4 and P5 only when the user says so), `effort` (see **Effort**
   below), `--depends-on` and `--related` by id. Values the text gives (for example `p1`, `area: api`, `0.25 days`, `3 hours`,
   `depends on 7`, `blocks 9`) are taken as given (hours: divide by 24, round up to the scale); "blocks 9" is
   `orch ticket dep add 9 <new id>` after filing. `--classified user` when the text gave any of area, priority or
   effort, else `auto`. Two items combined into one take the higher priority and one fresh estimate of the combined
   work (never the sum: the fixed overhead is paid once).
4. Screenshots. A pasted image: transcribe it into `## Screenshot` (the page or command, the exact error text, the UI
   state); its pixels cannot be saved. A path: after filing, `orch ticket asset add <id> <path>` (it is copied into
   orch's private data directory, never the repository), name the file in `## Screenshot`, read it once and transcribe
   it too. Text that mentions a screenshot with neither: **question 3**, "Paste the screenshot or give me its path."
5. File it, the body on stdin so nothing needs shell escaping (the values are examples; `web` stands for whichever
   area step 3 chose):

   ```sh
   orch ticket add "<title>" --type bug --area web --priority P2 --effort 0.075 \
     --classified auto --depends-on 7 --related 12 --body-file - --json <<'EOF'
   ## What
   ...
   EOF
   ```

   Filing during a factory job: add `--from-job <job id>` (implied when `ORCH_JOB` is set, as under the
   controller) and `--role <name>` when the role that found it is known, so the ticket records where it came from.
   `orch` then decides when it may run and the output's `filing` says what it changed: a `bug` or `chore` is ready,
   its priority capped at the job's ticket's and at P2; a `feature` is held as a `question` until a person changes
   its type; so is a job's sixth and later ticket (five per job) and one three agent filings deep. File a ticket
   the job must wait on as `bug` or `chore`. The ticket's body needs a `## What` that says what was seen, with an
   example (the screen, values, or command, and what happened against what was expected), then the change you
   propose and why it is needed; orch refuses an agent's filing without one and asks a held one's `## What` as its
   question.

   A `question` says what it asks and what the person must do, or what it waits for: add
   `--asks "<what it asks>"` and `--needs "<what the person must decide>"`, or
   `--waits-for "<event>" --recorded-by "<who records its evidence>"`. Filed without them it is
   flagged until someone runs `orch ticket brief <id> --asks ... --needs ...`. `--asks` carries an example, so the
   question makes sense on its own: "for example, Builder on r3 shows only `r2 · committed`; `r1` is hidden".

   **Filing during a job (an agent):** exit 1 naming an existing ticket means it already covers this problem.
   Add what you found to it with `orch ticket note NNNN "<what you found>"` and file nothing. Only when you
   have read it (`orch ticket show NNNN --json`) and it is a different problem, file again with
   `--not-duplicate-of NNNN` (it links the two as related).

   **Filed for a person:** it is always filed. When the `--json` result's `likelyDuplicates` is non-empty,
   **question 2**, "Merge into NNNN (title)?" Yes: run `dup <new id> NNNN` (the verb above) on the new ticket;
   its classification stays (say so in the reply if the new text argues for a higher priority).

   Then `orch ticket note <id> "<which of area, priority, effort were given and which guessed>"`.
   Reply one line per ticket: `NNNN  title  area  P?  effort d (~N h)` plus the guess you are least sure of.

No other question is ever asked.

## Effort

`effort` is how long the factory will take on the ticket, start to merge, in elapsed wall-clock time: not human
engineering effort. It is stored in days where **one day is 24 hours**. Estimate in hours, then convert:

1. Start from what every ticket pays whatever its size: worktree, spec, the repository's verification runs, CI,
   reviews, approval, PR. As measured on orch's own queue this dominates: a typical ticket merges in 1 to 2 hours
   at every scale value, and the smallest in about half an hour.
2. Add the work itself only when it stands out: several subsystems, a schema change, rendered UI (four more
   reviewers), or a likely failed verification or review rework round (each costs roughly another half hour).
3. Pick the **smallest scale value that 7 of 10 such tickets would finish within**: not the best case, not the worst.

| effort | hours | typical ticket |
| --- | --- | --- |
| `0.05` | 1.2 | prose, docs, a label, a one-line fix |
| `0.075` | 1.8 | an ordinary bug or feature; the default when unsure, and what `orch` stores when no effort is given |
| `0.1` | 2.4 | crosses subsystems (CLI + server + UI), a schema change, or rework is likely |
| `0.15` | 3.6 | large or risky: new workflow rules, concurrency, a new subsystem |
| `0.25` | 6 | several of those at once; consider splitting |
| `0.5, 1, 2, 3, 5` | 12+ | only when the user says so |

Measured on 193 completed jobs of orch's own queue since 2026-11-25 (calibration, not a fact about this
repository): the median estimate was 11 times the actual time, 89% of tickets were estimated at twice the actual
or more, and 3% took longer than estimated. Whatever the estimate (1.2 h to 48 h), the actual median was 0.4 to
1.7 h and the 7-of-10 value 0.5 to 2.3 h, so the rows above sit where the measured time is, not where the work
feels big. Refresh this table from data, never from argument: `orch metrics --since <date>` prints "Effort
against actual", the median and 7-of-10 time per effort value. One glance at the request is the whole estimate:
no arithmetic in the reply, no reading code.

## The body

```markdown
## What

The text, lightly tidied, one paragraph; a combined todo has a checklist here, one box per item.

## Why it matters / what it blocks

One or two lines, your reading. Omit the section when it adds nothing.

## Screenshot

Transcription; the asset's file name when a path was given. Omit when there is none.

## Acceptance items

- screenshot: Accept the dashboard's empty state in light and dark
- document README.md: Is this wording right for new users?
```

`## Acceptance items` is only for work a person must look at before the PR merges (how a screen looks, a
recorded run, a document's wording, an answer to a question): omit the section otherwise, and never add it on
your own guess; write it when the user says they want to see or approve something first. One line per item,
never a `- [ ]` box: `- <kind>[ <target>]: <instruction>`, the instruction one line saying what to accept.
Kinds: `screenshot`, `video`, `question` (no target), `document <repo-relative path>`, `artifact <file.ext>`.
`orch ticket add|edit` refuses a malformed line and names it. The job produces each item and the merge waits
until the person accepts it on the dashboard or with `orch job accept <job> <item>`.

The title is one line. No personal data (names, emails, credentials) in a ticket.

## Common mistakes

- Grepping the code to size an item. Guess from the area and the request.
- Writing a ticket, an index or a table as a file. Only `orch ticket` stores tickets.
- Picking the id yourself. `orch ticket add` allocates it and prints it.
- Trying to delete a ticket to undo a mistake. Use `drop` or `dup`; ids are forever.
- Guessing P0, P4, or P5. Drop-everything, parked, and below-parked are the user's call.
- A new area for every item. Choose an existing one unless nothing fits.
- A fourth question. Guess, mark `auto`, name the shaky guess in the reply.
